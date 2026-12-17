import { Play, Route } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { colorizeDepthToCanvas, normalizeDepth } from "../../src/shared/colorizeDepth";
import type { DepthFrame } from "../../src/shared/depthTypes";
import { copyCanvasToCanvas, copyVideoToCanvas } from "../../src/shared/frameCanvas";
import { formatFps, formatMs } from "../../src/shared/format";
import { useCamera } from "../../src/shared/useCamera";

type VideoDepthResponse = {
  width: number;
  height: number;
  depth: number[];
  metric?: boolean;
  streaming?: boolean;
  source?: string;
  frameIndex?: number;
  elapsed_ms?: number;
  min?: number;
  max?: number;
  model?: string;
  device?: string;
};

const MODEL_FRAME_WIDTH = 256;
const FRAME_INTERVAL_MS = 450;
const VDA_INPUT_SIZE = 280;

export default function VideoDepthDemo() {
  const { videoRef, syntheticCanvasRef, ready, status, start, startSynthetic, stop } = useCamera();
  const rawCanvas = useRef<HTMLCanvasElement | null>(null);
  const stableCanvas = useRef<HTMLCanvasElement | null>(null);
  const motionCanvas = useRef<HTMLCanvasElement | null>(null);
  const workCanvas = useRef<HTMLCanvasElement | null>(null);
  const previousRaw = useRef<DepthFrame | null>(null);
  const previousStable = useRef<DepthFrame | null>(null);
  const previousGray = useRef<Float32Array | null>(null);
  const raf = useRef<number | null>(null);
  const runningRef = useRef(false);
  const processingRef = useRef(false);
  const lastAt = useRef(0);
  const lastOutputAt = useRef(performance.now());
  const [running, setRunning] = useState(false);
  const [alpha, setAlpha] = useState(0.32);
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:7863/predict");
  const [stats, setStats] = useState({
    fps: 0,
    inferenceMs: 0,
    rawFlicker: 0,
    stableFlicker: 0,
    motion: 0,
    source: "idle",
    model: "none",
    frameIndex: 0,
    device: "none",
  });
  const [notice, setNotice] = useState("启动输入后尝试逐帧调用本机 Video Depth Anything streaming 后端。");

  const resetVideoStream = useCallback(async () => {
    previousRaw.current = null;
    previousStable.current = null;
    previousGray.current = null;
    await resetBackend(backendUrl);
  }, [backendUrl]);

  const processFrame = useCallback(async () => {
    if (
      !runningRef.current ||
      processingRef.current ||
      !videoRef.current ||
      (!syntheticCanvasRef.current &&
        (videoRef.current.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !videoRef.current.videoWidth)) ||
      !rawCanvas.current ||
      !stableCanvas.current
    ) {
      return;
    }
    const now = performance.now();
    if (now - lastAt.current < FRAME_INTERVAL_MS) return;
    lastAt.current = now;
    processingRef.current = true;

    try {
      const canvas = workCanvas.current ?? document.createElement("canvas");
      workCanvas.current = syntheticCanvasRef.current
        ? copyCanvasToCanvas(syntheticCanvasRef.current, canvas, MODEL_FRAME_WIDTH)
        : copyVideoToCanvas(videoRef.current, canvas, MODEL_FRAME_WIDTH);
      const raw = await estimateBackendVideoDepth(workCanvas.current, backendUrl);
      const stable = stabilize(raw, previousStable.current, alpha);
      const gray = grayscale(workCanvas.current, 96, 54);
      const motion = estimateMotion(previousGray.current, gray);
      const rawFlicker = flicker(previousRaw.current, raw);
      const stableFlicker = flicker(previousStable.current, stable);
      previousRaw.current = raw;
      previousStable.current = stable;
      previousGray.current = gray;
      colorizeDepthToCanvas(raw, rawCanvas.current);
      colorizeDepthToCanvas(stable, stableCanvas.current);
      if (motionCanvas.current) drawMotion(motionCanvas.current, motion, stable);
      const interval = Math.max(1, performance.now() - lastOutputAt.current);
      lastOutputAt.current = performance.now();
      setStats((current) => ({
        fps: current.fps === 0 ? 1000 / interval : current.fps * 0.88 + (1000 / interval) * 0.12,
        inferenceMs: raw.inferenceMs,
        rawFlicker,
        stableFlicker,
        motion: motion.energy,
        source: raw.source,
        model: raw.modelName ?? "metric backend",
        frameIndex: raw.frameIndex ?? 0,
        device: raw.device ?? "unknown",
      }));
      setNotice(
        `当前 raw depth 来自本机真实 Video Depth Anything streaming 后端（${raw.modelName ?? "VDA"} / ${raw.device ?? "device unknown"}）；stable depth 只做轻量 UI 平滑。`,
      );
    } catch (error) {
      setNotice(
        error instanceof Error
          ? `Video Depth Anything 后端请求失败：${error.message}`
          : "Video Depth Anything 后端请求失败。",
      );
    } finally {
      processingRef.current = false;
    }
  }, [alpha, backendUrl, syntheticCanvasRef, videoRef]);

  useEffect(() => {
    runningRef.current = running && ready;
    const loop = () => {
      processFrame();
      raf.current = requestAnimationFrame(loop);
    };
    if (running && ready) raf.current = requestAnimationFrame(loop);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [processFrame, ready, running]);

  return (
    <div className="demoSurface">
      <div className="toolbar">
        <button
          className="toolButton primary"
          onClick={async () => {
            await resetVideoStream();
            await start();
            setRunning(true);
          }}
          type="button"
        >
          <Play size={17} />
          启动摄像头
        </button>
        <button
          className="toolButton"
          onClick={() => {
            setRunning(false);
            runningRef.current = false;
            stop();
            void resetVideoStream();
          }}
          type="button"
        >
          停止
        </button>
        <button
          className="toolButton"
          onClick={async () => {
            await resetVideoStream();
            await startSynthetic();
            setRunning(true);
          }}
          type="button"
        >
          合成输入
        </button>
        <input
          aria-label="Video depth backend URL"
          className="selectInput"
          onChange={(event) => setBackendUrl(event.target.value)}
          style={{ minWidth: 260 }}
          value={backendUrl}
        />
        <label>
          时序稳定{" "}
          <input
            max="0.92"
            min="0.1"
            onChange={(event) => setAlpha(Number(event.target.value))}
            step="0.02"
            type="range"
            value={alpha}
          />
        </label>
        <span>{Math.round(alpha * 100)}%</span>
      </div>

      <div className="videoGrid">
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
            <strong>Video Depth Anything stream</strong>
            <span>{stats.source === "video-depth-anything-backend" ? "VDA metric stream" : stats.source}</span>
          </div>
          <div className="mediaFrame">
            <canvas ref={rawCanvas} />
          </div>
        </div>
        <div className="canvasPanel">
          <div className="panelHeader">
            <strong>Temporal depth</strong>
            <span>VDA + UI smoothing</span>
          </div>
          <div className="mediaFrame">
            <canvas ref={stableCanvas} />
          </div>
        </div>
        <div className="canvasPanel">
          <div className="panelHeader">
            <strong>Motion / point trend</strong>
            <span>browser estimate</span>
          </div>
          <div className="mediaFrame">
            <canvas ref={motionCanvas} />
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
          <span>原始闪烁</span>
          <strong>{stats.rawFlicker.toFixed(3)}</strong>
        </div>
        <div className="readout">
          <span>稳定后闪烁</span>
          <strong>{stats.stableFlicker.toFixed(3)}</strong>
        </div>
        <div className="readout">
          <span>后端模型</span>
          <strong>{stats.model}</strong>
        </div>
        <div className="readout">
          <span>VDA frame</span>
          <strong>{stats.frameIndex || "idle"}</strong>
        </div>
        <div className="readout">
          <span>设备</span>
          <strong>{stats.device}</strong>
        </div>
      </div>

      <div className="notice okNotice">
        <Route size={15} /> {notice}
      </div>
    </div>
  );
}

async function estimateBackendVideoDepth(
  canvas: HTMLCanvasElement,
  endpoint: string,
): Promise<DepthFrame & { modelName?: string; frameIndex?: number; device?: string }> {
  const startedAt = performance.now();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("Cannot encode frame"))), "image/jpeg", 0.86),
  );
  const form = new FormData();
  form.append("image", blob, "frame.jpg");
  form.append("input_size", String(VDA_INPUT_SIZE));
  const response = await fetch(endpoint, { method: "POST", body: form });
  if (!response.ok) throw new Error(`backend returned ${response.status}`);
  const payload = (await response.json()) as VideoDepthResponse;
  if (payload.metric === false) {
    throw new Error("backend is online but no real metric video model is loaded");
  }
  if (payload.streaming !== true) {
    throw new Error("backend did not return a Video Depth Anything streaming frame");
  }
  const values = new Float32Array(payload.depth);
  const range = payload.min === undefined || payload.max === undefined ? normalizeDepth(values) : { min: payload.min, max: payload.max };
  return {
    width: payload.width,
    height: payload.height,
    values,
    min: range.min,
    max: range.max,
    inferenceMs: payload.elapsed_ms ?? performance.now() - startedAt,
    source: "video-depth-anything-backend",
    metric: true,
    unit: "m",
    timestamp: performance.now(),
    modelName: payload.model,
    frameIndex: payload.frameIndex,
    device: payload.device,
  };
}

async function resetBackend(endpoint: string) {
  try {
    const url = new URL(endpoint);
    url.pathname = url.pathname.replace(/\/predict$/, "/reset");
    await fetch(url.toString(), { method: "POST" });
  } catch {
    // Reset is best-effort; the next predict will report a real backend error if unavailable.
  }
}

function stabilize(current: DepthFrame, previous: DepthFrame | null, alpha: number): DepthFrame {
  if (!previous || previous.values.length !== current.values.length) return current;
  const values = new Float32Array(current.values.length);
  for (let index = 0; index < values.length; index += 1) {
    values[index] = previous.values[index] * alpha + current.values[index] * (1 - alpha);
  }
  const { min, max } = normalizeDepth(values);
  return { ...current, values, min, max, source: "temporal-filter", timestamp: performance.now() };
}

function flicker(previous: DepthFrame | null, current: DepthFrame) {
  if (!previous || previous.values.length !== current.values.length) return 0;
  let sum = 0;
  for (let index = 0; index < current.values.length; index += 1) {
    sum += Math.abs(current.values[index] - previous.values[index]);
  }
  return sum / current.values.length;
}

function grayscale(source: HTMLCanvasElement, width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(source, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  const gray = new Float32Array(width * height);
  for (let index = 0; index < gray.length; index += 1) {
    const offset = index * 4;
    gray[index] = (data[offset] * 0.2126 + data[offset + 1] * 0.7152 + data[offset + 2] * 0.0722) / 255;
  }
  return gray;
}

function estimateMotion(previous: Float32Array | null, current: Float32Array) {
  if (!previous || previous.length !== current.length) return { energy: 0, dx: 0, dy: 0 };
  let energy = 0;
  let dx = 0;
  let dy = 0;
  const width = 96;
  for (let index = 0; index < current.length; index += 1) {
    const diff = current[index] - previous[index];
    const weight = Math.abs(diff);
    energy += weight;
    dx += ((index % width) / width - 0.5) * diff;
    dy += (Math.floor(index / width) / 54 - 0.5) * diff;
  }
  return { energy: energy / current.length, dx, dy };
}

function drawMotion(canvas: HTMLCanvasElement, motion: { energy: number; dx: number; dy: number }, depth: DepthFrame) {
  canvas.width = 420;
  canvas.height = 260;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#090c09";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = "rgba(199,238,95,0.35)";
  ctx.lineWidth = 1;
  for (let y = 20; y < canvas.height; y += 28) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(canvas.width, y);
    ctx.stroke();
  }
  const cx = canvas.width / 2;
  const cy = canvas.height / 2;
  ctx.strokeStyle = "#5feec6";
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + motion.dx * 1400, cy + motion.dy * 1400);
  ctx.stroke();
  ctx.fillStyle = "#c7ee5f";
  for (let i = 0; i < 180; i += 1) {
    const sourceIndex = Math.floor((i / 180) * depth.values.length);
    const z = (depth.values[sourceIndex] - depth.min) / Math.max(1e-6, depth.max - depth.min);
    const x = (i % 30) * 14 + 8;
    const y = Math.floor(i / 30) * 28 + 34 + z * 28;
    ctx.globalAlpha = 0.25 + z * 0.7;
    ctx.fillRect(x, y, 2, 2);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#eef4e8";
  ctx.font = "12px Avenir Next, sans-serif";
  ctx.fillText(`motion energy ${motion.energy.toFixed(4)}`, 14, 20);
  ctx.fillText("sparse point trend", 14, canvas.height - 14);
}
