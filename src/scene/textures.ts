import * as THREE from 'three';

export interface TileTextureSet {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function configureRepeat(
  tex: THREE.CanvasTexture,
  repeatX: number,
  repeatY: number,
  isColor: boolean
): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 程序化生成白瓷砖贴图组（漫反射 + 凹凸 + 粗糙度），确保近处砖缝清晰且表面有潮湿微反光
 */
export function createCeramicTileTextures(options: {
  gridCount?: number;
  repeatX?: number;
  repeatY?: number;
  baseTint?: [number, number, number];
  groutTint?: [number, number, number];
  dampBottom?: boolean;
  seed?: number;
}): TileTextureSet {
  const size = 512;
  const grid = options.gridCount ?? 4;
  const tilePx = size / grid;
  const groutPx = Math.max(3, Math.round(size * 0.011));
  const [br, bg, bb] = options.baseTint ?? [234, 241, 240];
  const [gr, gg, gb] = options.groutTint ?? [142, 158, 159];
  const rand = seededRandom(options.seed ?? 1024);

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  // 底层填缝色
  cCtx.fillStyle = `rgb(${gr}, ${gg}, ${gb})`;
  cCtx.fillRect(0, 0, size, size);

  bCtx.fillStyle = 'rgb(45, 45, 45)';
  bCtx.fillRect(0, 0, size, size);

  rCtx.fillStyle = 'rgb(228, 228, 228)';
  rCtx.fillRect(0, 0, size, size);

  for (let row = 0; row < grid; row++) {
    for (let col = 0; col < grid; col++) {
      const x = col * tilePx + groutPx * 0.5;
      const y = row * tilePx + groutPx * 0.5;
      const w = tilePx - groutPx;
      const h = tilePx - groutPx;

      // 每块砖轻微色差，避免过于机械
      const delta = (rand() - 0.5) * 14;
      const coolShift = (rand() - 0.5) * 6;
      const r = Math.min(252, Math.max(195, Math.round(br + delta - coolShift * 0.4)));
      const g = Math.min(254, Math.max(202, Math.round(bg + delta + coolShift * 0.2)));
      const b = Math.min(254, Math.max(202, Math.round(bb + delta + coolShift * 0.5)));

      // 釉面渐变（模拟瓷砖微弧度反光）
      const grad = cCtx.createLinearGradient(x, y, x + w, y + h);
      grad.addColorStop(0, `rgb(${Math.min(255, r + 5)}, ${Math.min(255, g + 5)}, ${Math.min(255, b + 5)})`);
      grad.addColorStop(0.55, `rgb(${r}, ${g}, ${b})`);
      grad.addColorStop(1, `rgb(${Math.max(170, r - 8)}, ${Math.max(175, g - 7)}, ${Math.max(175, b - 6)})`);
      cCtx.fillStyle = grad;
      cCtx.fillRect(x, y, w, h);

      // 砖缘细微倒角高光/暗边
      cCtx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
      cCtx.lineWidth = 1.2;
      cCtx.strokeRect(x + 0.6, y + 0.6, w - 1.2, h - 1.2);

      // 细微水雾斑点
      for (let i = 0; i < 6; i++) {
        const sx = x + rand() * w;
        const sy = y + rand() * h;
        const sr = 2 + rand() * 8;
        cCtx.fillStyle = rand() > 0.5 ? 'rgba(190, 214, 212, 0.06)' : 'rgba(255, 255, 255, 0.05)';
        cCtx.beginPath();
        cCtx.arc(sx, sy, sr, 0, Math.PI * 2);
        cCtx.fill();
      }

      // 凹凸贴图：砖面隆起，边缘柔和倒角
      bCtx.fillStyle = 'rgb(218, 218, 218)';
      bCtx.fillRect(x, y, w, h);
      bCtx.fillStyle = 'rgb(245, 245, 245)';
      bCtx.fillRect(x + 2, y + 2, w - 4, h - 4);

      // 粗糙度贴图：湿润瓷砖光滑，砖缝粗糙
      const roughVal = Math.round(58 + rand() * 24);
      rCtx.fillStyle = `rgb(${roughVal}, ${roughVal}, ${roughVal})`;
      rCtx.fillRect(x, y, w, h);
    }
  }

  // 可选：底部潮湿水渍渐变（用于立柱和墙面近水处）
  if (options.dampBottom) {
    const dampGrad = cCtx.createLinearGradient(0, size * 0.62, 0, size);
    dampGrad.addColorStop(0, 'rgba(65, 112, 110, 0)');
    dampGrad.addColorStop(0.65, 'rgba(52, 98, 96, 0.14)');
    dampGrad.addColorStop(1, 'rgba(35, 78, 78, 0.32)');
    cCtx.fillStyle = dampGrad;
    cCtx.fillRect(0, size * 0.62, size, size * 0.38);

    const wetRough = rCtx.createLinearGradient(0, size * 0.6, 0, size);
    wetRough.addColorStop(0, 'rgba(25, 25, 25, 0)');
    wetRough.addColorStop(1, 'rgba(22, 22, 22, 0.65)');
    rCtx.fillStyle = wetRough;
    rCtx.fillRect(0, size * 0.6, size, size * 0.4);
  }

  const repeatX = options.repeatX ?? 1;
  const repeatY = options.repeatY ?? 1;

  return {
    map: configureRepeat(new THREE.CanvasTexture(colorCanvas), repeatX, repeatY, true),
    bumpMap: configureRepeat(new THREE.CanvasTexture(bumpCanvas), repeatX, repeatY, false),
    roughnessMap: configureRepeat(new THREE.CanvasTexture(roughCanvas), repeatX, repeatY, false),
  };
}

/**
 * 程序化生成天花板浅灰白潮湿网格贴图
 */
export function createCeilingTexture(repeatX: number, repeatY: number): THREE.CanvasTexture {
  const size = 256;
  const rand = seededRandom(8842);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#cfd8d7';
  ctx.fillRect(0, 0, size, size);

  // 轻微潮湿斑驳
  for (let i = 0; i < 70; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 10 + rand() * 34;
    ctx.fillStyle = rand() > 0.45 ? 'rgba(130, 152, 152, 0.05)' : 'rgba(240, 248, 247, 0.05)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 淡吊顶接缝
  ctx.strokeStyle = 'rgba(110, 128, 128, 0.35)';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, size - 2, size - 2);
  ctx.beginPath();
  ctx.moveTo(size * 0.5, 0);
  ctx.lineTo(size * 0.5, size);
  ctx.moveTo(0, size * 0.5);
  ctx.lineTo(size, size * 0.5);
  ctx.stroke();

  return configureRepeat(new THREE.CanvasTexture(canvas), repeatX, repeatY, true);
}
