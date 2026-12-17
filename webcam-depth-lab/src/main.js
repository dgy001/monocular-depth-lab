import { RawImage, env, pipeline } from '@xenova/transformers';
import './styles.css';

env.allowLocalModels = false;
env.useBrowserCache = true;

const MODEL_ID = 'Xenova/depth-anything-small-hf';
const DEFAULT_CAPTURE_WIDTH = 256;

const app = document.querySelector('#app');

app.innerHTML = `
  <main class="shell">
    <section class="stage" aria-label="摄像头测距工作区">
      <div class="viewport">
        <video id="video" autoplay playsinline muted></video>
        <canvas id="depthCanvas"></canvas>
        <canvas id="captureCanvas" class="hidden"></canvas>
        <div id="cameraStatus" class="camera-status">未打开摄像头</div>
        <div class="reticle" aria-hidden="true">
          <span></span>
          <i></i>
        </div>
        <div class="readout">
          <div>
            <p>中心估算距离</p>
            <strong id="distance">--</strong>
          </div>
          <div class="state-stack">
            <span id="quality">等待校准</span>
            <small id="rate">0 fps</small>
          </div>
        </div>
      </div>
    </section>

    <aside class="panel">
      <header>
        <h1>Webcam Depth Lab</h1>
        <p>电脑摄像头或手机摄像头的单目深度实验台</p>
      </header>

      <section class="control-group">
        <label for="cameraSelect">摄像头</label>
        <div class="row">
          <select id="cameraSelect"></select>
          <button id="refreshButton" type="button" title="刷新摄像头">↻</button>
        </div>
        <button id="cameraButton" type="button">打开摄像头</button>
      </section>

      <section class="control-group">
        <label>深度模型</label>
        <button id="modelButton" type="button">加载模型</button>
        <div class="status" id="modelStatus">未加载</div>
      </section>

      <section class="control-group">
        <label>两点校准</label>
        <div class="calibration-grid">
          <span>近点</span>
          <input id="nearDistance" type="number" min="0.1" step="0.05" value="0.60" />
          <span class="unit">m</span>
          <button id="sampleNearButton" type="button">采样</button>
          <strong id="nearSample">--</strong>
        </div>
        <div class="calibration-grid">
          <span>远点</span>
          <input id="farDistance" type="number" min="0.1" step="0.05" value="1.60" />
          <span class="unit">m</span>
          <button id="sampleFarButton" type="button">采样</button>
          <strong id="farSample">--</strong>
        </div>
        <p class="hint">把同一个中心准星分别对准两个已知距离。两点距离差越大，拟合越不离谱。</p>
      </section>

      <section class="control-group action-grid">
        <button id="singleReadButton" type="button" disabled>单次读数</button>
        <button id="measureButton" type="button" disabled>开始实时跟随</button>
        <button id="overlayButton" type="button">隐藏深度图</button>
      </section>

      <section class="control-group">
        <label>读数方式</label>
        <div class="tuning-row">
          <span>显示</span>
          <select id="readingMode">
            <option value="instant" selected>即时读数</option>
            <option value="smooth">平滑防抖</option>
          </select>
        </div>
        <div class="tuning-row">
          <span>推理尺寸</span>
          <select id="qualitySelect">
            <option value="256" selected>快速 256px</option>
            <option value="320">均衡 320px</option>
            <option value="480">精细 480px</option>
          </select>
        </div>
        <div class="tuning-row">
          <span>平滑速度</span>
          <input id="responseSlider" type="range" min="0.25" max="0.95" step="0.05" value="0.65" />
          <strong id="responseValue">65%</strong>
        </div>
        <p class="hint">即时读数会直接显示当前帧结果；平滑防抖才会慢慢跟随。</p>
      </section>

      <section class="metrics">
        <div>
          <span>原始深度</span>
          <strong id="rawDepth">--</strong>
        </div>
        <div>
          <span>拟合模型</span>
          <strong id="scale">--</strong>
        </div>
        <div>
          <span>稳定度</span>
          <strong id="stability">--</strong>
        </div>
        <div>
          <span>推理耗时</span>
          <strong id="latency">--</strong>
        </div>
      </section>

      <section class="device-card">
        <h2>浏览器可读取信息</h2>
        <dl id="deviceInfo">
          <div><dt>权限</dt><dd>未授权</dd></div>
          <div><dt>内参</dt><dd>浏览器不提供 fx/fy/cx/cy</dd></div>
        </dl>
      </section>

      <section class="notes">
        <h2>测试建议</h2>
        <p>Mac 可以直接用内置摄像头；iPhone 可以先通过连续互通相机作为 Mac 摄像头出现。纯浏览器版不会自动拿到真实相机内参，公制距离只能靠现场校准，超出校准区间会明显变差。</p>
      </section>
    </aside>
  </main>
`;

const elements = {
  video: document.querySelector('#video'),
  depthCanvas: document.querySelector('#depthCanvas'),
  captureCanvas: document.querySelector('#captureCanvas'),
  cameraStatus: document.querySelector('#cameraStatus'),
  cameraSelect: document.querySelector('#cameraSelect'),
  refreshButton: document.querySelector('#refreshButton'),
  cameraButton: document.querySelector('#cameraButton'),
  modelButton: document.querySelector('#modelButton'),
  modelStatus: document.querySelector('#modelStatus'),
  nearDistance: document.querySelector('#nearDistance'),
  farDistance: document.querySelector('#farDistance'),
  sampleNearButton: document.querySelector('#sampleNearButton'),
  sampleFarButton: document.querySelector('#sampleFarButton'),
  nearSample: document.querySelector('#nearSample'),
  farSample: document.querySelector('#farSample'),
  singleReadButton: document.querySelector('#singleReadButton'),
  measureButton: document.querySelector('#measureButton'),
  overlayButton: document.querySelector('#overlayButton'),
  readingMode: document.querySelector('#readingMode'),
  qualitySelect: document.querySelector('#qualitySelect'),
  responseSlider: document.querySelector('#responseSlider'),
  responseValue: document.querySelector('#responseValue'),
  distance: document.querySelector('#distance'),
  quality: document.querySelector('#quality'),
  rate: document.querySelector('#rate'),
  rawDepth: document.querySelector('#rawDepth'),
  scale: document.querySelector('#scale'),
  stability: document.querySelector('#stability'),
  latency: document.querySelector('#latency'),
  deviceInfo: document.querySelector('#deviceInfo'),
};

const state = {
  stream: null,
  estimator: null,
  measuring: false,
  overlayVisible: true,
  calibrationSamples: { near: null, far: null },
  calibrationModel: null,
  lastRawDepth: null,
  smoothedDistance: null,
  recentDistances: [],
  tickTimes: [],
  busy: false,
  settings: {
    captureWidth: DEFAULT_CAPTURE_WIDTH,
    readingMode: 'instant',
    smoothingAlpha: 0.65,
  },
};

elements.refreshButton.addEventListener('click', refreshDevices);
elements.cameraButton.addEventListener('click', openSelectedCamera);
elements.modelButton.addEventListener('click', loadModel);
elements.sampleNearButton.addEventListener('click', () => sampleCalibrationPoint('near'));
elements.sampleFarButton.addEventListener('click', () => sampleCalibrationPoint('far'));
elements.singleReadButton.addEventListener('click', readOnce);
elements.measureButton.addEventListener('click', toggleMeasuring);
elements.overlayButton.addEventListener('click', toggleOverlay);
elements.readingMode.addEventListener('change', updatePerformanceSettings);
elements.qualitySelect.addEventListener('change', updatePerformanceSettings);
elements.responseSlider.addEventListener('input', updatePerformanceSettings);

refreshDevices();
updatePerformanceSettings();

async function refreshDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) {
    setModelStatus('当前浏览器不支持摄像头枚举');
    return;
  }

  const devices = await navigator.mediaDevices.enumerateDevices();
  const cameras = devices.filter((device) => device.kind === 'videoinput');
  elements.cameraSelect.innerHTML = '';

  cameras.forEach((camera, index) => {
    const option = document.createElement('option');
    option.value = camera.deviceId;
    option.textContent = camera.label || `摄像头 ${index + 1}`;
    elements.cameraSelect.append(option);
  });

  if (cameras.length === 0) {
    const option = document.createElement('option');
    option.textContent = '未发现摄像头';
    elements.cameraSelect.append(option);
  }
}

async function openSelectedCamera() {
  stopStream();

  const deviceId = elements.cameraSelect.value;
  const constraints = {
    audio: false,
    video: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    },
  };

  try {
    state.stream = await navigator.mediaDevices.getUserMedia(constraints);
    elements.video.srcObject = state.stream;
    setCameraStatus('等待摄像头画面');
    await elements.video.play();
    elements.video.addEventListener('loadeddata', () => setCameraStatus('摄像头已打开'), { once: true });
    await refreshDevices();
    syncCanvasSizes();
    updateDeviceInfo();
    elements.cameraButton.textContent = '重新打开摄像头';
    updateMeasureButton();
    window.setTimeout(checkVideoBrightness, 700);
  } catch (error) {
    elements.quality.textContent = '摄像头不可用';
    setCameraStatus('摄像头不可用');
    setModelStatus(error.message);
  }
}

async function loadModel() {
  if (state.estimator) return;
  elements.modelButton.disabled = true;
  setModelStatus('下载并初始化模型...');

  try {
    state.estimator = await pipeline('depth-estimation', MODEL_ID);
    setModelStatus(`已加载 ${MODEL_ID}`);
    updateMeasureButton();
  } catch (error) {
    elements.modelButton.disabled = false;
    setModelStatus(`模型加载失败: ${error.message}`);
  }
}

async function sampleCalibrationPoint(kind) {
  if (state.busy) {
    elements.quality.textContent = '推理中，稍后再采样';
    return;
  }
  if (!state.stream || !elements.video.videoWidth) {
    elements.quality.textContent = '先打开摄像头';
    return;
  }
  if (!state.estimator) {
    elements.quality.textContent = '先加载模型';
    return;
  }

  const input = kind === 'near' ? elements.nearDistance : elements.farDistance;
  const sampleLabel = kind === 'near' ? elements.nearSample : elements.farSample;
  const knownDistance = Number(input.value);
  if (!Number.isFinite(knownDistance) || knownDistance <= 0) {
    elements.quality.textContent = '校准距离无效';
    return;
  }

  state.busy = true;
  sampleLabel.textContent = '采样中';
  try {
    const result = await inferCurrentFrame();
    if (!result?.raw) {
      elements.quality.textContent = '没有可用深度';
      sampleLabel.textContent = '--';
      return;
    }
    state.lastRawDepth = result.raw;
    state.calibrationSamples[kind] = { distance: knownDistance, raw: result.raw };
    elements.rawDepth.textContent = result.raw.toFixed(4);
    sampleLabel.textContent = result.raw.toFixed(4);
    fitCalibration();
  } catch (error) {
    elements.quality.textContent = '采样失败';
    setModelStatus(error.message);
    sampleLabel.textContent = '--';
  } finally {
    state.busy = false;
  }
}

function toggleMeasuring() {
  state.measuring = !state.measuring;
  elements.measureButton.textContent = state.measuring ? '停止实时跟随' : '开始实时跟随';
  elements.measureButton.classList.toggle('is-active', state.measuring);
  updateMeasureButton();
  if (state.measuring) {
    runLoop();
  }
}

async function readOnce() {
  if (state.measuring) {
    elements.quality.textContent = '实时跟随中';
    return;
  }
  if (state.busy) {
    elements.quality.textContent = '推理中';
    return;
  }
  if (!state.stream || !elements.video.videoWidth) {
    elements.quality.textContent = '先打开摄像头';
    return;
  }
  if (!state.estimator) {
    elements.quality.textContent = '先加载模型';
    return;
  }

  state.busy = true;
  elements.quality.textContent = '读取中';
  try {
    const result = await inferCurrentFrame();
    if (result) {
      updateReading(result, { immediate: true });
    }
  } catch (error) {
    elements.quality.textContent = '读取失败';
    setModelStatus(error.message);
  } finally {
    state.busy = false;
  }
}

function toggleOverlay() {
  state.overlayVisible = !state.overlayVisible;
  elements.depthCanvas.classList.toggle('hidden-depth', !state.overlayVisible);
  elements.overlayButton.textContent = state.overlayVisible ? '隐藏深度图' : '显示深度图';
}

async function runLoop() {
  if (!state.measuring) return;
  if (state.busy) {
    window.requestAnimationFrame(runLoop);
    return;
  }
  state.busy = true;

  try {
    const result = await inferCurrentFrame();
    if (result) {
      updateReading(result);
    }
  } catch (error) {
    elements.quality.textContent = '推理失败';
    setModelStatus(error.message);
  } finally {
    state.busy = false;
    if (state.measuring) {
      window.requestAnimationFrame(runLoop);
    }
  }
}

async function inferCurrentFrame() {
  if (!state.estimator || !elements.video.videoWidth) {
    setCameraStatus(state.stream ? '等待摄像头画面' : '未打开摄像头');
    return null;
  }
  syncCanvasSizes();

  const canvas = elements.captureCanvas;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(elements.video, 0, 0, canvas.width, canvas.height);

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const rawImage = new RawImage(imageData.data, canvas.width, canvas.height, 4);
  const startedAt = performance.now();
  const output = await state.estimator(rawImage);
  const inferenceMs = performance.now() - startedAt;
  return { ...parseDepthOutput(output), inferenceMs };
}

function parseDepthOutput(output) {
  const tensor = output?.predicted_depth || output?.depth;
  let map = null;

  if (tensor?.data && tensor?.dims) {
    map = tensorToMap(tensor);
  } else if (output?.depth?.data && output?.depth?.width && output?.depth?.height) {
    map = imageToMap(output.depth);
  }

  if (!map) {
    throw new Error('模型没有返回可解析的深度图');
  }

  drawDepthMap(map);
  const raw = medianCenter(map, 5);
  return { raw, map };
}

function tensorToMap(tensor) {
  const dims = tensor.dims;
  const height = dims.at(-2);
  const width = dims.at(-1);
  return {
    width,
    height,
    data: Float32Array.from(tensor.data),
  };
}

function imageToMap(image) {
  const source = image.data;
  const data = new Float32Array(image.width * image.height);
  const channels = source.length / data.length;
  for (let i = 0; i < data.length; i += 1) {
    data[i] = source[Math.floor(i * channels)] / 255;
  }
  return {
    width: image.width,
    height: image.height,
    data,
  };
}

function medianCenter(map, radius) {
  const cx = Math.floor(map.width / 2);
  const cy = Math.floor(map.height / 2);
  const samples = [];
  for (let y = Math.max(0, cy - radius); y <= Math.min(map.height - 1, cy + radius); y += 1) {
    for (let x = Math.max(0, cx - radius); x <= Math.min(map.width - 1, cx + radius); x += 1) {
      const value = map.data[y * map.width + x];
      if (Number.isFinite(value) && value > 0) samples.push(value);
    }
  }
  samples.sort((a, b) => a - b);
  return samples.length ? samples[Math.floor(samples.length / 2)] : null;
}

function drawDepthMap(map) {
  const canvas = elements.depthCanvas;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const image = ctx.createImageData(map.width, map.height);
  const [min, max] = minMax(map.data);
  const range = Math.max(max - min, 1e-6);

  for (let i = 0; i < map.data.length; i += 1) {
    const normalized = Math.min(1, Math.max(0, (map.data[i] - min) / range));
    const color = depthColor(normalized);
    const offset = i * 4;
    image.data[offset] = color[0];
    image.data[offset + 1] = color[1];
    image.data[offset + 2] = color[2];
    image.data[offset + 3] = 210;
  }

  const scratch = document.createElement('canvas');
  scratch.width = map.width;
  scratch.height = map.height;
  scratch.getContext('2d').putImageData(image, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(scratch, 0, 0, canvas.width, canvas.height);
}

function updateReading(result, options = {}) {
  state.lastRawDepth = result.raw;
  elements.rawDepth.textContent = result.raw ? result.raw.toFixed(4) : '--';
  elements.latency.textContent = Number.isFinite(result.inferenceMs)
    ? `${Math.round(result.inferenceMs)} ms`
    : '--';

  if (!state.calibrationModel || !result.raw) {
    elements.distance.textContent = '--';
    elements.quality.textContent = '等待两点校准';
    recordTick();
    return;
  }

  const estimated = estimateDistance(result.raw);
  if (!Number.isFinite(estimated) || estimated <= 0) {
    elements.distance.textContent = '范围外';
    elements.quality.textContent = '超出拟合区间';
    recordTick();
    return;
  }

  const useInstant = options.immediate || state.settings.readingMode === 'instant';
  const alpha = useInstant ? 1 : adaptiveSmoothingAlpha(state.smoothedDistance, estimated);
  const distance = useInstant ? estimated : smooth(state.smoothedDistance, estimated, alpha);
  state.smoothedDistance = distance;
  state.recentDistances.push(distance);
  if (state.recentDistances.length > 10) {
    state.recentDistances.splice(0, state.recentDistances.length - 10);
  }

  const stability = stabilityScore(state.recentDistances);
  const inRange = isInsideCalibrationRange(result.raw, distance);
  elements.distance.textContent = formatDistance(distance);
  elements.stability.textContent = `${Math.round(stability * 100)}%`;
  elements.quality.textContent = inRange
    ? (useInstant ? '当前帧读数' : (stability > 0.72 ? '区间内稳定' : '区间内测量'))
    : '校准范围外';
  recordTick();
}

function fitCalibration() {
  const near = state.calibrationSamples.near;
  const far = state.calibrationSamples.far;
  if (!near || !far) {
    elements.quality.textContent = '还需要第二个校准点';
    return;
  }
  if (far.distance <= near.distance) {
    elements.quality.textContent = '远点距离必须大于近点';
    state.calibrationModel = null;
    return;
  }

  const rawSpan = Math.abs(near.raw - far.raw);
  const rawBase = Math.max(Math.abs(near.raw), Math.abs(far.raw), 1e-6);
  if (rawSpan / rawBase < 0.025) {
    elements.quality.textContent = '两点深度差太小';
    state.calibrationModel = null;
    return;
  }

  const mode = near.raw > far.raw ? 'inverse' : 'linear';
  const x1 = calibrationX(near.raw, mode);
  const x2 = calibrationX(far.raw, mode);
  const a = (far.distance - near.distance) / (x2 - x1);
  const b = near.distance - a * x1;
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    elements.quality.textContent = '拟合失败';
    state.calibrationModel = null;
    return;
  }

  state.calibrationModel = {
    mode,
    a,
    b,
    minRaw: Math.min(near.raw, far.raw),
    maxRaw: Math.max(near.raw, far.raw),
    minDistance: near.distance,
    maxDistance: far.distance,
  };
  state.smoothedDistance = null;
  state.recentDistances = [];
  elements.scale.textContent = mode === 'inverse' ? 'a/raw+b' : 'a*raw+b';
  elements.quality.textContent = '两点已校准';
}

function estimateDistance(raw) {
  const model = state.calibrationModel;
  if (!model) return null;
  return model.a * calibrationX(raw, model.mode) + model.b;
}

function calibrationX(raw, mode) {
  return mode === 'inverse' ? 1 / Math.max(raw, 1e-6) : raw;
}

function isInsideCalibrationRange(raw, distance) {
  const model = state.calibrationModel;
  if (!model) return false;
  const rawPad = (model.maxRaw - model.minRaw) * 0.18;
  const distancePad = (model.maxDistance - model.minDistance) * 0.18;
  return raw >= model.minRaw - rawPad
    && raw <= model.maxRaw + rawPad
    && distance >= model.minDistance - distancePad
    && distance <= model.maxDistance + distancePad;
}

function recordTick() {
  const now = performance.now();
  state.tickTimes.push(now);
  state.tickTimes = state.tickTimes.filter((time) => now - time <= 1000);
  elements.rate.textContent = `${state.tickTimes.length} fps`;
}

function syncCanvasSizes() {
  const width = elements.video.videoWidth || 1280;
  const height = elements.video.videoHeight || 720;
  elements.captureCanvas.width = Math.min(state.settings.captureWidth, width);
  elements.captureCanvas.height = Math.round(elements.captureCanvas.width * height / width);
  elements.depthCanvas.width = width;
  elements.depthCanvas.height = height;
}

function updateMeasureButton() {
  const disabled = !(state.stream && state.estimator);
  elements.singleReadButton.disabled = disabled || state.measuring;
  elements.measureButton.disabled = disabled;
}

function updateDeviceInfo() {
  const track = state.stream?.getVideoTracks()[0];
  const settings = track?.getSettings() || {};
  const capabilities = track?.getCapabilities?.() || {};

  elements.deviceInfo.innerHTML = `
    <div><dt>设备</dt><dd>${escapeHtml(track?.label || '已授权摄像头')}</dd></div>
    <div><dt>分辨率</dt><dd>${settings.width || '--'} × ${settings.height || '--'}</dd></div>
    <div><dt>帧率</dt><dd>${settings.frameRate || '--'}</dd></div>
    <div><dt>朝向</dt><dd>${settings.facingMode || '未知'}</dd></div>
    <div><dt>变焦能力</dt><dd>${capabilities.zoom ? `${capabilities.zoom.min}-${capabilities.zoom.max}` : '未暴露'}</dd></div>
    <div><dt>内参</dt><dd>浏览器不提供 fx/fy/cx/cy，需要标定或已知距离校准</dd></div>
  `;
}

function stopStream() {
  if (!state.stream) return;
  state.stream.getTracks().forEach((track) => track.stop());
  state.stream = null;
  setCameraStatus('未打开摄像头');
}

function checkVideoBrightness() {
  if (!state.stream || !elements.video.videoWidth) return;
  const canvas = elements.captureCanvas;
  const width = 96;
  const height = Math.max(54, Math.round(width * elements.video.videoHeight / elements.video.videoWidth));
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(elements.video, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) {
    sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
  }
  const brightness = sum / (data.length / 4);
  if (brightness < 8) {
    setCameraStatus('画面很暗或摄像头被遮挡');
  } else {
    setCameraStatus('摄像头已打开');
  }
}

function setCameraStatus(message) {
  elements.cameraStatus.textContent = message;
  elements.cameraStatus.classList.toggle('is-ok', message === '摄像头已打开');
}

function updatePerformanceSettings() {
  state.settings.readingMode = elements.readingMode.value;
  state.settings.captureWidth = Number(elements.qualitySelect.value) || DEFAULT_CAPTURE_WIDTH;
  state.settings.smoothingAlpha = Number(elements.responseSlider.value) || 0.65;
  elements.responseSlider.disabled = state.settings.readingMode === 'instant';
  elements.responseValue.textContent = state.settings.readingMode === 'instant'
    ? '关闭'
    : `${Math.round(state.settings.smoothingAlpha * 100)}%`;
  if (elements.video.videoWidth) {
    syncCanvasSizes();
  }
}

function smooth(previous, next, alpha) {
  return previous == null ? next : previous + (next - previous) * alpha;
}

function adaptiveSmoothingAlpha(previous, next) {
  if (previous == null) return 1;
  const base = state.settings.smoothingAlpha;
  const relativeChange = Math.abs(next - previous) / Math.max(Math.abs(previous), 0.05);
  return Math.min(0.95, base + Math.min(0.22, relativeChange * 1.4));
}

function stabilityScore(values) {
  if (values.length < 5) return 0.35;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values
    .map((value) => (value - mean) ** 2)
    .reduce((sum, value) => sum + value, 0) / values.length;
  const deviation = Math.sqrt(variance);
  return Math.max(0, Math.min(1, 1 - deviation / Math.max(mean * 0.08, 0.02)));
}

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return '--';
  if (meters < 1) return `${Math.round(meters * 100)} cm`;
  return `${meters.toFixed(2)} m`;
}

function minMax(data) {
  let min = Infinity;
  let max = -Infinity;
  for (const value of data) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return [min, max];
}

function depthColor(t) {
  const r = Math.round(28 + 227 * t);
  const g = Math.round(92 + 120 * Math.sin(t * Math.PI));
  const b = Math.round(190 - 150 * t);
  return [r, g, b];
}

function setModelStatus(message) {
  elements.modelStatus.textContent = message;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
