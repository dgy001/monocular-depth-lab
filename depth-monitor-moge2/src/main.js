import './styles.css';

const DEFAULT_BACKEND_BASE = 'http://127.0.0.1:7861';
const DEFAULT_REFERENCE_BACKEND_BASE = 'http://127.0.0.1:7862';
const BACKEND_MODES = [
  {
    id: 'fast',
    label: '实时快模型',
    url: DEFAULT_BACKEND_BASE,
    note: '7861 快模型，每帧预警；可用 MoGe-2 融合校准。',
  },
  {
    id: 'moge',
    label: '纯 MoGe-2',
    url: DEFAULT_REFERENCE_BACKEND_BASE,
    note: '7862 直接用 MoGe-2 推理，精度优先，帧率较低。',
  },
];
const DEFAULT_CAPTURE_LONG_EDGE = 256;
const DEFAULT_TARGET_FPS = 15;
const DEFAULT_FUSION_INTERVAL_MS = 2000;
const WARNING_DISTANCE_M = 2;
const CENTER_PATCH_FRACTION = 0.026;
const CALIBRATION_FRAMES = 9;
const CALIBRATION_MIN_VALID_FRAMES = 5;
const CALIBRATION_MIN_RAW_DELTA = 1e-4;
const FUSION_MAX_HISTORY = 18;
const FUSION_MIN_PAIRS = 80;
const FUSION_SAMPLE_TARGET = 900;
const FUSION_BLEND_ALPHA = 0.28;
const FILTER_WINDOWS = {
  instant: 1,
  balanced: 3,
  precise: 5,
};
const CAMERA_STORAGE_KEYS = {
  deviceId: 'depthMonitorCameraDeviceId',
  label: 'depthMonitorCameraLabel',
};

const app = document.querySelector('#app');

app.innerHTML = `
  <main class="shell">
    <section class="stage" aria-label="实时深度测距">
      <div class="viewport" id="viewport">
        <video id="video" autoplay playsinline muted></video>
        <canvas id="depthCanvas"></canvas>
        <canvas id="captureCanvas" class="hidden"></canvas>

        <div class="topbar">
          <span id="cameraStatus" class="pill">未打开摄像头</span>
          <span id="backendBadge" class="pill">后端检测中</span>
          <span id="fusionBadge" class="pill">融合待机</span>
          <span id="rate" class="pill">0 fps</span>
        </div>

        <div id="warningBanner" class="warning-banner">2m 预警</div>
        <div id="warningRoi" class="warning-roi" aria-hidden="true"></div>

        <div class="reticle" aria-hidden="true">
          <span></span>
          <i></i>
        </div>

        <div class="readout">
          <div class="distance-block">
            <p>中心点距离</p>
            <strong id="distance">--</strong>
          </div>
          <div class="state-stack">
            <span id="quality">等待深度后端</span>
            <span id="warningStatus">警戒: --</span>
            <small id="zoneDepth">中心准星: --</small>
          </div>
        </div>
      </div>
    </section>

    <aside class="panel" aria-label="测距控制台">
      <header class="panel-header">
        <div>
          <h1>Depth Monitor</h1>
          <p>本地摄像头模式</p>
        </div>
        <span class="mode-dot" aria-hidden="true"></span>
      </header>

      <section class="control-group">
        <div class="group-title">
          <label for="cameraSelect">输入</label>
          <small>Mac / iPhone 连续互通相机</small>
        </div>
        <div class="row">
          <select id="cameraSelect"></select>
          <button id="refreshButton" type="button">刷新</button>
        </div>
        <div class="button-row">
          <button id="cameraPermissionButton" type="button">授权</button>
          <button id="cameraButton" type="button">打开/重连摄像头</button>
        </div>
        <div class="status" id="cameraHint">用 Chrome/Safari 打开本页后授权摄像头。</div>
      </section>

      <section class="control-group">
        <div class="group-title">
          <label for="backendModeSelect">后端</label>
          <small>实时 metric depth</small>
        </div>
        <div class="tuning-row wide">
          <span>模式</span>
          <select id="backendModeSelect">
            ${BACKEND_MODES.map((mode) => `
              <option value="${mode.id}"${mode.url === DEFAULT_BACKEND_BASE ? ' selected' : ''}>${mode.label}</option>
            `).join('')}
            <option value="custom">自定义 URL</option>
          </select>
        </div>
        <div class="row">
          <input id="backendUrl" type="url" value="${DEFAULT_BACKEND_BASE}" />
          <button id="healthButton" type="button">检测</button>
        </div>
        <div class="status" id="backendModeNote">${BACKEND_MODES[0].note}</div>
        <div class="status" id="backendStatus">未检测</div>
      </section>

      <section class="control-group fusion-group">
        <div class="group-title">
          <label for="referenceBackendUrl">融合校准</label>
          <small>MoGe-2 慢速参考</small>
        </div>
        <div class="row">
          <input id="referenceBackendUrl" type="url" value="${DEFAULT_REFERENCE_BACKEND_BASE}" />
          <button id="referenceHealthButton" type="button">检测</button>
        </div>
        <div class="tuning-row">
          <span>间隔</span>
          <input id="fusionInterval" type="number" min="1" max="10" step="0.5" value="2" />
          <strong>s</strong>
        </div>
        <div class="row split">
          <button id="fusionToggleButton" type="button">暂停融合</button>
          <span id="fusionStatus" class="hint">等待参考后端</span>
        </div>
      </section>

      <section class="control-group action-grid">
        <button id="liveButton" type="button" disabled>开始实时</button>
        <button id="singleReadButton" type="button" disabled>单帧读取</button>
        <button id="overlayButton" type="button">隐藏热力图</button>
        <button id="heatmapModeButton" type="button">纯热力图</button>
      </section>

      <section class="control-group">
        <div class="group-title">
          <label>两点校准</label>
          <small>对准中心准星采样</small>
        </div>
        <div class="calibration-point">
          <span>A</span>
          <input id="calibrationDistanceA" type="number" min="0.1" step="0.05" value="0.80" />
          <b>m</b>
          <button id="sampleAButton" type="button" disabled>采样</button>
          <strong id="rawA">raw --</strong>
        </div>
        <div class="calibration-point">
          <span>B</span>
          <input id="calibrationDistanceB" type="number" min="0.1" step="0.05" value="2.00" />
          <b>m</b>
          <button id="sampleBButton" type="button" disabled>采样</button>
          <strong id="rawB">raw --</strong>
        </div>
        <div class="row split">
          <button id="clearCalibrationButton" type="button">清空</button>
          <span id="calibrationStatus" class="hint">未校准</span>
        </div>
      </section>

      <section class="control-group">
        <div class="group-title">
          <label>预警</label>
          <small>只看中心准星</small>
        </div>
        <div class="tuning-row">
          <span>阈值</span>
          <input id="warningDistance" type="number" min="0.2" max="10" step="0.1" value="2.0" />
          <strong>m</strong>
        </div>
        <div class="status" id="warningDetails">中心准星距离低于 2.0m 时触发</div>
      </section>

      <section class="control-group">
        <div class="group-title">
          <label>性能</label>
          <small>速度 / 稳定性</small>
        </div>
        <div class="tuning-row wide">
          <span>推理尺寸</span>
          <select id="captureSizeSelect">
            <option value="192">极速 192px</option>
            <option value="256" selected>实时 256px</option>
            <option value="320">清晰 320px</option>
          </select>
        </div>
        <div class="tuning-row wide">
          <span>目标帧率</span>
          <select id="targetFpsSelect">
            <option value="10">10 fps</option>
            <option value="15" selected>15 fps</option>
            <option value="20">20 fps</option>
          </select>
        </div>
        <div class="tuning-row wide">
          <span>读数</span>
          <select id="stabilitySelect">
            <option value="instant">即时</option>
            <option value="balanced" selected>平衡 3 帧</option>
            <option value="precise">精确 5 帧</option>
          </select>
        </div>
        <div class="status" id="performanceNote">默认 256px / 15fps / 3帧中位。</div>
      </section>

      <section class="metrics" aria-label="运行指标">
        <div>
          <span>中心 raw</span>
          <strong id="rawDepth">--</strong>
        </div>
        <div>
          <span>校准模型</span>
          <strong id="scale">--</strong>
        </div>
        <div>
          <span>后端耗时</span>
          <strong id="latency">--</strong>
        </div>
        <div>
          <span>设备</span>
          <strong id="device">--</strong>
        </div>
      </section>

      <section class="model-card">
        <h2>当前模型</h2>
        <dl id="modelInfo">
          <div><dt>模型</dt><dd>--</dd></div>
          <div><dt>端点</dt><dd>${DEFAULT_BACKEND_BASE}</dd></div>
          <div><dt>分辨率</dt><dd>--</dd></div>
        </dl>
      </section>
    </aside>
  </main>
`;

const elements = {
  viewport: document.querySelector('#viewport'),
  video: document.querySelector('#video'),
  depthCanvas: document.querySelector('#depthCanvas'),
  captureCanvas: document.querySelector('#captureCanvas'),
  cameraStatus: document.querySelector('#cameraStatus'),
  backendBadge: document.querySelector('#backendBadge'),
  fusionBadge: document.querySelector('#fusionBadge'),
  warningBanner: document.querySelector('#warningBanner'),
  warningRoi: document.querySelector('#warningRoi'),
  distance: document.querySelector('#distance'),
  quality: document.querySelector('#quality'),
  rate: document.querySelector('#rate'),
  warningStatus: document.querySelector('#warningStatus'),
  zoneDepth: document.querySelector('#zoneDepth'),
  backendModeSelect: document.querySelector('#backendModeSelect'),
  backendModeNote: document.querySelector('#backendModeNote'),
  backendUrl: document.querySelector('#backendUrl'),
  healthButton: document.querySelector('#healthButton'),
  backendStatus: document.querySelector('#backendStatus'),
  referenceBackendUrl: document.querySelector('#referenceBackendUrl'),
  referenceHealthButton: document.querySelector('#referenceHealthButton'),
  fusionInterval: document.querySelector('#fusionInterval'),
  fusionToggleButton: document.querySelector('#fusionToggleButton'),
  fusionStatus: document.querySelector('#fusionStatus'),
  cameraSelect: document.querySelector('#cameraSelect'),
  refreshButton: document.querySelector('#refreshButton'),
  cameraPermissionButton: document.querySelector('#cameraPermissionButton'),
  cameraButton: document.querySelector('#cameraButton'),
  cameraHint: document.querySelector('#cameraHint'),
  liveButton: document.querySelector('#liveButton'),
  singleReadButton: document.querySelector('#singleReadButton'),
  overlayButton: document.querySelector('#overlayButton'),
  heatmapModeButton: document.querySelector('#heatmapModeButton'),
  calibrationDistanceA: document.querySelector('#calibrationDistanceA'),
  calibrationDistanceB: document.querySelector('#calibrationDistanceB'),
  sampleAButton: document.querySelector('#sampleAButton'),
  sampleBButton: document.querySelector('#sampleBButton'),
  rawA: document.querySelector('#rawA'),
  rawB: document.querySelector('#rawB'),
  clearCalibrationButton: document.querySelector('#clearCalibrationButton'),
  calibrationStatus: document.querySelector('#calibrationStatus'),
  warningDistance: document.querySelector('#warningDistance'),
  warningDetails: document.querySelector('#warningDetails'),
  captureSizeSelect: document.querySelector('#captureSizeSelect'),
  targetFpsSelect: document.querySelector('#targetFpsSelect'),
  stabilitySelect: document.querySelector('#stabilitySelect'),
  performanceNote: document.querySelector('#performanceNote'),
  rawDepth: document.querySelector('#rawDepth'),
  scale: document.querySelector('#scale'),
  latency: document.querySelector('#latency'),
  device: document.querySelector('#device'),
  modelInfo: document.querySelector('#modelInfo'),
};

const state = {
  stream: null,
  running: false,
  busy: false,
  overlayVisible: true,
  pureHeatmap: false,
  backendReady: false,
  backendMeta: null,
  backendRequestId: 0,
  lastLoopAt: 0,
  tickTimes: [],
  centerRawHistory: [],
  warningHistory: [],
  latestFrame: null,
  calibration: {
    a: null,
    b: null,
    model: null,
  },
  fusion: {
    enabled: true,
    referenceBase: DEFAULT_REFERENCE_BACKEND_BASE,
    referenceReady: false,
    referenceMeta: null,
    busy: false,
    lastStartedAt: 0,
    intervalMs: DEFAULT_FUSION_INTERVAL_MS,
    history: [],
    model: null,
    rmse: null,
  },
  settings: {
    backendBase: DEFAULT_BACKEND_BASE,
    captureLongEdge: DEFAULT_CAPTURE_LONG_EDGE,
    targetFps: DEFAULT_TARGET_FPS,
    stabilityMode: 'balanced',
    warningDistance: WARNING_DISTANCE_M,
  },
};

elements.healthButton.addEventListener('click', checkBackend);
elements.backendModeSelect.addEventListener('change', () => {
  const mode = currentBackendMode();
  if (!mode) return;
  switchBackend(mode.url);
});
elements.referenceHealthButton.addEventListener('click', checkReferenceBackend);
elements.fusionToggleButton.addEventListener('click', toggleFusion);
elements.referenceBackendUrl.addEventListener('change', () => {
  state.fusion.referenceBase = normalizeBackendBase(elements.referenceBackendUrl.value || DEFAULT_REFERENCE_BACKEND_BASE);
  elements.referenceBackendUrl.value = state.fusion.referenceBase;
  resetFusionCalibration('参考后端已变更，等待重新拟合');
  checkReferenceBackend();
});
elements.fusionInterval.addEventListener('input', updateFusionSettings);
elements.backendUrl.addEventListener('change', () => {
  switchBackend(elements.backendUrl.value);
});
elements.refreshButton.addEventListener('click', refreshDevices);
elements.cameraSelect.addEventListener('change', rememberSelectedCameraChoice);
elements.cameraPermissionButton.addEventListener('click', authorizeAndRefreshDevices);
elements.cameraButton.addEventListener('click', openSelectedCamera);
elements.liveButton.addEventListener('click', toggleLive);
elements.singleReadButton.addEventListener('click', readOnce);
elements.overlayButton.addEventListener('click', toggleOverlay);
elements.heatmapModeButton.addEventListener('click', toggleHeatmapMode);
elements.sampleAButton.addEventListener('click', () => sampleCalibrationPoint('a'));
elements.sampleBButton.addEventListener('click', () => sampleCalibrationPoint('b'));
elements.clearCalibrationButton.addEventListener('click', clearCalibration);
elements.warningDistance.addEventListener('input', updateWarningSettings);
elements.captureSizeSelect.addEventListener('change', updatePerformanceSettings);
elements.targetFpsSelect.addEventListener('change', updatePerformanceSettings);
elements.stabilitySelect.addEventListener('change', updatePerformanceSettings);

refreshDevices();
navigator.mediaDevices?.addEventListener?.('devicechange', refreshDevices);
updateWarningSettings();
updatePerformanceSettings();
updateFusionSettings();
syncBackendModeToUrl();
checkBackend();
checkReferenceBackend();

function switchBackend(value) {
  const backendBase = normalizeBackendBase(value);
  setLive(false);
  state.settings.backendBase = backendBase;
  state.backendReady = false;
  state.backendMeta = null;
  state.latestFrame = null;
  state.backendRequestId += 1;
  elements.backendUrl.value = backendBase;
  syncBackendModeToUrl();
  clearCalibration();
  resetTemporalFilters();
  resetFusionCalibration('主后端已变更，等待重新拟合');
  renderModelInfo({ model: '检测中', endpoint: backendBase });
  elements.rawDepth.textContent = '--';
  elements.latency.textContent = '--';
  elements.device.textContent = '--';
  elements.distance.textContent = '--';
  elements.quality.textContent = '正在检测深度后端';
  setBackendStatus(`正在检测 ${backendBase}`);
  setBackendBadge('后端检测中', 'pending');
  updateActionState();
  checkBackend();
}

function currentBackendMode() {
  return BACKEND_MODES.find((mode) => mode.id === elements.backendModeSelect.value) || null;
}

function backendModeForUrl(value) {
  const normalized = normalizeBackendBase(value);
  return BACKEND_MODES.find((mode) => normalizeBackendBase(mode.url) === normalized) || null;
}

function syncBackendModeToUrl() {
  const mode = backendModeForUrl(elements.backendUrl.value || state.settings.backendBase);
  elements.backendModeSelect.value = mode?.id || 'custom';
  elements.backendModeNote.textContent = mode?.note || '自定义主后端；请确认它返回米制深度或完成校准后再预警。';
}

async function refreshDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) {
    elements.cameraHint.textContent = '当前浏览器没有开放摄像头枚举接口。建议用 Chrome/Safari 打开 localhost。';
    return;
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const selectedDeviceId = elements.cameraSelect.value;
    const savedDeviceId = window.localStorage.getItem(CAMERA_STORAGE_KEYS.deviceId) || '';
    const savedLabel = window.localStorage.getItem(CAMERA_STORAGE_KEYS.label) || '';
    const cameras = devices
      .filter((device) => device.kind === 'videoinput')
      .sort(cameraPrioritySort);
    elements.cameraSelect.innerHTML = '';

    cameras.forEach((camera, index) => {
      const option = document.createElement('option');
      option.value = camera.deviceId;
      option.textContent = camera.label || `摄像头 ${index + 1}`;
      elements.cameraSelect.append(option);
    });

    if (selectedDeviceId && cameras.some((camera) => camera.deviceId === selectedDeviceId)) {
      elements.cameraSelect.value = selectedDeviceId;
    } else if (savedDeviceId && cameras.some((camera) => camera.deviceId === savedDeviceId)) {
      elements.cameraSelect.value = savedDeviceId;
    } else {
      const preferred = cameras.find(isContinuityCamera);
      if (preferred?.deviceId) {
        elements.cameraSelect.value = preferred.deviceId;
      }
    }

    if (!cameras.length) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '未发现摄像头';
      elements.cameraSelect.append(option);
      elements.cameraHint.textContent = '未发现摄像头。';
      return;
    }

    rememberSelectedCameraChoice();

    const preferred = cameras.find(isContinuityCamera);
    elements.cameraHint.textContent = !state.stream && savedLabel
      ? `上次使用 ${savedLabel}。页面刷新会断开摄像头，请点“打开/重连摄像头”。`
      : preferred
      ? `已发现 ${preferred.label || 'iPhone 摄像头'}，可直接打开。`
      : cameras.some((camera) => !camera.label)
        ? '设备名称被隐藏。先点“授权”；如果仍只有“摄像头 1”，请用 Chrome 或 Safari 打开本页。'
        : '未看到 iPhone 时，解锁 iPhone 靠近 Mac 后刷新列表。';
    if (!state.stream && savedLabel) {
      setCameraStatus('相机需重连', 'pending');
    }
  } catch (error) {
    elements.cameraHint.textContent = `刷新失败: ${error.message}`;
  }
}

async function authorizeAndRefreshDevices() {
  if (!navigator.mediaDevices?.getUserMedia) {
    elements.cameraHint.textContent = '当前浏览器不支持摄像头授权。';
    return;
  }

  elements.cameraHint.textContent = '正在请求摄像头权限...';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    });
    stream.getTracks().forEach((track) => track.stop());
    await refreshDevices();
  } catch (error) {
    elements.cameraHint.textContent = cameraPermissionMessage(error);
  }
}

function cameraPermissionMessage(error) {
  if (error?.name === 'NotAllowedError') {
    return '当前页面的摄像头权限被拒绝。请点地址栏摄像头图标改为允许；如果内置浏览器没有权限入口，请用 Chrome 打开 http://localhost:5176/。';
  }
  if (error?.name === 'NotFoundError') {
    return '浏览器没有发现可用摄像头。请解锁 iPhone、靠近 Mac，并确认系统能把 iPhone 当作摄像头。';
  }
  if (error?.name === 'NotReadableError') {
    return '摄像头被其他应用占用。请关闭 FaceTime/Zoom/浏览器其他标签后重试。';
  }
  return `摄像头授权失败: ${error?.message || '未知错误'}`;
}

function cameraPrioritySort(a, b) {
  return Number(isContinuityCamera(b)) - Number(isContinuityCamera(a))
    || String(a.label || '').localeCompare(String(b.label || ''));
}

function isContinuityCamera(camera) {
  return /iphone|continuity|desk view|接续|连续互通/i.test(camera.label || '');
}

async function openSelectedCamera() {
  stopStream();
  setLive(false);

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
    setCameraStatus('等待摄像头画面', 'pending');
    await elements.video.play();
    await lockVideoTrackSettings(state.stream);
    rememberOpenCamera(state.stream);
    bindStreamEndHandlers(state.stream);
    await refreshDevices();
    clearCalibration();
    setCameraStatus('摄像头已打开', 'ok');
    elements.cameraButton.textContent = '重新打开';
    elements.cameraHint.textContent = `当前输入: ${selectedCameraLabel()}`;
    updateActionState();
  } catch (error) {
    setCameraStatus('摄像头不可用', 'error');
    elements.quality.textContent = '摄像头不可用';
    elements.cameraHint.textContent = cameraPermissionMessage(error);
  }
}

function selectedCameraLabel() {
  const selected = elements.cameraSelect.selectedOptions?.[0]?.textContent?.trim();
  return selected || '所选摄像头';
}

function rememberSelectedCameraChoice() {
  const selected = elements.cameraSelect.selectedOptions?.[0];
  if (!selected || !selected.value) return;
  window.localStorage.setItem(CAMERA_STORAGE_KEYS.deviceId, selected.value);
  const label = selected.textContent?.trim();
  if (label && !/^摄像头 \d+$/.test(label)) {
    window.localStorage.setItem(CAMERA_STORAGE_KEYS.label, label);
  }
}

function rememberOpenCamera(stream) {
  const track = stream?.getVideoTracks?.()[0];
  const settings = track?.getSettings?.() || {};
  if (settings.deviceId) {
    window.localStorage.setItem(CAMERA_STORAGE_KEYS.deviceId, settings.deviceId);
  }
  if (track?.label) {
    window.localStorage.setItem(CAMERA_STORAGE_KEYS.label, track.label);
  } else {
    rememberSelectedCameraChoice();
  }
}

function bindStreamEndHandlers(stream) {
  const tracks = stream?.getVideoTracks?.() || [];
  tracks.forEach((track) => {
    track.onended = () => {
      if (state.stream === stream) {
        state.stream = null;
        setLive(false);
        setCameraStatus('相机已断开', 'pending');
        elements.cameraHint.textContent = '摄像头连接已断开，请点“打开/重连摄像头”。';
        updateActionState();
      }
    };
  });
}

async function checkBackend() {
  const requestId = ++state.backendRequestId;
  const backendBase = normalizeBackendBase(elements.backendUrl.value);
  state.settings.backendBase = backendBase;
  elements.backendUrl.value = backendBase;
  syncBackendModeToUrl();
  setBackendStatus('检测中...');
  setBackendBadge('后端检测中', 'pending');
  state.backendReady = false;
  updateActionState();

  try {
    const response = await fetch(`${backendBase}/health`, { cache: 'no-store' });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const payload = await response.json();
    if (requestId !== state.backendRequestId || backendBase !== state.settings.backendBase) {
      return;
    }
    state.backendReady = Boolean(payload.ok);
    state.backendMeta = { ...payload, endpoint: backendBase };
    if (!state.backendReady) {
      throw new Error(payload.error || '模型未加载');
    }
    setBackendStatus(`已连接 ${payload.model} / ${payload.device || 'backend'}`);
    setBackendBadge('后端就绪', 'ok');
    elements.device.textContent = payload.device || '--';
    renderModelInfo({ ...payload, endpoint: backendBase });
    elements.quality.textContent = '深度后端就绪';
  } catch (error) {
    if (requestId !== state.backendRequestId || backendBase !== state.settings.backendBase) {
      return;
    }
    state.backendMeta = null;
    setBackendStatus(`后端不可用: ${error.message}`);
    setBackendBadge('后端离线', 'error');
    elements.quality.textContent = '等待深度后端';
  } finally {
    updateActionState();
  }
}

async function checkReferenceBackend() {
  state.fusion.referenceBase = normalizeBackendBase(elements.referenceBackendUrl.value || DEFAULT_REFERENCE_BACKEND_BASE);
  elements.referenceBackendUrl.value = state.fusion.referenceBase;
  state.fusion.referenceReady = false;
  renderFusionStatus('检测参考后端中...');

  try {
    const response = await fetch(`${state.fusion.referenceBase}/health`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    if (!payload.ok) throw new Error(payload.error || '参考模型未加载');
    state.fusion.referenceReady = true;
    state.fusion.referenceMeta = { ...payload, endpoint: state.fusion.referenceBase };
    renderFusionStatus();
  } catch (error) {
    state.fusion.referenceReady = false;
    state.fusion.referenceMeta = null;
    resetFusionCalibration(`参考后端不可用: ${error.message}`);
  }
}

function toggleFusion() {
  state.fusion.enabled = !state.fusion.enabled;
  if (!state.fusion.enabled) {
    resetFusionCalibration('融合已暂停');
  } else {
    checkReferenceBackend();
  }
  renderFusionStatus();
}

function toggleLive() {
  setLive(!state.running);
}

function setLive(next) {
  if (next && (!state.stream || !state.backendReady)) {
    elements.quality.textContent = !state.stream ? '先打开摄像头' : '先连接深度后端';
    return;
  }
  state.running = next;
  elements.liveButton.textContent = next ? '停止实时' : '开始实时';
  elements.liveButton.classList.toggle('is-active', next);
  updateActionState();
  if (next) {
    state.lastLoopAt = 0;
    requestAnimationFrame(runLoop);
  }
}

async function runLoop() {
  if (!state.running) return;

  const now = performance.now();
  const minInterval = 1000 / Math.max(1, state.settings.targetFps);
  if (state.busy || now - state.lastLoopAt < minInterval) {
    requestAnimationFrame(runLoop);
    return;
  }

  state.busy = true;
  state.lastLoopAt = now;
  try {
    const frame = await inferCurrentFrame();
    updateReading(frame);
    maybeRunFusionCalibration(frame);
  } catch (error) {
    elements.quality.textContent = '推理失败';
    setBackendStatus(error.message);
  } finally {
    state.busy = false;
    if (state.running) requestAnimationFrame(runLoop);
  }
}

async function readOnce() {
  if (!state.stream) {
    elements.quality.textContent = '先打开摄像头';
    return;
  }
  if (!state.backendReady) {
    elements.quality.textContent = '先连接深度后端';
    return;
  }
  if (state.busy) {
    elements.quality.textContent = '当前帧处理中';
    return;
  }

  state.busy = true;
  elements.quality.textContent = '单帧读取中';
  try {
    const frame = await inferCurrentFrame();
    updateReading(frame);
    maybeRunFusionCalibration(frame, { force: true });
  } catch (error) {
    elements.quality.textContent = '读取失败';
    setBackendStatus(error.message);
  } finally {
    state.busy = false;
  }
}

async function inferCurrentFrame(options = {}) {
  const { render = true } = options;
  if (!elements.video.videoWidth || !elements.video.videoHeight) {
    throw new Error('摄像头画面尚未就绪');
  }

  const backendBase = state.settings.backendBase;
  const capture = drawVideoToCaptureCanvas();
  const blob = await canvasToBlob(capture, 'image/jpeg', 0.74);
  const frame = await predictDepthFromBlob(backendBase, blob, state.backendMeta);
  frame.inputBlob = blob;

  if (backendBase !== state.settings.backendBase) {
    return frame;
  }
  state.latestFrame = frame;
  if (state.overlayVisible && render) {
    drawDepthMap(frame);
  }
  renderModelInfo({
    ...(state.backendMeta || {}),
    model: frame.model,
    device: frame.device,
    long_edge: frame.longEdge || state.backendMeta?.long_edge,
    resolution_level: frame.resolutionLevel || state.backendMeta?.resolution_level,
    last_width: frame.width,
    last_height: frame.height,
    mask_fraction: frame.maskFraction,
  });
  return frame;
}

async function predictDepthFromBlob(backendBase, blob, meta = null) {
  const form = new FormData();
  form.append('image', blob, 'frame.jpg');

  const startedAt = performance.now();
  const response = await fetch(`${backendBase}/predict`, {
    method: 'POST',
    body: form,
  });
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const payload = await response.json();
      if (payload.detail) detail = payload.detail;
    } catch {
      // Keep the HTTP status message.
    }
    throw new Error(detail);
  }

  const payload = await response.json();
  const map = parseDepthPayload(payload);
  return {
    ...map,
    source: payload.source || 'depth-backend',
    model: payload.model || meta?.model || 'Depth model',
    device: payload.device || meta?.device || '--',
    metric: payload.metric === true,
    maskFraction: payload.mask_fraction,
    longEdge: payload.long_edge,
    resolutionLevel: payload.resolution_level,
    backendMs: payload.elapsed_ms,
    roundtripMs: performance.now() - startedAt,
    timestamp: performance.now(),
    backendBase,
  };
}

function parseDepthPayload(payload) {
  if (!payload || !Number.isFinite(payload.width) || !Number.isFinite(payload.height)) {
    throw new Error('后端返回缺少深度图尺寸');
  }

  let data = null;
  if (payload.depth_b64) {
    data = decodeFloat32Base64(payload.depth_b64);
  } else if (Array.isArray(payload.depth)) {
    data = Float32Array.from(payload.depth);
  }

  if (!data || data.length !== payload.width * payload.height) {
    throw new Error('后端返回的深度数据无效');
  }

  const range = Number.isFinite(payload.min) && Number.isFinite(payload.max)
    ? { min: payload.min, max: payload.max }
    : sampledRange(data);
  return {
    width: payload.width,
    height: payload.height,
    data,
    min: range.min,
    max: range.max,
  };
}

function decodeFloat32Base64(value) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Float32Array(bytes.buffer);
}

function drawVideoToCaptureCanvas() {
  const sourceWidth = elements.video.videoWidth;
  const sourceHeight = elements.video.videoHeight;
  const longEdge = Math.min(Math.max(64, state.settings.captureLongEdge), Math.max(sourceWidth, sourceHeight));
  const scale = longEdge / Math.max(sourceWidth, sourceHeight);
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));

  const canvas = elements.captureCanvas;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(elements.video, 0, 0, width, height);
  return canvas;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法编码摄像头帧'));
    }, type, quality);
  });
}

function drawDepthMap(frame) {
  const canvas = elements.depthCanvas;
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const image = ctx.createImageData(frame.width, frame.height);
  const range = sampledPercentileRange(frame.data);
  const denom = Math.max(1e-6, range.far - range.near);

  for (let i = 0; i < frame.data.length; i += 1) {
    const value = frame.data[i];
    const t = Number.isFinite(value) ? clamp((value - range.near) / denom, 0, 1) : 1;
    const [r, g, b] = heatColor(t);
    const offset = i * 4;
    image.data[offset] = r;
    image.data[offset + 1] = g;
    image.data[offset + 2] = b;
    image.data[offset + 3] = 242;
  }

  ctx.putImageData(image, 0, 0);
  const warning = evaluateWarning(frame);
  drawWarningBox(ctx, frame, warning);
}

function drawWarningBox(ctx, frame, warning) {
  const roi = centerPatch(frame.width, frame.height, 0.08);
  ctx.save();
  ctx.lineWidth = Math.max(2, Math.round(frame.width * 0.007));
  ctx.setLineDash(warning?.triggered ? [] : [6, 5]);
  ctx.strokeStyle = warning?.triggered ? 'rgba(255, 68, 68, 0.96)' : 'rgba(178, 255, 124, 0.82)';
  ctx.strokeRect(roi.x0 + 1, roi.y0 + 1, roi.x1 - roi.x0 - 2, roi.y1 - roi.y0 - 2);
  ctx.restore();
}

function updateReading(frame) {
  if (frame?.backendBase && frame.backendBase !== state.settings.backendBase) {
    return;
  }
  const centerSummary = centerPatchSummary(frame);
  const rawInstant = centerSummary?.median;
  rememberCenterRaw(rawInstant);
  const raw = filteredCenterRaw();
  const distance = calibratedDistance(raw);
  const warning = filteredWarning(evaluateWarning(frame));

  elements.rawDepth.textContent = Number.isFinite(raw) ? raw.toFixed(3) : '--';
  elements.latency.textContent = Number.isFinite(frame.backendMs)
    ? `${Math.round(frame.backendMs)} ms`
    : `${Math.round(frame.roundtripMs)} ms`;
  elements.device.textContent = frame.device || '--';

  if (Number.isFinite(distance)) {
    elements.distance.textContent = formatDistance(distance);
  } else if (Number.isFinite(raw)) {
    elements.distance.textContent = formatDistance(raw);
  } else {
    elements.distance.textContent = '--';
  }

  const fusionActive = Boolean(activeFusionModel());
  const calibrated = Boolean(state.calibration.model || fusionActive);
  const filterText = FILTER_WINDOWS[state.settings.stabilityMode] > 1
    ? `${FILTER_WINDOWS[state.settings.stabilityMode]}帧中位`
    : '即时';
  elements.quality.textContent = calibrated
    ? `${state.calibration.model ? '两点校准已应用' : '融合校准已应用'} / ${filterText}`
    : `未校准，显示后端原始深度 / ${filterText}`;

  const triggered = Boolean(warning?.triggered);
  elements.viewport.classList.toggle('is-warning', triggered);
  elements.warningBanner.classList.toggle('is-active', triggered);
  elements.warningBanner.textContent = triggered
    ? `近距预警 < ${state.settings.warningDistance.toFixed(1)}m`
    : `${state.settings.warningDistance.toFixed(1)}m 预警`;
  elements.warningStatus.textContent = `警戒: ${triggered ? '已触发' : '正常'} (<${state.settings.warningDistance.toFixed(1)}m)`;
  elements.warningStatus.classList.toggle('warn-active', triggered);
  elements.warningStatus.classList.toggle('warn-pending', !calibrated);

  if (warning) {
    elements.zoneDepth.textContent = `中心准星: ${formatDistance(warning.zonePercentile)}`;
  } else {
    elements.zoneDepth.textContent = '中心准星: --';
  }

  recordTick();
}

function maybeRunFusionCalibration(frame, options = {}) {
  const { force = false } = options;
  if (!state.fusion.enabled || !state.fusion.referenceReady || !frame?.inputBlob) return;
  if (state.fusion.busy) return;
  if (normalizeBackendBase(state.fusion.referenceBase) === normalizeBackendBase(state.settings.backendBase)) {
    renderFusionStatus();
    return;
  }

  const now = performance.now();
  if (!force && now - state.fusion.lastStartedAt < state.fusion.intervalMs) return;

  state.fusion.busy = true;
  state.fusion.lastStartedAt = now;
  renderFusionStatus('MoGe-2 参考推理中...');
  runFusionCalibration(frame).finally(() => {
    state.fusion.busy = false;
    renderFusionStatus();
  });
}

async function runFusionCalibration(fastFrame) {
  try {
    const referenceFrame = await predictDepthFromBlob(
      state.fusion.referenceBase,
      fastFrame.inputBlob,
      state.fusion.referenceMeta,
    );
    if (referenceFrame.metric !== true) {
      renderFusionStatus('参考后端不是米制深度，不能用于融合');
      return;
    }

    const pairs = collectFusionPairs(fastFrame, referenceFrame);
    if (pairs.length < FUSION_MIN_PAIRS) {
      renderFusionStatus(`参考样本不足: ${pairs.length}/${FUSION_MIN_PAIRS}`);
      return;
    }

    const fit = fitLinearCalibration(pairs);
    if (!fit || !Number.isFinite(fit.scale)) {
      renderFusionStatus('参考拟合失败');
      return;
    }

    state.fusion.history.push({
      scale: fit.scale,
      offset: fit.offset,
      rmse: fit.rmse,
      count: fit.count,
      at: performance.now(),
    });
    if (state.fusion.history.length > FUSION_MAX_HISTORY) {
      state.fusion.history.splice(0, state.fusion.history.length - FUSION_MAX_HISTORY);
    }

    const previous = state.fusion.model;
    state.fusion.model = previous
      ? {
          scale: previous.scale + (fit.scale - previous.scale) * FUSION_BLEND_ALPHA,
          offset: previous.offset + (fit.offset - previous.offset) * FUSION_BLEND_ALPHA,
          count: fit.count,
          backendBase: fastFrame.backendBase,
        }
      : {
          scale: fit.scale,
          offset: fit.offset,
          count: fit.count,
          backendBase: fastFrame.backendBase,
        };
    state.fusion.rmse = fit.rmse;
  } catch (error) {
    state.fusion.referenceReady = false;
    resetFusionCalibration(`参考后端不可用: ${error.message}`);
  }
}

function collectFusionPairs(fastFrame, referenceFrame) {
  const roi = centerRoi(fastFrame.width, fastFrame.height, 0.82);
  const totalPixels = Math.max(1, (roi.x1 - roi.x0) * (roi.y1 - roi.y0));
  const stride = Math.max(1, Math.round(Math.sqrt(totalPixels / FUSION_SAMPLE_TARGET)));
  const pairs = [];

  for (let y = roi.y0; y < roi.y1; y += stride) {
    const refY = clamp(Math.round((y / Math.max(1, fastFrame.height - 1)) * (referenceFrame.height - 1)), 0, referenceFrame.height - 1);
    for (let x = roi.x0; x < roi.x1; x += stride) {
      const fastRaw = fastFrame.data[y * fastFrame.width + x];
      const refX = clamp(Math.round((x / Math.max(1, fastFrame.width - 1)) * (referenceFrame.width - 1)), 0, referenceFrame.width - 1);
      const referenceMeters = referenceFrame.data[refY * referenceFrame.width + refX];
      if (!Number.isFinite(fastRaw) || !Number.isFinite(referenceMeters)) continue;
      if (fastRaw <= 0 || referenceMeters <= 0) continue;
      pairs.push({ x: fastRaw, y: referenceMeters });
    }
  }

  return trimPairOutliers(pairs);
}

function trimPairOutliers(pairs) {
  if (pairs.length < FUSION_MIN_PAIRS) return pairs;
  const ratios = pairs
    .map((pair) => pair.y / Math.max(pair.x, 1e-6))
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((a, b) => a - b);
  if (!ratios.length) return pairs;
  const lo = percentileSorted(ratios, 8);
  const hi = percentileSorted(ratios, 92);
  return pairs.filter((pair) => {
    const ratio = pair.y / Math.max(pair.x, 1e-6);
    return Number.isFinite(ratio) && ratio >= lo && ratio <= hi;
  });
}

function fitLinearCalibration(pairs) {
  if (pairs.length < 2) return null;
  const xValues = pairs.map((pair) => pair.x).sort((a, b) => a - b);
  if ((xValues[xValues.length - 1] - xValues[0]) < CALIBRATION_MIN_RAW_DELTA) return null;

  let fit = weightedLinearFit(pairs.map((pair) => ({ ...pair, weight: 1 })));
  if (!fit) return null;

  for (let i = 0; i < 3; i += 1) {
    const residuals = pairs.map((pair) => pair.y - (fit.scale * pair.x + fit.offset));
    const abs = residuals.map((value) => Math.abs(value)).sort((a, b) => a - b);
    const residualScale = Math.max(percentileSorted(abs, 50), 1e-4);
    const weighted = pairs.map((pair, index) => {
      const residual = Math.abs(residuals[index]);
      const weight = residual <= residualScale * 1.8 ? 1 : (residualScale * 1.8) / residual;
      return { ...pair, weight };
    });
    fit = weightedLinearFit(weighted) || fit;
  }

  const residuals = pairs.map((pair) => pair.y - (fit.scale * pair.x + fit.offset));
  const rmse = Math.sqrt(residuals.reduce((sum, value) => sum + value * value, 0) / residuals.length);
  return { ...fit, rmse, count: pairs.length };
}

function weightedLinearFit(points) {
  let sw = 0;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (const point of points) {
    const weight = Math.max(1e-6, point.weight || 1);
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || !Number.isFinite(weight)) return null;
    sw += weight;
    sx += weight * point.x;
    sy += weight * point.y;
    sxx += weight * point.x * point.x;
    sxy += weight * point.x * point.y;
  }
  const denominator = sw * sxx - sx * sx;
  if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-10) return null;
  const scale = (sw * sxy - sx * sy) / denominator;
  const offset = (sy * sxx - sx * sxy) / denominator;
  if (!Number.isFinite(scale) || !Number.isFinite(offset)) return null;
  return { scale, offset };
}

function evaluateWarning(frame) {
  if (!frame?.data?.length) return null;
  const roi = centerPatch(frame.width, frame.height, CENTER_PATCH_FRACTION);
  const summary = centerPatchSummary(frame);
  const centerDistance = calibratedDistance(summary?.median);

  if (!Number.isFinite(centerDistance)) {
    return {
      roi,
      zonePercentile: null,
      nearRatio: 0,
      triggered: false,
    };
  }

  return {
    roi,
    zonePercentile: centerDistance,
    nearRatio: centerDistance <= state.settings.warningDistance ? 1 : 0,
    triggered: centerDistance <= state.settings.warningDistance,
  };
}

async function sampleCalibrationPoint(slot) {
  if (!state.stream) {
    elements.quality.textContent = '先打开摄像头';
    return;
  }
  if (!state.backendReady) {
    elements.quality.textContent = '先连接深度后端';
    return;
  }
  if (state.busy) {
    elements.quality.textContent = '当前帧处理中';
    return;
  }

  const distanceInput = slot === 'a' ? elements.calibrationDistanceA : elements.calibrationDistanceB;
  const knownDistance = Number(distanceInput.value);
  if (!Number.isFinite(knownDistance) || knownDistance <= 0) {
    elements.quality.textContent = '校准距离无效';
    return;
  }

  const wasRunning = state.running;
  setLive(false);
  state.busy = true;
  setCalibrationRaw(slot, '采样中');
  elements.quality.textContent = `采样 ${slot.toUpperCase()} 中`;

  try {
    const samples = [];
    for (let i = 0; i < CALIBRATION_FRAMES; i += 1) {
      const frame = await inferCurrentFrame({ render: i === CALIBRATION_FRAMES - 1 });
      const summary = centerPatchSummary(frame);
      if (Number.isFinite(summary?.median)) {
        samples.push(summary.median);
      }
      await wait(20);
    }

    const summary = robustSummary(samples);
    if (samples.length < CALIBRATION_MIN_VALID_FRAMES || !summary || !Number.isFinite(summary.median)) {
      throw new Error('中心区域没有有效深度');
    }

    state.calibration[slot] = {
      knownDistance,
      raw: summary.median,
      mad: summary.mad,
      frames: samples.length,
    };
    setCalibrationRaw(slot, `${summary.median.toFixed(3)} / MAD ${summary.mad.toFixed(3)}`);
    fitTwoPointCalibration();
  } catch (error) {
    elements.quality.textContent = `采样失败: ${error.message}`;
    setCalibrationRaw(slot, '失败');
  } finally {
    state.busy = false;
    if (wasRunning) setLive(true);
  }
}

function fitTwoPointCalibration() {
  const a = state.calibration.a;
  const b = state.calibration.b;
  if (!a || !b) {
    elements.calibrationStatus.textContent = '等待两个点';
    elements.scale.textContent = '--';
    state.calibration.model = null;
    return;
  }

  const rawDelta = b.raw - a.raw;
  if (!Number.isFinite(rawDelta) || Math.abs(rawDelta) < CALIBRATION_MIN_RAW_DELTA) {
    elements.calibrationStatus.textContent = '两点 raw 过近';
    elements.scale.textContent = '--';
    state.calibration.model = null;
    return;
  }

  const scale = (b.knownDistance - a.knownDistance) / rawDelta;
  const offset = a.knownDistance - scale * a.raw;
  if (!Number.isFinite(scale) || !Number.isFinite(offset)) {
    elements.calibrationStatus.textContent = '校准失败';
    elements.scale.textContent = '--';
    state.calibration.model = null;
    return;
  }

  state.calibration.model = {
    scale,
    offset,
    minRaw: Math.min(a.raw, b.raw),
    maxRaw: Math.max(a.raw, b.raw),
    minDistance: Math.min(a.knownDistance, b.knownDistance),
    maxDistance: Math.max(a.knownDistance, b.knownDistance),
  };
  elements.calibrationStatus.textContent = `A ${a.knownDistance.toFixed(2)}m / B ${b.knownDistance.toFixed(2)}m`;
  elements.scale.textContent = `Z = ${scale.toFixed(4)}*raw ${offset >= 0 ? '+' : '-'} ${Math.abs(offset).toFixed(4)}`;
}

function clearCalibration() {
  state.calibration.a = null;
  state.calibration.b = null;
  state.calibration.model = null;
  resetTemporalFilters();
  elements.rawA.textContent = 'raw --';
  elements.rawB.textContent = 'raw --';
  elements.calibrationStatus.textContent = '未校准';
  if (activeFusionModel()) {
    renderFusionStatus();
  } else {
    elements.scale.textContent = '--';
  }
}

function calibratedDistance(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return null;
  const model = state.calibration.model || activeFusionModel();
  if (!model) return raw;
  const value = model.scale * raw + model.offset;
  return Number.isFinite(value) && value > 0 ? value : null;
}

function activeFusionModel() {
  const model = state.fusion.model;
  if (!model || !state.fusion.enabled) return null;
  if (model.backendBase !== state.settings.backendBase) return null;
  return model;
}

function rememberCenterRaw(raw) {
  if (!Number.isFinite(raw) || raw <= 0) return;
  const maxWindow = Math.max(...Object.values(FILTER_WINDOWS));
  state.centerRawHistory.push(raw);
  if (state.centerRawHistory.length > maxWindow) {
    state.centerRawHistory.splice(0, state.centerRawHistory.length - maxWindow);
  }
}

function filteredCenterRaw() {
  const windowSize = FILTER_WINDOWS[state.settings.stabilityMode] || 1;
  const values = state.centerRawHistory.slice(-windowSize);
  const summary = robustSummary(values);
  return summary?.median ?? null;
}

function filteredWarning(warning) {
  if (!warning) return null;
  const maxWindow = Math.max(...Object.values(FILTER_WINDOWS));
  state.warningHistory.push(warning);
  if (state.warningHistory.length > maxWindow) {
    state.warningHistory.splice(0, state.warningHistory.length - maxWindow);
  }

  const windowSize = FILTER_WINDOWS[state.settings.stabilityMode] || 1;
  const recent = state.warningHistory.slice(-windowSize);
  const zoneValues = recent
    .map((item) => item.zonePercentile)
    .filter((value) => Number.isFinite(value) && value > 0);
  const ratioValues = recent
    .map((item) => item.nearRatio)
    .filter((value) => Number.isFinite(value));
  const zonePercentile = robustSummary(zoneValues)?.median ?? warning.zonePercentile;
  const nearRatio = robustSummary(ratioValues)?.median ?? warning.nearRatio;

  return {
    ...warning,
    zonePercentile,
    nearRatio,
    triggered: Number.isFinite(zonePercentile)
      && zonePercentile <= state.settings.warningDistance
      && nearRatio > 0,
  };
}

function resetTemporalFilters() {
  state.centerRawHistory = [];
  state.warningHistory = [];
}

function centerPatchSummary(frame) {
  if (!frame?.data?.length) return null;
  const patch = centerPatch(frame.width, frame.height, CENTER_PATCH_FRACTION);
  const values = [];
  for (let y = patch.y0; y < patch.y1; y += 1) {
    const row = y * frame.width;
    for (let x = patch.x0; x < patch.x1; x += 1) {
      const value = frame.data[row + x];
      if (Number.isFinite(value) && value > 0) values.push(value);
    }
  }
  return robustSummary(values);
}

function centerPatch(width, height, fraction) {
  const size = Math.max(3, Math.round(Math.min(width, height) * fraction));
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  const half = Math.floor(size / 2);
  return {
    x0: Math.max(0, cx - half),
    y0: Math.max(0, cy - half),
    x1: Math.min(width, cx + half + 1),
    y1: Math.min(height, cy + half + 1),
  };
}

function centerRoi(width, height, fraction) {
  const roiW = Math.max(1, Math.round(width * fraction));
  const roiH = Math.max(1, Math.round(height * fraction));
  const x0 = Math.floor((width - roiW) / 2);
  const y0 = Math.floor((height - roiH) / 2);
  return { x0, y0, x1: x0 + roiW, y1: y0 + roiH };
}

function robustSummary(values) {
  const valid = values.filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  if (!valid.length) return null;
  const med = median(valid);
  const deviations = valid.map((value) => Math.abs(value - med)).sort((a, b) => a - b);
  const mad = median(deviations);
  const threshold = Math.max(mad * 2.5, 1e-6);
  const trimmed = valid.filter((value) => Math.abs(value - med) <= threshold);
  const finalValues = trimmed.length ? trimmed : valid;
  const finalMedian = median(finalValues);
  return {
    count: finalValues.length,
    median: finalMedian,
    mad: median(finalValues.map((value) => Math.abs(value - finalMedian)).sort((a, b) => a - b)),
  };
}

function sampledPercentileRange(data) {
  const sample = sampledFiniteValues(data, 4096);
  if (!sample.length) return { near: 0, far: 1 };
  sample.sort((a, b) => a - b);
  const near = percentileSorted(sample, 2);
  const far = percentileSorted(sample, 98);
  if (!Number.isFinite(near) || !Number.isFinite(far) || Math.abs(far - near) < 1e-6) {
    return sampledRange(data);
  }
  return { near, far };
}

function sampledRange(data) {
  let min = Infinity;
  let max = -Infinity;
  const stride = Math.max(1, Math.floor(data.length / 4096));
  for (let i = 0; i < data.length; i += stride) {
    const value = data[i];
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || Math.abs(max - min) < 1e-6) {
    return { min: 0, max: 1, near: 0, far: 1 };
  }
  return { min, max, near: min, far: max };
}

function sampledFiniteValues(data, target) {
  const values = [];
  const stride = Math.max(1, Math.floor(data.length / target));
  for (let i = 0; i < data.length; i += stride) {
    const value = data[i];
    if (Number.isFinite(value) && value > 0) values.push(value);
  }
  return values;
}

function percentile(values, percent) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return percentileSorted(sorted, percent);
}

function percentileSorted(sorted, percent) {
  if (!sorted.length) return null;
  const index = Math.round((clamp(percent, 0, 100) / 100) * (sorted.length - 1));
  return sorted[Math.max(0, Math.min(sorted.length - 1, index))];
}

function median(sorted) {
  if (!sorted.length) return null;
  return sorted[Math.floor(sorted.length / 2)];
}

function heatColor(t) {
  const stops = [
    [0, [255, 52, 66]],
    [0.22, [255, 145, 52]],
    [0.44, [251, 222, 71]],
    [0.66, [45, 196, 139]],
    [1, [42, 110, 224]],
  ];
  for (let i = 0; i < stops.length - 1; i += 1) {
    const [startT, start] = stops[i];
    const [endT, end] = stops[i + 1];
    if (t >= startT && t <= endT) {
      const local = (t - startT) / Math.max(1e-6, endT - startT);
      return [
        Math.round(start[0] + (end[0] - start[0]) * local),
        Math.round(start[1] + (end[1] - start[1]) * local),
        Math.round(start[2] + (end[2] - start[2]) * local),
      ];
    }
  }
  return stops[stops.length - 1][1];
}

function updateWarningSettings() {
  const threshold = Number(elements.warningDistance.value);
  state.settings.warningDistance = Number.isFinite(threshold) ? Math.max(0.2, threshold) : WARNING_DISTANCE_M;
  const roiPercent = 8;
  elements.warningRoi.style.left = `${(100 - roiPercent) / 2}%`;
  elements.warningRoi.style.top = `${(100 - roiPercent) / 2}%`;
  elements.warningRoi.style.width = `${roiPercent}%`;
  elements.warningRoi.style.height = `${roiPercent}%`;
  elements.warningDetails.textContent = `中心准星距离低于 ${state.settings.warningDistance.toFixed(1)}m 时触发`;
}

function updatePerformanceSettings() {
  const longEdge = Number(elements.captureSizeSelect.value);
  const targetFps = Number(elements.targetFpsSelect.value);
  const previousLongEdge = state.settings.captureLongEdge;
  const previousStabilityMode = state.settings.stabilityMode;
  state.settings.captureLongEdge = Number.isFinite(longEdge) ? longEdge : DEFAULT_CAPTURE_LONG_EDGE;
  state.settings.targetFps = Number.isFinite(targetFps) ? targetFps : DEFAULT_TARGET_FPS;
  state.settings.stabilityMode = elements.stabilitySelect.value || 'balanced';
  if (previousLongEdge !== state.settings.captureLongEdge) {
    clearCalibration();
    resetFusionCalibration('推理尺寸已变更，等待重新拟合');
  }
  if (previousStabilityMode !== state.settings.stabilityMode) {
    resetTemporalFilters();
  }
  const windowSize = FILTER_WINDOWS[state.settings.stabilityMode] || 1;
  const stabilityText = windowSize > 1 ? `${windowSize}帧中位` : '即时';
  elements.performanceNote.textContent = `${state.settings.captureLongEdge}px / ${state.settings.targetFps}fps / ${stabilityText}`;
}

function updateFusionSettings() {
  const seconds = Number(elements.fusionInterval.value);
  state.fusion.intervalMs = Number.isFinite(seconds)
    ? Math.max(1000, Math.min(10000, seconds * 1000))
    : DEFAULT_FUSION_INTERVAL_MS;
  state.fusion.referenceBase = normalizeBackendBase(elements.referenceBackendUrl.value || DEFAULT_REFERENCE_BACKEND_BASE);
  elements.referenceBackendUrl.value = state.fusion.referenceBase;
  elements.fusionToggleButton.textContent = state.fusion.enabled ? '暂停融合' : '启用融合';
  elements.fusionToggleButton.classList.toggle('is-active', state.fusion.enabled);
  renderFusionStatus();
}

function updateActionState() {
  const ready = Boolean(state.stream && state.backendReady);
  elements.liveButton.disabled = !ready;
  elements.singleReadButton.disabled = !ready || state.running;
  elements.sampleAButton.disabled = !ready;
  elements.sampleBButton.disabled = !ready;
}

function renderModelInfo(meta) {
  elements.modelInfo.innerHTML = `
    <div><dt>模型</dt><dd>${escapeHtml(meta.model || '--')}</dd></div>
    <div><dt>端点</dt><dd>${escapeHtml(meta.endpoint || state.settings.backendBase || '--')}</dd></div>
    <div><dt>分辨率</dt><dd>${escapeHtml(formatResolution(meta))}</dd></div>
    <div><dt>mask</dt><dd>${Number.isFinite(meta.mask_fraction) ? `${Math.round(meta.mask_fraction * 100)}%` : '--'}</dd></div>
  `;
}

function resetFusionCalibration(message = '') {
  state.fusion.history = [];
  state.fusion.model = null;
  state.fusion.rmse = null;
  renderFusionStatus(message);
  if (!state.calibration.model) {
    elements.scale.textContent = '--';
  }
}

function renderFusionStatus(message = '') {
  elements.fusionToggleButton.textContent = state.fusion.enabled ? '暂停融合' : '启用融合';
  elements.fusionToggleButton.classList.toggle('is-active', state.fusion.enabled);
  elements.fusionToggleButton.disabled = false;

  if (normalizeBackendBase(state.fusion.referenceBase) === normalizeBackendBase(state.settings.backendBase)) {
    elements.fusionToggleButton.textContent = '无需融合';
    elements.fusionToggleButton.classList.remove('is-active');
    elements.fusionToggleButton.disabled = true;
    elements.fusionStatus.textContent = '当前主后端就是 MoGe-2，直接使用纯 MoGe-2 输出。';
    setFusionBadge('纯 MoGe-2', 'ok');
    if (!state.calibration.model) {
      elements.scale.textContent = '--';
    }
    return;
  }
  if (!state.fusion.enabled) {
    elements.fusionStatus.textContent = message || '融合已暂停';
    setFusionBadge('融合暂停', 'pending');
    return;
  }
  if (message) {
    elements.fusionStatus.textContent = message;
    setFusionBadge(message.includes('不可用') || message.includes('失败') ? '融合异常' : '融合检测中', message.includes('不可用') || message.includes('失败') ? 'error' : 'pending');
    return;
  }
  if (!state.fusion.referenceReady) {
    elements.fusionStatus.textContent = `等待参考后端 ${state.fusion.referenceBase}`;
    setFusionBadge('融合待机', 'pending');
    return;
  }
  if (!state.fusion.model) {
    elements.fusionStatus.textContent = `参考 ${state.fusion.referenceMeta?.model || 'MoGe-2'} 已连接，等待同帧拟合`;
    setFusionBadge('融合待拟合', 'pending');
    return;
  }

  const model = state.fusion.model;
  const offsetText = `${model.offset >= 0 ? '+' : '-'} ${Math.abs(model.offset).toFixed(4)}`;
  elements.fusionStatus.textContent = `生效 Z=${model.scale.toFixed(4)}*fast ${offsetText}，RMSE ${state.fusion.rmse?.toFixed(2) || '--'}m，样本 ${model.count}`;
  setFusionBadge('融合生效', 'ok');
  if (!state.calibration.model) {
    elements.scale.textContent = `fusion Z=${model.scale.toFixed(4)}*raw ${offsetText}`;
  }
}

function formatResolution(meta) {
  const current = meta.last_width && meta.last_height ? `${meta.last_width}x${meta.last_height}` : '--';
  const longEdge = meta.long_edge ? `long ${meta.long_edge}` : 'long --';
  const level = meta.resolution_level ? `level ${meta.resolution_level}` : 'level --';
  return `${current} / ${longEdge} / ${level}`;
}

async function lockVideoTrackSettings(stream) {
  const track = stream?.getVideoTracks?.()[0];
  if (!track?.applyConstraints) return;
  const capabilities = track.getCapabilities?.() || {};
  const desired = {};
  if (capabilities.focusMode?.includes('continuous')) desired.focusMode = 'continuous';
  if (capabilities.exposureMode?.includes('continuous')) desired.exposureMode = 'continuous';
  if (capabilities.whiteBalanceMode?.includes('continuous')) desired.whiteBalanceMode = 'continuous';
  if (!Object.keys(desired).length) return;
  try {
    await track.applyConstraints(desired);
  } catch {
    // Some browser camera drivers report capabilities they cannot apply.
  }
}

function stopStream() {
  if (!state.stream) return;
  state.stream.getTracks().forEach((track) => track.stop());
  state.stream = null;
  setCameraStatus('未打开摄像头');
  updateActionState();
}

function toggleOverlay() {
  state.overlayVisible = !state.overlayVisible;
  if (!state.overlayVisible && state.pureHeatmap) {
    state.pureHeatmap = false;
    elements.viewport.classList.remove('is-heatmap-only');
    elements.heatmapModeButton.textContent = '纯热力图';
    elements.heatmapModeButton.classList.remove('is-active');
  }
  elements.depthCanvas.classList.toggle('hidden-depth', !state.overlayVisible);
  elements.overlayButton.textContent = state.overlayVisible ? '隐藏热力图' : '显示热力图';
  if (state.overlayVisible && state.latestFrame) {
    drawDepthMap(state.latestFrame);
  }
}

function toggleHeatmapMode() {
  state.pureHeatmap = !state.pureHeatmap;
  elements.viewport.classList.toggle('is-heatmap-only', state.pureHeatmap);
  elements.heatmapModeButton.textContent = state.pureHeatmap ? '显示相机' : '纯热力图';
  elements.heatmapModeButton.classList.toggle('is-active', state.pureHeatmap);
  if (state.pureHeatmap && !state.overlayVisible) {
    state.overlayVisible = true;
    elements.depthCanvas.classList.remove('hidden-depth');
    elements.overlayButton.textContent = '隐藏热力图';
  }
  if (state.latestFrame) {
    drawDepthMap(state.latestFrame);
  }
}

function recordTick() {
  const now = performance.now();
  state.tickTimes.push(now);
  state.tickTimes = state.tickTimes.filter((time) => now - time <= 1000);
  elements.rate.textContent = `${state.tickTimes.length} fps`;
}

function setCalibrationRaw(slot, value) {
  const target = slot === 'a' ? elements.rawA : elements.rawB;
  target.textContent = value.startsWith?.('raw') ? value : `raw ${value}`;
}

function setCameraStatus(message, tone = '') {
  elements.cameraStatus.textContent = message;
  elements.cameraStatus.dataset.tone = tone;
}

function setBackendStatus(message) {
  elements.backendStatus.textContent = message;
}

function setBackendBadge(message, tone = '') {
  elements.backendBadge.textContent = message;
  elements.backendBadge.dataset.tone = tone;
}

function setFusionBadge(message, tone = '') {
  elements.fusionBadge.textContent = message;
  elements.fusionBadge.dataset.tone = tone;
}

function normalizeBackendBase(value) {
  const trimmed = String(value || DEFAULT_BACKEND_BASE).trim().replace(/\/+$/, '');
  return trimmed || DEFAULT_BACKEND_BASE;
}

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return '--';
  if (meters < 1) return `${Math.round(meters * 100)} cm`;
  return `${meters.toFixed(2)} m`;
}

function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}
