import * as THREE from "./node_modules/three/build/three.module.js";

const ARENA_HALF = 14;
const AMBIENT_TEMP = 28;
const ROUND_SECONDS = 6;
const MAX_LIVE_LOGS = 14;

const ui = {};

const runtime = {
  renderer: null,
  scene: null,
  camera: null,
  clock: new THREE.Clock(),
  dynamicRoot: null,
  snapshot: null,
  match: null,
  keys: new Set(),
  logs: [],
  resizeObserver: null
};

boot();

function boot() {
  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
}

function init() {
  cacheElements();
  createScene();
  bindEvents();
  hydrateSnapshot();
  renderLiveLog();
}

function cacheElements() {
  ui.viewport = document.getElementById("arena3dViewport");
  ui.launchBtn = document.getElementById("launch3dBtn");
  ui.resetBtn = document.getElementById("reset3dBtn");
  ui.pauseBtn = document.getElementById("pause3dBtn");
  ui.statusTitle = document.getElementById("liveStatusTitle");
  ui.statusMeta = document.getElementById("liveStatusMeta");
  ui.playerHud = document.getElementById("livePlayerHud");
  ui.enemyHud = document.getElementById("liveEnemyHud");
  ui.liveLog = document.getElementById("liveLog");
}

function createScene() {
  runtime.scene = new THREE.Scene();
  runtime.scene.background = new THREE.Color(0x050a10);
  runtime.scene.fog = new THREE.Fog(0x050a10, 18, 42);

  const width = Math.max(ui.viewport.clientWidth, 320);
  const height = Math.max(ui.viewport.clientHeight, 320);
  runtime.camera = new THREE.PerspectiveCamera(56, width / height, 0.1, 150);
  runtime.camera.position.set(0, 12, -15);
  runtime.camera.lookAt(0, 0.8, 0);

  runtime.renderer = new THREE.WebGLRenderer({ antialias: true });
  runtime.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  runtime.renderer.setSize(width, height);
  runtime.renderer.outputColorSpace = THREE.SRGBColorSpace;
  ui.viewport.appendChild(runtime.renderer.domElement);

  const hemi = new THREE.HemisphereLight(0x94c7ff, 0x1c1208, 1.3);
  runtime.scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xfff2cb, 1.6);
  keyLight.position.set(8, 16, 5);
  runtime.scene.add(keyLight);

  const rimLight = new THREE.DirectionalLight(0x4eb8ff, 0.7);
  rimLight.position.set(-10, 10, -8);
  runtime.scene.add(rimLight);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(32, 32),
    new THREE.MeshStandardMaterial({
      color: 0x111a28,
      metalness: 0.35,
      roughness: 0.82
    })
  );
  floor.rotation.x = -Math.PI / 2;
  runtime.scene.add(floor);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(3.5, 3.8, 64),
    new THREE.MeshBasicMaterial({ color: 0x1f2c42, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.01;
  runtime.scene.add(ring);

  const grid = new THREE.GridHelper(30, 24, 0x2f4a6e, 0x1d2635);
  grid.position.y = 0.02;
  runtime.scene.add(grid);

  addArenaWalls();

  runtime.dynamicRoot = new THREE.Group();
  runtime.scene.add(runtime.dynamicRoot);

  onResize();
  runtime.resizeObserver = new ResizeObserver(onResize);
  runtime.resizeObserver.observe(ui.viewport);
  runtime.renderer.setAnimationLoop(animate);
}

function addArenaWalls() {
  const wallMat = new THREE.MeshStandardMaterial({
    color: 0x243043,
    metalness: 0.22,
    roughness: 0.72
  });
  const glowMat = new THREE.MeshBasicMaterial({ color: 0xff6a3d });
  const segments = [
    { x: 0, z: -ARENA_HALF, w: 30, d: 0.7 },
    { x: 0, z: ARENA_HALF, w: 30, d: 0.7 },
    { x: -ARENA_HALF, z: 0, w: 0.7, d: 30 },
    { x: ARENA_HALF, z: 0, w: 0.7, d: 30 }
  ];
  segments.forEach((segment) => {
    const wall = new THREE.Mesh(new THREE.BoxGeometry(segment.w, 1.5, segment.d), wallMat);
    wall.position.set(segment.x, 0.75, segment.z);
    runtime.scene.add(wall);
  });

  for (const x of [-10, 10]) {
    for (const z of [-10, 10]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 3, 12), wallMat);
      post.position.set(x, 1.5, z);
      runtime.scene.add(post);

      const cap = new THREE.Mesh(new THREE.SphereGeometry(0.25, 16, 16), glowMat);
      cap.position.set(x, 3.05, z);
      runtime.scene.add(cap);
    }
  }
}

function bindEvents() {
  ui.launchBtn.addEventListener("click", startSelectedMatch);
  ui.resetBtn.addEventListener("click", restartMatch);
  ui.pauseBtn.addEventListener("click", togglePause);

  window.addEventListener("battlebot:statechange", (event) => {
    runtime.snapshot = event.detail;
    if (!runtime.match || !runtime.match.running) {
      renderSelectionPreview();
    }
  });

  window.addEventListener("keydown", (event) => {
    if (["KeyW", "KeyA", "KeyS", "KeyD", "Space", "ShiftLeft", "ShiftRight"].includes(event.code)) {
      event.preventDefault();
      runtime.keys.add(event.code);
    }
  });

  window.addEventListener("keyup", (event) => {
    runtime.keys.delete(event.code);
  });

  window.addEventListener("blur", () => {
    runtime.keys.clear();
  });
}

function hydrateSnapshot() {
  runtime.snapshot = window.BattleBotApp?.getSnapshot?.() || null;
  renderSelectionPreview();
}

function renderSelectionPreview() {
  const selected = runtime.snapshot?.selected || {};
  const red = selected.red || null;
  const blue = selected.blue || null;

  if (!runtime.match || !runtime.match.running) {
    ui.statusTitle.textContent = red && blue ? "准备就绪" : "等待载入";
    ui.statusMeta.textContent = red && blue ? `${red.name} 将由你驾驶，${blue.name} 由 AI 驾驶。` : "先在上面的车库里给红角和蓝角各选一台机器人。";
  }

  ui.playerHud.innerHTML = red ? renderHudCard("玩家红角", red, null, true) : `<div class="empty-state">红角还没选机器人。</div>`;
  ui.enemyHud.innerHTML = blue ? renderHudCard("AI 蓝角", blue, null, false) : `<div class="empty-state">蓝角还没选机器人。</div>`;
}

function startSelectedMatch() {
  const selected = window.BattleBotApp?.getSelectedBuiltRobots?.();
  if (!selected?.red || !selected?.blue) {
    ui.statusTitle.textContent = "缺少参赛方";
    ui.statusMeta.textContent = "你需要先给红角和蓝角都指定机器人。";
    return;
  }

  clearDynamicObjects();
  runtime.logs = [];
  const player = createCombatant(selected.red, "player", new THREE.Vector3(0, 0, -8), 0);
  const enemy = createCombatant(selected.blue, "enemy", new THREE.Vector3(0, 0, 8), Math.PI);

  runtime.dynamicRoot.add(player.visual.group);
  runtime.dynamicRoot.add(enemy.visual.group);
  runtime.match = {
    running: true,
    paused: false,
    winner: null,
    player,
    enemy
  };

  ui.pauseBtn.textContent = "暂停";
  ui.statusTitle.textContent = "3D 对战开始";
  ui.statusMeta.textContent = `${player.robot.name} 已进入红角，你现在可以直接驾驶它。`;
  pushLiveLog("Launch", `${player.robot.name} 驶入红角，${enemy.robot.name} 由 AI 接管。`);
  renderHud();
}

function restartMatch() {
  if (runtime.match?.player && runtime.match?.enemy) {
    startSelectedMatch();
    return;
  }
  startSelectedMatch();
}

function togglePause() {
  if (!runtime.match?.running || runtime.match?.winner) {
    return;
  }
  runtime.match.paused = !runtime.match.paused;
  ui.pauseBtn.textContent = runtime.match.paused ? "继续" : "暂停";
  ui.statusTitle.textContent = runtime.match.paused ? "已暂停" : "比赛继续";
  ui.statusMeta.textContent = runtime.match.paused ? "暂停期间你可以重新想想接敌路线。" : "实时对战继续。";
}

function clearDynamicObjects() {
  while (runtime.dynamicRoot.children.length) {
    const child = runtime.dynamicRoot.children[0];
    runtime.dynamicRoot.remove(child);
  }
}

function createCombatant(robot, role, position, heading) {
  const visual = createRobotVisual(robot, role);
  const maxSpeed = clamp(robot.metrics.topSpeed * 0.62, 3.6, 12.5);
  const accel = clamp(robot.metrics.accelerationG * 12, 4, 15);
  const turnRate = THREE.MathUtils.degToRad(clamp(robot.metrics.control * 1.55, 58, 210));
  const driveScale = clamp(robot.limits.maxDriveHp / 80, 0.7, 1.8);
  const attackRange = visual.length * 0.52 + clamp(robot.weaponReach / 100, 0.5, 2.2);
  const attackArc = robot.weapon.kind === "spinner" ? 0.56 : robot.weapon.kind === "control" ? 0.74 : 0.68;
  const cooldown = robot.weapon.kind === "spinner" ? 0.32 : robot.weapon.id === "flipper" ? 1.05 : robot.weapon.id === "hammer" ? 1.2 : 0.78;

  return {
    role,
    robot,
    visual,
    position: position.clone(),
    velocity: new THREE.Vector3(),
    heading,
    maxSpeed,
    reverseSpeed: maxSpeed * 0.45,
    accel,
    turnRate,
    attackRange,
    attackArc,
    attackCooldown: cooldown,
    integrity: robot.limits.maxIntegrity,
    maxIntegrity: robot.limits.maxIntegrity,
    driveHp: robot.limits.maxDriveHp,
    maxDriveHp: robot.limits.maxDriveHp,
    weaponHp: robot.limits.maxWeaponHp,
    maxWeaponHp: robot.limits.maxWeaponHp,
    battery: robot.energy.maxBatteryWh,
    maxBattery: robot.energy.maxBatteryWh,
    temperature: AMBIENT_TEMP,
    charge: robot.weapon.kind === "spinner" ? 0.28 : 1,
    cooldownTimer: 0,
    attackAnim: 0,
    brace: 0,
    stun: 0,
    flash: 0,
    radius: visual.radius,
    alive: true
  };
}

function createRobotVisual(robot, role) {
  const group = new THREE.Group();
  const classScale = THREE.MathUtils.mapLinear(robot.weightClass.limit, 13.6, 110, 0.9, 1.9);
  const width = classScale * (robot.chassis.id === "triangle" ? 1.3 : robot.chassis.id === "fork" ? 1.4 : 1.55);
  const length = classScale * (robot.chassis.id === "triangle" ? 1.85 : robot.chassis.id === "modular" ? 1.9 : 1.7);
  const height = 0.34 + robot.armorThickness * 0.015 + classScale * 0.12;
  const baseY = height * 0.52;

  const bodyMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(robot.primary),
    metalness: 0.42,
    roughness: 0.44
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(robot.accent),
    metalness: 0.54,
    roughness: 0.32
  });
  const detailMat = new THREE.MeshStandardMaterial({
    color: role === "player" ? 0xff8d62 : 0x58c9ff,
    emissive: role === "player" ? 0x38150e : 0x0d2638,
    metalness: 0.3,
    roughness: 0.4
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(width, height, length), bodyMat);
  body.position.y = baseY;
  group.add(body);

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(width * 0.55, height * 0.48, length * 0.38), accentMat);
  cabin.position.set(0, baseY + height * 0.42, -length * 0.03);
  group.add(cabin);

  if (robot.chassis.id === "wedge" || robot.chassis.id === "triangle") {
    const ramp = new THREE.Mesh(new THREE.BoxGeometry(width * 0.96, height * 0.22, length * 0.42), accentMat);
    ramp.position.set(0, baseY + height * 0.08, length * 0.34);
    ramp.rotation.x = -0.42;
    group.add(ramp);
  }

  if (robot.chassis.id === "fork") {
    const forkGeom = new THREE.BoxGeometry(width * 0.16, height * 0.08, length * 0.42);
    [-width * 0.24, width * 0.24].forEach((x) => {
      const fork = new THREE.Mesh(forkGeom, accentMat);
      fork.position.set(x, height * 0.08, length * 0.45);
      group.add(fork);
    });
  }

  if (robot.modules.frontForks && robot.chassis.id !== "fork") {
    [-width * 0.18, width * 0.18].forEach((x) => {
      const fork = new THREE.Mesh(new THREE.BoxGeometry(width * 0.09, height * 0.06, length * 0.3), detailMat);
      fork.position.set(x, height * 0.05, length * 0.48);
      group.add(fork);
    });
  }

  const wheelRadius = Math.max(0.16, height * 0.36);
  const wheelDepth = width * 0.14;
  const wheelGeom = new THREE.CylinderGeometry(wheelRadius, wheelRadius, wheelDepth, 18);
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x141821, metalness: 0.08, roughness: 0.88 });
  [-1, 1].forEach((side) => {
    const frontWheel = new THREE.Mesh(wheelGeom, wheelMat);
    frontWheel.rotation.z = Math.PI / 2;
    frontWheel.position.set((width * 0.5 + wheelDepth * 0.2) * side, wheelRadius, length * 0.28);
    group.add(frontWheel);

    const rearWheel = new THREE.Mesh(wheelGeom, wheelMat);
    rearWheel.rotation.z = Math.PI / 2;
    rearWheel.position.set((width * 0.5 + wheelDepth * 0.2) * side, wheelRadius, -length * 0.26);
    group.add(rearWheel);
  });

  if (robot.modules.magDownforce) {
    const glow = new THREE.Mesh(
      new THREE.CylinderGeometry(width * 0.44, width * 0.44, 0.05, 28),
      new THREE.MeshBasicMaterial({ color: 0x2fb8ff, transparent: true, opacity: 0.18 })
    );
    glow.position.y = 0.04;
    group.add(glow);
  }

  if (robot.modules.selfRighting) {
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, height * 0.9, 12), detailMat);
    antenna.position.set(0, baseY + height * 0.88, -length * 0.1);
    group.add(antenna);
  }

  if (robot.modules.ablativeSkirt) {
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(width * 1.06, height * 0.14, length * 0.72), detailMat);
    skirt.position.set(0, height * 0.14, 0);
    group.add(skirt);
  }

  const { weaponPivot, weaponMesh } = addWeaponVisual(group, robot, width, length, height, accentMat, detailMat);

  return {
    group,
    body,
    weaponPivot,
    weaponMesh,
    width,
    length,
    height,
    radius: Math.hypot(width * 0.5, length * 0.5) * 0.92
  };
}

function addWeaponVisual(group, robot, width, length, height, accentMat, detailMat) {
  const weaponPivot = new THREE.Group();
  const frontZ = length * 0.36;
  weaponPivot.position.set(0, height * 0.42, frontZ);
  group.add(weaponPivot);
  let weaponMesh = null;

  if (robot.weapon.id === "vertical_spinner") {
    weaponMesh = new THREE.Mesh(new THREE.CylinderGeometry(width * 0.18, width * 0.18, width * 0.16, 20), accentMat);
    weaponMesh.rotation.z = Math.PI / 2;
    weaponPivot.add(weaponMesh);
  } else if (robot.weapon.id === "horizontal_spinner") {
    weaponMesh = new THREE.Mesh(new THREE.BoxGeometry(width * 0.82, height * 0.12, height * 0.12), accentMat);
    weaponPivot.add(weaponMesh);
  } else if (robot.weapon.id === "drum") {
    weaponMesh = new THREE.Mesh(new THREE.CylinderGeometry(width * 0.16, width * 0.16, width * 0.52, 20), accentMat);
    weaponMesh.rotation.z = Math.PI / 2;
    weaponPivot.position.y = height * 0.28;
    weaponPivot.add(weaponMesh);
  } else if (robot.weapon.id === "hammer") {
    weaponMesh = new THREE.Group();
    const arm = new THREE.Mesh(new THREE.BoxGeometry(width * 0.12, height * 0.95, width * 0.12), accentMat);
    arm.position.y = height * 0.46;
    weaponMesh.add(arm);
    const head = new THREE.Mesh(new THREE.BoxGeometry(width * 0.5, height * 0.18, width * 0.2), detailMat);
    head.position.y = height * 0.92;
    weaponMesh.add(head);
    weaponPivot.position.y = height * 0.56;
    weaponPivot.position.z = length * 0.16;
    weaponPivot.add(weaponMesh);
  } else if (robot.weapon.id === "flipper" || robot.weapon.id === "lifter") {
    weaponMesh = new THREE.Mesh(new THREE.BoxGeometry(width * 0.76, height * 0.12, length * 0.38), accentMat);
    weaponMesh.position.z = length * 0.08;
    weaponPivot.position.y = height * 0.18;
    weaponPivot.position.z = length * 0.3;
    weaponPivot.add(weaponMesh);
  } else if (robot.weapon.id === "crusher") {
    weaponMesh = new THREE.Group();
    const jawGeom = new THREE.BoxGeometry(width * 0.12, height * 0.14, length * 0.34);
    const leftJaw = new THREE.Mesh(jawGeom, accentMat);
    leftJaw.position.x = -width * 0.18;
    leftJaw.position.z = length * 0.1;
    weaponMesh.add(leftJaw);
    const rightJaw = new THREE.Mesh(jawGeom, accentMat);
    rightJaw.position.x = width * 0.18;
    rightJaw.position.z = length * 0.1;
    weaponMesh.add(rightJaw);
    weaponMesh.userData.leftJaw = leftJaw;
    weaponMesh.userData.rightJaw = rightJaw;
    weaponPivot.position.y = height * 0.2;
    weaponPivot.position.z = length * 0.3;
    weaponPivot.add(weaponMesh);
  } else {
    weaponMesh = new THREE.Mesh(new THREE.CylinderGeometry(width * 0.18, width * 0.18, height * 0.14, 24), accentMat);
    weaponMesh.position.y = height * 0.26;
    weaponMesh.rotation.y = Math.PI / 2;
    weaponPivot.position.z = length * 0.16;
    weaponPivot.add(weaponMesh);
  }

  return { weaponPivot, weaponMesh };
}

function animate() {
  const dt = Math.min(runtime.clock.getDelta(), 0.033);
  if (runtime.match?.running && !runtime.match.paused && !runtime.match.winner) {
    updateMatch(dt);
  } else {
    updateIdleCamera(dt);
    if (runtime.match?.running) {
      updateCombatantVisual(runtime.match.player, dt);
      updateCombatantVisual(runtime.match.enemy, dt);
    }
  }
  runtime.renderer.render(runtime.scene, runtime.camera);
}

function updateIdleCamera(dt) {
  const t = performance.now() * 0.00018;
  const target = new THREE.Vector3(0, 0.8, 0);
  const desired = new THREE.Vector3(Math.sin(t) * 17, 9, Math.cos(t) * 17);
  runtime.camera.position.lerp(desired, Math.min(1, dt * 1.8));
  runtime.camera.lookAt(target);
}

function updateMatch(dt) {
  const match = runtime.match;
  const playerInput = readPlayerInput();
  const aiInput = computeAiInput(match.enemy, match.player);

  updateCombatant(match.player, playerInput, match.enemy, dt);
  updateCombatant(match.enemy, aiInput, match.player, dt);
  resolveBodyContact(match.player, match.enemy);
  checkVictory();
  updateCameraFollow(match.player, dt);
  updateCombatantVisual(match.player, dt);
  updateCombatantVisual(match.enemy, dt);
  renderHud();
}

function readPlayerInput() {
  return {
    throttle: (runtime.keys.has("KeyW") ? 1 : 0) - (runtime.keys.has("KeyS") ? 0.7 : 0),
    steer: (runtime.keys.has("KeyA") ? 1 : 0) - (runtime.keys.has("KeyD") ? 1 : 0),
    attack: runtime.keys.has("Space"),
    brace: runtime.keys.has("ShiftLeft") || runtime.keys.has("ShiftRight")
  };
}

function computeAiInput(bot, target) {
  const toTarget = target.position.clone().sub(bot.position);
  const distance = toTarget.length();
  const desiredHeading = Math.atan2(toTarget.x, toTarget.z);
  const delta = normalizeAngle(desiredHeading - bot.heading);
  const hot = bot.temperature > bot.robot.thermal.safe + 8;
  const lowDrive = bot.driveHp < bot.maxDriveHp * 0.25;
  const brace = bot.integrity < bot.maxIntegrity * 0.34 && distance < 4.4;

  return {
    throttle: hot ? (distance > 6 ? 0.28 : -0.12) : lowDrive ? 0.45 : distance > bot.attackRange * 1.1 ? 1 : 0.55,
    steer: THREE.MathUtils.clamp(delta * 2.2, -1, 1),
    attack: !hot && !brace && distance < bot.attackRange * 1.2,
    brace
  };
}

function updateCombatant(bot, input, target, dt) {
  if (bot.integrity <= 0 || bot.driveHp <= 0) {
    return;
  }

  bot.cooldownTimer = Math.max(0, bot.cooldownTimer - dt);
  bot.attackAnim = Math.max(0, bot.attackAnim - dt * 2.8);
  bot.flash = Math.max(0, bot.flash - dt * 4.5);
  bot.stun = Math.max(0, bot.stun - dt);
  bot.brace = Math.max(0, bot.brace - dt * 1.2);
  bot.temperature = Math.max(
    AMBIENT_TEMP,
    bot.temperature - (bot.robot.thermal.passiveCool * 0.58 + (input.brace ? bot.robot.thermal.braceCool * 0.25 : 0)) * dt
  );
  consumeBattery(bot, bot.robot.energy.idleSystemsWh * dt * 0.35);

  if (input.brace) {
    bot.brace = Math.min(1, bot.brace + dt * 2.2);
  }

  if (bot.stun > 0) {
    input = { throttle: 0, steer: input.steer * 0.4, attack: false, brace: true };
  }

  const driveFactor = clamp(bot.driveHp / bot.maxDriveHp, 0.22, 1);
  const batteryFactor = clamp(bot.battery / Math.max(1, bot.maxBattery), 0.18, 1);
  const effectiveMaxSpeed = bot.maxSpeed * driveFactor * (0.78 + batteryFactor * 0.22);
  const forward = getForward(bot.heading);
  const right = new THREE.Vector3(forward.z, 0, -forward.x);
  const forwardSpeed = bot.velocity.dot(forward);
  const targetSpeed = input.throttle >= 0 ? effectiveMaxSpeed * input.throttle : bot.reverseSpeed * input.throttle;
  const speedDelta = targetSpeed - forwardSpeed;
  const accel = bot.accel * driveFactor * (input.brace ? 0.36 : 1);
  const impulse = Math.sign(speedDelta) * Math.min(Math.abs(speedDelta), accel * dt);
  bot.velocity.addScaledVector(forward, impulse);

  const lateralSpeed = bot.velocity.dot(right);
  bot.velocity.addScaledVector(right, -lateralSpeed * Math.min(1, dt * 6.5));
  bot.velocity.multiplyScalar(Math.max(0.78, 1 - dt * (input.brace ? 4.2 : 1.5)));

  const steerFactor = THREE.MathUtils.clamp(Math.abs(forwardSpeed) / Math.max(1, effectiveMaxSpeed), 0.28, 1);
  bot.heading += input.steer * bot.turnRate * steerFactor * dt * (input.brace ? 0.6 : 1);
  bot.position.addScaledVector(bot.velocity, dt);
  constrainToArena(bot);

  if (bot.robot.weapon.kind === "spinner" && input.attack && bot.weaponHp > bot.maxWeaponHp * 0.12) {
    bot.charge = clamp(bot.charge + bot.robot.weapon.chargeRate * dt * 0.85, 0, 1);
    bot.temperature += bot.robot.thermal.spinupHeat * dt * 0.72;
    consumeBattery(bot, bot.robot.energy.spinupWh * dt / ROUND_SECONDS);
  }

  if (bot.robot.weapon.kind === "spinner" && !input.attack) {
    bot.charge = Math.max(0.12, bot.charge - dt * 0.06);
  }

  if (input.attack && bot.cooldownTimer <= 0 && canAttack(bot, target)) {
    performAttack(bot, target);
  }

  if (bot.temperature > bot.robot.thermal.redline) {
    const burn = Math.max(2.2, (bot.temperature - bot.robot.thermal.redline) * 0.18);
    bot.integrity = Math.max(0, bot.integrity - burn);
    bot.weaponHp = Math.max(0, bot.weaponHp - burn * 0.65);
    bot.temperature = bot.robot.thermal.redline - 6;
    bot.flash = 0.4;
    pushLiveLog("Thermal", `${bot.robot.name} 过热反噬，自己也掉了 ${burn.toFixed(1)} 点结构。`);
  }
}

function canAttack(attacker, target) {
  const toTarget = target.position.clone().sub(attacker.position);
  const distance = toTarget.length();
  if (distance > attacker.attackRange + target.radius * 0.45) {
    return false;
  }

  const facing = getForward(attacker.heading).dot(toTarget.normalize());
  const chargeReady = attacker.robot.weapon.kind === "spinner" ? attacker.charge > 0.25 : true;
  const batteryReady = attacker.battery > attacker.robot.energy.weaponWh * 0.3;
  const weaponReady = attacker.weaponHp > attacker.maxWeaponHp * 0.08;
  return facing > attacker.attackArc && chargeReady && batteryReady && weaponReady;
}

function performAttack(attacker, target) {
  const toTarget = target.position.clone().sub(attacker.position);
  const distance = toTarget.length();
  const direction = toTarget.normalize();
  const relativeClosing = Math.max(0, attacker.velocity.dot(direction) - target.velocity.dot(direction));
  const weaponHealth = clamp(attacker.weaponHp / attacker.maxWeaponHp, 0.28, 1);
  const chargeFactor = attacker.robot.weapon.kind === "spinner" ? 0.28 + attacker.charge * 0.96 : 1;
  const energyBase =
    attacker.robot.weapon.kind === "control" || attacker.robot.weapon.kind === "actuator"
      ? Math.max(attacker.robot.weapon.actuationForceN / 17000, attacker.robot.weapon.strikeEnergyJ / 20000)
      : attacker.robot.weapon.strikeEnergyJ / 15000;
  const armorScale = clamp(1.12 - target.robot.metrics.armorResistance / 44, 0.3, 1.04);
  const controlScale = 0.72 + attacker.robot.metrics.control / 130;
  let damage = energyBase * chargeFactor * weaponHealth * armorScale * controlScale + relativeClosing * 0.48;

  if (attacker.robot.weapon.kind === "control") {
    damage *= 0.72;
  }
  if (attacker.robot.weapon.id === "flipper") {
    damage *= 0.84;
  }
  if (target.brace > 0) {
    damage *= 0.66;
  }

  damage = clamp(damage, 1.8, 24);
  const driveDamage =
    damage *
    (attacker.robot.weapon.id === "flipper" || attacker.robot.weapon.kind === "control" ? 0.42 : attacker.robot.weapon.id === "hammer" ? 0.28 : 0.2);
  const weaponDamage =
    damage *
    (attacker.robot.weapon.id === "horizontal_spinner" ? 0.24 : attacker.robot.weapon.id === "drum" ? 0.18 : 0.12);
  const knockback = clamp(damage * 0.12 + relativeClosing * 0.22, 0.6, 4.8);

  target.integrity = Math.max(0, target.integrity - damage);
  target.driveHp = Math.max(0, target.driveHp - driveDamage);
  target.weaponHp = Math.max(0, target.weaponHp - weaponDamage);
  target.velocity.addScaledVector(direction, knockback);
  target.heading += (Math.random() - 0.5) * 0.32;
  target.stun = Math.max(target.stun, attacker.robot.weapon.id === "hammer" ? 0.4 : attacker.robot.weapon.id === "flipper" ? 0.28 : 0.18);
  target.temperature += damage * 0.42;
  target.flash = 0.38;

  attacker.velocity.addScaledVector(direction, -knockback * (attacker.robot.weapon.id === "horizontal_spinner" ? 0.46 : 0.2));
  attacker.temperature += attacker.robot.thermal.attackHeat * 0.58;
  consumeBattery(attacker, attacker.robot.energy.driveWh * 0.42 + attacker.robot.energy.weaponWh);
  attacker.cooldownTimer = attacker.attackCooldown;
  attacker.attackAnim = 1;
  attacker.flash = 0.18;

  if (attacker.robot.weapon.kind === "spinner") {
    attacker.charge = Math.max(0.08, attacker.charge - 0.34);
  }

  if (attacker.robot.weapon.id === "horizontal_spinner") {
    const selfDamage = damage * 0.08;
    attacker.integrity = Math.max(0, attacker.integrity - selfDamage);
  }

  const impactLabel = attacker.role === "player" ? "Player Hit" : "AI Hit";
  pushLiveLog(
    impactLabel,
    `${attacker.robot.name} 用 ${attacker.robot.weapon.label} 命中 ${target.robot.name}，打出 ${damage.toFixed(1)} 点伤害。`
  );
}

function resolveBodyContact(a, b) {
  const delta = b.position.clone().sub(a.position);
  const distance = delta.length();
  const minDistance = a.radius + b.radius;
  if (!distance || distance >= minDistance) {
    return;
  }

  const normal = delta.normalize();
  const overlap = minDistance - distance;
  a.position.addScaledVector(normal, -overlap * 0.5);
  b.position.addScaledVector(normal, overlap * 0.5);

  const relative = b.velocity.clone().sub(a.velocity);
  const separating = relative.dot(normal);
  if (separating < 0) {
    const impulse = -separating * 0.55;
    a.velocity.addScaledVector(normal, -impulse);
    b.velocity.addScaledVector(normal, impulse);
  }
}

function constrainToArena(bot) {
  const limit = ARENA_HALF - bot.radius * 0.8;
  if (bot.position.x > limit) {
    bot.position.x = limit;
    bot.velocity.x *= -0.35;
  }
  if (bot.position.x < -limit) {
    bot.position.x = -limit;
    bot.velocity.x *= -0.35;
  }
  if (bot.position.z > limit) {
    bot.position.z = limit;
    bot.velocity.z *= -0.35;
  }
  if (bot.position.z < -limit) {
    bot.position.z = -limit;
    bot.velocity.z *= -0.35;
  }
}

function checkVictory() {
  const match = runtime.match;
  if (!match || match.winner) {
    return;
  }

  const playerDown = match.player.integrity <= 0 || match.player.driveHp <= 0;
  const enemyDown = match.enemy.integrity <= 0 || match.enemy.driveHp <= 0;

  if (!playerDown && !enemyDown) {
    return;
  }

  match.winner = playerDown && enemyDown ? "draw" : playerDown ? "enemy" : "player";
  ui.pauseBtn.textContent = "暂停";

  if (match.winner === "draw") {
    ui.statusTitle.textContent = "双双瘫痪";
    ui.statusMeta.textContent = "你们俩一起把自己和对面都干停了。";
    pushLiveLog("Finish", "双方都失去机动能力，比赛判定平局。");
  } else if (match.winner === "player") {
    ui.statusTitle.textContent = "你赢了";
    ui.statusMeta.textContent = `${match.enemy.robot.name} 已经没法继续动了。`;
    pushLiveLog("Finish", `${match.player.robot.name} 把对手打停，拿下这局。`);
  } else {
    ui.statusTitle.textContent = "你输了";
    ui.statusMeta.textContent = `${match.player.robot.name} 已经无法继续战斗。`;
    pushLiveLog("Finish", `${match.enemy.robot.name} 把你打停了。`);
  }
}

function updateCameraFollow(player, dt) {
  const back = getForward(player.heading).multiplyScalar(-7.6);
  const desired = new THREE.Vector3(player.position.x + back.x, 5.8, player.position.z + back.z);
  runtime.camera.position.lerp(desired, Math.min(1, dt * 3.2));
  const lookTarget = player.position.clone();
  lookTarget.y = 0.9;
  runtime.camera.lookAt(lookTarget);
}

function updateCombatantVisual(bot, dt) {
  const group = bot.visual.group;
  group.position.copy(bot.position);
  group.rotation.y = bot.heading;

  const pitch = clamp(bot.velocity.length() * 0.015, -0.12, 0.12);
  group.rotation.x = bot.attackAnim > 0 ? Math.sin((1 - bot.attackAnim) * Math.PI) * 0.08 : pitch;

  if (bot.visual.weaponMesh) {
    if (bot.robot.weapon.kind === "spinner") {
      const spinRate = 8 + bot.charge * 26;
      if (bot.robot.weapon.id === "horizontal_spinner" || bot.robot.weapon.id === "saw") {
        bot.visual.weaponMesh.rotation.y += spinRate * dt;
      } else {
        bot.visual.weaponMesh.rotation.x += spinRate * dt;
      }
    } else if (bot.robot.weapon.id === "hammer") {
      bot.visual.weaponPivot.rotation.x = -Math.sin((1 - bot.attackAnim) * Math.PI) * 1.25;
    } else if (bot.robot.weapon.id === "flipper" || bot.robot.weapon.id === "lifter") {
      bot.visual.weaponPivot.rotation.x = -Math.sin((1 - bot.attackAnim) * Math.PI) * 0.92;
    } else if (bot.robot.weapon.id === "crusher") {
      const leftJaw = bot.visual.weaponMesh.userData.leftJaw;
      const rightJaw = bot.visual.weaponMesh.userData.rightJaw;
      const spread = 0.08 + Math.sin((1 - bot.attackAnim) * Math.PI) * 0.18;
      leftJaw.position.x = -bot.visual.width * (0.12 + spread);
      rightJaw.position.x = bot.visual.width * (0.12 + spread);
    }
  }

  const emissive = bot.flash > 0 ? (bot.role === "player" ? 0x5b2110 : 0x12334d) : 0x000000;
  bot.visual.body.material.emissive?.setHex?.(emissive);
  bot.visual.body.material.emissiveIntensity = bot.flash > 0 ? 1.2 : 0;
}

function renderHud() {
  const match = runtime.match;
  if (!match) {
    renderSelectionPreview();
    return;
  }
  ui.playerHud.innerHTML = renderHudCard("玩家红角", match.player.robot, match.player, true);
  ui.enemyHud.innerHTML = renderHudCard("AI 蓝角", match.enemy.robot, match.enemy, false);
}

function renderHudCard(title, robot, liveState, isPlayer) {
  const integrity = liveState ? liveState.integrity : robot.limits.maxIntegrity;
  const battery = liveState ? liveState.battery : robot.energy.maxBatteryWh;
  const temperature = liveState ? liveState.temperature : AMBIENT_TEMP;
  const charge = liveState ? liveState.charge * 100 : robot.weapon.kind === "spinner" ? 28 : 100;
  const driveHp = liveState ? liveState.driveHp : robot.limits.maxDriveHp;
  const weaponHp = liveState ? liveState.weaponHp : robot.limits.maxWeaponHp;
  const caption = liveState
    ? `${isPlayer ? "WASD + Space" : "AI 自动驾驶"} / ${liveState.role === "player" ? "红角" : "蓝角"}`
    : `${robot.weightClass.label} / ${robot.weapon.label}`;

  return `
    <div class="live-hud-head">
      <h3>${escapeHtml(title)}: ${escapeHtml(robot.name)}</h3>
      <span>${escapeHtml(caption)}</span>
    </div>
    <div class="hud-grid">
      ${meter("结构", integrity, robot.limits.maxIntegrity, "hp")}
      ${meter("驱动", driveHp, robot.limits.maxDriveHp, "energy")}
      ${meter("武器", weaponHp, robot.limits.maxWeaponHp, "energy")}
      ${meter("电池", battery, robot.energy.maxBatteryWh, "energy")}
      ${meter(robot.weapon.prepLabel, charge, 100, "energy")}
      ${meter("温度", temperature, robot.thermal.redline, "heat")}
      <p class="hud-caption">${escapeHtml(robot.summary)}</p>
      <div class="hud-mini-row">
        <span class="mini-stat">顶速 ${robot.metrics.topSpeed.toFixed(1)}m/s</span>
        <span class="mini-stat">控制 ${robot.metrics.control.toFixed(0)}</span>
        <span class="mini-stat">${escapeHtml(robot.weapon.reportShort)}</span>
      </div>
    </div>
  `;
}

function meter(label, value, max, type) {
  const width = clamp((value / Math.max(max, 1)) * 100, 0, 100);
  return `
    <div class="meter-block">
      <div class="meter-label">
        <span>${escapeHtml(label)}</span>
        <span>${Math.round(value)} / ${Math.round(max)}</span>
      </div>
      <div class="battle-meter ${type}"><span style="width:${width}%"></span></div>
    </div>
  `;
}

function pushLiveLog(label, text) {
  runtime.logs.unshift({ label, text });
  runtime.logs = runtime.logs.slice(0, MAX_LIVE_LOGS);
  renderLiveLog();
}

function renderLiveLog() {
  if (!runtime.logs.length) {
    ui.liveLog.innerHTML = `<div class="empty-state">载入 3D 对战后，这里会出现实时播报。</div>`;
    return;
  }
  ui.liveLog.innerHTML = runtime.logs
    .map(
      (entry) => `
        <div class="log-entry">
          <strong>${escapeHtml(entry.label)}</strong>
          <span>${escapeHtml(entry.text)}</span>
        </div>
      `
    )
    .join("");
}

function onResize() {
  if (!runtime.renderer || !runtime.camera) {
    return;
  }
  const width = Math.max(ui.viewport.clientWidth, 320);
  const height = Math.max(ui.viewport.clientHeight, 320);
  runtime.renderer.setSize(width, height);
  runtime.camera.aspect = width / height;
  runtime.camera.updateProjectionMatrix();
}

function consumeBattery(bot, amount) {
  bot.battery = clamp(bot.battery - amount, 0, bot.maxBattery);
}

function getForward(heading) {
  return new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading));
}

function normalizeAngle(angle) {
  let value = angle;
  while (value > Math.PI) {
    value -= Math.PI * 2;
  }
  while (value < -Math.PI) {
    value += Math.PI * 2;
  }
  return value;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
