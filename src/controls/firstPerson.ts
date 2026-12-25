import * as THREE from 'three';
import type { AABBCollider, FloorSample } from '../scene/poolroom';

export interface FirstPersonConfig {
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  joystickZone: HTMLElement;
  joystickBase: HTMLElement;
  joystickKnob: HTMLElement;
  lookZone: HTMLElement;
  spawnPoint: THREE.Vector3;
  initialYaw?: number;
  initialPitch?: number;
  autoRoamWaypoints?: Array<[number, number]>;
  colliders: AABBCollider[];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  getFloorSample: (x: number, z: number) => FloorSample;
  onStep: (inWater: boolean, x: number, z: number) => void;
  onRipple: (x: number, z: number, strength?: number) => void;
  onWaterChange?: (inWater: boolean) => void;
  onAutoRoamChange?: (enabled: boolean) => void;
}

export interface PlayerSnapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  inWater: boolean;
  speed: number;
  autoRoam: boolean;
}

export interface FirstPersonController {
  setEnabled: (enabled: boolean) => void;
  setAutoRoam: (enabled: boolean) => void;
  toggleAutoRoam: () => boolean;
  update: (dt: number) => PlayerSnapshot;
  getSnapshot: () => PlayerSnapshot;
  dispose: () => void;
}

const EYE_HEIGHT = 1.6;
const PLAYER_RADIUS = 0.38;
const DRY_SPEED = 2.15;
const WATER_SPEED = 1.18;
const AUTO_DRY_SPEED = 1.52;
const AUTO_WATER_SPEED = 0.94;
const MAX_PITCH = THREE.MathUtils.degToRad(74);
const JOYSTICK_MAX_RADIUS = 38;

function normalizeAngleDiff(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function createFirstPersonController(
  config: FirstPersonConfig
): FirstPersonController {
  const {
    camera,
    canvas,
    joystickZone,
    joystickBase,
    joystickKnob,
    lookZone,
    colliders,
    bounds,
    getFloorSample,
    onStep,
    onRipple,
    onWaterChange,
    onAutoRoamChange,
  } = config;

  const waypoints = config.autoRoamWaypoints ?? [];

  camera.rotation.order = 'YXZ';

  let enabled = false;
  let autoRoam = false;
  let posX = config.spawnPoint.x;
  let posZ = config.spawnPoint.z;
  let currentFloorY = getFloorSample(posX, posZ).floorY;
  let inWater = getFloorSample(posX, posZ).inWater;
  let currentSpeed = 0;

  let yaw = config.initialYaw ?? -0.24;
  let pitch = config.initialPitch ?? -0.02;

  // 头部晃动与步态相位
  let bobPhase = 0;
  let bobBlend = 0;
  let prevSin = 0;
  let wakeDistAccum = 0;

  // 自动漫游航点索引
  let waypointIdx = 0;
  let autoSteerBias = 0;

  // 键盘输入状态
  const keys = new Set<string>();

  // 桌面鼠标拖拽
  let mouseDragging = false;
  let lastMouseX = 0;
  let lastMouseY = 0;

  // 触屏虚拟摇杆状态（支持多点触控）
  let joyPointerId: number | null = null;
  let joyOriginX = 0;
  let joyOriginY = 0;
  let joyX = 0;
  let joyY = 0;

  // 触屏右侧视角滑动状态
  let lookPointerId: number | null = null;
  let lastLookX = 0;
  let lastLookY = 0;

  const updateCameraTransform = (): void => {
    const bobY = Math.sin(bobPhase) * (inWater ? 0.022 : 0.032) * bobBlend;
    const bobX = Math.cos(bobPhase * 0.5) * 0.012 * bobBlend;

    camera.position.set(
      posX + Math.cos(yaw) * bobX,
      currentFloorY + EYE_HEIGHT + bobY,
      posZ - Math.sin(yaw) * bobX
    );
    camera.rotation.set(pitch, yaw, 0);
  };

  updateCameraTransform();

  const applyLookDelta = (dx: number, dy: number, sensitivity: number): void => {
    yaw -= dx * sensitivity;
    pitch = THREE.MathUtils.clamp(pitch - dy * sensitivity, -MAX_PITCH, MAX_PITCH);
  };

  const resetJoystick = (): void => {
    joyPointerId = null;
    joyX = 0;
    joyY = 0;
    joystickBase.classList.remove('active');
    joystickKnob.style.transform = 'translate3d(0px, 0px, 0px)';
  };

  const pickBestWaypoint = (): void => {
    if (waypoints.length === 0) return;
    let bestIdx = 0;
    let bestScore = Infinity;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);

    for (let i = 0; i < waypoints.length; i++) {
      const dx = waypoints[i][0] - posX;
      const dz = waypoints[i][1] - posZ;
      const dist = Math.hypot(dx, dz);
      if (dist < 1.2) continue;
      const dot = (dx * fwdX + dz * fwdZ) / dist;
      // 优先选择前方且距离适中的漫游节点
      const score = dist * (dot > 0.15 ? 0.75 : 1.45);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    waypointIdx = bestIdx;
  };

  const setAutoRoam = (next: boolean): void => {
    if (autoRoam === next) return;
    autoRoam = next;
    if (autoRoam) {
      pickBestWaypoint();
    }
    onAutoRoamChange?.(autoRoam);
  };

  const toggleAutoRoam = (): boolean => {
    setAutoRoam(!autoRoam);
    return autoRoam;
  };

  const setEnabled = (next: boolean): void => {
    enabled = next;
    if (!enabled) {
      keys.clear();
      resetJoystick();
      lookPointerId = null;
      mouseDragging = false;
    }
  };

  // ---------- 碰撞检测（圆形玩家 vs Blender AABB 碰撞体） ----------
  const isBlocked = (x: number, z: number, radius = PLAYER_RADIUS): boolean => {
    if (x < bounds.minX || x > bounds.maxX || z < bounds.minZ || z > bounds.maxZ) {
      return true;
    }
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      const closestX = Math.max(c.minX, Math.min(x, c.maxX));
      const closestZ = Math.max(c.minZ, Math.min(z, c.maxZ));
      const dx = x - closestX;
      const dz = z - closestZ;
      if (dx * dx + dz * dz < radius * radius) {
        return true;
      }
    }
    return false;
  };

  const resolveCollisions = (x: number, z: number): { x: number; z: number } => {
    let rx = THREE.MathUtils.clamp(x, bounds.minX, bounds.maxX);
    let rz = THREE.MathUtils.clamp(z, bounds.minZ, bounds.maxZ);

    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < colliders.length; i++) {
        const c = colliders[i];
        const closestX = Math.max(c.minX, Math.min(rx, c.maxX));
        const closestZ = Math.max(c.minZ, Math.min(rz, c.maxZ));
        const dx = rx - closestX;
        const dz = rz - closestZ;
        const distSq = dx * dx + dz * dz;

        if (distSq < PLAYER_RADIUS * PLAYER_RADIUS) {
          if (distSq > 0.000001) {
            const dist = Math.sqrt(distSq);
            const push = PLAYER_RADIUS - dist;
            rx += (dx / dist) * push;
            rz += (dz / dist) * push;
          } else {
            const leftPen = rx - c.minX;
            const rightPen = c.maxX - rx;
            const topPen = rz - c.minZ;
            const bottomPen = c.maxZ - rz;
            const minPen = Math.min(leftPen, rightPen, topPen, bottomPen);
            if (minPen === leftPen) rx = c.minX - PLAYER_RADIUS;
            else if (minPen === rightPen) rx = c.maxX + PLAYER_RADIUS;
            else if (minPen === topPen) rz = c.minZ - PLAYER_RADIUS;
            else rz = c.maxZ + PLAYER_RADIUS;
          }
        }
      }
      rx = THREE.MathUtils.clamp(rx, bounds.minX, bounds.maxX);
      rz = THREE.MathUtils.clamp(rz, bounds.minZ, bounds.maxZ);
    }

    return { x: rx, z: rz };
  };

  // ---------- 事件监听 ----------
  const onKeyDown = (e: KeyboardEvent): void => {
    if (!enabled) return;
    if (
      e.code === 'KeyW' ||
      e.code === 'KeyA' ||
      e.code === 'KeyS' ||
      e.code === 'KeyD' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      keys.add(e.code);
      if (autoRoam) setAutoRoam(false);
    }
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    keys.delete(e.code);
  };

  const onBlur = (): void => {
    keys.clear();
    resetJoystick();
    lookPointerId = null;
    mouseDragging = false;
  };

  const onCanvasClick = (): void => {
    if (!enabled) return;
    if (
      window.matchMedia('(pointer: fine)').matches &&
      document.pointerLockElement !== canvas &&
      typeof canvas.requestPointerLock === 'function'
    ) {
      try {
        canvas.requestPointerLock();
      } catch {
        // 降级为拖拽旋转视角
      }
    }
  };

  const onMouseDown = (e: MouseEvent): void => {
    if (!enabled || e.button !== 0) return;
    mouseDragging = true;
    lastMouseX = e.clientX;
    lastMouseY = e.clientY;
  };

  const onMouseMove = (e: MouseEvent): void => {
    if (!enabled) return;
    if (document.pointerLockElement === canvas) {
      applyLookDelta(e.movementX, e.movementY, 0.0022);
    } else if (mouseDragging) {
      const dx = e.clientX - lastMouseX;
      const dy = e.clientY - lastMouseY;
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
      applyLookDelta(dx, dy, 0.0042);
    }
  };

  const onMouseUp = (): void => {
    mouseDragging = false;
  };

  // 左侧虚拟摇杆
  const onJoystickDown = (e: PointerEvent): void => {
    if (!enabled || joyPointerId !== null) return;
    e.preventDefault();
    joyPointerId = e.pointerId;
    try {
      joystickZone.setPointerCapture(e.pointerId);
    } catch {
      // 忽略
    }
    const rect = joystickBase.getBoundingClientRect();
    joyOriginX = rect.left + rect.width * 0.5;
    joyOriginY = rect.top + rect.height * 0.5;
    joystickBase.classList.add('active');
    if (autoRoam) setAutoRoam(false);
    updateJoystickFromPoint(e.clientX, e.clientY);
  };

  const updateJoystickFromPoint = (clientX: number, clientY: number): void => {
    const rawDx = clientX - joyOriginX;
    const rawDy = clientY - joyOriginY;
    const dist = Math.hypot(rawDx, rawDy);
    const clamped = Math.min(dist, JOYSTICK_MAX_RADIUS);
    const angle = Math.atan2(rawDy, rawDx);
    const knobX = Math.cos(angle) * clamped;
    const knobY = Math.sin(angle) * clamped;

    joystickKnob.style.transform = `translate3d(${knobX.toFixed(1)}px, ${knobY.toFixed(1)}px, 0px)`;

    const norm = clamped / JOYSTICK_MAX_RADIUS;
    if (norm < 0.08) {
      joyX = 0;
      joyY = 0;
    } else {
      joyX = knobX / JOYSTICK_MAX_RADIUS;
      joyY = knobY / JOYSTICK_MAX_RADIUS;
    }
  };

  const onJoystickMove = (e: PointerEvent): void => {
    if (e.pointerId !== joyPointerId) return;
    e.preventDefault();
    updateJoystickFromPoint(e.clientX, e.clientY);
  };

  const onJoystickUp = (e: PointerEvent): void => {
    if (e.pointerId !== joyPointerId) return;
    e.preventDefault();
    resetJoystick();
  };

  // 右侧滑动转视角
  const onLookDown = (e: PointerEvent): void => {
    if (!enabled || lookPointerId !== null) return;
    e.preventDefault();
    lookPointerId = e.pointerId;
    lastLookX = e.clientX;
    lastLookY = e.clientY;
    try {
      lookZone.setPointerCapture(e.pointerId);
    } catch {
      // 忽略
    }
  };

  const onLookMove = (e: PointerEvent): void => {
    if (e.pointerId !== lookPointerId) return;
    e.preventDefault();
    const dx = e.clientX - lastLookX;
    const dy = e.clientY - lastLookY;
    lastLookX = e.clientX;
    lastLookY = e.clientY;
    applyLookDelta(dx, dy, 0.0052);
  };

  const onLookUp = (e: PointerEvent): void => {
    if (e.pointerId !== lookPointerId) return;
    e.preventDefault();
    lookPointerId = null;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  canvas.addEventListener('click', onCanvasClick);
  canvas.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);

  joystickZone.addEventListener('pointerdown', onJoystickDown);
  joystickZone.addEventListener('pointermove', onJoystickMove);
  joystickZone.addEventListener('pointerup', onJoystickUp);
  joystickZone.addEventListener('pointercancel', onJoystickUp);

  lookZone.addEventListener('pointerdown', onLookDown);
  lookZone.addEventListener('pointermove', onLookMove);
  lookZone.addEventListener('pointerup', onLookUp);
  lookZone.addEventListener('pointercancel', onLookUp);

  // ---------- 每帧更新 ----------
  const update = (dt: number): PlayerSnapshot => {
    const safeDt = Math.min(dt, 0.05);
    let moveForward = 0;
    let moveRight = 0;

    if (enabled) {
      if (keys.has('KeyW') || keys.has('ArrowUp')) moveForward += 1;
      if (keys.has('KeyS') || keys.has('ArrowDown')) moveForward -= 1;
      if (keys.has('KeyD') || keys.has('ArrowRight')) moveRight += 1;
      if (keys.has('KeyA') || keys.has('ArrowLeft')) moveRight -= 1;

      if (Math.abs(joyX) > 0.001 || Math.abs(joyY) > 0.001) {
        moveRight += joyX;
        moveForward += -joyY;
      }

      const manualLen = Math.hypot(moveForward, moveRight);
      if (manualLen > 1) {
        moveForward /= manualLen;
        moveRight /= manualLen;
      }

      // 自动漫游：沿精心编排的景观路线（圆拱廊 -> 台阶入水 -> 穿过巨型斜撑涉水门洞 -> 圣殿天井）平滑巡礼
      if (autoRoam && manualLen < 0.05) {
        let moveYaw = yaw;

        if (waypoints.length > 0) {
          const target = waypoints[waypointIdx];
          const dx = target[0] - posX;
          const dz = target[1] - posZ;
          const dist = Math.hypot(dx, dz);

          if (dist < 1.35) {
            waypointIdx = (waypointIdx + 1) % waypoints.length;
          }

          const desiredYaw = Math.atan2(-dx, -dz);
          moveYaw = desiredYaw;

          // 当用户未用手指滑动视角时，镜头优雅缓慢地朝漫游方向对齐
          if (lookPointerId === null && !mouseDragging) {
            const diff = normalizeAngleDiff(desiredYaw - yaw);
            yaw += THREE.MathUtils.clamp(diff, -0.95 * safeDt, 0.95 * safeDt);
            pitch = THREE.MathUtils.lerp(pitch, -0.02, safeDt * 0.85);
          }
        }

        // 前方障碍微调保护
        const probeDist = 1.65;
        const pX = -Math.sin(moveYaw);
        const pZ = -Math.cos(moveYaw);
        if (isBlocked(posX + pX * probeDist, posZ + pZ * probeDist, PLAYER_RADIUS + 0.18)) {
          if (autoSteerBias === 0) {
            const leftFree = !isBlocked(
              posX - Math.sin(moveYaw + 0.6) * probeDist,
              posZ - Math.cos(moveYaw + 0.6) * probeDist,
              PLAYER_RADIUS + 0.15
            );
            autoSteerBias = leftFree ? 1 : -1;
          }
          moveYaw += autoSteerBias * 0.65;
          if (lookPointerId === null && !mouseDragging) {
            yaw += autoSteerBias * 0.65 * safeDt;
          }
        } else {
          autoSteerBias = 0;
        }

        // 将世界空间漫游方向投影到当前相机局部坐标系，使用户边漫游也可自由环顾四周
        const worldDirX = -Math.sin(moveYaw);
        const worldDirZ = -Math.cos(moveYaw);
        const camFwdX = -Math.sin(yaw);
        const camFwdZ = -Math.cos(yaw);
        const camRightX = Math.cos(yaw);
        const camRightZ = -Math.sin(yaw);

        moveForward = worldDirX * camFwdX + worldDirZ * camFwdZ;
        moveRight = worldDirX * camRightX + worldDirZ * camRightZ;
      }
    }

    const inputMag = Math.min(1, Math.hypot(moveForward, moveRight));
    const maxSpeed = autoRoam
      ? inWater
        ? AUTO_WATER_SPEED
        : AUTO_DRY_SPEED
      : inWater
        ? WATER_SPEED
        : DRY_SPEED;

    const targetSpeed = inputMag * maxSpeed;
    const accelRate = inWater ? 4.8 : 8.5;
    currentSpeed = THREE.MathUtils.lerp(
      currentSpeed,
      targetSpeed,
      1 - Math.exp(-accelRate * safeDt)
    );

    const prevX = posX;
    const prevZ = posZ;

    if (inputMag > 0.01 && currentSpeed > 0.01) {
      const forwardX = -Math.sin(yaw);
      const forwardZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);

      const dirX = forwardX * moveForward + rightX * moveRight;
      const dirZ = forwardZ * moveForward + rightZ * moveRight;
      const dirLen = Math.hypot(dirX, dirZ) || 1;

      const nextX = posX + (dirX / dirLen) * currentSpeed * safeDt;
      const nextZ = posZ + (dirZ / dirLen) * currentSpeed * safeDt;
      const resolved = resolveCollisions(nextX, nextZ);
      posX = resolved.x;
      posZ = resolved.z;
    }

    const movedDist = Math.hypot(posX - prevX, posZ - prevZ);

    // 采样当前地面与浅水区
    const sample = getFloorSample(posX, posZ);
    currentFloorY = THREE.MathUtils.lerp(
      currentFloorY,
      sample.floorY,
      1 - Math.exp(-10.0 * safeDt)
    );

    const wasInWater = inWater;
    inWater = sample.inWater;
    if (inWater !== wasInWater) {
      onWaterChange?.(inWater);
      if (inWater) {
        onRipple(posX, posZ, 1.2);
        onStep(true, posX, posZ);
        wakeDistAccum = 0;
      }
    }

    if (movedDist > 0.0008) {
      bobBlend = THREE.MathUtils.lerp(bobBlend, 1, 1 - Math.exp(-8 * safeDt));
      const strideRate = inWater ? 3.2 : 2.8;
      bobPhase += movedDist * strideRate;

      const curSin = Math.sin(bobPhase);
      if (prevSin >= -0.65 && curSin < -0.65) {
        onStep(inWater, posX, posZ);
        if (inWater) {
          onRipple(posX, posZ, 1.05);
        }
      }
      prevSin = curSin;

      if (inWater) {
        wakeDistAccum += movedDist;
        if (wakeDistAccum >= 0.48) {
          wakeDistAccum = 0;
          onRipple(posX, posZ, 0.78);
        }
      }
    } else {
      bobBlend = THREE.MathUtils.lerp(bobBlend, 0, 1 - Math.exp(-6 * safeDt));
    }

    updateCameraTransform();

    return {
      x: posX,
      y: currentFloorY + EYE_HEIGHT,
      z: posZ,
      yaw,
      pitch,
      inWater,
      speed: movedDist / Math.max(safeDt, 0.001),
      autoRoam,
    };
  };

  const getSnapshot = (): PlayerSnapshot => ({
    x: posX,
    y: currentFloorY + EYE_HEIGHT,
    z: posZ,
    yaw,
    pitch,
    inWater,
    speed: currentSpeed,
    autoRoam,
  });

  const dispose = (): void => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    canvas.removeEventListener('click', onCanvasClick);
    canvas.removeEventListener('mousedown', onMouseDown);
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);

    joystickZone.removeEventListener('pointerdown', onJoystickDown);
    joystickZone.removeEventListener('pointermove', onJoystickMove);
    joystickZone.removeEventListener('pointerup', onJoystickUp);
    joystickZone.removeEventListener('pointercancel', onJoystickUp);

    lookZone.removeEventListener('pointerdown', onLookDown);
    lookZone.removeEventListener('pointermove', onLookMove);
    lookZone.removeEventListener('pointerup', onLookUp);
    lookZone.removeEventListener('pointercancel', onLookUp);
  };

  return {
    setEnabled,
    setAutoRoam,
    toggleAutoRoam,
    update,
    getSnapshot,
    dispose,
  };
}
