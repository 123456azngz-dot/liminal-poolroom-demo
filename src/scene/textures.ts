import * as THREE from 'three';

export interface TileTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function configureTexture(
  tex: THREE.CanvasTexture,
  repeatX: number,
  repeatY: number,
  isColor: boolean
): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 8;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 程序化生成 Blender 风格高光白瓷砖 PBR 贴图组：
 * - map: 纯净冷白釉面 + 深灰细砖缝 + 边缘微弱环境光遮蔽
 * - normalMap: 真实切线空间法线贴图（砖缘圆角倒角 + 每块砖独立微倾角 + 釉面微起伏，复刻单砖错落高光反射）
 * - roughnessMap: 砖面低粗糙度镜面釉感 + 砖缝哑光水泥质感
 */
export function createPorcelainTileTextures(options?: {
  gridCount?: number;
  repeatX?: number;
  repeatY?: number;
  baseTint?: [number, number, number];
  groutTint?: [number, number, number];
  tiltStrength?: number;
  bevelStrength?: number;
  seed?: number;
}): TileTextureSet {
  const size = 512;
  const grid = options?.gridCount ?? 8; // 512px 内 8x8 块瓷砖，配合世界坐标 UV (每块砖 0.40m)
  const tilePx = size / grid; // 64px / tile
  const groutHalf = 1.6; // 约 3.2px 深灰砖缝，锐利干净
  const bevelWidth = 6.5; // 砖缘釉面倒角宽度
  const [br, bg, bb] = options?.baseTint ?? [244, 247, 250];
  const [gr, gg, gb] = options?.groutTint ?? [66, 76, 84];
  const tiltStrength = options?.tiltStrength ?? 0.085;
  const bevelStrength = options?.bevelStrength ?? 0.52;
  const rand = seededRandom(options?.seed ?? 2026);

  // 预生成每块砖的独立微倾角与色温微差
  const tileParams: Array<{
    tx: number;
    ty: number;
    wavePhaseX: number;
    wavePhaseY: number;
    shade: number;
    rough: number;
  }> = [];

  for (let i = 0; i < grid * grid; i++) {
    tileParams.push({
      tx: (rand() - 0.5) * 2 * tiltStrength,
      ty: (rand() - 0.5) * 2 * tiltStrength,
      wavePhaseX: rand() * Math.PI * 2,
      wavePhaseY: rand() * Math.PI * 2,
      shade: (rand() - 0.5) * 7,
      rough: 28 + rand() * 16, // 约 0.11 ~ 0.17 粗糙度
    });
  }

  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const cCtx = colorCanvas.getContext('2d')!;
  const cImg = cCtx.createImageData(size, size);

  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nCtx = normalCanvas.getContext('2d')!;
  const nImg = nCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const cData = cImg.data;
  const nData = nImg.data;
  const rData = rImg.data;

  for (let py = 0; py < size; py++) {
    const row = Math.min(grid - 1, Math.floor(py / tilePx));
    const localY = py - row * tilePx; // 0 .. tilePx
    const distTop = localY;
    const distBottom = tilePx - localY;
    const edgeDistY = Math.min(distTop, distBottom);

    for (let px = 0; px < size; px++) {
      const col = Math.min(grid - 1, Math.floor(px / tilePx));
      const localX = px - col * tilePx;
      const distLeft = localX;
      const distRight = tilePx - localX;
      const edgeDistX = Math.min(distLeft, distRight);
      const minEdge = Math.min(edgeDistX, edgeDistY);

      const idx = (py * size + px) * 4;
      const param = tileParams[row * grid + col];

      if (minEdge < groutHalf) {
        // 砖缝凹槽（深冷灰哑光水泥）
        const grooveDepth = minEdge / groutHalf;
        const gShade = 0.85 + 0.15 * grooveDepth;
        cData[idx] = Math.round(gr * gShade);
        cData[idx + 1] = Math.round(gg * gShade);
        cData[idx + 2] = Math.round(gb * gShade);
        cData[idx + 3] = 255;

        nData[idx] = 128;
        nData[idx + 1] = 128;
        nData[idx + 2] = 255;
        nData[idx + 3] = 255;

        rData[idx] = 228;
        rData[idx + 1] = 228;
        rData[idx + 2] = 228;
        rData[idx + 3] = 255;
      } else {
        // 瓷砖釉面区域
        const u = (localX - groutHalf) / (tilePx - groutHalf * 2);
        const v = (localY - groutHalf) / (tilePx - groutHalf * 2);

        // 边缘柔和 AO 过渡，让砖缝更有立体厚度感
        const ao = THREE.MathUtils.clamp((minEdge - groutHalf) / 3.0, 0.72, 1.0);
        // 瓷砖中心极轻微亮泽饱满感
        const pillow = 1.0 - 0.018 * ((u - 0.5) * (u - 0.5) + (v - 0.5) * (v - 0.5)) * 4.0;

        const r = THREE.MathUtils.clamp(Math.round((br + param.shade) * ao * pillow), 0, 255);
        const g = THREE.MathUtils.clamp(Math.round((bg + param.shade) * ao * pillow), 0, 255);
        const b = THREE.MathUtils.clamp(Math.round((bb + param.shade * 0.9) * ao * pillow), 0, 255);

        cData[idx] = r;
        cData[idx + 1] = g;
        cData[idx + 2] = b;
        cData[idx + 3] = 255;

        // 计算切线空间法线：砖缘圆润倒角 + 单砖随机微倾角 + 釉面柔和微纹
        let nx = param.tx;
        let ny = param.ty;

        // 陶瓷烧制釉面微波动（模拟图2/图4墙面水波与高光碎裂感）
        nx += Math.sin(u * Math.PI * 2.0 + param.wavePhaseX) * 0.032;
        ny += Math.cos(v * Math.PI * 2.0 + param.wavePhaseY) * 0.032;

        // 四周边缘圆润倒角法线
        if (distLeft - groutHalf < bevelWidth) {
          const t = 1.0 - (distLeft - groutHalf) / bevelWidth;
          nx -= t * t * bevelStrength;
        } else if (distRight - groutHalf < bevelWidth) {
          const t = 1.0 - (distRight - groutHalf) / bevelWidth;
          nx += t * t * bevelStrength;
        }

        // Canvas Y 向下，OpenGL Normal Map Y(G) 向上
        if (distTop - groutHalf < bevelWidth) {
          const t = 1.0 - (distTop - groutHalf) / bevelWidth;
          ny += t * t * bevelStrength;
        } else if (distBottom - groutHalf < bevelWidth) {
          const t = 1.0 - (distBottom - groutHalf) / bevelWidth;
          ny -= t * t * bevelStrength;
        }

        const nz = 1.0;
        const invLen = 1.0 / Math.hypot(nx, ny, nz);

        nData[idx] = Math.round((nx * invLen * 0.5 + 0.5) * 255);
        nData[idx + 1] = Math.round((ny * invLen * 0.5 + 0.5) * 255);
        nData[idx + 2] = Math.round((nz * invLen * 0.5 + 0.5) * 255);
        nData[idx + 3] = 255;

        const roughByte = Math.round(
          THREE.MathUtils.clamp(param.rough + (1.0 - ao) * 95, 18, 225)
        );
        rData[idx] = roughByte;
        rData[idx + 1] = roughByte;
        rData[idx + 2] = roughByte;
        rData[idx + 3] = 255;
      }
    }
  }

  cCtx.putImageData(cImg, 0, 0);
  nCtx.putImageData(nImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const rx = options?.repeatX ?? 1;
  const ry = options?.repeatY ?? 1;

  return {
    map: configureTexture(new THREE.CanvasTexture(colorCanvas), rx, ry, true),
    normalMap: configureTexture(new THREE.CanvasTexture(normalCanvas), rx, ry, false),
    roughnessMap: configureTexture(new THREE.CanvasTexture(roughCanvas), rx, ry, false),
  };
}

/**
 * 程序化生成大型白色矿棉吸音板吊顶网格贴图（搭配嵌入式方形平板灯）
 */
export function createCeilingGridTexture(repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const size = 256;
  const rand = seededRandom(9012);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#e5ecef';
  ctx.fillRect(0, 0, size, size);

  // 细腻声学吊顶颗粒
  for (let i = 0; i < 420; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.8 + rand() * 1.8;
    ctx.fillStyle = rand() > 0.5 ? 'rgba(155, 170, 178, 0.14)' : 'rgba(255, 255, 255, 0.2)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 吊顶龙骨细格线（4x4 分格）
  const step = size / 4;
  ctx.strokeStyle = 'rgba(132, 146, 154, 0.52)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    const pos = i * step;
    ctx.beginPath();
    ctx.moveTo(pos, 0);
    ctx.lineTo(pos, size);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, pos);
    ctx.lineTo(size, pos);
    ctx.stroke();
  }

  return configureTexture(new THREE.CanvasTexture(canvas), repeatX, repeatY, true);
}

/**
 * 程序化生成带柔和光晕边缘的嵌入式方形发光平板灯贴图（复刻图2/图3顶灯柔光泛光感）
 */
export function createCeilingLightPanelTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let py = 0; py < size; py++) {
    const ny = (py / (size - 1)) * 2 - 1; // -1 .. 1
    for (let px = 0; px < size; px++) {
      const nx = (px / (size - 1)) * 2 - 1; // -1 .. 1
      // 方圆形切比雪夫超椭圆距离：中心纯亮发光板，外圈柔和冷白光晕融入吊顶底色
      const boxDist = Math.max(Math.abs(nx), Math.abs(ny));
      let core = 1.0 - THREE.MathUtils.smoothstep(boxDist, 0.68, 0.84);
      const halo = (1.0 - THREE.MathUtils.smoothstep(boxDist, 0.66, 1.0)) * 0.42;
      const lum = Math.min(1.0, core + halo);

      // 外边缘与白色矿棉吊顶自然衔接
      const r = Math.round(THREE.MathUtils.lerp(212, 252, lum));
      const g = Math.round(THREE.MathUtils.lerp(220, 254, lum));
      const b = Math.round(THREE.MathUtils.lerp(226, 255, lum));
      const a = Math.round(THREE.MathUtils.clamp(lum * 1.15, 0.0, 1.0) * 255);

      const idx = (py * size + px) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 程序化生成无缝水波焦散贴图（用于浅水池底与近水高墙上的波光反射，复刻图4墙面水光）
 */
export function createWaterCausticsTexture(repeatX = 1, repeatY = 1): THREE.CanvasTexture {
  const size = 256;
  const rand = seededRandom(7731);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  // 在周期环面上布置 Voronoi 晶胞点以保证 100% 无缝平铺
  const numPts = 26;
  const pts: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < numPts; i++) {
    pts.push({ x: rand(), y: rand() });
  }

  for (let py = 0; py < size; py++) {
    const v = py / size;
    for (let px = 0; px < size; px++) {
      const u = px / size;
      let d1 = 999;
      let d2 = 999;

      for (let i = 0; i < numPts; i++) {
        let dx = Math.abs(u - pts[i].x);
        let dy = Math.abs(v - pts[i].y);
        if (dx > 0.5) dx = 1.0 - dx;
        if (dy > 0.5) dy = 1.0 - dy;
        const d = Math.hypot(dx, dy);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }

      // 晶胞边界亮线形成自然水面焦散网纹
      const ridge = Math.max(0, 1.0 - (d2 - d1) * 15.5);
      const intensity = Math.pow(ridge, 2.4);
      const val = Math.min(255, Math.round(intensity * 255));

      const idx = (py * size + px) * 4;
      data[idx] = Math.round(val * 0.88);
      data[idx + 1] = Math.round(val * 0.98);
      data[idx + 2] = val;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);
  return configureTexture(new THREE.CanvasTexture(canvas), repeatX, repeatY, false);
}

/**
 * 使用 PMREMGenerator 生成高动态感泳池大厅环境反射贴图（让每块白瓷砖都能反射出顶棚亮灯阵列与浅青水光）
 */
export function createPoolroomEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0xd5e1e6);

  // 上半球：明亮白色吊顶 + 高亮方形发光灯阵（产生瓷砖高光反射斑）
  const skyGeo = new THREE.SphereGeometry(30, 24, 16);
  const skyColors: number[] = [];
  const posAttr = skyGeo.attributes.position;
  const topColor = new THREE.Color(0xdde6ea);
  const horizonColor = new THREE.Color(0xeef4f7);
  const bottomWaterColor = new THREE.Color(0x1b525c);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const y = posAttr.getY(i) / 30;
    if (y >= 0) {
      tmpColor.lerpColors(horizonColor, topColor, Math.pow(y, 0.6));
    } else {
      tmpColor.lerpColors(horizonColor, bottomWaterColor, Math.min(1, Math.pow(-y, 0.45) * 1.2));
    }
    skyColors.push(tmpColor.r, tmpColor.g, tmpColor.b);
  }
  skyGeo.setAttribute('color', new THREE.Float32BufferAttribute(skyColors, 3));
  const skyMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));

  // 在环境球顶部布置高亮度灯板阵列，使瓷砖法线能反射出清晰的亮斑网格
  const panelGeo = new THREE.PlaneGeometry(2.2, 2.2);
  const panelMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.4, 2.5, 2.55),
    side: THREE.DoubleSide,
  });

  for (let gx = -3; gx <= 3; gx++) {
    for (let gz = -3; gz <= 3; gz++) {
      const p = new THREE.Mesh(panelGeo, panelMat);
      p.position.set(gx * 5.2, 9.5, gz * 5.2);
      p.rotation.x = Math.PI / 2;
      envScene.add(p);
    }
  }

  const rt = pmrem.fromScene(envScene, 0.015);
  skyGeo.dispose();
  skyMat.dispose();
  panelGeo.dispose();
  panelMat.dispose();
  pmrem.dispose();

  return rt.texture;
}
