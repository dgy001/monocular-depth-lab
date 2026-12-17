import { PlugZap, Ruler, Server } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { colorizeDepthToCanvas, normalizeDepth, sampleDepth } from "../../src/shared/colorizeDepth";
import type { DepthFrame, ProbePoint } from "../../src/shared/depthTypes";
import { copyCanvasToCanvas, copyVideoToCanvas } from "../../src/shared/frameCanvas";
import { formatDepth, formatFps, formatMs } from "../../src/shared/format";
import { useCamera } from "../../src/shared/useCamera";

type DepthAnything3Response = {
  width: number;
  height: number;
  depth: number[];
  confidence?: number[];
  points_xyz?: number[];
  rendered_points?: number;
  min?: number;
  max?: number;
  metric?: boolean;
  source?: string;
  model?: string;
  device?: string;
  fov_x?: number | null;
  fov_y?: number | null;
  elapsed_ms?: number;
};

type DepthAnything3Frame = DepthFrame & {
  modelName?: string;
  device?: string;
  confidence?: Uint8ClampedArray;
  points?: Float32Array;
  renderedPoints?: number;
  fovX?: number | null;
  fovY?: number | null;
};

const FRAME_INTERVAL_MS = 1000;
const MODEL_FRAME_WIDTH = 640;

export default function DepthAnything3Demo() {
  const { videoRef, syntheticCanvasRef, ready, status, start, startSynthetic, stop } = useCamera();
  const depthCanvas = useRef<HTMLCanvasElement | null>(null);
  const confidenceCanvas = useRef<HTMLCanvasElement | null>(null);
  const pointsCanvas = useRef<HTMLCanvasElement | null>(null);
  const workCanvas = useRef<HTMLCanvasElement | null>(null);
  const latestFrame = useRef<DepthAnything3Frame | null>(null);
  const raf = useRef<number | null>(null);
  const runningRef = useRef(false);
  const processingRef = useRef(false);
  const lastFrameAt = useRef(0);
  const lastOutputAt = useRef(performance.now());
  const [running, setRunning] = useState(false);
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:7864/predict");
  const [probe, setProbe] = useState<ProbePoint | null>(null);
  const [stats, setStats] = useState({
    fps: 0,
    inferenceMs: 0,
    source: "idle",
    model: "none",
    device: "none",
    renderedPoints: 0,
    fovX: null as number | null,
    fovY: null as number | null,
  });
  const [message, setMessage] = useState("启动 DA3-SMALL 后端后，这里显示空间一致的相对深度、置信度和点图采样。");

  const processFrame = useCallback(async () => {
    if (
      !runningRef.current ||
      processingRef.current ||
      !videoRef.current ||
      (!syntheticCanvasRef.current &&
        (videoRef.current.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !videoRef.current.videoWidth)) ||
      !depthCanvas.current ||
      !confidenceCanvas.current ||
      !pointsCanvas.current
    ) {
      return;
    }
    const now = performance.now();
    if (now - lastFrameAt.current < FRAME_INTERVAL_MS) return;
    lastFrameAt.current = now;
    processingRef.current = true;

    try {
      const canvas = workCanvas.current ?? document.createElement("canvas");
      workCanvas.current = syntheticCanvasRef.current
        ? copyCanvasToCanvas(syntheticCanvasRef.current, canvas, MODEL_FRAME_WIDTH)
        : copyVideoToCanvas(videoRef.current, canvas, MODEL_FRAME_WIDTH);
      const frame = await predictDepthAnything3(workCanvas.current, backendUrl);
      latestFrame.current = frame;
      colorizeDepthToCanvas(frame, depthCanvas.current);
      drawConfidence(confidenceCanvas.current, frame);
      drawPointCloud(pointsCanvas.current, frame);
      const interval = Math.max(1, performance.now() - lastOutputAt.current);
      lastOutputAt.current = performance.now();
      setStats((current) => ({
        fps: current.fps === 0 ? 1000 / interval : current.fps * 0.76 + (1000 / interval) * 0.24,
        inferenceMs: frame.inferenceMs,
        source: frame.source,
        model: frame.modelName ?? "DA3",
        device: frame.device ?? "unknown",
        renderedPoints: frame.renderedPoints ?? 0,
        fovX: frame.fovX ?? null,
        fovY: frame.fovY ?? null,
      }));
      setMessage(
        `当前输出来自本机 Depth Anything 3（${frame.modelName ?? "DA3"} / ${frame.device ?? "device unknown"}）：这是空间一致的相对几何，不是米制深度。`,
      );
    } catch (error) {
      setStats((current) => ({ ...current, source: "error", model: "none", device: "none" }));
      setMessage(error instanceof Error ? `DA3 后端不可用：${error.message}` : "DA3 后端不可用。");
    } finally {
      processingRef.current = false;
    }
  }, [backendUrl, syntheticCanvasRef, videoRef]);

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
          aria-label="Depth Anything 3 backend URL"
          className="selectInput"
          onChange={(event) => setBackendUrl(event.target.value)}
          style={{ minWidth: 280 }}
          value={backendUrl}
        />
      </div>

      <div className="geometryGrid">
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
            <strong>DA3 relative depth</strong>
            <span>{stats.source}</span>
          </div>
          <div className="mediaFrame">
            <canvas onPointerDown={handleProbe} onPointerMove={handleProbe} ref={depthCanvas} />
          </div>
        </div>
        <div className="canvasPanel">
          <div className="panelHeader">
            <strong>Confidence</strong>
            <span>{stats.model}</span>
          </div>
          <div className="mediaFrame">
            <canvas ref={confidenceCanvas} />
          </div>
        </div>
        <div className="canvasPanel">
          <div className="panelHeader">
            <strong>Spatial point sample</strong>
            <span>{stats.renderedPoints ? `${stats.renderedPoints} points` : "none"}</span>
          </div>
          <div className="mediaFrame">
            <canvas ref={pointsCanvas} />
          </div>
        </div>
      </div>

      <div className="readoutGrid">
        <div className="readout">
          <span>指针读数</span>
          <strong>{probe ? formatDepth(probe.value, "relative") : "click"}</strong>
        </div>
        <div className="readout">
          <span>FOV x/y</span>
          <strong>{stats.fovX && stats.fovY ? `${stats.fovX.toFixed(1)}° / ${stats.fovY.toFixed(1)}°` : "model n/a"}</strong>
        </div>
        <div className="readout">
          <span>推理延迟</span>
          <strong>{formatMs(stats.inferenceMs)}</strong>
        </div>
        <div className="readout">
          <span>FPS</span>
          <strong>{formatFps(stats.fps)}</strong>
        </div>
        <div className="readout">
          <span>设备</span>
          <strong>{stats.device}</strong>
        </div>
        <div className="readout">
          <span>真实模型</span>
          <strong>{stats.model}</strong>
        </div>
      </div>

      <div className={stats.source === "depth-anything-3-backend" ? "notice okNotice" : "notice"}>
        <Ruler size={15} /> {message}
      </div>
    </div>
  );
}

async function predictDepthAnything3(canvas: HTMLCanvasElement, endpoint: string): Promise<DepthAnything3Frame> {
  const startedAt = performance.now();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("Cannot encode frame"))), "image/jpeg", 0.88),
  );
  const form = new FormData();
  form.append("image", blob, "frame.jpg");
  const response = await fetch(endpoint, { method: "POST", body: form });
  if (!response.ok) {
    let detail = `${response.status}`;
    try {
      const payload = (await response.json()) as { detail?: string };
      if (payload.detail) detail = payload.detail;
    } catch {
      detail = `${response.status}`;
    }
    throw new Error(detail);
  }
  const payload = (await response.json()) as DepthAnything3Response;
  if (payload.metric === true) throw new Error("DA3 tab expected relative geometry, but backend returned metric depth.");
  const values = new Float32Array(payload.depth);
  const range = payload.min === undefined || payload.max === undefined ? normalizeDepth(values) : { min: payload.min, max: payload.max };
  return {
    width: payload.width,
    height: payload.height,
    values,
    min: range.min,
    max: range.max,
    inferenceMs: payload.elapsed_ms ?? performance.now() - startedAt,
    source: "depth-anything-3-backend",
    metric: false,
    unit: "relative",
    timestamp: performance.now(),
    modelName: payload.model,
    device: payload.device,
    confidence: payload.confidence ? new Uint8ClampedArray(payload.confidence) : undefined,
    points: payload.points_xyz ? new Float32Array(payload.points_xyz) : undefined,
    renderedPoints: payload.rendered_points,
    fovX: payload.fov_x ?? null,
    fovY: payload.fov_y ?? null,
  };
}

function drawConfidence(canvas: HTMLCanvasElement, frame: DepthAnything3Frame) {
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  if (!frame.confidence || frame.confidence.length !== frame.width * frame.height) {
    ctx.fillStyle = "#090c09";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return;
  }
  const imageData = ctx.createImageData(frame.width, frame.height);
  for (let index = 0; index < frame.confidence.length; index += 1) {
    const value = frame.confidence[index];
    const offset = index * 4;
    imageData.data[offset] = value;
    imageData.data[offset + 1] = Math.min(255, value + 24);
    imageData.data[offset + 2] = Math.max(0, value - 36);
    imageData.data[offset + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
}

function drawPointCloud(canvas: HTMLCanvasElement, frame: DepthAnything3Frame) {
  canvas.width = 420;
  canvas.height = 260;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#080a08";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = "rgba(199,238,95,0.14)";
  ctx.lineWidth = 1;
  for (let y = 28; y < canvas.height; y += 28) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(canvas.width, y);
    ctx.stroke();
  }
  if (!frame.points || frame.points.length < 3) {
    ctx.fillStyle = "#aab6a3";
    ctx.font = "12px Avenir Next, sans-serif";
    ctx.fillText("no point sample", 14, 24);
    return;
  }

  const bounds = pointBounds(frame.points);
  const spanX = Math.max(0.1, bounds.maxX - bounds.minX);
  const spanY = Math.max(0.1, bounds.maxY - bounds.minY);
  const scale = Math.min(canvas.width / spanX, canvas.height / spanY) * 0.42;
  const centerX = (bounds.minX + bounds.maxX) * 0.5;
  const centerY = (bounds.minY + bounds.maxY) * 0.5;
  const centerZ = (bounds.minZ + bounds.maxZ) * 0.5;
  const yaw = -0.5;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);

  for (let offset = 0; offset < frame.points.length; offset += 3) {
    const x = frame.points[offset] - centerX;
    const y = frame.points[offset + 1] - centerY;
    const z = frame.points[offset + 2] - centerZ;
    const rx = x * cos - z * sin;
    const rz = x * sin + z * cos;
    const screenX = canvas.width * 0.5 + rx * scale;
    const screenY = canvas.height * 0.55 - y * scale - rz * scale * 0.12;
    const depthT = (frame.points[offset + 2] - bounds.minZ) / Math.max(1e-6, bounds.maxZ - bounds.minZ);
    ctx.fillStyle = `rgba(${Math.round(199 - depthT * 60)}, ${Math.round(238 - depthT * 120)}, ${Math.round(95 + depthT * 120)}, 0.78)`;
    ctx.fillRect(screenX, screenY, 2, 2);
  }

  ctx.fillStyle = "#eef4e8";
  ctx.font = "12px Avenir Next, sans-serif";
  ctx.fillText(`${frame.renderedPoints ?? frame.points.length / 3} sampled points`, 14, 22);
}

function pointBounds(points: Float32Array) {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (let offset = 0; offset < points.length; offset += 3) {
    const x = points[offset];
    const y = points[offset + 1];
    const z = points[offset + 2];
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}
