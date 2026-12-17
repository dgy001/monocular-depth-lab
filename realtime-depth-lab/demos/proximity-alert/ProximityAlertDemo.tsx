import { Crosshair, Plus, PlugZap, Server, ShieldAlert, Settings2, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  fov_x?: number | null;
  fov_y?: number | null;
  model?: string;
  adapter?: string;
  metric?: boolean;
  min?: number;
  max?: number;
  error?: string;
};

type ProximityFrame = DepthFrame & {
  modelName?: string;
  modelAdapter?: string;
  fovX?: number | null;
  fovY?: number | null;
};

type CalibrationPoint = {
  id: number;
  x: number;
  y: number;
  metersInput: string;
  raw: number;
};

type CalibrationFit = {
  active: boolean;
  scale: number;
  bias: number;
  reason: string;
  rms: number;
};

type ModelPreset = {
  key: string;
  label: string;
  adapter: string;
  modelId: string;
};

const MODEL_PRESETS: ModelPreset[] = [
  {
    key: "moge",
    label: "MoGe-2（轻量）",
    adapter: "moge",
    modelId: "",
  },
];

const DEFAULT_WARNING_DISTANCE_M = 2;
const DEFAULT_ROI_RATIO = 75;
const DEFAULT_TARGET_FPS = 15;
const MAX_CALIBRATION_POINTS = 2;
const MODEL_FRAME_INPUT = 320;

function normalizePredictUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "";
  }
  try {
    const url = new URL(trimmed);
    if (url.pathname.endsWith("/predict")) {
      return `${url.origin}/predict`;
    }
    return `${url.origin}/predict`;
  } catch {
    try {
      const normalizedRaw = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
      const withScheme = new URL(normalizedRaw);
      return `${withScheme.origin}/predict`;
    } catch {
      return trimmed.endsWith("/predict") ? trimmed : `${trimmed.replace(/\/+$/, "")}/predict`;
    }
  }
}

export default function ProximityAlertDemo() {
  const { videoRef, syntheticCanvasRef, ready, status, start, startSynthetic, stop } = useCamera();
  const depthCanvas = useRef<HTMLCanvasElement | null>(null);
  const workCanvas = useRef<HTMLCanvasElement | null>(null);
  const latestFrame = useRef<ProximityFrame | null>(null);
  const raf = useRef<number | null>(null);
  const runningRef = useRef(false);
  const processingRef = useRef(false);
  const lastFrameAt = useRef(0);
  const lastOutputAt = useRef(performance.now());
  const cooldownUntil = useRef(0);

  const warningHysteresis = 0.2;

  const [running, setRunning] = useState(false);
  const [backendUrl, setBackendUrl] = useState("http://127.0.0.1:7862");
  const [targetFps, setTargetFps] = useState(DEFAULT_TARGET_FPS);
  const [roiRatio, setRoiRatio] = useState(DEFAULT_ROI_RATIO);
  const [warningDistance, setWarningDistance] = useState(DEFAULT_WARNING_DISTANCE_M);
  const [centerProbe, setCenterProbe] = useState<ProbePoint | null>(null);
  const [roiProbe, setRoiProbe] = useState<ProbePoint | null>(null);
  const [isSamplingPoint, setIsSamplingPoint] = useState(false);
  const [calibrationPoints, setCalibrationPoints] = useState<CalibrationPoint[]>([]);
  const [warningActive, setWarningActive] = useState(false);
  const [stats, setStats] = useState({
    fps: 0,
    inferenceMs: 0,
    source: "offline",
    model: "none",
    adapter: "none",
    fovX: null as number | null,
    fovY: null as number | null,
    calibrated: false,
  });
  const [message, setMessage] = useState("启动 MoGe-2 后端后显示实时米制深度；采两点输入绝对距离完成两点校准。");

  const selectedPreset = MODEL_PRESETS[0];
  const selectedModelId = selectedPreset.modelId;
  const selectedAdapter = selectedPreset.adapter;
  const frameWindowMs = 1000 / Math.max(1, targetFps);
  const resolvedBackendUrl = useMemo(() => normalizePredictUrl(backendUrl), [backendUrl]);

  const calibration = useMemo<CalibrationFit>(() => {
    const typedPoints = calibrationPoints
      .map((point) => ({
        ...point,
        meters: Number(point.metersInput),
      }))
      .filter((point) => point.meters > 0 && Number.isFinite(point.meters) && Number.isFinite(point.raw));

    if (calibrationPoints.length === 0) {
      return {
        active: false,
        scale: 1,
        bias: 0,
        reason: "尚未采样校准点。先点“采样点”，采两个点并填入米数。",
        rms: Number.NaN,
      };
    }

    if (calibrationPoints.length < MAX_CALIBRATION_POINTS) {
      return {
        active: false,
        scale: 1,
        bias: 0,
        reason: `已采样 ${calibrationPoints.length} 个点，还差 ${MAX_CALIBRATION_POINTS - calibrationPoints.length} 个点才能校准。`,
        rms: Number.NaN,
      };
    }

    if (typedPoints.length < MAX_CALIBRATION_POINTS) {
      return {
        active: false,
        scale: 1,
        bias: 0,
        reason: `已采样 ${calibrationPoints.length} 个点，请为两个点都输入有效米数。`,
        rms: Number.NaN,
      };
    }

    const first = typedPoints[0];
    const second = typedPoints[1];
    const denominator = second.raw - first.raw;

    if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-8) {
      return {
        active: false,
        scale: 1,
        bias: 0,
        reason: "校准点原始深度几乎相同，请重新采样避免退化（scale 无法求解）。",
        rms: Number.NaN,
      };
    }

    const scale = (second.meters - first.meters) / denominator;
    const bias = first.meters - scale * first.raw;

    if (!Number.isFinite(scale) || !Number.isFinite(bias)) {
      return {
        active: false,
        scale: 1,
        bias: 0,
        reason: "偏差线计算失败，请重新采样。",
        rms: Number.NaN,
      };
    }

    let squared = 0;
    for (const point of typedPoints) {
      const predicted = scale * point.raw + bias;
      squared += Math.pow(point.meters - predicted, 2);
    }
    const rms = Math.sqrt(squared / typedPoints.length);

    return {
      active: true,
      scale,
      bias,
      rms,
      reason: `两点校准已启用：metric=${scale.toFixed(4)}*raw${bias >= 0 ? "+" : "-"}${Math.abs(bias).toFixed(4)}，RMSE=${rms.toFixed(3)}m。`,
    };
  }, [calibrationPoints]);

  const applyCalibration = useCallback(
    (frame: ProximityFrame): ProximityFrame => {
      if (!calibration.active) {
        return frame;
      }
      const calibrated = new Float32Array(frame.values.length);
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;

      for (let index = 0; index < frame.values.length; index += 1) {
        const raw = frame.values[index];
        const value = Number.isFinite(raw) ? raw * calibration.scale + calibration.bias : Number.NaN;
        calibrated[index] = value;
        if (Number.isFinite(value)) {
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      }

      if (!Number.isFinite(min) || !Number.isFinite(max)) {
        const range = normalizeDepth(frame.values);
        return {
          ...frame,
          unit: calibration.active ? "m" : frame.unit,
          values: frame.values,
          min: range.min,
          max: range.max,
        };
      }

      return {
        ...frame,
        unit: calibration.active ? "m" : frame.unit,
        values: calibrated,
        min,
        max,
      };
    },
    [calibration],
  );

  const capturePoint = useCallback((event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isSamplingPoint || !latestFrame.current) return;
    if (calibrationPoints.length >= MAX_CALIBRATION_POINTS) {
      setMessage(`已达到两点上限。先编辑/清空当前点后再采样。`);
      setIsSamplingPoint(false);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const normalizedX = (event.clientX - rect.left) / rect.width;
    const normalizedY = (event.clientY - rect.top) / rect.height;
    const sample = sampleDepth(latestFrame.current, normalizedX, normalizedY);
    if (!sample) return;

    const nextPoint: CalibrationPoint = {
      id: Date.now(),
      raw: sample.value,
      x: sample.x,
      y: sample.y,
      metersInput: "",
    };

    setCalibrationPoints((current) => [...current, nextPoint]);
    const nextCount = calibrationPoints.length + 1;
    setMessage(
      `已采样第 ${nextCount} 个点（raw=${sample.value.toFixed(3)}）。${nextCount < MAX_CALIBRATION_POINTS ? "继续采样第二个点并填写米数。" : "两点已齐，填写完成即可启用校准。"}`
    );
    setIsSamplingPoint(false);
  }, [calibrationPoints, isSamplingPoint]);

  const removeCalibrationPoint = useCallback((id: number) => {
    setCalibrationPoints((current) => current.filter((point) => point.id !== id));
  }, []);

  const updateCalibrationDistance = useCallback((id: number, value: string) => {
    setCalibrationPoints((current) =>
      current.map((point) => (point.id === id ? { ...point, metersInput: value } : point)),
    );
  }, []);

  const clearCalibration = useCallback(() => {
    setCalibrationPoints([]);
    setIsSamplingPoint(false);
    setMessage("已清空校准点。");
  }, []);

  const analyzeRoi = useCallback((frame: ProximityFrame, ratioPercent: number): ProbePoint | null => {
    const ratio = Math.min(0.99, Math.max(0.01, ratioPercent / 100));
    const padX = Math.max(0, (1 - ratio) * 0.5);
    const padY = Math.max(0, (1 - ratio) * 0.5);

    const x0 = Math.floor(frame.width * padX);
    const y0 = Math.floor(frame.height * padY);
    const x1 = Math.floor(frame.width * (1 - padX));
    const y1 = Math.floor(frame.height * (1 - padY));

    if (x1 <= x0 || y1 <= y0) return null;

    let nearest = Number.POSITIVE_INFINITY;
    let nearestX = 0;
    let nearestY = 0;
    for (let y = y0; y < y1; y += 1) {
      const rowIndex = y * frame.width;
      for (let x = x0; x < x1; x += 1) {
        const value = frame.values[rowIndex + x];
        if (!Number.isFinite(value)) continue;
        if (value < nearest) {
          nearest = value;
          nearestX = x;
          nearestY = y;
        }
      }
    }

    if (!Number.isFinite(nearest)) return null;
    return { x: nearestX, y: nearestY, value: nearest, unit: frame.unit };
  }, []);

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
    if (now - lastFrameAt.current < frameWindowMs) return;
    lastFrameAt.current = now;
    processingRef.current = true;

    try {
      const canvas = workCanvas.current ?? document.createElement("canvas");
      workCanvas.current = syntheticCanvasRef.current
        ? copyCanvasToCanvas(syntheticCanvasRef.current, canvas, MODEL_FRAME_INPUT)
        : copyVideoToCanvas(videoRef.current, canvas, MODEL_FRAME_INPUT);

      if (performance.now() < cooldownUntil.current) {
        throw new Error("backend in cooldown");
      }
      const backendFrame = await predictMetricFrame(canvas, resolvedBackendUrl, selectedAdapter, selectedModelId);
      const calibratedFrame = applyCalibration(backendFrame);
      colorizeDepthToCanvas(calibratedFrame, depthCanvas.current, false);
      latestFrame.current = calibratedFrame;

      const hasAbsoluteScale = calibratedFrame.metric && calibratedFrame.unit === "m" && calibration.active;

      const center = hasAbsoluteScale ? sampleDepth(calibratedFrame, 0.5, 0.5) : null;
      const roi = hasAbsoluteScale ? analyzeRoi(calibratedFrame, roiRatio) : null;
      setCenterProbe(center);
      setRoiProbe(roi);

      const warningCandidate = hasAbsoluteScale && roi ? roi.value <= warningDistance : false;
      const warningClearCandidate = hasAbsoluteScale && roi ? roi.value > warningDistance + warningHysteresis : false;
      if (!hasAbsoluteScale) {
        setWarningActive(false);
      } else if (warningCandidate) {
        setWarningActive(true);
      } else if (warningClearCandidate) {
        setWarningActive(false);
      }

      const interval = Math.max(1, performance.now() - lastOutputAt.current);
      lastOutputAt.current = performance.now();
      setStats((current) => ({
        fps: current.fps === 0 ? 1000 / interval : current.fps * 0.86 + (1000 / interval) * 0.14,
        inferenceMs: calibratedFrame.inferenceMs,
        source: "metric-backend",
        model: calibratedFrame.modelName ?? "metric model",
        adapter: calibratedFrame.modelAdapter ?? selectedAdapter,
        fovX: calibratedFrame.fovX ?? null,
        fovY: calibratedFrame.fovY ?? null,
        calibrated: calibration.active,
      }));

      setMessage(
        `模型：${calibratedFrame.modelAdapter ?? "metric"} | ${calibratedFrame.modelName ?? "unknown"}。${calibration.active ? calibration.reason : "尚未完成两点校准。"}`,
      );
    } catch (error) {
      cooldownUntil.current = performance.now() + 5000;
      const frameCanvas = workCanvas.current;
      if (frameCanvas) {
        const preview = estimateFallbackDepth(frameCanvas, MODEL_FRAME_INPUT, Math.round((MODEL_FRAME_INPUT * 9) / 16));
        const fallbackFrame: ProximityFrame = {
          ...preview,
          source: "fallback",
          modelName: "fallback",
          modelAdapter: "fallback",
        };
        latestFrame.current = fallbackFrame;
        colorizeDepthToCanvas(fallbackFrame, depthCanvas.current, false);

        const center = sampleDepth(fallbackFrame, 0.5, 0.5);
        const roi = analyzeRoi(fallbackFrame, roiRatio);
        setCenterProbe(center);
        setRoiProbe(roi);

        const interval = Math.max(1, performance.now() - lastOutputAt.current);
        lastOutputAt.current = performance.now();
        setStats((current) => ({
          fps: current.fps === 0 ? 1000 / interval : current.fps * 0.86 + (1000 / interval) * 0.14,
          inferenceMs: performance.now() - now,
          source: "preview",
          model: "frontend fallback",
          adapter: "fallback",
          fovX: null,
          fovY: null,
          calibrated: false,
        }));

        setMessage("后端不可用或模型未就绪，当前为前端预览（非真实米制），请先启动服务并等待。");
        if (error instanceof Error) {
          const needsPredictHint = error.message.includes("Method Not Allowed") || /405/.test(error.message);
          const notFoundHint = error.message.includes("Not Found") || /404/.test(error.message);
          if (needsPredictHint) {
            setMessage(
              `后端返回 Method Not Allowed（当前 URL: ${backendUrl}，已尝试: ${resolvedBackendUrl}）。请确认是 POST /predict。`,
            );
          } else if (notFoundHint) {
            setMessage(
              `后端返回 Not Found（当前 URL: ${backendUrl}，已尝试: ${resolvedBackendUrl}）。请确认服务为 MoGe-2 并监听 /predict。若你填写的是其他接口路径，请改为端口根地址后重试。`,
            );
          } else {
            setMessage(error.message);
          }
        }
        setWarningActive(false);
      }
    } finally {
      processingRef.current = false;
    }
  }, [resolvedBackendUrl, selectedAdapter, selectedModelId, frameWindowMs, roiRatio, warningDistance, applyCalibration, analyzeRoi, calibration]);

  useEffect(() => {
    runningRef.current = running && ready;
    const loop = () => {
      void processFrame();
      raf.current = requestAnimationFrame(loop);
    };
    if (running && ready) {
      raf.current = requestAnimationFrame(loop);
    }
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [processFrame, ready, running]);

  const overlayPad = useMemo(() => `${Math.max(1e-9, (100 - roiRatio) / 2)}%`, [roiRatio]);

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

        <label>
          backend（填端口根地址或 /predict）
          <input
            aria-label="metric backend URL"
            className="selectInput"
            onChange={(event) => setBackendUrl(event.target.value)}
            style={{ minWidth: 260 }}
            value={backendUrl}
          />
          <span className="hintText">实际请求: {resolvedBackendUrl || "(未设置)"} </span>
        </label>

        <label>
          <span>模型</span>
          <input
            aria-label="moge preset"
            className="selectInput"
            disabled
            value={selectedPreset.label}
            readOnly
          />
        </label>

        <label>
          阈值
          <input
            aria-label="warning distance"
            className="numberInput"
            min={0.2}
            onChange={(event) => setWarningDistance(Number(event.target.value))}
            step={0.1}
            type="number"
            value={warningDistance}
          />
          m
        </label>

        <label>
          ROI
          <input
            aria-label="roi percent"
            className="numberInput"
            max={90}
            min={20}
            onChange={(event) => setRoiRatio(Math.min(90, Math.max(20, Number(event.target.value))))}
            step={5}
            type="number"
            value={roiRatio}
          />
          %
        </label>

        <label>
          目标FPS
          <input
            aria-label="target fps"
            className="numberInput"
            max={30}
            min={6}
            onChange={(event) => setTargetFps(Math.max(6, Math.min(30, Math.round(Number(event.target.value)))))}
            step={1}
            type="number"
            value={targetFps}
          />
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
            <strong>{stats.source === "metric-backend" ? "Depth heatmap" : "preview depth heatmap"}</strong>
            <span>{stats.source}</span>
          </div>
          <div className="mediaFrame">
            <canvas
              onPointerDown={capturePoint}
              ref={depthCanvas}
            />
            <div className="mediaOverlay">
              {calibrationPoints.map((point, index) => (
                <span
                  className="anchorDot"
                  key={point.id}
                  style={{
                    left: `${(point.x / Math.max(1, latestFrame.current?.width ?? 1)) * 100}%`,
                    top: `${(point.y / Math.max(1, latestFrame.current?.height ?? 1)) * 100}%`,
                  }}
                >
                  P{index + 1}
                </span>
              ))}
              <div className="roiBox" style={{ inset: `${overlayPad} ${overlayPad} ${overlayPad} ${overlayPad}` }} />
              <div className="crosshair" />
              {roiProbe ? (
                <span
                  className="roiText"
                  style={{ left: `${(roiProbe.x / Math.max(1, latestFrame.current?.width ?? 1)) * 100}%`, top: `${(roiProbe.y / Math.max(1, latestFrame.current?.height ?? 1)) * 100}%` }}
                >
                  最近
                </span>
              ) : null}
              <span className={`warnTag ${warningActive ? "warn" : "ok"}`}>
                {warningActive ? `⚠ 接近警报 < ${warningDistance.toFixed(1)}m` : "安全"}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div className="readoutGrid">
        <div className="readout">
          <span>中心点距离</span>
          <strong>
            {centerProbe ? formatDepth(centerProbe.value, centerProbe.unit === "m" ? "m" : "relative") : "---"}
          </strong>
        </div>
        <div className="readout">
          <span>中心区域最近</span>
          <strong>{roiProbe ? formatDepth(roiProbe.value, roiProbe.unit === "m" ? "m" : "relative") : "---"}</strong>
        </div>
        <div className="readout">
          <span>预警</span>
          <strong>{warningActive ? "⚠ 接近" : "正常"}</strong>
        </div>
        <div className="readout">
          <span>FPS</span>
          <strong>{formatFps(stats.fps)}</strong>
        </div>
        <div className="readout">
          <span>延迟</span>
          <strong>{formatMs(stats.inferenceMs)}</strong>
        </div>
        <div className="readout">
          <span>FOV</span>
          <strong>{stats.fovX == null || stats.fovY == null ? "n/a" : `${stats.fovX.toFixed(1)}° / ${stats.fovY.toFixed(1)}°`}</strong>
        </div>
        <div className="readout">
          <span>模型源</span>
          <strong>{stats.adapter}</strong>
        </div>
        <div className="readout">
          <span>校准</span>
          <strong>{stats.calibrated ? "已启用" : "未启用"}</strong>
        </div>
      </div>

      <div className="metricsPanel">
        <div className="panelHeader">
          <strong>
            <ShieldAlert size={16} /> 两点米制校准
          </strong>
          <span>
            <button
              className="toolButton"
              disabled={calibrationPoints.length >= MAX_CALIBRATION_POINTS}
              onClick={() => {
                setIsSamplingPoint(true);
                setMessage(
                  calibrationPoints.length >= MAX_CALIBRATION_POINTS
                    ? "已采满2点，先清空或删除后重新采样。"
                    : `点击热力图采样第 ${Math.min(calibrationPoints.length + 1, MAX_CALIBRATION_POINTS)} 个校准点。`,
                );
              }}
              type="button"
              title="点击后在热力图上选择一个校准点"
            >
              <Plus size={14} />
              采样点
            </button>
            <button className="toolButton" onClick={clearCalibration} type="button">
              <Settings2 size={14} />
              清空
            </button>
          </span>
        </div>
        <table className="listTable">
          <thead>
            <tr>
              <th>点位</th>
              <th>raw / 像素坐标</th>
              <th>绝对距离(米)</th>
              <th>偏差(residual)</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {calibrationPoints.length === 0 ? (
              <tr>
                <td colSpan={5}>先点“采样点”，在热力图中点选第 1、2 个点。</td>
              </tr>
            ) : (
              calibrationPoints.map((point, index) => {
                const meter = Number(point.metersInput);
                const hasMeter = Number.isFinite(meter) && meter > 0;
                const predicted =
                  hasMeter && calibration.active && Number.isFinite(point.raw)
                    ? calibration.scale * point.raw + calibration.bias
                    : Number.NaN;
                const residual = hasMeter && Number.isFinite(predicted) ? meter - predicted : Number.NaN;
                return (
                  <tr key={point.id}>
                    <td>#{index + 1}</td>
                    <td>
                      {point.raw.toFixed(3)} @ ({point.x}, {point.y})
                    </td>
                    <td>
                      <input
                        aria-label={`calibration point ${index + 1} distance`}
                        className="numberInput"
                        onChange={(event) => updateCalibrationDistance(point.id, event.target.value)}
                        step={0.05}
                        type="number"
                        value={point.metersInput}
                      />
                    </td>
                    <td>{Number.isFinite(residual) ? `${residual.toFixed(3)}m` : "--"}</td>
                    <td>
                      <button className="miniButton" onClick={() => removeCalibrationPoint(point.id)} type="button" title="移除此点">
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
        <p style={{ color: "var(--warn)", padding: "10px 12px", margin: 0, fontSize: 12 }}>{calibration.reason}</p>
      </div>

      <div className={stats.source === "metric-backend" ? "notice okNotice" : "notice"}>
        <Crosshair size={15} /> {message}
      </div>
    </div>
  );
}

async function predictMetricFrame(
  canvas: HTMLCanvasElement,
  endpoint: string,
  adapter: string,
  modelId: string,
): Promise<ProximityFrame> {
  const startedAt = performance.now();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("Cannot encode frame"))), "image/jpeg", 0.88),
  );

  const form = new FormData();
  form.append("image", blob, "frame.jpg");
  if (adapter && adapter !== "moge") {
    form.append("adapter", adapter);
  }
  if (modelId) {
    form.append("model_id", modelId);
  }

  const response = await fetch(endpoint, { method: "POST", body: form });
  if (!response.ok) {
    let detail = `${response.status}`;
    try {
      const payload = (await response.json()) as { detail?: string };
      if (payload.detail) detail = payload.detail;
    } catch {
      detail = `${response.status}`;
    }
    throw new Error(`backend ${response.status}: ${detail}`);
  }

  const payload = (await response.json()) as BackendDepthResponse;
  if (payload.metric !== true) {
    throw new Error("backend not returning metric depth");
  }

  const values = new Float32Array(payload.depth);
  const range =
    payload.min === undefined || payload.max === undefined ? normalizeDepth(values) : { min: payload.min, max: payload.max };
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
    modelAdapter: payload.adapter,
    fovX: payload.fov_x,
    fovY: payload.fov_y,
  };
}
