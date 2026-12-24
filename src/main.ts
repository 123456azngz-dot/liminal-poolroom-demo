import * as THREE from 'three';
import './style.css';
import { createPoolroomScene } from './scene/poolroom';
import { createFirstPersonController } from './controls/firstPerson';
import { createAmbientAudio } from './audio/ambient';

interface PoolroomDebugState {
  started: boolean;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  inWater: boolean;
  speed: number;
  autoRoam: boolean;
  rippleCount: number;
  stepCount: number;
  waterStepCount: number;
}

declare global {
  interface Window {
    __POOLROOM_STATE__?: PoolroomDebugState;
  }
}

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

const canvas = getRequiredElement<HTMLCanvasElement>('scene-canvas');
const startOverlay = getRequiredElement<HTMLElement>('start-overlay');
const btnStart = getRequiredElement<HTMLButtonElement>('btn-start');
const hud = getRequiredElement<HTMLElement>('hud');
const zoneIndicator = getRequiredElement<HTMLElement>('zone-indicator');
const zoneLabel = getRequiredElement<HTMLElement>('zone-label');
const btnAutoRoam = getRequiredElement<HTMLButtonElement>('btn-autoroam');
const btnMute = getRequiredElement<HTMLButtonElement>('btn-mute');
const touchLayer = getRequiredElement<HTMLElement>('touch-layer');
const joystickZone = getRequiredElement<HTMLElement>('joystick-zone');
const joystickBase = getRequiredElement<HTMLElement>('joystick-base');
const joystickKnob = getRequiredElement<HTMLElement>('joystick-knob');
const lookZone = getRequiredElement<HTMLElement>('look-zone');
const reticle = getRequiredElement<HTMLElement>('reticle');
const desktopHint = getRequiredElement<HTMLElement>('desktop-hint');

// ============ 1. 初始化渲染器（像素比上限 2，兼顾清晰度与手机 60fps） ============
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: 'high-performance',
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.14;

const camera = new THREE.PerspectiveCamera(65, 1, 0.08, 70);

const updateViewportSize = (): void => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  camera.aspect = w / Math.max(h, 1);
  // 竖屏适当加宽纵向视野，确保能同时看清近处瓷砖、浅水与两侧立柱
  camera.fov = h > w ? 68 : 60;
  camera.updateProjectionMatrix();
};

updateViewportSize();

// ============ 2. 初始化泳池场景、音频与第一人称控制器 ============
const poolroom = createPoolroomScene();
const audio = createAmbientAudio();

let started = false;
let rippleCount = 0;
let stepCount = 0;
let waterStepCount = 0;

const syncZoneUI = (inWater: boolean): void => {
  zoneIndicator.classList.toggle('in-water', inWater);
  zoneLabel.textContent = inWater ? '浅水区 · 涉水减速' : '干瓷砖走道';
};

const syncAutoRoamUI = (enabled: boolean): void => {
  btnAutoRoam.classList.toggle('active', enabled);
  btnAutoRoam.setAttribute('aria-pressed', String(enabled));
  btnAutoRoam.textContent = enabled ? '漫游中' : '自动漫游';
};

const syncMuteUI = (muted: boolean): void => {
  btnMute.classList.toggle('active', !muted);
  btnMute.setAttribute('aria-pressed', String(muted));
  btnMute.textContent = muted ? '声音：关' : '声音：开';
};

const controller = createFirstPersonController({
  camera,
  canvas,
  joystickZone,
  joystickBase,
  joystickKnob,
  lookZone,
  spawnPoint: poolroom.spawnPoint,
  colliders: poolroom.colliders,
  bounds: poolroom.bounds,
  getFloorSample: poolroom.getFloorSample,
  onStep: (inWater) => {
    stepCount += 1;
    if (inWater) waterStepCount += 1;
    audio.playFootstep(inWater);
  },
  onRipple: (x, z, strength) => {
    rippleCount += 1;
    poolroom.addRipple(x, z, strength);
  },
  onWaterChange: (inWater) => {
    syncZoneUI(inWater);
  },
  onAutoRoamChange: (enabled) => {
    syncAutoRoamUI(enabled);
  },
});

syncZoneUI(false);
syncAutoRoamUI(false);
syncMuteUI(false);

// ============ 3. UI 交互 ============
btnStart.addEventListener('click', () => {
  if (started) return;
  started = true;
  void audio.start();

  startOverlay.classList.add('fading');
  window.setTimeout(() => {
    startOverlay.classList.add('hidden');
  }, 450);

  hud.classList.remove('hidden');
  touchLayer.classList.remove('hidden');
  reticle.classList.remove('hidden');
  desktopHint.classList.remove('hidden');
  controller.setEnabled(true);
});

btnAutoRoam.addEventListener('click', (e) => {
  e.stopPropagation();
  controller.toggleAutoRoam();
});

btnMute.addEventListener('click', (e) => {
  e.stopPropagation();
  const nextMuted = !audio.isMuted();
  audio.setMuted(nextMuted);
  syncMuteUI(nextMuted);
});

window.addEventListener('resize', updateViewportSize);
window.addEventListener('orientationchange', () => {
  window.setTimeout(updateViewportSize, 80);
});

// ============ 4. 主循环 ============
let lastTime = performance.now();
let rafId = 0;

const animate = (now: number): void => {
  rafId = window.requestAnimationFrame(animate);
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;
  const elapsed = now / 1000;

  const snap = controller.update(dt);

  // 未点击开始前，背景镜头保持极轻微的静止呼吸感
  if (!started) {
    camera.position.y = poolroom.spawnPoint.y + 1.6 + Math.sin(elapsed * 0.7) * 0.015;
    camera.rotation.y = Math.sin(elapsed * 0.22) * 0.035;
  }

  poolroom.update(elapsed, dt, renderer, camera);
  renderer.render(poolroom.scene, camera);

  zoneIndicator.dataset.inWater = String(snap.inWater);
  zoneIndicator.dataset.speed = snap.speed.toFixed(2);
  zoneIndicator.dataset.ripples = String(rippleCount);
  zoneIndicator.dataset.pos = `${snap.x.toFixed(2)},${snap.z.toFixed(2)}`;
  zoneIndicator.dataset.yaw = snap.yaw.toFixed(2);

  window.__POOLROOM_STATE__ = {
    started,
    x: Number(snap.x.toFixed(3)),
    y: Number(snap.y.toFixed(3)),
    z: Number(snap.z.toFixed(3)),
    yaw: Number(snap.yaw.toFixed(3)),
    pitch: Number(snap.pitch.toFixed(3)),
    inWater: snap.inWater,
    speed: Number(snap.speed.toFixed(3)),
    autoRoam: snap.autoRoam,
    rippleCount,
    stepCount,
    waterStepCount,
  };
};

rafId = window.requestAnimationFrame(animate);

window.addEventListener('beforeunload', () => {
  window.cancelAnimationFrame(rafId);
  controller.dispose();
  poolroom.dispose();
  audio.dispose();
  renderer.dispose();
});
