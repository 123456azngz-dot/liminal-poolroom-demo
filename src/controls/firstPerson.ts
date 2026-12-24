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
const PLAYER_RADIUS = 0.42;
const DRY_SPEED = 1.55;
const WATER_SPEED = 0.85;
const AUTO_DRY_SPEED = 0.96;
const AUTO_WATER_SPEED = 0.64;
const MAX_PITCH = THREE.MathUtils.degToRad(72);
const JOYSTICK_MAX_RADIUS = 38;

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

  camera.rotation.order = 'YXZ';

  let enabled = false;
  let autoRoam = false;
  let posX = config.spawnPoint.x;
  let posZ = config.spawnPoint.z;
  let currentFloorY = getFloorSample(posX, posZ).floorY;
  let inWater = getFloorSample(posX, posZ).inWater;
  let currentSpeed = 0;

  // 初始朝向：正对北方泳池大厅（-Z），略微俯视能同时看见白砖、水面与立柱倒影
  let yaw = 0;
  let pitch = -0.07;

  // 头部晃动与步态相位
  let bobPhase = 0;
  let bobBlend = 0;
  let prevSin = 0;
  let wakeDistAccum = 0;

  // 键盘输入状态
  const keys = new Set<string>();

  // 桌面鼠标拖拽（未进入指针锁定时也可直接拖动旋转视角）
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

  // 自动漫游平滑转向计时
  let autoSteerBias = 0;
  let autoTime = 0;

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

  const setAutoRoam = (next: boolean): void => {
    if (autoRoam === next) return;
    autoRoam = next;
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

  // ---------- 碰撞检测（圆形玩家 vs AABB 立柱与大厅墙体） ----------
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

    for (let pass = 0; pass < 2; pass++) {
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
            // 极端情况：圆心在盒内，沿最近边推出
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
    // 桌面鼠标点击画布尝试请求 Pointer Lock（触屏设备忽略）
    if (
      window.matchMedia('(pointer: fine)').matches &&
      document.pointerLockElement !== canvas &&
      typeof canvas.requestPointerLock === 'function'
    ) {
      try {
        canvas.requestPointerLock();
      } catch {
        // 某些嵌入环境不支持指针锁定，静默降级为拖动转视角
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

  // 左侧虚拟摇杆（Pointer Events：兼容触屏多指与移动视口鼠标拖拽测试）
  const onJoystickDown = (e: PointerEvent): void => {
    if (!enabled || joyPointerId !== null) return;
    e.preventDefault();
    joyPointerId = e.pointerId;
    try {
      joystickZone.setPointerCapture(e.pointerId);
    } catch {
      // 忽略不支持捕获的情况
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

  // 右侧滑动转视角区域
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

      // 叠加虚拟摇杆输入（向上推 joyY < 0 对应前进）
      if (Math.abs(joyX) > 0.001 || Math.abs(joyY) > 0.001) {
        moveRight += joyX;
        moveForward += -joyY;
      }

      const manualLen = Math.hypot(moveForward, moveRight);
      if (manualLen > 1) {
        moveForward /= manualLen;
        moveRight /= manualLen;
      }

      // 自动漫游：缓慢向前探索，并自动探测前方障碍平滑微调方向
      if (autoRoam && manualLen < 0.05) {
        autoTime += safeDt;
        const probeDist = 2.1;
        const fwdX = -Math.sin(yaw);
        const fwdZ = -Math.cos(yaw);
        const blockedAhead = isBlocked(
          posX + fwdX * probeDist,
          posZ + fwdZ * probeDist,
          PLAYER_RADIUS + 0.35
        );

        if (blockedAhead) {
          // 检测左右两侧哪边更开阔，平滑转向
          const leftYaw = yaw + 0.55;
          const rightYaw = yaw - 0.55;
          const leftBlocked = isBlocked(
            posX - Math.sin(leftYaw) * probeDist,
            posZ - Math.cos(leftYaw) * probeDist,
            PLAYER_RADIUS + 0.25
          );
          const rightBlocked = isBlocked(
            posX - Math.sin(rightYaw) * probeDist,
            posZ - Math.cos(rightYaw) * probeDist,
            PLAYER_RADIUS + 0.25
          );
          if (!leftBlocked && rightBlocked) autoSteerBias = 1;
          else if (!rightBlocked && leftBlocked) autoSteerBias = -1;
          else if (autoSteerBias === 0) autoSteerBias = 1;

          yaw += autoSteerBias * 0.72 * safeDt;
        } else {
          autoSteerBias = 0;
          // 极其轻微的梦核漫游蜿蜒感
          yaw += Math.sin(autoTime * 0.28) * 0.055 * safeDt;
        }

        // 平缓将俯仰角拉回自然微俯视线（仅当未手动滑动视角时）
        if (lookPointerId === null && !mouseDragging) {
          pitch = THREE.MathUtils.lerp(pitch, -0.06, safeDt * 0.8);
        }
        moveForward = 1;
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
    // 涉水时起步与惯性略沉重，更有踩水阻力感
    const accelRate = inWater ? 4.8 : 8.5;
    currentSpeed = THREE.MathUtils.lerp(currentSpeed, targetSpeed, 1 - Math.exp(-accelRate * safeDt));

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
      1 - Math.exp(-9.0 * safeDt)
    );

    const wasInWater = inWater;
    inWater = sample.inWater;
    if (inWater !== wasInWater) {
      onWaterChange?.(inWater);
      if (inWater) {
        // 刚踏入水面立刻产生一圈明显涟漪与踩水声
        onRipple(posX, posZ, 1.15);
        onStep(true, posX, posZ);
        wakeDistAccum = 0;
      }
    }

    // 轻微步态头部晃动 + 步伐同步（脚步声 & 水面涟漪）
    if (movedDist > 0.0008) {
      bobBlend = THREE.MathUtils.lerp(bobBlend, 1, 1 - Math.exp(-8 * safeDt));
      const strideRate = inWater ? 3.5 : 3.2;
      bobPhase += movedDist * strideRate;

      const curSin = Math.sin(bobPhase);
      // 每次波谷触发一次脚步（节奏稳定自然）
      if (prevSin >= -0.65 && curSin < -0.65) {
        onStep(inWater, posX, posZ);
        if (inWater) {
          onRipple(posX, posZ, 1.0);
        }
      }
      prevSin = curSin;

      // 在浅水中移动时，每隔一小段距离补充细密拖尾涟漪
      if (inWater) {
        wakeDistAccum += movedDist;
        if (wakeDistAccum >= 0.45) {
          wakeDistAccum = 0;
          onRipple(posX, posZ, 0.72);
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
