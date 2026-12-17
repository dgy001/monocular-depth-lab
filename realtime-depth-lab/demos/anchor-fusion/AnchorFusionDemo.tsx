import { Crosshair, Play, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { colorizeDepthToCanvas, normalizeDepth, sampleDepth } from "../../src/shared/colorizeDepth";
import type { DepthFrame } from "../../src/shared/depthTypes";
import { estimateFallbackDepth } from "../../src/shared/fallbackDepth";
import { copyCanvasToCanvas, copyVideoToCanvas } from "../../src/shared/frameCanvas";
import { formatDepth, formatFps, formatMs } from "../../src/shared/format";
import { useCamera } from "../../src/shared/useCamera";

type AnchorPoint = {
  id: number;
  x: number;
  y: number;
  relative: number;
  meters: number;
  residual?: number;
};

type Fit = {
  slope: number;
  intercept: number;
  rmse: number;
  confidence: number;
};

export default function AnchorFusionDemo() {
  const { videoRef, syntheticCanvasRef, ready, status, start, startSynthetic, stop } = useCamera();
  const depthCanvas = useRef<HTMLCanvasElement | null>(null);
  const metricCanvas = useRef<HTMLCanvasElement | null>(null);
  const workCanvas = useRef<HTMLCanvasElement | null>(null);
  const latestRelative = useRef<DepthFrame | null>(null);
  const raf = useRef<number | null>(null);
  const runningRef = useRef(false);
  const processingRef = useRef(false);
  const [running, setRunning] = useState(false);
  const [anchorMeters, setAnchorMeters] = useState(2);
  const [anchors, setAnchors] = useState<AnchorPoint[]>([]);
  const [fit, setFit] = useState<Fit>({ slope: -5, intercept: 6, rmse: 0, confidence: 0 });
  const [stats, setStats] = useState({ fps: 0, inferenceMs: 0, source: "fallback" });
  const lastAt = useRef(0);
  const lastOutputAt = useRef(performance.now());

  const processFrame = useCallback(() => {
    const syntheticSource = syntheticCanvasRef.current;
    const videoSource = videoRef.current;
    if (
      !runningRef.current ||
      processingRef.current ||
      (!syntheticSource && !videoSource) ||
      (!syntheticSource &&
        videoSource &&
        (videoSource.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !videoSource.videoWidth)) ||
      !depthCanvas.current ||
      !metricCanvas.current
    ) {
      return;
    }
    const now = performance.now();
    if (now - lastAt.current < 120) return;
    lastAt.current = now;
    processingRef.current = true;

    try {
      const canvas = workCanvas.current ?? document.createElement("canvas");
      workCanvas.current = syntheticSource ? copyCanvasToCanvas(syntheticSource, canvas, 448) : copyVideoToCanvas(videoSource!, canvas, 448);
      const relative = estimateFallbackDepth(workCanvas.current, 256, 144);
      latestRelative.current = relative;
      const nextFit = solveFit(anchors);
      setFit(nextFit);
      const metric = applyFit(relative, nextFit);
      colorizeDepthToCanvas(relative, depthCanvas.current);
      colorizeDepthToCanvas(metric, metricCanvas.current, false);
      const interval = Math.max(1, performance.now() - lastOutputAt.current);
      lastOutputAt.current = performance.now();
      setStats((current) => ({
        fps: current.fps === 0 ? 1000 / interval : current.fps * 0.86 + (1000 / interval) * 0.14,
        inferenceMs: relative.inferenceMs,
        source: "anchor-fusion",
      }));
    } finally {
      processingRef.current = false;
    }
  }, [anchors, syntheticCanvasRef, videoRef]);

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

  const addAnchor = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    const sampled = sampleDepth(latestRelative.current, x, y);
    if (!sampled) return;
    setAnchors((current) => [
      ...current,
      {
        id: Date.now(),
        x,
        y,
        relative: sampled.value,
        meters: anchorMeters,
      },
    ]);
  };

  const clearAnchor = (id: number) => setAnchors((current) => current.filter((anchor) => anchor.id !== id));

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
          <Play size={17} />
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
        <label>
          新锚点米数{" "}
          <input
            className="numberInput"
            min="0.05"
            onChange={(event) => setAnchorMeters(Number(event.target.value))}
            step="0.05"
            type="number"
            value={anchorMeters}
          />
        </label>
        <button className="toolButton danger" onClick={() => setAnchors([])} type="button">
          <Trash2 size={17} />
          清空锚点
        </button>
      </div>

      <div className="splitGrid">
        <div className="feedPanel">
          <div className="panelHeader">
            <strong>Relative depth + anchors</strong>
            <span>{status}</span>
          </div>
          <div className="mediaFrame">
            <video aria-hidden="true" className="hiddenVideo" muted playsInline ref={videoRef} />
            <canvas onPointerDown={addAnchor} ref={depthCanvas} />
            <div className="anchorLayer">
              {anchors.map((anchor) => (
                <span className="anchorDot" key={anchor.id} style={{ left: `${anchor.x * 100}%`, top: `${anchor.y * 100}%` }}>
                  {anchor.meters.toFixed(2)}m
                </span>
              ))}
            </div>
          </div>
        </div>
        <div className="canvasPanel">
          <div className="panelHeader">
            <strong>{anchors.length > 0 ? "Fused metric estimate" : "Metric fit preview"}</strong>
            <span>{anchors.length} anchors</span>
          </div>
          <div className="mediaFrame">
            <canvas ref={metricCanvas} />
          </div>
        </div>
      </div>

      <div className="readoutGrid">
        <div className="readout">
          <span>拟合公式</span>
          <strong>m={fit.slope.toFixed(2)}r+{fit.intercept.toFixed(2)}</strong>
        </div>
        <div className="readout">
          <span>RMSE</span>
          <strong>{formatDepth(fit.rmse, "m")}</strong>
        </div>
        <div className="readout">
          <span>置信度</span>
          <strong>{Math.round(fit.confidence * 100)}%</strong>
        </div>
        <div className="readout">
          <span>FPS / 延迟</span>
          <strong>{formatFps(stats.fps)} / {formatMs(stats.inferenceMs)}</strong>
        </div>
      </div>

      <div className="metricsPanel">
        <div className="panelHeader">
          <strong>Anchors</strong>
          <span>点击左侧深度图添加</span>
        </div>
        <table className="listTable">
          <thead>
            <tr>
              <th>距离</th>
              <th>相对值</th>
              <th>误差</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {anchors.length === 0 ? (
              <tr>
                <td colSpan={4}>至少 1 个锚点可定尺度；2 个以上可拟合 slope/offset，更多点会给出误差。</td>
              </tr>
            ) : (
              anchors.map((anchor) => {
                const residual = fit.slope * anchor.relative + fit.intercept - anchor.meters;
                return (
                  <tr key={anchor.id}>
                    <td>{anchor.meters.toFixed(2)} m</td>
                    <td>{anchor.relative.toFixed(3)}</td>
                    <td>{residual.toFixed(2)} m</td>
                    <td>
                      <button className="miniButton" onClick={() => clearAnchor(anchor.id)} type="button">
                        <Crosshair size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className={anchors.length >= 2 ? "notice okNotice" : "notice"}>
        这条路线只演示“稀疏真实深度提示”的标定逻辑，不是 Prompt Depth Anything 本体；锚点来自真实测距时，融合结果才有米制意义。
      </div>
    </div>
  );
}

function solveFit(anchors: AnchorPoint[]): Fit {
  if (anchors.length === 0) return { slope: -5, intercept: 6, rmse: 0, confidence: 0 };
  if (anchors.length === 1) {
    return { slope: -4, intercept: anchors[0].meters - -4 * anchors[0].relative, rmse: 0, confidence: 0.35 };
  }

  const n = anchors.length;
  const meanX = anchors.reduce((sum, anchor) => sum + anchor.relative, 0) / n;
  const meanY = anchors.reduce((sum, anchor) => sum + anchor.meters, 0) / n;
  let numerator = 0;
  let denominator = 0;
  for (const anchor of anchors) {
    numerator += (anchor.relative - meanX) * (anchor.meters - meanY);
    denominator += (anchor.relative - meanX) ** 2;
  }
  const slope = denominator < 1e-6 ? -4 : numerator / denominator;
  const intercept = meanY - slope * meanX;
  const rmse = Math.sqrt(anchors.reduce((sum, anchor) => sum + (slope * anchor.relative + intercept - anchor.meters) ** 2, 0) / n);
  const confidence = Math.max(0.15, Math.min(0.96, 0.32 + n * 0.16 - rmse * 0.08));
  return { slope, intercept, rmse, confidence };
}

function applyFit(frame: DepthFrame, fit: Fit): DepthFrame {
  const values = new Float32Array(frame.values.length);
  for (let index = 0; index < values.length; index += 1) {
    values[index] = Math.max(0.03, fit.slope * frame.values[index] + fit.intercept);
  }
  const { min, max } = normalizeDepth(values);
  return {
    ...frame,
    values,
    min,
    max,
    source: "anchor-fusion",
    metric: fit.confidence > 0,
    unit: "m",
  };
}
