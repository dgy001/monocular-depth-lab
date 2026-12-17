import {
  DepthProxyAdapter,
  TemporalDepthStabilizer,
  estimateGlobalMotion,
  trackFeatureMotion,
} from "./depth-adapters.js";

const elements = {
  video: document.querySelector("#cameraVideo"),
  sourceCanvas: document.querySelector("#sourceCanvas"),
  rawCanvas: document.querySelector("#rawDepthCanvas"),
  stableCanvas: document.querySelector("#stableDepthCanvas"),
  geometryCanvas: document.querySelector("#geometryCanvas"),
  cameraButton: document.querySelector("#cameraButton"),
  syntheticButton: document.querySelector("#syntheticButton"),
  motionViewButton: document.querySelector("#motionViewButton"),
  pointViewButton: document.querySelector("#pointViewButton"),
  geometryTitle: document.querySelector("#geometryTitle"),
  statusDot: document.querySelector("#statusDot"),
  statusText: document.querySelector("#statusText"),
  inputModeLabel: document.querySelector("#inputModeLabel"),
  fpsValue: document.querySelector("#fpsValue"),
  rawFlickerValue: document.querySelector("#rawFlickerValue"),
  stableFlickerValue: document.querySelector("#stableFlickerValue"),
  gainValue: document.querySelector("#gainValue"),
  rawFlickerBar: document.querySelector("#rawFlickerBar"),
  stableFlickerBar: document.querySelector("#stableFlickerBar"),
  smoothingSlider: document.querySelector("#smoothingSlider"),
  smoothingValue: document.querySelector("#smoothingValue"),
  resolutionSelect: document.querySelector("#resolutionSelect"),
  flowValue: document.querySelector("#flowValue"),
  trackValue: document.querySelector("#trackValue"),
  trendValue: document.querySelector("#trendValue"),
};

const ctx = {
  source: elements.sourceCanvas.getContext("2d", { willReadFrequently: true }),
  raw: elements.rawCanvas.getContext("2d"),
  stable: elements.stableCanvas.getContext("2d"),
  geometry: elements.geometryCanvas.getContext("2d"),
};

const state = {
  width: 192,
  height: 108,
  running: false,
  mode: "idle",
  view: "motion",
  stream: null,
  adapter: null,
  stabilizer: null,
  prevGray: null,
  fps: 0,
  lastFrameTime: performance.now(),
  smoothing: 0.72,
  frameId: 0,
  cameraPath: [{ x: 0, y: 0, z: 0 }],
  cameraPose: { x: 0, y: 0, z: 0 },
  latestDepth: null,
  latestTracks: [],
  latestMotion: { dx: 0, dy: 0, quality: 0 },
};

configurePipeline(state.width, state.height);
bindEvents();
drawIdleState();

function bindEvents() {
  elements.cameraButton.addEventListener("click", () => {
    startCamera().catch((error) => {
      setStatus("error", "摄像头不可用，已切换合成场景");
      console.error(error);
      startSynthetic();
    });
  });

  elements.syntheticButton.addEventListener("click", () => {
    startSynthetic();
  });

  elements.motionViewButton.addEventListener("click", () => setGeometryView("motion"));
  elements.pointViewButton.addEventListener("click", () => setGeometryView("point"));

  elements.smoothingSlider.addEventListener("input", () => {
    state.smoothing = Number(elements.smoothingSlider.value) / 100;
    elements.smoothingValue.textContent = `${elements.smoothingSlider.value}%`;
  });

  elements.resolutionSelect.addEventListener("change", () => {
    const [width, height] = elements.resolutionSelect.value.split("x").map(Number);
    configurePipeline(width, height);
  });
}

async function startCamera() {
  stopStream();
  const stream = await navigator.mediaDevices.getUserMedia({
    video: {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 60 },
      facingMode: "environment",
    },
    audio: false,
  });

  elements.video.srcObject = stream;
  await elements.video.play();
  state.stream = stream;
  state.mode = "camera";
  elements.inputModeLabel.textContent = "camera";
  setStatus("live", "摄像头实时运行");
  startLoop();
}

function startSynthetic() {
  stopStream();
  state.mode = "synthetic";
  elements.inputModeLabel.textContent = "synthetic";
  setStatus("live", "合成场景实时运行");
  startLoop();
}

function startLoop() {
  if (state.running) return;
  state.running = true;
  state.lastFrameTime = performance.now();
  state.stabilizer.reset();
  state.prevGray = null;
  state.cameraPath = [{ x: 0, y: 0, z: 0 }];
  state.cameraPose = { x: 0, y: 0, z: 0 };
  requestAnimationFrame(processFrame);
}

function stopStream() {
  if (!state.stream) return;
  for (const track of state.stream.getTracks()) {
    track.stop();
  }
  state.stream = null;
}

function configurePipeline(width, height) {
  state.width = width;
  state.height = height;
  for (const canvas of [elements.sourceCanvas, elements.rawCanvas, elements.stableCanvas]) {
    canvas.width = width;
    canvas.height = height;
  }
  state.adapter = new DepthProxyAdapter(width, height);
  state.stabilizer = new TemporalDepthStabilizer(width, height);
  state.prevGray = null;
  state.latestDepth = null;
  state.frameId = 0;
  drawIdleState();
}

function processFrame(now) {
  if (!state.running) return;

  const elapsed = Math.max(1, now - state.lastFrameTime);
  state.lastFrameTime = now;
  const instantFps = 1000 / elapsed;
  state.fps = state.fps === 0 ? instantFps : state.fps * 0.88 + instantFps * 0.12;

  drawInputFrame(now);
  const frame = ctx.source.getImageData(0, 0, state.width, state.height);
  const inference = state.adapter.infer(frame.data);
  const motion = estimateGlobalMotion(state.prevGray, inference.gray, state.width, state.height);
  const stable = state.stabilizer.stabilize(
    inference.depth,
    inference.gray,
    motion,
    state.smoothing,
  );
  const tracks = trackFeatureMotion(
    state.prevGray,
    inference.gray,
    state.width,
    state.height,
    motion,
    stable.depth,
  );

  state.latestDepth = stable.depth;
  state.latestTracks = tracks;
  state.latestMotion = motion;
  updateCameraTrend(tracks, motion);
  renderDepth(ctx.raw, inference.depth, state.width, state.height, false);
  renderDepth(ctx.stable, stable.depth, state.width, state.height, true);
  renderGeometry(now, stable.depth, tracks, motion);
  updateMetrics(stable, tracks, motion);

  if (!state.prevGray || state.prevGray.length !== inference.gray.length) {
    state.prevGray = new Float32Array(inference.gray.length);
  }
  state.prevGray.set(inference.gray);
  state.frameId += 1;
  requestAnimationFrame(processFrame);
}

function drawInputFrame(now) {
  const { width, height } = state;

  if (state.mode === "camera" && elements.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
    const videoRatio = elements.video.videoWidth / Math.max(1, elements.video.videoHeight);
    const canvasRatio = width / height;
    let sx = 0;
    let sy = 0;
    let sw = elements.video.videoWidth;
    let sh = elements.video.videoHeight;

    if (videoRatio > canvasRatio) {
      sw = sh * canvasRatio;
      sx = (elements.video.videoWidth - sw) / 2;
    } else {
      sh = sw / canvasRatio;
      sy = (elements.video.videoHeight - sh) / 2;
    }

    ctx.source.drawImage(elements.video, sx, sy, sw, sh, 0, 0, width, height);
    return;
  }

  drawSyntheticScene(ctx.source, width, height, now * 0.001);
}

function drawSyntheticScene(target, width, height, time) {
  const horizon = height * 0.42;
  const walkerX = width * (0.5 + Math.sin(time * 0.85) * 0.23);
  const walkerY = height * 0.58 + Math.sin(time * 1.4) * 4;
  const cubeX = width * (0.22 + Math.sin(time * 0.45) * 0.08);
  const cubeY = height * 0.69;

  const sky = target.createLinearGradient(0, 0, 0, height);
  sky.addColorStop(0, "#2a3437");
  sky.addColorStop(0.45, "#16191b");
  sky.addColorStop(1, "#0c0d0d");
  target.fillStyle = sky;
  target.fillRect(0, 0, width, height);

  target.fillStyle = "#2e352f";
  target.beginPath();
  target.moveTo(0, horizon);
  target.lineTo(width, horizon * 0.88);
  target.lineTo(width, height);
  target.lineTo(0, height);
  target.closePath();
  target.fill();

  target.strokeStyle = "rgba(239, 242, 235, 0.18)";
  target.lineWidth = 1;
  for (let i = -6; i <= 6; i += 1) {
    const x = width * 0.5 + i * width * 0.1 + Math.sin(time * 0.7) * 10;
    target.beginPath();
    target.moveTo(width * 0.5, horizon);
    target.lineTo(x, height);
    target.stroke();
  }

  for (let i = 0; i < 7; i += 1) {
    const depth = i / 6;
    const y = horizon + depth * (height - horizon);
    target.strokeStyle = `rgba(239, 242, 235, ${0.06 + depth * 0.14})`;
    target.beginPath();
    target.moveTo(0, y);
    target.lineTo(width, y + Math.sin(time + i) * 2);
    target.stroke();
  }

  target.save();
  target.translate(cubeX, cubeY);
  target.rotate(Math.sin(time * 0.8) * 0.08);
  target.fillStyle = "#d69c55";
  target.fillRect(-width * 0.055, -height * 0.11, width * 0.11, height * 0.16);
  target.fillStyle = "#76514a";
  target.fillRect(-width * 0.041, -height * 0.08, width * 0.082, height * 0.035);
  target.restore();

  target.fillStyle = "#e7dbc2";
  target.beginPath();
  target.ellipse(walkerX, walkerY - height * 0.18, width * 0.04, height * 0.065, 0, 0, Math.PI * 2);
  target.fill();
  target.fillStyle = "#61c4a2";
  target.beginPath();
  target.roundRect(walkerX - width * 0.048, walkerY - height * 0.12, width * 0.096, height * 0.16, 9);
  target.fill();
  target.strokeStyle = "#ef6d64";
  target.lineWidth = Math.max(2, width * 0.012);
  target.beginPath();
  target.moveTo(walkerX - width * 0.03, walkerY + height * 0.02);
  target.lineTo(walkerX - width * 0.065, walkerY + height * 0.13);
  target.moveTo(walkerX + width * 0.03, walkerY + height * 0.02);
  target.lineTo(walkerX + width * 0.055, walkerY + height * 0.13);
  target.stroke();

  target.strokeStyle = "rgba(119, 240, 201, 0.52)";
  target.lineWidth = 2;
  target.beginPath();
  for (let x = 0; x < width; x += 4) {
    const y = height * 0.22 + Math.sin(x * 0.08 + time * 1.8) * height * 0.035;
    if (x === 0) target.moveTo(x, y);
    else target.lineTo(x, y);
  }
  target.stroke();
}

function renderDepth(target, depth, width, height, stable) {
  const image = target.createImageData(width, height);
  let ptr = 0;

  for (let i = 0; i < depth.length; i += 1) {
    const [r, g, b] = colorizeDepth(depth[i], stable);
    image.data[ptr] = r;
    image.data[ptr + 1] = g;
    image.data[ptr + 2] = b;
    image.data[ptr + 3] = 255;
    ptr += 4;
  }

  target.putImageData(image, 0, 0);
}

function renderGeometry(now, depth, tracks, motion) {
  if (state.view === "point") {
    renderPointCloud(now, depth, tracks);
  } else {
    renderMotionView(depth, tracks, motion);
  }
}

function renderMotionView(depth, tracks, motion) {
  const canvas = elements.geometryCanvas;
  const target = ctx.geometry;
  target.clearRect(0, 0, canvas.width, canvas.height);

  const bg = target.createLinearGradient(0, 0, canvas.width, canvas.height);
  bg.addColorStop(0, "#111416");
  bg.addColorStop(1, "#090a0a");
  target.fillStyle = bg;
  target.fillRect(0, 0, canvas.width, canvas.height);

  drawDepthBackdrop(target, depth, canvas.width, canvas.height);
  target.save();
  target.scale(canvas.width / state.width, canvas.height / state.height);
  target.lineCap = "round";

  for (const track of tracks) {
    const magnitude = Math.hypot(track.dx, track.dy);
    if (magnitude < 0.8) continue;
    const alpha = Math.max(0.26, Math.min(0.9, 0.25 + magnitude * 0.07));
    target.strokeStyle = `rgba(119, 240, 201, ${alpha})`;
    target.lineWidth = 1.15;
    target.beginPath();
    target.moveTo(track.x, track.y);
    target.lineTo(track.toX, track.toY);
    target.stroke();

    target.fillStyle = `rgba(240, 180, 93, ${alpha})`;
    target.beginPath();
    target.arc(track.toX, track.toY, 1.35, 0, Math.PI * 2);
    target.fill();
  }

  target.restore();
  drawCameraPath(target, canvas.width, canvas.height);
  drawFlowCompass(target, canvas.width, canvas.height, motion);
}

function drawDepthBackdrop(target, depth, width, height) {
  const image = target.createImageData(state.width, state.height);
  let ptr = 0;
  for (let i = 0; i < depth.length; i += 1) {
    const [r, g, b] = colorizeDepth(depth[i], true);
    image.data[ptr] = Math.floor(r * 0.44);
    image.data[ptr + 1] = Math.floor(g * 0.44);
    image.data[ptr + 2] = Math.floor(b * 0.44);
    image.data[ptr + 3] = 180;
    ptr += 4;
  }
  const scratch = new OffscreenCanvas(state.width, state.height);
  const scratchCtx = scratch.getContext("2d");
  scratchCtx.putImageData(image, 0, 0);
  target.imageSmoothingEnabled = true;
  target.drawImage(scratch, 0, 0, width, height);
}

function renderPointCloud(now, depth, tracks) {
  const canvas = elements.geometryCanvas;
  const target = ctx.geometry;
  target.clearRect(0, 0, canvas.width, canvas.height);
  target.fillStyle = "#080909";
  target.fillRect(0, 0, canvas.width, canvas.height);

  const yaw = Math.sin(now * 0.00035) * 0.22 + state.cameraPose.x * 0.05;
  const pitch = -0.48;
  const points = [];
  const step = state.width >= 240 ? 4 : 3;

  for (let y = 1; y < state.height - 1; y += step) {
    for (let x = 1; x < state.width - 1; x += step) {
      const d = depth[y * state.width + x];
      const z = 1.45 - d * 1.02;
      const px = ((x / state.width) - 0.5) * 2.1 * z;
      const py = ((y / state.height) - 0.5) * 1.18 * z;
      const rx = px * Math.cos(yaw) - z * Math.sin(yaw);
      const rz = px * Math.sin(yaw) + z * Math.cos(yaw);
      const ry = py * Math.cos(pitch) - rz * Math.sin(pitch);
      const pz = py * Math.sin(pitch) + rz * Math.cos(pitch);
      const scale = 260 / (1.2 + pz);
      points.push({
        x: canvas.width * 0.5 + rx * scale,
        y: canvas.height * 0.55 + ry * scale,
        z: pz,
        d,
      });
    }
  }

  points.sort((a, b) => b.z - a.z);
  for (const point of points) {
    const [r, g, b] = colorizeDepth(point.d, true);
    const alpha = Math.max(0.22, Math.min(0.9, 1.1 - point.z * 0.25));
    target.fillStyle = `rgba(${r}, ${g}, ${b}, ${alpha})`;
    target.fillRect(point.x, point.y, 2, 2);
  }

  target.strokeStyle = "rgba(239, 242, 235, 0.12)";
  target.lineWidth = 1;
  for (let i = 0; i < 5; i += 1) {
    const y = canvas.height * (0.28 + i * 0.12);
    target.beginPath();
    target.moveTo(canvas.width * 0.12, y);
    target.lineTo(canvas.width * 0.88, y + i * 8);
    target.stroke();
  }

  drawCameraPath(target, canvas.width, canvas.height);
  drawTrackConstellation(target, tracks, canvas.width, canvas.height);
}

function drawTrackConstellation(target, tracks, width, height) {
  target.save();
  target.translate(width - 132, height - 108);
  target.fillStyle = "rgba(239, 242, 235, 0.08)";
  target.fillRect(0, 0, 104, 78);
  target.strokeStyle = "rgba(119, 240, 201, 0.48)";
  for (const track of tracks.slice(0, 34)) {
    target.beginPath();
    target.moveTo(track.x * 0.18, track.y * 0.18);
    target.lineTo(track.toX * 0.18, track.toY * 0.18);
    target.stroke();
  }
  target.restore();
}

function drawCameraPath(target, width, height) {
  const path = state.cameraPath;
  if (path.length < 2) return;

  target.save();
  target.translate(34, height - 86);
  target.fillStyle = "rgba(8, 9, 9, 0.58)";
  target.fillRect(-12, -18, 154, 76);
  target.strokeStyle = "rgba(239, 242, 235, 0.12)";
  target.strokeRect(-12, -18, 154, 76);
  target.strokeStyle = "rgba(78, 208, 164, 0.82)";
  target.lineWidth = 2;
  target.beginPath();

  for (let i = 0; i < path.length; i += 1) {
    const p = path[i];
    const x = 64 + p.x * 24;
    const y = 28 + p.y * 24 - p.z * 16;
    if (i === 0) target.moveTo(x, y);
    else target.lineTo(x, y);
  }
  target.stroke();

  const tail = path[path.length - 1];
  target.fillStyle = "#f0b45d";
  target.beginPath();
  target.arc(64 + tail.x * 24, 28 + tail.y * 24 - tail.z * 16, 4, 0, Math.PI * 2);
  target.fill();
  target.restore();
}

function drawFlowCompass(target, width, height, motion) {
  const x = width - 74;
  const y = 74;
  target.save();
  target.translate(x, y);
  target.fillStyle = "rgba(8, 9, 9, 0.56)";
  target.beginPath();
  target.arc(0, 0, 45, 0, Math.PI * 2);
  target.fill();
  target.strokeStyle = "rgba(239, 242, 235, 0.13)";
  target.stroke();
  target.strokeStyle = "rgba(240, 180, 93, 0.9)";
  target.lineWidth = 3;
  target.beginPath();
  target.moveTo(0, 0);
  target.lineTo(motion.dx * 4.2, motion.dy * 4.2);
  target.stroke();
  target.fillStyle = "#f0b45d";
  target.beginPath();
  target.arc(motion.dx * 4.2, motion.dy * 4.2, 4, 0, Math.PI * 2);
  target.fill();
  target.restore();
}

function updateCameraTrend(tracks, motion) {
  if (!tracks.length) return;

  const centerX = state.width * 0.5;
  const centerY = state.height * 0.5;
  let avgDx = 0;
  let avgDy = 0;
  let divergence = 0;
  let rotation = 0;
  let count = 0;

  for (const track of tracks) {
    avgDx += track.dx;
    avgDy += track.dy;
    const rx = track.x - centerX;
    const ry = track.y - centerY;
    const r2 = rx * rx + ry * ry;
    if (r2 > 80) {
      divergence += (track.dx * rx + track.dy * ry) / r2;
      rotation += (track.dx * ry - track.dy * rx) / r2;
      count += 1;
    }
  }

  avgDx /= tracks.length;
  avgDy /= tracks.length;
  divergence /= Math.max(1, count);
  rotation /= Math.max(1, count);

  state.cameraPose.x = state.cameraPose.x * 0.9 - avgDx * 0.013;
  state.cameraPose.y = state.cameraPose.y * 0.9 - avgDy * 0.013;
  state.cameraPose.z = state.cameraPose.z * 0.88 + divergence * 5.5 - Math.abs(rotation) * 1.2;
  const last = state.cameraPath[state.cameraPath.length - 1];
  state.cameraPath.push({
    x: last.x - avgDx * 0.018,
    y: last.y - avgDy * 0.018,
    z: last.z + divergence * 3.6,
  });

  if (state.cameraPath.length > 130) {
    state.cameraPath.shift();
  }
}

function updateMetrics(stable, tracks, motion) {
  const raw = stable.rawFlicker;
  const filtered = stable.stableFlicker;
  const gain = raw > 0.0001 ? Math.max(0, (1 - filtered / raw) * 100) : 0;

  elements.fpsValue.textContent = state.fps.toFixed(1);
  elements.rawFlickerValue.textContent = raw.toFixed(3);
  elements.stableFlickerValue.textContent = filtered.toFixed(3);
  elements.gainValue.textContent = `${gain.toFixed(0)}%`;
  elements.rawFlickerBar.style.width = `${Math.min(100, raw * 280)}%`;
  elements.stableFlickerBar.style.width = `${Math.min(100, filtered * 280)}%`;
  elements.flowValue.textContent = `dx ${motion.dx.toFixed(1)} / dy ${motion.dy.toFixed(1)}`;
  elements.trackValue.textContent = `${tracks.length}`;
  elements.trendValue.textContent = describeTrend(tracks);
}

function describeTrend(tracks) {
  if (tracks.length < 8) return "特征不足";

  let avgDx = 0;
  let avgDy = 0;
  let divergence = 0;
  let count = 0;
  const cx = state.width * 0.5;
  const cy = state.height * 0.5;

  for (const track of tracks) {
    avgDx += track.dx;
    avgDy += track.dy;
    const rx = track.x - cx;
    const ry = track.y - cy;
    const r2 = rx * rx + ry * ry;
    if (r2 > 80) {
      divergence += (track.dx * rx + track.dy * ry) / r2;
      count += 1;
    }
  }

  avgDx /= tracks.length;
  avgDy /= tracks.length;
  divergence /= Math.max(1, count);

  if (divergence > 0.022) return "前进 / 放大";
  if (divergence < -0.022) return "后退 / 缩小";
  if (Math.abs(avgDx) > Math.abs(avgDy) && Math.abs(avgDx) > 1.2) {
    return avgDx > 0 ? "向右平移" : "向左平移";
  }
  if (Math.abs(avgDy) > 1.2) return avgDy > 0 ? "向下俯移" : "向上仰移";
  return "局部运动";
}

function setGeometryView(view) {
  state.view = view;
  elements.motionViewButton.classList.toggle("active", view === "motion");
  elements.pointViewButton.classList.toggle("active", view === "point");
  elements.geometryTitle.textContent = view === "motion" ? "稀疏运动与相机趋势" : "相对深度点云预览";
  if (state.latestDepth) {
    renderGeometry(performance.now(), state.latestDepth, state.latestTracks, state.latestMotion);
  }
}

function setStatus(kind, text) {
  elements.statusDot.classList.toggle("live", kind === "live");
  elements.statusDot.classList.toggle("error", kind === "error");
  elements.statusText.textContent = text;
}

function drawIdleState() {
  for (const canvas of [elements.sourceCanvas, elements.rawCanvas, elements.stableCanvas]) {
    const target = canvas.getContext("2d");
    target.fillStyle = "#080909";
    target.fillRect(0, 0, canvas.width, canvas.height);
    target.strokeStyle = "rgba(239, 242, 235, 0.12)";
    target.strokeRect(0.5, 0.5, canvas.width - 1, canvas.height - 1);
  }
  ctx.geometry.fillStyle = "#080909";
  ctx.geometry.fillRect(0, 0, elements.geometryCanvas.width, elements.geometryCanvas.height);
  ctx.geometry.fillStyle = "rgba(239, 242, 235, 0.62)";
  ctx.geometry.font = "16px ui-sans-serif, system-ui";
  ctx.geometry.fillText("启动摄像头或合成场景后开始实时估计", 28, 42);
}

function colorizeDepth(value, stable) {
  const v = Math.max(0, Math.min(1, value));
  const far = [35, 52, 62];
  const mid = stable ? [78, 208, 164] : [93, 170, 192];
  const near = [240, 180, 93];
  const hot = [239, 109, 100];

  if (v < 0.55) {
    const t = smoothstep(0, 0.55, v);
    return mixColor(far, mid, t);
  }
  if (v < 0.84) {
    const t = smoothstep(0.55, 0.84, v);
    return mixColor(mid, near, t);
  }
  const t = smoothstep(0.84, 1, v);
  return mixColor(near, hot, t);
}

function mixColor(a, b, t) {
  return [
    Math.round(a[0] * (1 - t) + b[0] * t),
    Math.round(a[1] * (1 - t) + b[1] * t),
    Math.round(a[2] * (1 - t) + b[2] * t),
  ];
}

function smoothstep(edge0, edge1, value) {
  const t = Math.max(0, Math.min(1, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
