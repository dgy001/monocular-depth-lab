const STORAGE_KEY = "realtime-depth-sentinel-v1";
const DEFAULT_BACKEND = "http://127.0.0.1:7865/predict";
const PREVIEW_NEAR_M = 0.35;
const PREVIEW_FAR_M = 8;

const state = {
  stream: null,
  loopRaf: 0,
  syntheticRaf: 0,
  syntheticCanvas: null,
  running: false,
  processing: false,
  lastInferAt: 0,
  lastOutputAt: 0,
  backendCooldownUntil: 0,
  fps: 0,
  latestFrame: null,
  latestMapping: null,
  selectedAnchor: "a",
  anchors: {
    a: { x: 0.42, y: 0.5, distance: 1, raw: null, captured: false },
    b: { x: 0.58, y: 0.5, distance: 3, raw: null, captured: false }
  },
  audioContext: null,
  lastBeepAt: 0,
  lastWarning: false
};

const elements = {};

window.addEventListener("DOMContentLoaded", () => {
  cacheElements();
  restoreSettings();
  bindEvents();
  updateOverlayGeometry();
  updateCalibrationUi();
  updateStatus("相机未启动");
});

function cacheElements() {
  elements.video = document.getElementById("cameraVideo");
  elements.viewport = document.getElementById("cameraViewport");
  elements.heatmap = document.getElementById("heatmapCanvas");
  elements.workCanvas = document.getElementById("workCanvas");
  elements.emptyState = document.getElementById("emptyState");
  elements.warningBanner = document.getElementById("warningBanner");
  elements.safeRegion = document.getElementById("safeRegion");
  elements.anchorLayer = document.getElementById("anchorLayer");
  elements.backendBadge = document.getElementById("backendBadge");
  elements.centerDistance = document.getElementById("centerDistance");
  elements.centerMeta = document.getElementById("centerMeta");
  elements.regionDistance = document.getElementById("regionDistance");
  elements.regionMeta = document.getElementById("regionMeta");
  elements.fpsReadout = document.getElementById("fpsReadout");
  elements.latencyReadout = document.getElementById("latencyReadout");
  elements.modelReadout = document.getElementById("modelReadout");
  elements.calibrationReadout = document.getElementById("calibrationReadout");
  elements.cameraStatus = document.getElementById("cameraStatus");
  elements.startCameraBtn = document.getElementById("startCameraBtn");
  elements.startSyntheticBtn = document.getElementById("startSyntheticBtn");
  elements.stopBtn = document.getElementById("stopBtn");
  elements.modelMode = document.getElementById("modelMode");
  elements.backendUrl = document.getElementById("backendUrl");
  elements.targetFps = document.getElementById("targetFps");
  elements.longEdge = document.getElementById("longEdge");
  elements.heatmapOpacity = document.getElementById("heatmapOpacity");
  elements.heatmapOpacityValue = document.getElementById("heatmapOpacityValue");
  elements.alertDistance = document.getElementById("alertDistance");
  elements.regionScale = document.getElementById("regionScale");
  elements.soundEnabled = document.getElementById("soundEnabled");
  elements.selectAnchorA = document.getElementById("selectAnchorA");
  elements.selectAnchorB = document.getElementById("selectAnchorB");
  elements.anchorADistance = document.getElementById("anchorADistance");
  elements.anchorBDistance = document.getElementById("anchorBDistance");
  elements.anchorARaw = document.getElementById("anchorARaw");
  elements.anchorBRaw = document.getElementById("anchorBRaw");
  elements.setAnchorCenterBtn = document.getElementById("setAnchorCenterBtn");
  elements.clearCalibrationBtn = document.getElementById("clearCalibrationBtn");
  elements.fitSummary = document.getElementById("fitSummary");
}

function bindEvents() {
  elements.startCameraBtn.addEventListener("click", () => void startCamera());
  elements.startSyntheticBtn.addEventListener("click", () => void startSyntheticInput());
  elements.stopBtn.addEventListener("click", stopInput);

  [
    elements.modelMode,
    elements.backendUrl,
    elements.targetFps,
    elements.longEdge,
    elements.heatmapOpacity,
    elements.alertDistance,
    elements.regionScale,
    elements.soundEnabled
  ].forEach((input) => input.addEventListener("input", handleSettingsChanged));

  elements.anchorADistance.addEventListener("input", () => {
    state.anchors.a.distance = positiveNumber(elements.anchorADistance.value, state.anchors.a.distance);
    updateCalibrationUi();
    saveSettings();
  });

  elements.anchorBDistance.addEventListener("input", () => {
    state.anchors.b.distance = positiveNumber(elements.anchorBDistance.value, state.anchors.b.distance);
    updateCalibrationUi();
    saveSettings();
  });

  elements.selectAnchorA.addEventListener("click", () => selectAnchor("a"));
  elements.selectAnchorB.addEventListener("click", () => selectAnchor("b"));
  elements.setAnchorCenterBtn.addEventListener("click", () => setAnchorPoint(state.selectedAnchor, 0.5, 0.5));
  elements.clearCalibrationBtn.addEventListener("click", clearCalibration);
  elements.viewport.addEventListener("pointerdown", handleViewportPointer);
  elements.video.addEventListener("loadedmetadata", updateOverlayGeometry);
  window.addEventListener("resize", updateOverlayGeometry);

  const observer = new ResizeObserver(updateOverlayGeometry);
  observer.observe(elements.viewport);
}

function handleSettingsChanged() {
  state.backendCooldownUntil = 0;
  const opacity = Number(elements.heatmapOpacity.value);
  elements.heatmap.style.opacity = String(opacity);
  elements.heatmapOpacityValue.textContent = `${Math.round(opacity * 100)}%`;
  updateOverlayGeometry();
  updateRegionMeta();
  saveSettings();
}

function restoreSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    if (saved.modelMode) elements.modelMode.value = saved.modelMode;
    elements.backendUrl.value = saved.backendUrl || DEFAULT_BACKEND;
    if (saved.targetFps) elements.targetFps.value = saved.targetFps;
    if (saved.longEdge) elements.longEdge.value = saved.longEdge;
    if (saved.heatmapOpacity) elements.heatmapOpacity.value = saved.heatmapOpacity;
    if (saved.alertDistance) elements.alertDistance.value = saved.alertDistance;
    if (saved.regionScale) elements.regionScale.value = saved.regionScale;
    if (typeof saved.soundEnabled === "boolean") elements.soundEnabled.checked = saved.soundEnabled;
    if (saved.anchors?.a) state.anchors.a = { ...state.anchors.a, ...saved.anchors.a, raw: null };
    if (saved.anchors?.b) state.anchors.b = { ...state.anchors.b, ...saved.anchors.b, raw: null };
    elements.anchorADistance.value = state.anchors.a.distance;
    elements.anchorBDistance.value = state.anchors.b.distance;
  } catch {
    elements.backendUrl.value = DEFAULT_BACKEND;
  }
  handleSettingsChanged();
}

function saveSettings() {
  const payload = {
    modelMode: elements.modelMode.value,
    backendUrl: elements.backendUrl.value,
    targetFps: elements.targetFps.value,
    longEdge: elements.longEdge.value,
    heatmapOpacity: elements.heatmapOpacity.value,
    alertDistance: elements.alertDistance.value,
    regionScale: elements.regionScale.value,
    soundEnabled: elements.soundEnabled.checked,
    anchors: {
      a: {
        x: state.anchors.a.x,
        y: state.anchors.a.y,
        distance: state.anchors.a.distance,
        captured: state.anchors.a.captured
      },
      b: {
        x: state.anchors.b.x,
        y: state.anchors.b.y,
        distance: state.anchors.b.distance,
        captured: state.anchors.b.captured
      }
    }
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}

async function startCamera() {
  stopInput();
  warmAudio();
  updateStatus("正在请求摄像头权限");
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: { ideal: "environment" },
        frameRate: { ideal: 30 }
      },
      audio: false
    });
    elements.video.srcObject = state.stream;
    await elements.video.play();
    startProcessingLoop();
    updateStatus("摄像头运行中");
  } catch (error) {
    updateStatus(error instanceof Error ? error.message : "无法启动摄像头", "error");
    stopInput();
  }
}

async function startSyntheticInput() {
  stopInput();
  warmAudio();
  const canvas = document.createElement("canvas");
  canvas.width = 1280;
  canvas.height = 720;
  state.syntheticCanvas = canvas;
  const ctx = canvas.getContext("2d");
  const draw = (time) => {
    drawSyntheticScene(ctx, canvas.width, canvas.height, time * 0.001);
    state.syntheticRaf = requestAnimationFrame(draw);
  };
  draw(performance.now());
  state.stream = canvas.captureStream(30);
  elements.video.srcObject = state.stream;
  await elements.video.play();
  startProcessingLoop();
  updateStatus("合成输入运行中");
}

function stopInput() {
  state.running = false;
  state.processing = false;
  cancelAnimationFrame(state.loopRaf);
  cancelAnimationFrame(state.syntheticRaf);
  state.loopRaf = 0;
  state.syntheticRaf = 0;
  state.syntheticCanvas = null;
  if (state.stream) {
    state.stream.getTracks().forEach((track) => track.stop());
    state.stream = null;
  }
  elements.video.pause();
  elements.video.srcObject = null;
  elements.emptyState.classList.remove("is-hidden");
  elements.backendBadge.textContent = "后端未连接";
  elements.backendBadge.className = "status-badge";
  setWarning(false, null, getSettings());
  updateStatus("相机已停止");
}

function startProcessingLoop() {
  state.running = true;
  state.fps = 0;
  state.lastInferAt = 0;
  state.lastOutputAt = performance.now();
  elements.emptyState.classList.add("is-hidden");
  updateOverlayGeometry();

  const loop = (now) => {
    if (!state.running) return;
    const settings = getSettings();
    const interval = 1000 / (settings.targetFps * 1.2);
    if (!state.processing && now - state.lastInferAt >= interval) {
      state.lastInferAt = now;
      void processFrame(settings);
    }
    state.loopRaf = requestAnimationFrame(loop);
  };
  state.loopRaf = requestAnimationFrame(loop);
}

async function processFrame(settings) {
  if (!hasReadableVideo()) return;
  state.processing = true;
  const startedAt = performance.now();
  try {
    const sourceCanvas = copyVideoToCanvas(elements.video, elements.workCanvas, settings.longEdge);
    let frame;
    let backendState = "live";
    try {
      if (settings.modelMode === "frontend" || performance.now() < state.backendCooldownUntil) {
        frame = estimateFallbackDepth(sourceCanvas, 256, 144);
        backendState = settings.modelMode === "frontend" ? "frontend" : "cooldown";
      } else {
        frame = await requestBackendDepth(sourceCanvas, settings);
      }
    } catch (error) {
      state.backendCooldownUntil = performance.now() + 3500;
      frame = estimateFallbackDepth(sourceCanvas, 256, 144);
      frame.backendError = error instanceof Error ? error.message : "backend unavailable";
      backendState = "fallback";
    }

    frame.inferenceMs = frame.inferenceMs || performance.now() - startedAt;
    state.latestFrame = frame;
    updateAnchorSamples(frame);
    const mapping = createDepthMapping(frame);
    state.latestMapping = mapping;
    drawHeatmap(frame, mapping, settings);
    const analysis = analyzeFrame(frame, mapping, settings);
    updateReadouts(frame, mapping, analysis, backendState);
    setWarning(analysis.regionClosest <= settings.alertDistance, analysis, settings);
    updateCalibrationUi();
  } finally {
    state.processing = false;
  }
}

function hasReadableVideo() {
  return (
    elements.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    elements.video.videoWidth > 0 &&
    elements.video.videoHeight > 0
  );
}

async function requestBackendDepth(canvas, settings) {
  const startedAt = performance.now();
  const blob = await canvasToBlob(canvas);
  const form = new FormData();
  form.append("image", blob, "frame.jpg");
  form.append("engine", settings.modelMode);
  form.append("output_long_edge", String(settings.longEdge));
  form.append("input_size", "280");

  const response = await fetch(settings.backendUrl, {
    method: "POST",
    body: form
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(text || `backend ${response.status}`);
  }

  const payload = await response.json();
  if (!payload.depth || !payload.width || !payload.height) {
    throw new Error("backend returned an invalid depth payload");
  }
  const values = new Float32Array(payload.depth.map(Number));
  const range =
    Number.isFinite(payload.min) && Number.isFinite(payload.max)
      ? { min: Number(payload.min), max: Number(payload.max) }
      : normalizeDepth(values);
  return {
    width: Number(payload.width),
    height: Number(payload.height),
    values,
    min: range.min,
    max: range.max,
    metric: payload.metric === true,
    unit: payload.metric === true ? "m" : "relative",
    source: payload.source || settings.modelMode,
    modelName: payload.model || settings.modelMode,
    inferenceMs: Number(payload.elapsed_ms) || performance.now() - startedAt,
    timestamp: performance.now()
  };
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("无法编码当前帧"));
      },
      "image/jpeg",
      0.82
    );
  });
}

function copyVideoToCanvas(video, canvas, longEdge) {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  const scale = longEdge / Math.max(sourceWidth, sourceHeight);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, width, height);
  return canvas;
}

function estimateFallbackDepth(source, targetWidth = 256, targetHeight = 144) {
  const startedAt = performance.now();
  const canvas = document.createElement("canvas");
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, targetWidth, targetHeight);
  const pixels = ctx.getImageData(0, 0, targetWidth, targetHeight).data;
  const values = new Float32Array(targetWidth * targetHeight);

  for (let y = 0; y < targetHeight; y += 1) {
    for (let x = 0; x < targetWidth; x += 1) {
      const offset = (y * targetWidth + x) * 4;
      const luma = (pixels[offset] * 0.2126 + pixels[offset + 1] * 0.7152 + pixels[offset + 2] * 0.0722) / 255;
      const verticalPrior = 1 - y / Math.max(1, targetHeight - 1);
      const centerPrior = 1 - Math.min(1, Math.hypot(x / targetWidth - 0.5, y / targetHeight - 0.5) * 1.8);
      const edge = localContrast(pixels, targetWidth, targetHeight, x, y);
      values[y * targetWidth + x] = verticalPrior * 0.44 + centerPrior * 0.2 + (1 - luma) * 0.2 + edge * 0.16;
    }
  }

  blur(values, targetWidth, targetHeight);
  const { min, max } = normalizeDepth(values);
  return {
    width: targetWidth,
    height: targetHeight,
    values,
    min,
    max,
    metric: false,
    unit: "relative",
    source: "frontend-preview",
    modelName: "frontend preview",
    inferenceMs: performance.now() - startedAt,
    timestamp: performance.now()
  };
}

function localContrast(data, width, height, x, y) {
  const current = lumaAt(data, width, x, y);
  const right = lumaAt(data, width, Math.min(width - 1, x + 1), y);
  const down = lumaAt(data, width, x, Math.min(height - 1, y + 1));
  return Math.min(1, Math.abs(current - right) + Math.abs(current - down));
}

function lumaAt(data, width, x, y) {
  const offset = (y * width + x) * 4;
  return (data[offset] * 0.2126 + data[offset + 1] * 0.7152 + data[offset + 2] * 0.0722) / 255;
}

function blur(values, width, height) {
  const copy = new Float32Array(values);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      let sum = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        for (let ox = -1; ox <= 1; ox += 1) {
          sum += copy[(y + oy) * width + x + ox];
        }
      }
      values[y * width + x] = sum / 9;
    }
  }
}

function createDepthMapping(frame) {
  const fit = solveCalibrationFit();
  if (fit.ready) {
    return {
      ...fit,
      label: "两点校准",
      rawToMeters: (raw) => clampMeters(fit.slope * raw + fit.intercept)
    };
  }

  if (frame.metric) {
    return {
      ready: false,
      metric: true,
      slope: 1,
      intercept: 0,
      confidence: 0.72,
      label: "模型米制",
      rawToMeters: (raw) => clampMeters(raw)
    };
  }

  const span = Math.max(1e-6, frame.max - frame.min);
  return {
    ready: false,
    metric: false,
    slope: 0,
    intercept: 0,
    confidence: 0.18,
    label: "预览尺度",
    rawToMeters: (raw) => {
      const nearness = (raw - frame.min) / span;
      return clampMeters(PREVIEW_FAR_M - nearness * (PREVIEW_FAR_M - PREVIEW_NEAR_M));
    }
  };
}

function solveCalibrationFit() {
  const a = state.anchors.a;
  const b = state.anchors.b;
  if (!a.captured || !b.captured || !Number.isFinite(a.raw) || !Number.isFinite(b.raw) || Math.abs(a.raw - b.raw) < 1e-6) {
    return { ready: false };
  }

  const slope = (b.distance - a.distance) / (b.raw - a.raw);
  const intercept = a.distance - slope * a.raw;
  const separation = Math.abs(a.raw - b.raw) / Math.max(1e-6, Math.abs(a.raw) + Math.abs(b.raw));
  const confidence = Math.max(0.35, Math.min(0.98, 0.48 + separation * 4));
  return { ready: true, metric: true, slope, intercept, confidence };
}

function updateAnchorSamples(frame) {
  for (const key of ["a", "b"]) {
    const anchor = state.anchors[key];
    if (!anchor.captured) continue;
    anchor.raw = sampleRaw(frame, anchor.x, anchor.y, 0.018);
  }
}

function sampleRaw(frame, normalizedX, normalizedY, radiusRatio = 0.012) {
  if (!frame) return null;
  const centerX = Math.round(clamp01(normalizedX) * (frame.width - 1));
  const centerY = Math.round(clamp01(normalizedY) * (frame.height - 1));
  const radius = Math.max(1, Math.round(Math.min(frame.width, frame.height) * radiusRatio));
  const samples = [];
  for (let y = Math.max(0, centerY - radius); y <= Math.min(frame.height - 1, centerY + radius); y += 1) {
    for (let x = Math.max(0, centerX - radius); x <= Math.min(frame.width - 1, centerX + radius); x += 1) {
      const value = frame.values[y * frame.width + x];
      if (Number.isFinite(value)) samples.push(value);
    }
  }
  if (!samples.length) return null;
  samples.sort((left, right) => left - right);
  return samples[Math.floor(samples.length / 2)];
}

function analyzeFrame(frame, mapping, settings) {
  const centerRaw = sampleRaw(frame, 0.5, 0.5, 0.025);
  const centerMeters = Number.isFinite(centerRaw) ? mapping.rawToMeters(centerRaw) : Number.NaN;
  const regionClosest = sampleRegionClosest(frame, mapping, settings.regionScale);
  return { centerRaw, centerMeters, regionClosest };
}

function sampleRegionClosest(frame, mapping, regionScale) {
  const half = clamp(regionScale, 0.1, 1) / 2;
  const x0 = Math.max(0, Math.floor((0.5 - half) * frame.width));
  const x1 = Math.min(frame.width - 1, Math.ceil((0.5 + half) * frame.width));
  const y0 = Math.max(0, Math.floor((0.5 - half) * frame.height));
  const y1 = Math.min(frame.height - 1, Math.ceil((0.5 + half) * frame.height));
  const step = Math.max(1, Math.floor(Math.min(x1 - x0 + 1, y1 - y0 + 1) / 80));
  const meters = [];

  for (let y = y0; y <= y1; y += step) {
    for (let x = x0; x <= x1; x += step) {
      const raw = frame.values[y * frame.width + x];
      if (Number.isFinite(raw)) meters.push(mapping.rawToMeters(raw));
    }
  }

  if (!meters.length) return Number.NaN;
  meters.sort((left, right) => left - right);
  return meters[Math.floor(meters.length * 0.03)];
}

function drawHeatmap(frame, mapping, settings) {
  const canvas = elements.heatmap;
  canvas.width = frame.width;
  canvas.height = frame.height;
  canvas.style.opacity = String(settings.heatmapOpacity);
  const ctx = canvas.getContext("2d");
  const imageData = ctx.createImageData(frame.width, frame.height);
  const near = 0.2;
  const far = Math.max(settings.alertDistance * 2.5, 6);

  for (let index = 0; index < frame.values.length; index += 1) {
    const meters = mapping.rawToMeters(frame.values[index]);
    const normalized = 1 - clamp01((meters - near) / (far - near));
    const [r, g, b] = heatColor(normalized);
    const offset = index * 4;
    imageData.data[offset] = r;
    imageData.data[offset + 1] = g;
    imageData.data[offset + 2] = b;
    imageData.data[offset + 3] = 255;
  }
  ctx.putImageData(imageData, 0, 0);
}

function heatColor(value) {
  const x = clamp01(value);
  if (x < 0.25) return interpolateColor([24, 70, 164], [42, 220, 255], x / 0.25);
  if (x < 0.5) return interpolateColor([42, 220, 255], [104, 244, 141], (x - 0.25) / 0.25);
  if (x < 0.75) return interpolateColor([104, 244, 141], [255, 209, 102], (x - 0.5) / 0.25);
  return interpolateColor([255, 209, 102], [255, 38, 63], (x - 0.75) / 0.25);
}

function interpolateColor(start, end, amount) {
  return start.map((value, index) => Math.round(value + (end[index] - value) * amount));
}

function updateReadouts(frame, mapping, analysis, backendState) {
  const now = performance.now();
  const interval = Math.max(1, now - state.lastOutputAt);
  state.lastOutputAt = now;
  const instantFps = 1000 / interval;
  state.fps = state.fps === 0 ? instantFps : state.fps * 0.84 + instantFps * 0.16;

  elements.centerDistance.textContent = formatMeters(analysis.centerMeters);
  elements.centerMeta.textContent = mapping.ready ? `校准 raw ${formatRaw(analysis.centerRaw)}` : mapping.label;
  elements.regionDistance.textContent = formatMeters(analysis.regionClosest);
  updateRegionMeta();
  elements.fpsReadout.textContent = state.fps.toFixed(1);
  elements.latencyReadout.textContent = `延迟 ${formatMs(frame.inferenceMs)}`;
  elements.modelReadout.textContent = modelLabel(frame, backendState);
  elements.calibrationReadout.textContent = mapping.ready
    ? `校准置信 ${Math.round(mapping.confidence * 100)}%`
    : mapping.metric
      ? "模型米制"
      : "预览尺度";

  const fallback = frame.source === "frontend-preview" || backendState === "fallback";
  elements.backendBadge.textContent = fallback ? "前端预览" : "后端在线";
  elements.backendBadge.className = fallback ? "status-badge" : "status-badge is-live";
}

function modelLabel(frame, backendState) {
  if (backendState === "fallback") return "Fallback";
  if (frame.modelName?.length > 18) return frame.modelName.replace(/^.*\//, "");
  return frame.modelName || frame.source || "Preview";
}

function updateRegionMeta() {
  const settings = getSettings();
  elements.regionMeta.textContent = `阈值 ${settings.alertDistance.toFixed(2)}m / 区域 ${Math.round(settings.regionScale * 100)}%`;
}

function setWarning(active, analysis, settings) {
  state.lastWarning = active;
  elements.warningBanner.classList.toggle("is-alert", active);
  elements.safeRegion.classList.toggle("is-alert", active);
  elements.backendBadge.classList.toggle("is-alert", active);

  if (active) {
    elements.warningBanner.querySelector("strong").textContent = "距离预警";
    elements.warningBanner.querySelector("span").textContent = `中心区域最近目标 ${formatMeters(analysis.regionClosest)}，低于 ${settings.alertDistance.toFixed(2)}m`;
    maybeBeep();
  } else {
    elements.warningBanner.querySelector("strong").textContent = "距离安全";
    elements.warningBanner.querySelector("span").textContent = `中心区域未检测到 ${settings.alertDistance.toFixed(2)}m 内目标`;
  }
}

function maybeBeep() {
  if (!elements.soundEnabled.checked) return;
  const now = performance.now();
  if (now - state.lastBeepAt < 850) return;
  state.lastBeepAt = now;
  warmAudio();
  if (!state.audioContext) return;
  const ctx = state.audioContext;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.frequency.value = 880;
  oscillator.type = "sine";
  gain.gain.setValueAtTime(0.0001, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.22);
  oscillator.connect(gain);
  gain.connect(ctx.destination);
  oscillator.start();
  oscillator.stop(ctx.currentTime + 0.24);
}

function warmAudio() {
  if (!elements.soundEnabled.checked) return;
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;
  if (!state.audioContext) state.audioContext = new AudioContextClass();
  if (state.audioContext.state === "suspended") void state.audioContext.resume();
}

function handleViewportPointer(event) {
  if (!state.running) return;
  const point = pointerToNormalized(event.clientX, event.clientY);
  if (!point) return;
  setAnchorPoint(state.selectedAnchor, point.x, point.y);
}

function setAnchorPoint(key, x, y) {
  const anchor = state.anchors[key];
  anchor.x = clamp01(x);
  anchor.y = clamp01(y);
  anchor.captured = true;
  if (state.latestFrame) anchor.raw = sampleRaw(state.latestFrame, anchor.x, anchor.y, 0.018);
  updateCalibrationUi();
  saveSettings();
}

function clearCalibration() {
  state.anchors.a.raw = null;
  state.anchors.b.raw = null;
  state.anchors.a.captured = false;
  state.anchors.b.captured = false;
  state.anchors.a.x = 0.42;
  state.anchors.a.y = 0.5;
  state.anchors.b.x = 0.58;
  state.anchors.b.y = 0.5;
  updateCalibrationUi();
  saveSettings();
}

function selectAnchor(key) {
  state.selectedAnchor = key;
  elements.selectAnchorA.classList.toggle("is-active", key === "a");
  elements.selectAnchorB.classList.toggle("is-active", key === "b");
}

function updateCalibrationUi() {
  state.anchors.a.distance = positiveNumber(elements.anchorADistance.value, state.anchors.a.distance);
  state.anchors.b.distance = positiveNumber(elements.anchorBDistance.value, state.anchors.b.distance);
  elements.anchorARaw.textContent = Number.isFinite(state.anchors.a.raw) ? `raw ${formatRaw(state.anchors.a.raw)}` : "未采样";
  elements.anchorBRaw.textContent = Number.isFinite(state.anchors.b.raw) ? `raw ${formatRaw(state.anchors.b.raw)}` : "未采样";
  const fit = solveCalibrationFit();
  elements.fitSummary.classList.toggle("is-ready", fit.ready);
  elements.fitSummary.textContent = fit.ready
    ? `m = ${fit.slope.toFixed(4)} * raw + ${fit.intercept.toFixed(4)}`
    : "等待两个有效采样点";
  renderAnchors();
}

function renderAnchors() {
  elements.anchorLayer.innerHTML = "";
  for (const key of ["a", "b"]) {
    const anchor = state.anchors[key];
    if (!anchor.captured) continue;
    const position = normalizedToViewportPoint(anchor.x, anchor.y);
    const marker = document.createElement("span");
    marker.className = "anchor-dot";
    marker.dataset.anchor = key;
    marker.style.left = `${position.x}px`;
    marker.style.top = `${position.y}px`;
    marker.textContent = key.toUpperCase();
    elements.anchorLayer.appendChild(marker);
  }
}

function updateOverlayGeometry() {
  const mediaBox = getMediaBox();
  const scale = getSettings().regionScale;
  const left = mediaBox.left + mediaBox.width * (1 - scale) * 0.5;
  const top = mediaBox.top + mediaBox.height * (1 - scale) * 0.5;
  elements.safeRegion.style.left = `${left}px`;
  elements.safeRegion.style.top = `${top}px`;
  elements.safeRegion.style.width = `${mediaBox.width * scale}px`;
  elements.safeRegion.style.height = `${mediaBox.height * scale}px`;
  renderAnchors();
}

function pointerToNormalized(clientX, clientY) {
  const rect = elements.viewport.getBoundingClientRect();
  const box = getMediaBox();
  const x = clientX - rect.left - box.left;
  const y = clientY - rect.top - box.top;
  if (x < 0 || y < 0 || x > box.width || y > box.height) return null;
  return { x: x / box.width, y: y / box.height };
}

function normalizedToViewportPoint(x, y) {
  const box = getMediaBox();
  return {
    x: box.left + clamp01(x) * box.width,
    y: box.top + clamp01(y) * box.height
  };
}

function getMediaBox() {
  const rect = elements.viewport.getBoundingClientRect();
  const width = Math.max(1, rect.width);
  const height = Math.max(1, rect.height);
  const sourceAspect =
    elements.video.videoWidth && elements.video.videoHeight ? elements.video.videoWidth / elements.video.videoHeight : 16 / 9;
  const boxAspect = width / height;
  if (boxAspect > sourceAspect) {
    const mediaHeight = height;
    const mediaWidth = mediaHeight * sourceAspect;
    return { left: (width - mediaWidth) / 2, top: 0, width: mediaWidth, height: mediaHeight };
  }
  const mediaWidth = width;
  const mediaHeight = mediaWidth / sourceAspect;
  return { left: 0, top: (height - mediaHeight) / 2, width: mediaWidth, height: mediaHeight };
}

function getSettings() {
  return {
    modelMode: elements.modelMode.value,
    backendUrl: elements.backendUrl.value.trim() || DEFAULT_BACKEND,
    targetFps: clamp(Number(elements.targetFps.value) || 15, 1, 30),
    longEdge: clamp(Number(elements.longEdge.value) || 320, 128, 768),
    heatmapOpacity: clamp(Number(elements.heatmapOpacity.value) || 0.62, 0.15, 0.95),
    alertDistance: clamp(Number(elements.alertDistance.value) || 2, 0.1, 20),
    regionScale: clamp(Number(elements.regionScale.value) || 0.75, 0.1, 1)
  };
}

function updateStatus(text, type = "normal") {
  elements.cameraStatus.textContent = text;
  elements.cameraStatus.style.color = type === "error" ? "var(--red)" : "var(--muted)";
}

function drawSyntheticScene(ctx, width, height, time) {
  if (!ctx) return;
  const horizon = height * 0.44;
  const gradient = ctx.createLinearGradient(0, 0, 0, height);
  gradient.addColorStop(0, "#263437");
  gradient.addColorStop(0.46, "#121919");
  gradient.addColorStop(1, "#080b0b");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#1e2927";
  ctx.beginPath();
  ctx.moveTo(0, horizon);
  ctx.lineTo(width, horizon * 0.9);
  ctx.lineTo(width, height);
  ctx.lineTo(0, height);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "rgba(237,246,241,0.2)";
  ctx.lineWidth = 2;
  for (let index = -8; index <= 8; index += 1) {
    const x = width * 0.5 + index * width * 0.085 + Math.sin(time * 0.8) * 20;
    ctx.beginPath();
    ctx.moveTo(width * 0.5, horizon);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  drawBox(ctx, width * (0.2 + Math.sin(time * 0.45) * 0.05), height * 0.68, width * 0.12, "#70e3ff");
  drawBox(ctx, width * (0.76 + Math.sin(time * 0.35) * 0.04), height * 0.54, width * 0.075, "#92f7a8");
  drawBox(ctx, width * (0.5 + Math.sin(time * 0.9) * 0.09), height * 0.58, width * (0.14 + Math.sin(time * 0.6) * 0.04), "#ff5c6c");
  drawPerson(ctx, width * (0.52 + Math.sin(time * 0.65) * 0.14), height * 0.64, width * 0.065);
}

function drawBox(ctx, x, y, size, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x - size / 2, y - size / 2, size, size);
  ctx.fillStyle = "rgba(0,0,0,0.28)";
  ctx.fillRect(x - size / 2, y - size / 2, size, size * 0.24);
}

function drawPerson(ctx, x, y, size) {
  ctx.fillStyle = "#edf6f1";
  ctx.beginPath();
  ctx.arc(x, y - size * 0.8, size * 0.22, 0, Math.PI * 2);
  ctx.fill();
  ctx.lineWidth = size * 0.15;
  ctx.strokeStyle = "#edf6f1";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y - size * 0.55);
  ctx.lineTo(x, y + size * 0.15);
  ctx.moveTo(x, y - size * 0.22);
  ctx.lineTo(x - size * 0.38, y + size * 0.04);
  ctx.moveTo(x, y - size * 0.22);
  ctx.lineTo(x + size * 0.38, y + size * 0.04);
  ctx.moveTo(x, y + size * 0.15);
  ctx.lineTo(x - size * 0.28, y + size * 0.72);
  ctx.moveTo(x, y + size * 0.15);
  ctx.lineTo(x + size * 0.28, y + size * 0.72);
  ctx.stroke();
}

function normalizeDepth(values) {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (Number.isFinite(value)) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1 };
  return { min, max };
}

function formatMeters(value) {
  if (!Number.isFinite(value)) return "--";
  if (value < 10) return `${value.toFixed(2)} m`;
  return `${value.toFixed(1)} m`;
}

function formatMs(value) {
  if (!Number.isFinite(value)) return "--";
  return `${Math.round(value)}ms`;
}

function formatRaw(value) {
  if (!Number.isFinite(value)) return "--";
  return Math.abs(value) >= 10 ? value.toFixed(2) : value.toFixed(4);
}

function positiveNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function clampMeters(value) {
  return clamp(value, 0.03, 60);
}

function clamp01(value) {
  return clamp(value, 0, 1);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
