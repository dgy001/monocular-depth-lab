import "./styles.css";

const dom = {
  statusDot: document.querySelector("#statusDot"),
  statusText: document.querySelector("#statusText"),
  sourceBadge: document.querySelector("#sourceBadge"),
  modeBadge: document.querySelector("#modeBadge"),
  inputCanvas: document.querySelector("#inputCanvas"),
  depthCanvas: document.querySelector("#depthCanvas"),
  emptyState: document.querySelector("#emptyState"),
  relationText: document.querySelector("#relationText"),
  farMarker: document.querySelector("#farMarker"),
  nearMarker: document.querySelector("#nearMarker"),
  cameraButton: document.querySelector("#cameraButton"),
  fileInput: document.querySelector("#fileInput"),
  loadModelButton: document.querySelector("#loadModelButton"),
  fallbackButton: document.querySelector("#fallbackButton"),
  pauseButton: document.querySelector("#pauseButton"),
  snapshotButton: document.querySelector("#snapshotButton"),
  modelSelect: document.querySelector("#modelSelect"),
  backendSelect: document.querySelector("#backendSelect"),
  dtypeSelect: document.querySelector("#dtypeSelect"),
  resolutionSelect: document.querySelector("#resolutionSelect"),
  targetFpsSelect: document.querySelector("#targetFpsSelect"),
  colorMapSelect: document.querySelector("#colorMapSelect"),
  smoothingRange: document.querySelector("#smoothingRange"),
  smoothingValue: document.querySelector("#smoothingValue"),
  edgeToggle: document.querySelector("#edgeToggle"),
  invertToggle: document.querySelector("#invertToggle"),
  fpsMetric: document.querySelector("#fpsMetric"),
  latencyMetric: document.querySelector("#latencyMetric"),
  frameMetric: document.querySelector("#frameMetric"),
  runtimeMetric: document.querySelector("#runtimeMetric"),
  sourceVideo: document.querySelector("#sourceVideo"),
};

const inputCtx = dom.inputCanvas.getContext("2d", { willReadFrequently: true });
const depthCtx = dom.depthCanvas.getContext("2d", { willReadFrequently: true });
const workCanvas = document.createElement("canvas");
const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });

const state = {
  sourceElement: null,
  sourceKind: "none",
  sourceUrl: null,
  stream: null,
  running: false,
  paused: false,
  processing: false,
  estimator: null,
  activeModel: null,
  activeDevice: null,
  activeDtype: "auto",
  runtimeMode: "idle",
  lastProcessStartedAt: 0,
  lastOutputAt: 0,
  latencyMs: 0,
  outputFps: 0,
  previousDepth: null,
  previousShape: null,
  frameSerial: 0,
  modelLoadToken: 0,
  lastError: "",
};

const colorStops = {
  magma: [
    [0, 0x12, 0x12, 0x44],
    [0.25, 0x50, 0x17, 0x5f],
    [0.5, 0xb5, 0x36, 0x6b],
    [0.75, 0xef, 0x7d, 0x57],
    [1, 0xf6, 0xe3, 0x8b],
  ],
  turbo: [
    [0, 0x30, 0x1b, 0x6d],
    [0.2, 0x26, 0x7e, 0xb9],
    [0.4, 0x1f, 0xb4, 0x75],
    [0.62, 0xe5, 0xdc, 0x4a],
    [0.82, 0xee, 0x73, 0x35],
    [1, 0x9b, 0x1c, 0x30],
  ],
  mono: [
    [0, 0x12, 0x14, 0x14],
    [1, 0xf4, 0xf0, 0xe4],
  ],
};

function setStatus(text, tone = "idle") {
  dom.statusText.textContent = text;
  dom.statusDot.className = `status-dot status-dot--${tone}`;
}

function setModeBadge(text, tone = "warn") {
  dom.modeBadge.textContent = text;
  dom.modeBadge.className = tone === "live" ? "badge" : "badge badge--warn";
}

function setRuntimeMode(mode, detail = "") {
  state.runtimeMode = mode;
  const suffix = detail ? ` · ${detail}` : "";
  if (mode === "ml") {
    setModeBadge(`Depth Anything V2${suffix}`, "live");
    dom.runtimeMetric.textContent = `模型${suffix}`;
    return;
  }
  if (mode === "fallback") {
    setModeBadge(`启发式代理${suffix}`, "warn");
    dom.runtimeMetric.textContent = "降级代理";
    return;
  }
  setModeBadge("启发式待命", "warn");
  dom.runtimeMetric.textContent = "待命";
}

function getSelectedBackendOrder() {
  const selected = dom.backendSelect.value;
  if (selected !== "auto") return [selected];
  return navigator.gpu ? ["webgpu", "wasm"] : ["wasm"];
}

function getSourceSize() {
  const el = state.sourceElement;
  if (!el) return null;
  if (el instanceof HTMLVideoElement) {
    const width = el.videoWidth || 0;
    const height = el.videoHeight || 0;
    return width && height ? { width, height } : null;
  }
  if (el instanceof HTMLImageElement) {
    return { width: el.naturalWidth, height: el.naturalHeight };
  }
  return null;
}

function syncCanvasesToSource() {
  const size = getSourceSize();
  if (!size) return null;

  const maxDisplayWidth = 960;
  const displayWidth = Math.min(maxDisplayWidth, size.width);
  const displayHeight = Math.max(1, Math.round((displayWidth / size.width) * size.height));

  if (dom.inputCanvas.width !== displayWidth || dom.inputCanvas.height !== displayHeight) {
    dom.inputCanvas.width = displayWidth;
    dom.inputCanvas.height = displayHeight;
    dom.depthCanvas.width = displayWidth;
    dom.depthCanvas.height = displayHeight;
    state.previousDepth = null;
    state.previousShape = null;
  }

  const longEdge = Number(dom.resolutionSelect.value);
  const scale = longEdge / Math.max(size.width, size.height);
  const workWidth = Math.max(64, Math.round(size.width * scale));
  const workHeight = Math.max(64, Math.round(size.height * scale));

  if (workCanvas.width !== workWidth || workCanvas.height !== workHeight) {
    workCanvas.width = workWidth;
    workCanvas.height = workHeight;
    state.previousDepth = null;
    state.previousShape = null;
  }

  return size;
}

function drawSourceFrame() {
  const size = syncCanvasesToSource();
  if (!size || !state.sourceElement) return false;

  inputCtx.drawImage(state.sourceElement, 0, 0, dom.inputCanvas.width, dom.inputCanvas.height);
  workCtx.drawImage(state.sourceElement, 0, 0, workCanvas.width, workCanvas.height);
  dom.emptyState.hidden = true;
  dom.frameMetric.textContent = `${size.width}x${size.height}`;
  return true;
}

function animationLoop(now) {
  if (state.running && !state.paused) {
    const hasFrame = drawSourceFrame();
    const targetInterval = 1000 / Number(dom.targetFpsSelect.value);
    const shouldProcess =
      hasFrame &&
      !state.processing &&
      now - state.lastProcessStartedAt >= targetInterval &&
      sourceHasCurrentFrame();

    if (shouldProcess) {
      processFrame();
    }
  }

  requestAnimationFrame(animationLoop);
}

function sourceHasCurrentFrame() {
  const el = state.sourceElement;
  if (!el) return false;
  if (el instanceof HTMLImageElement) return el.complete && el.naturalWidth > 0;
  return el.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !el.ended;
}

async function processFrame() {
  state.processing = true;
  state.lastProcessStartedAt = performance.now();

  try {
    const result =
      state.estimator && state.runtimeMode === "ml"
        ? await estimateWithModel(workCanvas)
        : estimateWithFallback(workCanvas);
    const smoothed = smoothDepth(result.depth, result.width, result.height);
    renderDepth(smoothed, result.width, result.height);
    updateRelationship(smoothed);
    updateMetrics(performance.now() - state.lastProcessStartedAt);
  } catch (error) {
    console.error(error);
    state.lastError = error instanceof Error ? error.message : String(error);
    state.estimator = null;
    setRuntimeMode("fallback", "模型异常");
    setStatus("模型推理失败，已切换降级模式", "warn");
  } finally {
    state.processing = false;
  }
}

async function estimateWithModel(canvas) {
  const blob = await canvasToBlob(canvas);
  const url = URL.createObjectURL(blob);
  try {
    const output = await state.estimator(url);
    const depthImage = output?.depth ?? output;
    return extractDepthPlane(depthImage);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Cannot encode frame for model input."));
      },
      "image/jpeg",
      0.82,
    );
  });
}

function extractDepthPlane(depthImage) {
  if (!depthImage) {
    throw new Error("Depth model returned an empty result.");
  }

  if (depthImage.data && depthImage.width && depthImage.height) {
    const width = depthImage.width;
    const height = depthImage.height;
    const data = depthImage.data;
    const channels = inferChannels(data.length, width, height);
    const depth = new Float32Array(width * height);

    for (let i = 0; i < depth.length; i += 1) {
      depth[i] = channels === 1 ? data[i] : data[i * channels];
    }

    return normalizeDepth(depth, width, height);
  }

  if (depthImage instanceof HTMLCanvasElement || depthImage instanceof ImageBitmap) {
    const width = depthImage.width;
    const height = depthImage.height;
    const scratch = document.createElement("canvas");
    scratch.width = width;
    scratch.height = height;
    const scratchCtx = scratch.getContext("2d", { willReadFrequently: true });
    scratchCtx.drawImage(depthImage, 0, 0);
    const pixels = scratchCtx.getImageData(0, 0, width, height).data;
    const depth = new Float32Array(width * height);
    for (let i = 0; i < depth.length; i += 1) depth[i] = pixels[i * 4];
    return normalizeDepth(depth, width, height);
  }

  throw new Error("Unsupported depth output format from model.");
}

function inferChannels(length, width, height) {
  const pixels = width * height;
  if (length === pixels) return 1;
  if (length === pixels * 3) return 3;
  if (length === pixels * 4) return 4;
  return Math.max(1, Math.round(length / pixels));
}

function normalizeDepth(values, width, height) {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i += 1) {
    const value = values[i];
    if (Number.isFinite(value)) {
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
  }

  const span = Math.max(1e-6, max - min);
  const normalized = new Float32Array(values.length);
  const invert = dom.invertToggle.checked;
  for (let i = 0; i < values.length; i += 1) {
    const scaled = (values[i] - min) / span;
    normalized[i] = invert ? 1 - scaled : scaled;
  }

  return { depth: normalized, width, height };
}

function estimateWithFallback(canvas) {
  const width = canvas.width;
  const height = canvas.height;
  const pixels = workCtx.getImageData(0, 0, width, height).data;
  const luma = new Float32Array(width * height);
  const saliency = new Float32Array(width * height);
  const depth = new Float32Array(width * height);
  const cx = width * 0.5;
  const cy = height * 0.52;
  const maxRadius = Math.hypot(cx, cy);

  for (let i = 0, p = 0; i < pixels.length; i += 4, p += 1) {
    const r = pixels[i] / 255;
    const g = pixels[i + 1] / 255;
    const b = pixels[i + 2] / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    luma[p] = 0.299 * r + 0.587 * g + 0.114 * b;
    saliency[p] = max === 0 ? 0 : (max - min) / max;
  }

  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const gx =
        -luma[i - width - 1] -
        2 * luma[i - 1] -
        luma[i + width - 1] +
        luma[i - width + 1] +
        2 * luma[i + 1] +
        luma[i + width + 1];
      const gy =
        -luma[i - width - 1] -
        2 * luma[i - width] -
        luma[i - width + 1] +
        luma[i + width - 1] +
        2 * luma[i + width] +
        luma[i + width + 1];
      const edge = Math.min(1, Math.hypot(gx, gy) * 1.4);
      const bottomPrior = y / Math.max(1, height - 1);
      const centerPrior = 1 - Math.min(1, Math.hypot(x - cx, y - cy) / maxRadius);
      depth[i] =
        0.42 * bottomPrior +
        0.25 * centerPrior +
        0.18 * saliency[i] +
        0.1 * edge +
        0.05 * (1 - Math.abs(luma[i] - 0.52));
    }
  }

  blurDepth(depth, width, height);
  return normalizeDepth(depth, width, height);
}

function blurDepth(depth, width, height) {
  const copy = new Float32Array(depth);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      depth[i] =
        (copy[i] * 4 +
          copy[i - 1] +
          copy[i + 1] +
          copy[i - width] +
          copy[i + width] +
          copy[i - width - 1] +
          copy[i - width + 1] +
          copy[i + width - 1] +
          copy[i + width + 1]) /
        12;
    }
  }
}

function smoothDepth(depthResult, width, height) {
  const { depth } = depthResult;
  const smoothing = Number(dom.smoothingRange.value);
  const sameShape =
    state.previousDepth &&
    state.previousShape?.width === width &&
    state.previousShape?.height === height &&
    state.previousDepth.length === depth.length;

  if (!sameShape || smoothing <= 0) {
    state.previousDepth = new Float32Array(depth);
    state.previousShape = { width, height };
    return { depth, width, height };
  }

  const output = new Float32Array(depth.length);
  const keep = smoothing;
  const add = 1 - keep;
  for (let i = 0; i < depth.length; i += 1) {
    output[i] = state.previousDepth[i] * keep + depth[i] * add;
  }

  state.previousDepth = output;
  state.previousShape = { width, height };
  return { depth: output, width, height };
}

function renderDepth(depthResult, width, height) {
  const { depth } = depthResult;
  const image = depthCtx.createImageData(width, height);
  const rgba = image.data;
  const edges = dom.edgeToggle.checked ? computeEdges(depth, width, height) : null;

  for (let i = 0; i < depth.length; i += 1) {
    const [r, g, b] = sampleColor(depth[i], dom.colorMapSelect.value);
    const edge = edges ? edges[i] : 0;
    const shade = edge > 0.18 ? 1 - Math.min(0.62, edge * 0.72) : 1;
    rgba[i * 4] = Math.round(r * shade);
    rgba[i * 4 + 1] = Math.round(g * shade);
    rgba[i * 4 + 2] = Math.round(b * shade);
    rgba[i * 4 + 3] = 255;
  }

  const scratch = document.createElement("canvas");
  scratch.width = width;
  scratch.height = height;
  scratch.getContext("2d").putImageData(image, 0, 0);

  depthCtx.clearRect(0, 0, dom.depthCanvas.width, dom.depthCanvas.height);
  depthCtx.imageSmoothingEnabled = true;
  depthCtx.drawImage(scratch, 0, 0, dom.depthCanvas.width, dom.depthCanvas.height);
}

function computeEdges(depth, width, height) {
  const edges = new Float32Array(depth.length);
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const i = y * width + x;
      const gx =
        -depth[i - width - 1] -
        2 * depth[i - 1] -
        depth[i + width - 1] +
        depth[i - width + 1] +
        2 * depth[i + 1] +
        depth[i + width + 1];
      const gy =
        -depth[i - width - 1] -
        2 * depth[i - width] -
        depth[i - width + 1] +
        depth[i + width - 1] +
        2 * depth[i + width] +
        depth[i + width + 1];
      edges[i] = Math.min(1, Math.hypot(gx, gy));
    }
  }
  return edges;
}

function sampleColor(value, mapName) {
  const stops = colorStops[mapName] ?? colorStops.magma;
  const v = Math.max(0, Math.min(1, value));
  for (let i = 1; i < stops.length; i += 1) {
    const prev = stops[i - 1];
    const next = stops[i];
    if (v <= next[0]) {
      const local = (v - prev[0]) / Math.max(1e-6, next[0] - prev[0]);
      return [
        lerp(prev[1], next[1], local),
        lerp(prev[2], next[2], local),
        lerp(prev[3], next[3], local),
      ];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3]];
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function updateRelationship(depthResult) {
  const { depth, width, height } = depthResult;
  const sorted = Array.from(depth).sort((a, b) => a - b);
  const far = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  const near = sorted[Math.floor(sorted.length * 0.9)] ?? 1;
  const centerMean = meanRegion(depth, width, height, 0.36, 0.36, 0.28, 0.28);
  const outerMean = meanOuter(depth, width, height);
  const delta = centerMean - outerMean;
  const relation =
    Math.abs(delta) < 0.06
      ? "画面中心与边缘的相对深度接近。"
      : delta > 0
        ? "画面中心区域相对更近，边缘区域相对更远。"
        : "画面中心区域相对更远，边缘或下方区域相对更近。";
  const modeNote =
    state.runtimeMode === "ml"
      ? "当前使用 Depth Anything V2 输出的相对深度强度。"
      : "当前是降级代理，仅用于保持实时演示，不等同真实深度模型。";

  dom.relationText.textContent = `${relation} 暖色或亮色表示同帧内相对更近，冷色或暗色表示相对更远。${modeNote} 不输出米制距离。`;
  dom.farMarker.style.left = `${Math.round(far * 100)}%`;
  dom.nearMarker.style.left = `${Math.round(near * 100)}%`;
}

function meanRegion(depth, width, height, x0, y0, w, h) {
  const startX = Math.floor(width * x0);
  const startY = Math.floor(height * y0);
  const endX = Math.min(width, Math.ceil(width * (x0 + w)));
  const endY = Math.min(height, Math.ceil(height * (y0 + h)));
  let total = 0;
  let count = 0;
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      total += depth[y * width + x];
      count += 1;
    }
  }
  return count ? total / count : 0;
}

function meanOuter(depth, width, height) {
  let total = 0;
  let count = 0;
  const marginX = width * 0.18;
  const marginY = height * 0.18;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const outer = x < marginX || x > width - marginX || y < marginY || y > height - marginY;
      if (outer) {
        total += depth[y * width + x];
        count += 1;
      }
    }
  }
  return count ? total / count : 0;
}

function updateMetrics(latency) {
  state.frameSerial += 1;
  state.latencyMs = state.latencyMs ? state.latencyMs * 0.72 + latency * 0.28 : latency;
  const now = performance.now();
  if (state.lastOutputAt) {
    const instantaneousFps = 1000 / Math.max(1, now - state.lastOutputAt);
    state.outputFps = state.outputFps
      ? state.outputFps * 0.75 + instantaneousFps * 0.25
      : instantaneousFps;
  }
  state.lastOutputAt = now;

  dom.fpsMetric.textContent = state.outputFps.toFixed(1);
  dom.latencyMetric.textContent = `${Math.round(state.latencyMs)} ms`;
}

async function startCamera() {
  stopCurrentStream();
  setStatus("请求摄像头权限", "warn");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        facingMode: { ideal: "environment" },
      },
      audio: false,
    });

    state.stream = stream;
    dom.sourceVideo.srcObject = stream;
    dom.sourceVideo.loop = false;
    dom.sourceVideo.muted = true;
    await dom.sourceVideo.play();
    state.sourceElement = dom.sourceVideo;
    state.sourceKind = "camera";
    state.running = true;
    state.paused = false;
    dom.pauseButton.textContent = "暂停处理";
    dom.sourceBadge.textContent = "摄像头";
    setStatus("摄像头实时输入", "live");
    if (!state.estimator) setRuntimeMode("fallback");
  } catch (error) {
    console.error(error);
    setStatus("摄像头不可用，可上传视频", "error");
  }
}

async function loadFile(file) {
  if (!file) return;
  stopCurrentStream();
  if (state.sourceUrl) URL.revokeObjectURL(state.sourceUrl);
  state.sourceUrl = URL.createObjectURL(file);

  if (file.type.startsWith("image/")) {
    const image = new Image();
    image.src = state.sourceUrl;
    await image.decode();
    state.sourceElement = image;
    state.sourceKind = "image";
    state.running = true;
    state.paused = false;
    dom.sourceBadge.textContent = "上传图片";
    setStatus("图片帧输入", "live");
  } else {
    dom.sourceVideo.srcObject = null;
    dom.sourceVideo.src = state.sourceUrl;
    dom.sourceVideo.loop = true;
    dom.sourceVideo.muted = true;
    await dom.sourceVideo.play();
    state.sourceElement = dom.sourceVideo;
    state.sourceKind = "video";
    state.running = true;
    state.paused = false;
    dom.sourceBadge.textContent = "上传视频";
    setStatus("视频逐帧输入", "live");
  }

  dom.pauseButton.textContent = "暂停处理";
  if (!state.estimator) setRuntimeMode("fallback");
}

function stopCurrentStream() {
  if (state.stream) {
    for (const track of state.stream.getTracks()) track.stop();
    state.stream = null;
  }
}

async function loadDepthModel() {
  const token = state.modelLoadToken + 1;
  state.modelLoadToken = token;
  state.estimator = null;
  state.previousDepth = null;
  state.previousShape = null;
  dom.loadModelButton.disabled = true;
  setStatus("加载 Transformers.js", "warn");
  setModeBadge("模型加载中", "warn");

  try {
    const { env, pipeline } = await import("@huggingface/transformers");
    env.allowRemoteModels = true;
    env.allowLocalModels = false;
    env.useBrowserCache = true;

    const model = dom.modelSelect.value;
    const dtype = dom.dtypeSelect.value;
    const errors = [];

    for (const device of getSelectedBackendOrder()) {
      try {
        setStatus(`下载或初始化模型 · ${device}`, "warn");
        const options = {
          device,
          progress_callback: (progress) => {
            if (token !== state.modelLoadToken) return;
            const file = progress.file ? shortFileName(progress.file) : progress.status ?? "loading";
            const percent = Number.isFinite(progress.progress)
              ? ` ${Math.round(progress.progress)}%`
              : "";
            setStatus(`${file}${percent}`, "warn");
          },
        };
        if (dtype !== "auto") options.dtype = dtype;

        const estimator = await pipeline("depth-estimation", model, options);
        if (token !== state.modelLoadToken) return;
        state.estimator = estimator;
        state.activeModel = model;
        state.activeDevice = device;
        state.activeDtype = dtype;
        setRuntimeMode("ml", device);
        setStatus("深度模型已就绪", "live");
        return;
      } catch (error) {
        console.error(error);
        errors.push(`${device}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    throw new Error(errors.join(" | "));
  } catch (error) {
    state.estimator = null;
    state.lastError = error instanceof Error ? error.message : String(error);
    setRuntimeMode("fallback", "模型不可用");
    setStatus("模型加载失败，使用降级模式", "warn");
  } finally {
    dom.loadModelButton.disabled = false;
  }
}

function shortFileName(file) {
  const clean = String(file).split("?")[0];
  const parts = clean.split("/");
  return parts[parts.length - 1] || clean;
}

function useFallback() {
  state.modelLoadToken += 1;
  state.estimator = null;
  state.activeModel = null;
  state.activeDevice = null;
  state.previousDepth = null;
  state.previousShape = null;
  setRuntimeMode("fallback", "手动");
  setStatus(state.running ? "使用降级模式实时处理" : "降级模式待命", state.running ? "warn" : "idle");
}

function togglePause() {
  if (!state.running) return;
  state.paused = !state.paused;
  dom.pauseButton.textContent = state.paused ? "继续处理" : "暂停处理";
  setStatus(state.paused ? "处理已暂停" : "实时处理恢复", state.paused ? "warn" : "live");
  if (state.sourceElement instanceof HTMLVideoElement) {
    if (state.paused) state.sourceElement.pause();
    else state.sourceElement.play();
  }
}

function saveDepthSnapshot() {
  const link = document.createElement("a");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  link.download = `relative-depth-${stamp}.png`;
  link.href = dom.depthCanvas.toDataURL("image/png");
  link.click();
}

function resetModelWhenConfigChanges() {
  if (!state.estimator) return;
  state.estimator = null;
  state.activeModel = null;
  state.activeDevice = null;
  setRuntimeMode("fallback", "配置已变更");
  setStatus("模型配置已变更，请重新加载", "warn");
}

dom.cameraButton.addEventListener("click", startCamera);
dom.fileInput.addEventListener("change", (event) => loadFile(event.target.files?.[0]));
dom.loadModelButton.addEventListener("click", loadDepthModel);
dom.fallbackButton.addEventListener("click", useFallback);
dom.pauseButton.addEventListener("click", togglePause);
dom.snapshotButton.addEventListener("click", saveDepthSnapshot);
dom.modelSelect.addEventListener("change", resetModelWhenConfigChanges);
dom.backendSelect.addEventListener("change", resetModelWhenConfigChanges);
dom.dtypeSelect.addEventListener("change", resetModelWhenConfigChanges);
dom.resolutionSelect.addEventListener("change", () => {
  state.previousDepth = null;
  state.previousShape = null;
});
dom.smoothingRange.addEventListener("input", () => {
  dom.smoothingValue.textContent = Number(dom.smoothingRange.value).toFixed(2);
});
dom.invertToggle.addEventListener("change", () => {
  state.previousDepth = null;
  state.previousShape = null;
});

setRuntimeMode("idle");
setStatus(navigator.mediaDevices?.getUserMedia ? "等待输入源" : "当前浏览器不支持摄像头 API", "idle");
requestAnimationFrame(animationLoop);
