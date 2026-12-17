import { CircleDot, PlugZap, Ruler, Server } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { colorizeDepthToCanvas, normalizeDepth, sampleDepth } from "../../src/shared/colorizeDepth";
import type { DepthFrame, ProbePoint } from "../../src/shared/depthTypes";
import { estimateFallbackDepth } from "../../src/shared/fallbackDepth";
import { copyCanvasToCanvas, copyVideoToCanvas } from "../../src/shared/frameCanvas";
import { formatDepth, formatFps, formatMs } from "../../src/shared/format";
import { useCamera } from "../../src/shared/useCamera";

type BackendDepthResponse = {
  width: number;
  height: number;
  depth: number[];
  fov?: number;
  model?: string;
  metric?: boolean;
  min?: number;
  max?: number;
};

type MetricFrame = DepthFrame & { modelName?: string; fov?: number | null };

export default function MetricDepthDemo() {
  const { videoRef, syntheticCanvasRef, ready, status, start, startSynthetic, stop } = useCamera();
  const depthCanvas = useRef<HTMLCanvasElement | null>(null);
  const workCanvas = useRef<HTMLCanvasElement | null>(null);
  const latestFrame = useRef<MetricFrame | null>(null);
  const raf = useRef<number | null>(null);
  const runningRef = useRef(false);
  const processingRef = useRef(false);
  const backendCooldownUntil = useRef(0);
  const lastFrameAt = useRef(0);
  const lastOutputAt = useRef(performance.now());
  const [running, setRunning] = useState(false);
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:7861/predict");
  const [fov, setFov] = useState(72);
  const [nearMeters, setNearMeters] = useState(0.35);
  const [farMeters, setFarMeters] = useState(8);
  const [probe, setProbe] = useState<ProbePoint | null>(null);
  const [stats, setStats] = useState({ fps: 0, inferenceMs: 0, source: "offline", model: "none", fov: null as number | null });
  const [message, setMessage] = useState("连接本机 metric depth 后端后，这里会显示真实米制深度。MoGe-2 请用独立几何页。");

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
    if (now - lastFrameAt.current < 240) return;
    lastFrameAt.current = now;
    processingRef.current = true;
    const startedAt = performance.now();

    try {
      const canvas = workCanvas.current ?? document.createElement("canvas");
      workCanvas.current = syntheticCanvasRef.current
        ? copyCanvasToCanvas(syntheticCanvasRef.current, canvas, 512)
        : copyVideoToCanvas(videoRef.current, canvas, 512);
      if (performance.now() < backendCooldownUntil.current) {
        throw new Error("Metric backend is in offline cooldown.");
      }
      const backendFrame = await predictMetricDepth(workCanvas.current, backendUrl);
      latestFrame.current = backendFrame;
      colorizeDepthToCanvas(backendFrame, depthCanvas.current, false);
      const interval = Math.max(1, performance.now() - lastOutputAt.current);
      lastOutputAt.current = performance.now();
      setStats((current) => ({
        fps: current.fps === 0 ? 1000 / interval : current.fps * 0.82 + (1000 / interval) * 0.18,
        inferenceMs: backendFrame.inferenceMs,
        source: "metric-backend",
        model: backendFrame.modelName ?? "metric model",
        fov: backendFrame.fov ?? null,
      }));
      setMessage(
        `后端在线：当前读数来自本地 metric depth 服务（${backendFrame.modelName ?? "metric model"}）。请仍用实物尺或锚点校验关键距离。`,
      );
    } catch {
      backendCooldownUntil.current = performance.now() + 5000;
      const canvas = workCanvas.current;
      if (canvas && depthCanvas.current) {
        const relative = estimateFallbackDepth(canvas, 256, 144);
        const metricPreview = relativeToMetricPreview(relative, nearMeters, farMeters);
        latestFrame.current = metricPreview;
        colorizeDepthToCanvas(metricPreview, depthCanvas.current, false);
        const interval = Math.max(1, performance.now() - lastOutputAt.current);
        lastOutputAt.current = performance.now();
        setStats((current) => ({
          fps: current.fps === 0 ? 1000 / interval : current.fps * 0.82 + (1000 / interval) * 0.18,
          inferenceMs: performance.now() - startedAt,
          source: "preview",
          model: "frontend fallback",
          fov: null,
        }));
      }
      setMessage("未连接真实 metric 后端：当前只是前端预览，不代表任何真实 metric 模型输出。");
    } finally {
      processingRef.current = false;
    }
  }, [backendUrl, farMeters, fov, nearMeters, stats.fov, syntheticCanvasRef, videoRef]);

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
        <button
          className="toolButton primary"
          onClick={async () => {
            await start();
            setRunning(true);
          }}
          type="button"
        >
          <PlugZap size={17} />
          启动
        </button>
        <button
          className="toolButton"
          onClick={() => {
            setRunning(false);
            runningRef.current = false;
            stop();
          }}
          type="button"
        >
          <Server size={17} />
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
        <input
          aria-label="Metric backend URL"
          className="selectInput"
          onChange={(event) => setBackendUrl(event.target.value)}
          style={{ minWidth: 280 }}
          value={backendUrl}
        />
        <label>
          FOV <input className="numberInput" onChange={(event) => setFov(Number(event.target.value))} type="number" value={fov} />
        </label>
        <label>
          near <input className="numberInput" onChange={(event) => setNearMeters(Number(event.target.value))} step="0.05" type="number" value={nearMeters} />
        </label>
        <label>
          far <input className="numberInput" onChange={(event) => setFarMeters(Number(event.target.value))} step="0.25" type="number" value={farMeters} />
        </label>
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
            <strong>{stats.source === "metric-backend" ? "Metric depth map" : "Metric preview"}</strong>
            <span>{stats.source}</span>
          </div>
          <div className="mediaFrame">
            <canvas onPointerDown={handleProbe} onPointerMove={handleProbe} ref={depthCanvas} />
          </div>
        </div>
      </div>

      <div className="readoutGrid">
        <div className="readout">
          <span>{stats.source === "metric-backend" ? "点选距离" : "点选读数"}</span>
          <strong>{probe ? formatDepth(probe.value, "m") : "click"}</strong>
        </div>
        <div className="readout">
          <span>延迟</span>
          <strong>{formatMs(stats.inferenceMs)}</strong>
        </div>
        <div className="readout">
          <span>FPS</span>
          <strong>{formatFps(stats.fps)}</strong>
        </div>
        <div className="readout">
          <span>FOV</span>
          <strong>{stats.fov == null ? "model n/a" : `${stats.fov.toFixed(1)}°`}</strong>
        </div>
        <div className="readout">
          <span>真实模型</span>
          <strong>{stats.source === "metric-backend" ? stats.model : "none"}</strong>
        </div>
      </div>

      <div className={stats.source === "metric-backend" ? "notice okNotice" : "notice"}>
        <Ruler size={15} /> {message}
      </div>
    </div>
  );
}

async function predictMetricDepth(canvas: HTMLCanvasElement, endpoint: string): Promise<MetricFrame> {
  const startedAt = performance.now();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("Cannot encode frame"))), "image/jpeg", 0.86),
  );
  const form = new FormData();
  form.append("image", blob, "frame.jpg");
  const response = await fetch(endpoint, { method: "POST", body: form });
  if (!response.ok) throw new Error(`Metric backend returned ${response.status}`);
  const payload = (await response.json()) as BackendDepthResponse;
  if (payload.metric === false) {
    throw new Error("Metric backend is running without a metric model.");
  }
  const values = new Float32Array(payload.depth);
  const range = payload.min === undefined || payload.max === undefined ? normalizeDepth(values) : { min: payload.min, max: payload.max };
  return {
    width: payload.width,
    height: payload.height,
    values,
    min: range.min,
    max: range.max,
    inferenceMs: performance.now() - startedAt,
    source: "metric-backend",
    metric: true,
    unit: "m",
    timestamp: performance.now(),
    modelName: payload.model,
    fov: payload.fov ?? null,
  };
}

function relativeToMetricPreview(frame: DepthFrame, near: number, far: number): DepthFrame {
  const span = Math.max(1e-6, frame.max - frame.min);
  const values = new Float32Array(frame.values.length);
  for (let index = 0; index < values.length; index += 1) {
    const normalizedNearness = (frame.values[index] - frame.min) / span;
    values[index] = far - normalizedNearness * (far - near);
  }
  const { min, max } = normalizeDepth(values);
  return { ...frame, values, min, max, source: "fallback", metric: false, unit: "m" };
}
