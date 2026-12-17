import { Pause, Play, RefreshCcw, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { colorizeDepthToCanvas, sampleDepth } from "../../src/shared/colorizeDepth";
import { estimateDepthAnything } from "../../src/shared/depthAnything";
import type { DepthFrame, ProbePoint } from "../../src/shared/depthTypes";
import { estimateFallbackDepth } from "../../src/shared/fallbackDepth";
import { copyCanvasToCanvas, copyVideoToCanvas } from "../../src/shared/frameCanvas";
import { formatDepth, formatFps, formatMs } from "../../src/shared/format";
import { useCamera } from "../../src/shared/useCamera";

type ModelRuntime = "backend" | "browser" | "fallback";

type MetricBackendResponse = {
  width: number;
  height: number;
  depth: number[];
  metric?: boolean;
  model?: string;
};

const models = [
  { id: "onnx-community/depth-anything-v2-small", label: "DA V2 Small ONNX" },
  { id: "onnx-community/depth-anything-v2-base", label: "DA V2 Base ONNX" },
];

export default function RelativeDepthDemo() {
  const { videoRef, syntheticCanvasRef, ready, status, start, startSynthetic, stop } = useCamera();
  const workCanvas = useRef<HTMLCanvasElement | null>(null);
  const depthCanvas = useRef<HTMLCanvasElement | null>(null);
  const raf = useRef<number | null>(null);
  const runningRef = useRef(false);
  const processingRef = useRef(false);
  const modelCooldownUntil = useRef(0);
  const lastFrameAt = useRef(0);
  const latestFrame = useRef<DepthFrame | null>(null);
  const lastOutputAt = useRef(performance.now());
  const [running, setRunning] = useState(false);
  const [useModel, setUseModel] = useState(true);
  const [runtime, setRuntime] = useState<ModelRuntime>("backend");
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:7861/predict");
  const [modelId, setModelId] = useState(models[0].id);
  const [device, setDevice] = useState<"auto" | "webgpu" | "wasm">("wasm");
  const [probe, setProbe] = useState<ProbePoint | null>(null);
  const [stats, setStats] = useState({ fps: 0, inferenceMs: 0, source: "idle", frames: 0 });
  const [modelState, setModelState] = useState<"idle" | "loading" | "live" | "fallback">("idle");
  const [message, setMessage] = useState("启动输入后会尝试调用本机 Depth Anything V2 metric 后端，并在这里按相对深度展示。");

  const selectedModel = useMemo(() => models.find((model) => model.id === modelId)?.label ?? modelId, [modelId]);
  const activeModelLabel =
    runtime === "backend" ? "DA V2 Metric backend" : runtime === "browser" ? selectedModel : "fallback only";

  const processFrame = useCallback(async () => {
    if (
      !runningRef.current ||
      processingRef.current ||
      !videoRef.current ||
      (!syntheticCanvasRef.current &&
        (videoRef.current.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !videoRef.current.videoWidth)) ||
      !depthCanvas.current
    ) {
      return;
    }
    const now = performance.now();
    if (now - lastFrameAt.current < 180) return;
    lastFrameAt.current = now;
    processingRef.current = true;

    try {
      const canvas = workCanvas.current ?? document.createElement("canvas");
      workCanvas.current = syntheticCanvasRef.current
        ? copyCanvasToCanvas(syntheticCanvasRef.current, canvas, 448)
        : copyVideoToCanvas(videoRef.current, canvas, 448);
      const shouldTryModel = useModel && runtime !== "fallback" && performance.now() >= modelCooldownUntil.current;
      if (shouldTryModel) setModelState("loading");
      const frame = shouldTryModel
        ? runtime === "backend"
          ? await estimateBackendRelativeDepth(workCanvas.current, backendUrl)
          : await estimateDepthAnything(workCanvas.current, { modelId, device, dtype: "auto" })
        : estimateFallbackDepth(workCanvas.current, 256, 144);
      latestFrame.current = frame;
      colorizeDepthToCanvas(frame, depthCanvas.current, frame.source !== "depth-anything-v2-backend");
      const interval = Math.max(1, performance.now() - lastOutputAt.current);
      lastOutputAt.current = performance.now();
      setStats((current) => ({
        fps: current.fps === 0 ? 1000 / interval : current.fps * 0.82 + (1000 / interval) * 0.18,
        inferenceMs: frame.inferenceMs,
        source: frame.source,
        frames: current.frames + 1,
      }));
      const isRealModel = frame.source === "depth-anything-v2" || frame.source === "depth-anything-v2-backend";
      setModelState(isRealModel ? "live" : "fallback");
      setMessage(
        isRealModel
          ? frame.source === "depth-anything-v2-backend"
            ? "当前来自本机真实 Depth Anything V2 metric 后端；本 tab 只按相对近远展示，不把读数当米。"
            : "当前来自浏览器 Depth Anything V2 ONNX；这是相对尺度，不应直接读成米。"
          : useModel
            ? "当前显示 fallback，因为模型/后端请求正在冷却重试；这不是 Depth Anything V2 输出。"
            : "Depth Anything V2 已关闭：当前是本地 fallback，只用于验证实时链路。",
      );
    } catch (error) {
      modelCooldownUntil.current = performance.now() + 6000;
      const canvas = workCanvas.current;
      if (canvas && depthCanvas.current) {
        const fallback = estimateFallbackDepth(canvas, 256, 144);
        latestFrame.current = fallback;
        colorizeDepthToCanvas(fallback, depthCanvas.current);
        setStats((current) => ({
          fps: current.fps,
          inferenceMs: fallback.inferenceMs,
          source: "fallback",
          frames: current.frames + 1,
        }));
      }
      setModelState("fallback");
      setMessage(
        error instanceof Error
          ? `Depth Anything V2 暂未跑起来，当前画面是 fallback。原因：${error.message}`
          : "Depth Anything V2 暂未跑起来，当前画面是 fallback。请点“重试模型”。",
      );
    } finally {
      processingRef.current = false;
    }
  }, [backendUrl, device, modelId, runtime, syntheticCanvasRef, useModel, videoRef]);

  useEffect(() => {
    runningRef.current = running && ready;
    const loop = () => {
      void processFrame();
      raf.current = requestAnimationFrame(loop);
    };
    if (running && ready) raf.current = requestAnimationFrame(loop);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [processFrame, ready, running]);

  const startLive = async () => {
    await start();
    setRunning(true);
  };

  const pauseLive = () => {
    setRunning(false);
    runningRef.current = false;
  };

  const handleProbe = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const sampled = sampleDepth(
      latestFrame.current,
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    );
    if (sampled) setProbe(sampled);
  };

  return (
    <div className="demoSurface">
      <div className="toolbar">
        <button className="toolButton primary" onClick={running ? pauseLive : startLive} type="button">
          {running ? <Pause size={17} /> : <Play size={17} />}
          {running ? "暂停" : "启动摄像头"}
        </button>
        <button
          className="toolButton"
          onClick={() => {
            stop();
            pauseLive();
          }}
          type="button"
        >
          <RefreshCcw size={17} />
          停止
        </button>
        <button
          className="toolButton"
          onClick={async () => {
            await startSynthetic();
            setRunning(true);
          }}
          type="button"
        >
          合成输入
        </button>
        <label className="toolButton">
          <input checked={useModel} onChange={(event) => setUseModel(event.target.checked)} type="checkbox" />
          Depth Anything V2
        </label>
        <select className="selectInput" onChange={(event) => setRuntime(event.target.value as ModelRuntime)} value={runtime}>
          <option value="backend">本机 metric 后端（需启动）</option>
          <option value="browser">浏览器 ONNX</option>
          <option value="fallback">只跑 fallback</option>
        </select>
        <button
          className="toolButton"
          onClick={() => {
            modelCooldownUntil.current = 0;
            setUseModel(true);
            setModelState("idle");
            setMessage("已准备重试 Depth Anything V2；下一帧会重新加载/推理。");
          }}
          type="button"
        >
          重试模型
        </button>
        {runtime === "backend" && (
          <input
            aria-label="Depth backend URL"
            className="selectInput"
            onChange={(event) => setBackendUrl(event.target.value)}
            style={{ minWidth: 260 }}
            value={backendUrl}
          />
        )}
        <select className="selectInput" onChange={(event) => setModelId(event.target.value)} value={modelId}>
          {models.map((model) => (
            <option key={model.id} value={model.id}>
              {model.label}
            </option>
          ))}
        </select>
        <select className="selectInput" onChange={(event) => setDevice(event.target.value as "auto")} value={device}>
          <option value="auto">Auto backend</option>
          <option value="webgpu">WebGPU</option>
          <option value="wasm">WASM</option>
        </select>
      </div>

      <div className="splitGrid">
        <div className="feedPanel">
          <div className="panelHeader">
            <strong>Camera</strong>
            <span>{status}</span>
          </div>
          <div className="mediaFrame">
            <video muted playsInline ref={videoRef} />
          </div>
        </div>

        <div className="canvasPanel">
          <div className="panelHeader">
            <strong>Relative depth</strong>
            <span>{activeModelLabel}</span>
          </div>
          <div className="mediaFrame">
            <canvas onPointerMove={handleProbe} onPointerDown={handleProbe} ref={depthCanvas} />
          </div>
        </div>
      </div>

      <div className="readoutGrid">
        <div className="readout">
          <span>FPS</span>
          <strong>{formatFps(stats.fps)}</strong>
        </div>
        <div className="readout">
          <span>推理延迟</span>
          <strong>{formatMs(stats.inferenceMs)}</strong>
        </div>
        <div className="readout">
          <span>输出源</span>
          <strong>{modelState === "live" ? (runtime === "backend" ? "DA V2 backend" : "DA V2 ONNX") : stats.source}</strong>
        </div>
        <div className="readout">
          <span>指针读数</span>
          <strong>{probe ? formatDepth(probe.value, probe.unit) : "move"}</strong>
        </div>
      </div>

      <div className={modelState === "live" ? "notice okNotice" : "notice"}>
        <Zap size={15} /> {message}
      </div>
    </div>
  );
}

async function estimateBackendRelativeDepth(canvas: HTMLCanvasElement, endpoint: string): Promise<DepthFrame> {
  const startedAt = performance.now();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("Cannot encode frame"))), "image/jpeg", 0.86),
  );
  const form = new FormData();
  form.append("image", blob, "frame.jpg");
  const response = await fetch(endpoint, { method: "POST", body: form });
  if (!response.ok) throw new Error(`Depth backend returned ${response.status}`);
  const payload = (await response.json()) as MetricBackendResponse;
  if (payload.metric === false) {
    throw new Error("Depth backend is running but no real metric model is loaded.");
  }

  const metricDepth = payload.depth;
  const values = new Float32Array(metricDepth.length);
  for (let index = 0; index < metricDepth.length; index += 1) {
    values[index] = 1 / Math.max(0.001, metricDepth[index]);
  }
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    min = Math.min(min, value);
    max = Math.max(max, value);
  }

  return {
    width: payload.width,
    height: payload.height,
    values,
    min,
    max,
    inferenceMs: performance.now() - startedAt,
    source: "depth-anything-v2-backend",
    metric: false,
    unit: "relative",
    timestamp: performance.now(),
  };
}
