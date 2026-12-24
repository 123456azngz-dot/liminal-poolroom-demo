import * as THREE from 'three';
import { createCeilingTexture, createCeramicTileTextures } from './textures';

export interface AABBCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface FloorSample {
  /** 当前地面高度（干走道为 0，浅水池底为 -0.32，过渡台阶平滑插值） */
  floorY: number;
  /** 是否处于浅水区（脚面浸水） */
  inWater: boolean;
  /** 水深（米，干地为 0） */
  waterDepth: number;
}

export interface PoolroomScene {
  scene: THREE.Scene;
  colliders: AABBCollider[];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  waterY: number;
  spawnPoint: THREE.Vector3;
  getFloorSample: (x: number, z: number) => FloorSample;
  addRipple: (x: number, z: number, strength?: number) => void;
  update: (time: number, dt: number, renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera) => void;
  dispose: () => void;
}

const HALL_HALF_W = 17.5;
const HALL_HALF_L = 33.0;
const CEILING_Y = 5.1;

// 浅水池范围（内池底与外侧台阶范围）
const POOL_OUTER_X = 11.2;
const POOL_INNER_X = 10.0;
const POOL_OUTER_Z_MAX = 13.2;
const POOL_INNER_Z_MAX = 11.8;
const POOL_OUTER_Z_MIN = -23.0;
const POOL_INNER_Z_MIN = -21.6;

const POOL_FLOOR_Y = -0.32;
const WATER_Y = -0.05;

const MAX_RIPPLES = 8;

const FOG_COLOR_HEX = 0x061113;
const FOG_DENSITY = 0.052;

const WATER_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec4 vClipPos;
  varying float vFogDepth;

  void main() {
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPosition.xyz;
    vec4 mvPosition = viewMatrix * worldPosition;
    vFogDepth = -mvPosition.z;
    vClipPos = projectionMatrix * mvPosition;
    gl_Position = vClipPos;
  }
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  uniform sampler2D uReflectMap;
  uniform float uTime;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec4 uRipples[${MAX_RIPPLES}]; // xy = world xz, z = startTime, w = strength

  varying vec3 vWorldPos;
  varying vec4 vClipPos;
  varying float vFogDepth;

  // 轻量级连续环境波纹法线扰动
  vec2 ambientWaveNormal(vec2 p, float t) {
    float w1 = sin(p.x * 2.4 + t * 1.15 + sin(p.y * 1.3 - t * 0.6));
    float w2 = cos(p.y * 2.9 - t * 0.95 + cos(p.x * 1.7 + t * 0.7));
    float w3 = sin((p.x + p.y) * 3.8 - t * 1.45) * 0.55;
    float w4 = cos((p.x - p.y * 1.2) * 5.2 + t * 1.7) * 0.35;
    float dx = (w1 * 0.42 + w3 * 0.34 + w4 * 0.24) * 0.042;
    float dz = (w2 * 0.42 - w3 * 0.34 + w4 * 0.24) * 0.042;
    return vec2(dx, dz);
  }

  void main() {
    vec2 p = vWorldPos.xz;
    vec2 normalOffset = ambientWaveNormal(p, uTime);
    float rippleHighlight = 0.0;

    // 脚下扩散圆环涟漪叠加
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      vec4 rip = uRipples[i];
      if (rip.w > 0.001) {
        float age = uTime - rip.z;
        if (age >= 0.0 && age < 3.6) {
          vec2 diff = p - rip.xy;
          float dist = length(diff);
          float radius = 0.25 + age * 1.42;
          float ringDist = dist - radius;
          float envelope = exp(-ringDist * ringDist * 7.5) * exp(-age * 0.92) * rip.w;
          float wave = sin(ringDist * 16.0 - age * 2.2);
          vec2 dir = dist > 0.001 ? diff / dist : vec2(0.0);
          normalOffset += dir * wave * envelope * 0.32;
          rippleHighlight += (0.55 + 0.45 * wave) * envelope * 0.85;
        }
      }
    }

    vec3 N = normalize(vec3(-normalOffset.x, 1.0, -normalOffset.y));
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndotv = clamp(dot(N, V), 0.0, 1.0);

    // 菲涅尔：近处俯视更透亮可看水底瓷砖，远处平视倒影更强
    float fresnel = 0.24 + 0.68 * pow(1.0 - ndotv, 2.7);

    // 平面反射 UV（由镜像相机垂直翻转映射）
    vec2 ndc = vClipPos.xy / max(vClipPos.w, 0.0001);
    vec2 reflectUV = vec2(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    reflectUV += normalOffset * (0.28 + 0.16 * (1.0 - ndotv));
    reflectUV = clamp(reflectUV, vec2(0.004), vec2(0.996));

    vec3 reflectCol = texture2D(uReflectMap, reflectUV).rgb;

    // 浅青绿色清澈泳池水体色调
    vec3 shallowTint = vec3(0.32, 0.72, 0.70);
    vec3 deepTint = vec3(0.10, 0.34, 0.36);
    float distShade = clamp(vFogDepth / 22.0, 0.0, 1.0);
    vec3 waterBody = mix(shallowTint, deepTint, distShade * 0.65);

    // 来自天花板荧光灯的柔和镜面波光
    vec3 L = normalize(vec3(0.12, 1.0, 0.18));
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 72.0) * 0.52;

    // 组合水体色、立柱/灯管倒影、波光与涟漪高光
    vec3 color = mix(waterBody, reflectCol * vec3(0.84, 0.98, 0.96), fresnel);
    color += vec3(0.76, 0.96, 0.95) * (spec + rippleHighlight * 0.42);

    // 池边微亮水线
    float edgeX = min(abs(abs(p.x) - ${POOL_OUTER_X.toFixed(1)}), 1.0);
    float edgeZ = min(
      min(abs(p.y - ${POOL_OUTER_Z_MAX.toFixed(1)}), abs(p.y - ${POOL_OUTER_Z_MIN.toFixed(1)})),
      1.0
    );
    float edgeMask = 1.0 - smoothstep(0.0, 0.22, min(edgeX, edgeZ));
    color += vec3(0.16, 0.28, 0.27) * edgeMask;

    // 匹配场景指数雾，远处自然融入黑暗雾气
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
    fogFactor = clamp(fogFactor, 0.0, 1.0);
    color = mix(color, uFogColor, fogFactor);

    // 近处适度透明以看清池底瓷砖与浅水感，远处随雾变不透明
    float alpha = mix(0.68, 0.94, fresnel);
    alpha = clamp(alpha + rippleHighlight * 0.15 + fogFactor * 0.32, 0.62, 1.0);

    gl_FragColor = vec4(color, alpha);
  }
`;

/**
 * 根据世界坐标计算地面高程和浅水状态
 */
export function samplePoolFloor(x: number, z: number): FloorSample {
  // 在水池外圈之外为干瓷砖走道
  if (
    Math.abs(x) >= POOL_OUTER_X ||
    z >= POOL_OUTER_Z_MAX ||
    z <= POOL_OUTER_Z_MIN
  ) {
    return { floorY: 0, inWater: false, waterDepth: 0 };
  }

  // 计算到内池底的平滑台阶插值因子 (0 = 走道高度, 1 = 池底)
  const tx = THREE.MathUtils.clamp(
    (POOL_OUTER_X - Math.abs(x)) / (POOL_OUTER_X - POOL_INNER_X),
    0,
    1
  );
  const tzMax = THREE.MathUtils.clamp(
    (POOL_OUTER_Z_MAX - z) / (POOL_OUTER_Z_MAX - POOL_INNER_Z_MAX),
    0,
    1
  );
  const tzMin = THREE.MathUtils.clamp(
    (z - POOL_OUTER_Z_MIN) / (POOL_INNER_Z_MIN - POOL_OUTER_Z_MIN),
    0,
    1
  );

  const depthFactor = Math.min(tx, tzMax, tzMin);
  const floorY = POOL_FLOOR_Y * depthFactor;
  const waterDepth = Math.max(0, WATER_Y - floorY);
  const inWater = waterDepth > 0.04;

  return { floorY, inWater, waterDepth };
}

/**
 * 构建完整的第一人称梦核泳池大厅场景
 */
export function createPoolroomScene(): PoolroomScene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(FOG_COLOR_HEX);
  scene.fog = new THREE.FogExp2(FOG_COLOR_HEX, FOG_DENSITY);

  const colliders: AABBCollider[] = [];
  const disposables: Array<{ dispose: () => void }> = [];

  // ============ 1. 程序化贴图与材质 ============
  const deckTiles = createCeramicTileTextures({
    gridCount: 4,
    repeatX: 1,
    repeatY: 1,
    baseTint: [232, 240, 239],
    groutTint: [130, 148, 150],
    seed: 101,
  });
  const poolFloorTiles = createCeramicTileTextures({
    gridCount: 6,
    repeatX: 18,
    repeatY: 28,
    baseTint: [204, 232, 231],
    groutTint: [112, 154, 155],
    seed: 202,
  });
  const columnTiles = createCeramicTileTextures({
    gridCount: 4,
    repeatX: 2,
    repeatY: 5,
    baseTint: [241, 246, 245],
    groutTint: [144, 160, 162],
    dampBottom: false,
    seed: 303,
  });
  const wallTilesLong = createCeramicTileTextures({
    gridCount: 4,
    repeatX: 33,
    repeatY: 5,
    baseTint: [234, 242, 241],
    groutTint: [138, 154, 156],
    dampBottom: false,
    seed: 404,
  });
  const wallTilesShort = createCeramicTileTextures({
    gridCount: 4,
    repeatX: 18,
    repeatY: 5,
    baseTint: [234, 242, 241],
    groutTint: [138, 154, 156],
    dampBottom: false,
    seed: 505,
  });
  const ceilingMap = createCeilingTexture(14, 24);

  const makeDeckMat = (rx: number, ry: number): THREE.MeshStandardMaterial => {
    const map = deckTiles.map.clone();
    map.repeat.set(rx, ry);
    map.needsUpdate = true;
    const bump = deckTiles.bumpMap.clone();
    bump.repeat.set(rx, ry);
    bump.needsUpdate = true;
    const rough = deckTiles.roughnessMap.clone();
    rough.repeat.set(rx, ry);
    rough.needsUpdate = true;
    const mat = new THREE.MeshStandardMaterial({
      map,
      bumpMap: bump,
      bumpScale: 0.018,
      roughnessMap: rough,
      roughness: 0.45,
      metalness: 0.05,
    });
    disposables.push(map, bump, rough, mat);
    return mat;
  };

  const poolFloorMat = new THREE.MeshStandardMaterial({
    map: poolFloorTiles.map,
    bumpMap: poolFloorTiles.bumpMap,
    bumpScale: 0.015,
    roughnessMap: poolFloorTiles.roughnessMap,
    roughness: 0.52,
    metalness: 0.04,
  });
  const columnMat = new THREE.MeshStandardMaterial({
    map: columnTiles.map,
    bumpMap: columnTiles.bumpMap,
    bumpScale: 0.022,
    roughnessMap: columnTiles.roughnessMap,
    roughness: 0.36,
    metalness: 0.06,
  });
  const wallLongMat = new THREE.MeshStandardMaterial({
    map: wallTilesLong.map,
    bumpMap: wallTilesLong.bumpMap,
    bumpScale: 0.02,
    roughnessMap: wallTilesLong.roughnessMap,
    roughness: 0.42,
    metalness: 0.05,
  });
  const wallShortMat = new THREE.MeshStandardMaterial({
    map: wallTilesShort.map,
    bumpMap: wallTilesShort.bumpMap,
    bumpScale: 0.02,
    roughnessMap: wallTilesShort.roughnessMap,
    roughness: 0.42,
    metalness: 0.05,
  });
  const ceilingMat = new THREE.MeshStandardMaterial({
    map: ceilingMap,
    roughness: 0.88,
    metalness: 0.02,
  });
  const fixtureBodyMat = new THREE.MeshStandardMaterial({
    color: 0xc2d0cf,
    roughness: 0.65,
    metalness: 0.2,
  });
  const tubeMat = new THREE.MeshBasicMaterial({
    color: 0xf2fffd,
  });

  disposables.push(
    deckTiles.map,
    deckTiles.bumpMap,
    deckTiles.roughnessMap,
    poolFloorTiles.map,
    poolFloorTiles.bumpMap,
    poolFloorTiles.roughnessMap,
    columnTiles.map,
    columnTiles.bumpMap,
    columnTiles.roughnessMap,
    wallTilesLong.map,
    wallTilesLong.bumpMap,
    wallTilesLong.roughnessMap,
    wallTilesShort.map,
    wallTilesShort.bumpMap,
    wallTilesShort.roughnessMap,
    ceilingMap,
    poolFloorMat,
    columnMat,
    wallLongMat,
    wallShortMat,
    ceilingMat,
    fixtureBodyMat,
    tubeMat
  );

  // ============ 2. 地面走道、台阶与下沉水池 ============
  const submergedGroup = new THREE.Group();
  scene.add(submergedGroup);

  // 2.1 四周干瓷砖走道（围合出中央水池开口）
  const southLen = HALL_HALF_L - POOL_OUTER_Z_MAX;
  const southDeckGeo = new THREE.PlaneGeometry(HALL_HALF_W * 2, southLen);
  const southDeck = new THREE.Mesh(
    southDeckGeo,
    makeDeckMat(HALL_HALF_W * 1.1, southLen * 0.55)
  );
  southDeck.rotation.x = -Math.PI / 2;
  southDeck.position.set(0, 0, POOL_OUTER_Z_MAX + southLen * 0.5);
  scene.add(southDeck);

  const northLen = POOL_OUTER_Z_MIN - -HALL_HALF_L;
  const northDeckGeo = new THREE.PlaneGeometry(HALL_HALF_W * 2, northLen);
  const northDeck = new THREE.Mesh(
    northDeckGeo,
    makeDeckMat(HALL_HALF_W * 1.1, northLen * 0.55)
  );
  northDeck.rotation.x = -Math.PI / 2;
  northDeck.position.set(0, 0, -HALL_HALF_L + northLen * 0.5);
  scene.add(northDeck);

  const sideWidth = HALL_HALF_W - POOL_OUTER_X;
  const poolLen = POOL_OUTER_Z_MAX - POOL_OUTER_Z_MIN;
  const sideCenterZ = (POOL_OUTER_Z_MAX + POOL_OUTER_Z_MIN) * 0.5;
  const sideDeckGeo = new THREE.PlaneGeometry(sideWidth, poolLen);
  const sideDeckMat = makeDeckMat(sideWidth * 0.55, poolLen * 0.55);

  const leftDeck = new THREE.Mesh(sideDeckGeo, sideDeckMat);
  leftDeck.rotation.x = -Math.PI / 2;
  leftDeck.position.set(-POOL_OUTER_X - sideWidth * 0.5, 0, sideCenterZ);
  scene.add(leftDeck);

  const rightDeck = new THREE.Mesh(sideDeckGeo, sideDeckMat);
  rightDeck.rotation.x = -Math.PI / 2;
  rightDeck.position.set(POOL_OUTER_X + sideWidth * 0.5, 0, sideCenterZ);
  scene.add(rightDeck);

  disposables.push(southDeckGeo, northDeckGeo, sideDeckGeo);

  // 2.2 下沉浅水池底 + 四周白瓷砖缓阶（放入 submergedGroup，反射渲染时隐藏以免遮挡镜像）
  const poolWidth = POOL_OUTER_X * 2;
  const poolFloorGeo = new THREE.PlaneGeometry(poolWidth, poolLen);
  const poolFloor = new THREE.Mesh(poolFloorGeo, poolFloorMat);
  poolFloor.rotation.x = -Math.PI / 2;
  poolFloor.position.set(0, POOL_FLOOR_Y, sideCenterZ);
  submergedGroup.add(poolFloor);
  disposables.push(poolFloorGeo);

  // 三级平滑水池瓷砖台阶（视觉与 samplePoolFloor 对应）
  const stepMat = makeDeckMat(10, 1);
  const stepLevels = [
    { inset: 0.0, width: 0.45, y: -0.09 },
    { inset: 0.45, width: 0.45, y: -0.19 },
    { inset: 0.9, width: 0.45, y: -0.27 },
  ];
  for (const s of stepLevels) {
    const h = Math.abs(POOL_FLOOR_Y - s.y) + 0.04;
    const centerY = s.y - h * 0.5;

    // 南边台阶（入口正前方）
    const southStepGeo = new THREE.BoxGeometry(poolWidth - s.inset * 2, h, s.width);
    const southStep = new THREE.Mesh(southStepGeo, stepMat);
    southStep.position.set(0, centerY, POOL_OUTER_Z_MAX - s.inset - s.width * 0.5);
    submergedGroup.add(southStep);

    // 北边台阶
    const northStep = new THREE.Mesh(southStepGeo, stepMat);
    northStep.position.set(0, centerY, POOL_OUTER_Z_MIN + s.inset + s.width * 0.5);
    submergedGroup.add(northStep);

    // 东西两边台阶
    const sideStepLen = poolLen - (s.inset + s.width) * 2;
    const sideStepGeo = new THREE.BoxGeometry(s.width, h, sideStepLen);
    const westStep = new THREE.Mesh(sideStepGeo, stepMat);
    westStep.position.set(-POOL_OUTER_X + s.inset + s.width * 0.5, centerY, sideCenterZ);
    submergedGroup.add(westStep);

    const eastStep = new THREE.Mesh(sideStepGeo, stepMat);
    eastStep.position.set(POOL_OUTER_X - s.inset - s.width * 0.5, centerY, sideCenterZ);
    submergedGroup.add(eastStep);

    disposables.push(southStepGeo, sideStepGeo);
  }

  // ============ 3. 墙体、天花板与拱壁装饰 ============
  const wallHeight = CEILING_Y + 0.35;
  const wallCenterY = CEILING_Y * 0.5 - 0.15;

  const longWallGeo = new THREE.PlaneGeometry(HALL_HALF_L * 2, wallHeight);
  const westWall = new THREE.Mesh(longWallGeo, wallLongMat);
  westWall.rotation.y = Math.PI / 2;
  westWall.position.set(-HALL_HALF_W, wallCenterY, 0);
  scene.add(westWall);

  const eastWall = new THREE.Mesh(longWallGeo, wallLongMat);
  eastWall.rotation.y = -Math.PI / 2;
  eastWall.position.set(HALL_HALF_W, wallCenterY, 0);
  scene.add(eastWall);

  const shortWallGeo = new THREE.PlaneGeometry(HALL_HALF_W * 2, wallHeight);
  const northWall = new THREE.Mesh(shortWallGeo, wallShortMat);
  northWall.position.set(0, wallCenterY, -HALL_HALF_L);
  scene.add(northWall);

  const southWall = new THREE.Mesh(shortWallGeo, wallShortMat);
  southWall.rotation.y = Math.PI;
  southWall.position.set(0, wallCenterY, HALL_HALF_L);
  scene.add(southWall);

  const ceilingGeo = new THREE.PlaneGeometry(HALL_HALF_W * 2, HALL_HALF_L * 2);
  const ceiling = new THREE.Mesh(ceilingGeo, ceilingMat);
  ceiling.rotation.x = Math.PI / 2;
  ceiling.position.set(0, CEILING_Y, 0);
  scene.add(ceiling);

  disposables.push(longWallGeo, shortWallGeo, ceilingGeo);

  // 侧墙浅壁柱与深色幽暗壁龛门洞（增加梦核建筑纵深，远处融入黑雾）
  const pilasterGeo = new THREE.BoxGeometry(0.95, CEILING_Y, 1.05);
  const darkAlcoveMat = new THREE.MeshBasicMaterial({ color: 0x040b0d });
  const alcoveGeo = new THREE.PlaneGeometry(2.3, 3.2);
  disposables.push(pilasterGeo, darkAlcoveMat, alcoveGeo);

  const pilasterZ: number[] = [];
  for (let z = 24; z >= -26; z -= 6.2) {
    pilasterZ.push(z);
  }
  const pilasterMesh = new THREE.InstancedMesh(pilasterGeo, columnMat, pilasterZ.length * 2);
  const alcoveMesh = new THREE.InstancedMesh(alcoveGeo, darkAlcoveMat, (pilasterZ.length - 1) * 2);
  const dummy = new THREE.Object3D();

  let pIdx = 0;
  for (const z of pilasterZ) {
    for (const side of [-1, 1]) {
      dummy.position.set(side * (HALL_HALF_W - 0.45), CEILING_Y * 0.5, z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pilasterMesh.setMatrixAt(pIdx++, dummy.matrix);
    }
  }
  pilasterMesh.instanceMatrix.needsUpdate = true;
  scene.add(pilasterMesh);

  let aIdx = 0;
  for (let i = 0; i < pilasterZ.length - 1; i++) {
    const midZ = (pilasterZ[i] + pilasterZ[i + 1]) * 0.5;
    for (const side of [-1, 1]) {
      dummy.position.set(side * (HALL_HALF_W - 0.04), 1.6, midZ);
      dummy.rotation.set(0, side < 0 ? Math.PI / 2 : -Math.PI / 2, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      alcoveMesh.setMatrixAt(aIdx++, dummy.matrix);
    }
  }
  alcoveMesh.instanceMatrix.needsUpdate = true;
  scene.add(alcoveMesh);

  // ============ 4. 成排白色立柱（InstancedMesh + 碰撞体） ============
  const columnPositions: Array<{ x: number; z: number; inPool: boolean }> = [];
  const colRowsX = [-12.2, -5.6, 5.6, 12.2];
  for (let z = 22.0; z >= -28.0; z -= 6.2) {
    for (const x of colRowsX) {
      // 保留出生点正前方一点视野净空，不挡视线
      if (Math.abs(x) < 6 && z > 15.0) continue;
      const inPool = Math.abs(x) < POOL_OUTER_X && z < POOL_OUTER_Z_MAX && z > POOL_OUTER_Z_MIN;
      columnPositions.push({ x, z, inPool });
    }
  }

  const colWidth = 1.05;
  const colAboveHeight = CEILING_Y - WATER_Y + 0.06;
  const colAboveGeo = new THREE.BoxGeometry(colWidth, colAboveHeight, colWidth);
  const colCapGeo = new THREE.BoxGeometry(colWidth + 0.24, 0.22, colWidth + 0.24);
  const colBaseSubGeo = new THREE.BoxGeometry(colWidth + 0.06, Math.abs(WATER_Y - POOL_FLOOR_Y) + 0.05, colWidth + 0.06);

  const colInstanced = new THREE.InstancedMesh(colAboveGeo, columnMat, columnPositions.length);
  const capInstanced = new THREE.InstancedMesh(colCapGeo, columnMat, columnPositions.length);
  const subColCount = columnPositions.filter((c) => c.inPool).length;
  const subColInstanced = new THREE.InstancedMesh(colBaseSubGeo, columnMat, Math.max(1, subColCount));

  let subIdx = 0;
  columnPositions.forEach((col, idx) => {
    // 水面以上立柱主体（确保平面反射时不会露出水面下多余几何）
    dummy.position.set(col.x, WATER_Y + colAboveHeight * 0.5 - 0.02, col.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    colInstanced.setMatrixAt(idx, dummy.matrix);

    // 柱顶简洁装饰帽
    dummy.position.set(col.x, CEILING_Y - 0.11, col.z);
    dummy.updateMatrix();
    capInstanced.setMatrixAt(idx, dummy.matrix);

    // 水下柱基（放入 submergedGroup）
    if (col.inPool) {
      dummy.position.set(col.x, (WATER_Y + POOL_FLOOR_Y) * 0.5, col.z);
      dummy.updateMatrix();
      subColInstanced.setMatrixAt(subIdx++, dummy.matrix);
    }

    // 注册立柱 AABB 碰撞盒
    const half = colWidth * 0.5;
    colliders.push({
      minX: col.x - half,
      maxX: col.x + half,
      minZ: col.z - half,
      maxZ: col.z + half,
    });
  });

  colInstanced.instanceMatrix.needsUpdate = true;
  capInstanced.instanceMatrix.needsUpdate = true;
  subColInstanced.instanceMatrix.needsUpdate = true;
  scene.add(colInstanced, capInstanced);
  if (subColCount > 0) {
    submergedGroup.add(subColInstanced);
  }
  disposables.push(colAboveGeo, colCapGeo, colBaseSubGeo);

  // 顶部横梁（沿柱列纵向连接，增强建筑真实感）
  const beamGeo = new THREE.BoxGeometry(0.68, 0.36, HALL_HALF_L * 2);
  const beamInstanced = new THREE.InstancedMesh(beamGeo, columnMat, colRowsX.length);
  colRowsX.forEach((x, idx) => {
    dummy.position.set(x, CEILING_Y - 0.18, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    beamInstanced.setMatrixAt(idx, dummy.matrix);
  });
  beamInstanced.instanceMatrix.needsUpdate = true;
  scene.add(beamInstanced);
  disposables.push(beamGeo);

  // ============ 5. 天花板荧光灯管（InstancedMesh + 点光源） ============
  const lightTracksX = [-8.9, 0.0, 8.9];
  const lightPositions: Array<{ x: number; z: number }> = [];
  for (let z = 20.0; z >= -26.0; z -= 6.2) {
    for (const x of lightTracksX) {
      lightPositions.push({ x, z });
    }
  }

  const housingGeo = new THREE.BoxGeometry(0.32, 0.09, 2.35);
  const tubeGeo = new THREE.BoxGeometry(0.14, 0.055, 2.18);
  const housingInstanced = new THREE.InstancedMesh(housingGeo, fixtureBodyMat, lightPositions.length);
  const tubeInstanced = new THREE.InstancedMesh(tubeGeo, tubeMat, lightPositions.length);

  lightPositions.forEach((lp, idx) => {
    dummy.position.set(lp.x, CEILING_Y - 0.045, lp.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    housingInstanced.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(lp.x, CEILING_Y - 0.095, lp.z);
    dummy.updateMatrix();
    tubeInstanced.setMatrixAt(idx, dummy.matrix);
  });
  housingInstanced.instanceMatrix.needsUpdate = true;
  tubeInstanced.instanceMatrix.needsUpdate = true;
  scene.add(housingInstanced, tubeInstanced);
  disposables.push(housingGeo, tubeGeo);

  // 环境与天花板冷白荧光照明（数量精简以保证移动端 60fps）
  const hemiLight = new THREE.HemisphereLight(0xe4faf8, 0x266b6d, 1.02);
  scene.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xf4fffd, 0.44);
  dirLight.position.set(4, 10, 6);
  scene.add(dirLight);

  const overheadLights: THREE.PointLight[] = [];
  const lightZList = [17.0, 5.0, -7.5, -20.0];
  for (const lz of lightZList) {
    const pt = new THREE.PointLight(0xe8fcfb, 19.5, 24.0, 1.52);
    pt.position.set(0, CEILING_Y - 0.45, lz);
    scene.add(pt);
    overheadLights.push(pt);
  }

  // ============ 6. 浅青绿色水面 + 实时立柱/灯管倒影 + 脚下涟漪 ============
  const reflectRT = new THREE.WebGLRenderTarget(384, 384, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true,
  });
  disposables.push(reflectRT);

  const reflectCamera = new THREE.PerspectiveCamera(65, 1, 0.1, 70);
  reflectCamera.rotation.order = 'YXZ';

  const rippleUniforms: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_RIPPLES; i++) {
    rippleUniforms.push(new THREE.Vector4(0, 0, -99, 0));
  }
  let nextRippleIndex = 0;
  let currentTime = 0;

  const waterGeo = new THREE.PlaneGeometry(poolWidth, poolLen, 1, 1);
  const waterMat = new THREE.ShaderMaterial({
    vertexShader: WATER_VERTEX_SHADER,
    fragmentShader: WATER_FRAGMENT_SHADER,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uReflectMap: { value: reflectRT.texture },
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color(FOG_COLOR_HEX) },
      uFogDensity: { value: FOG_DENSITY },
      uRipples: { value: rippleUniforms },
    },
  });

  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.set(0, WATER_Y, sideCenterZ);
  waterMesh.renderOrder = 2;
  scene.add(waterMesh);
  disposables.push(waterGeo, waterMat);

  // ============ 7. 极淡潮湿漂浮微尘（增强潮湿空气与梦核感） ============
  const mistCount = 120;
  const mistPositions = new Float32Array(mistCount * 3);
  for (let i = 0; i < mistCount; i++) {
    mistPositions[i * 3] = (Math.random() - 0.5) * (HALL_HALF_W * 1.8);
    mistPositions[i * 3 + 1] = 0.25 + Math.random() * (CEILING_Y - 0.8);
    mistPositions[i * 3 + 2] = (Math.random() - 0.5) * (HALL_HALF_L * 1.6);
  }
  const mistGeo = new THREE.BufferGeometry();
  mistGeo.setAttribute('position', new THREE.BufferAttribute(mistPositions, 3));
  const mistMat = new THREE.PointsMaterial({
    color: 0xcbe9e8,
    size: 0.055,
    transparent: true,
    opacity: 0.26,
    depthWrite: false,
  });
  const mistPoints = new THREE.Points(mistGeo, mistMat);
  scene.add(mistPoints);
  disposables.push(mistGeo, mistMat);

  const addRipple = (x: number, z: number, strength = 1.0): void => {
    rippleUniforms[nextRippleIndex].set(x, z, currentTime, strength);
    nextRippleIndex = (nextRippleIndex + 1) % MAX_RIPPLES;
  };

  const update = (
    time: number,
    dt: number,
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera
  ): void => {
    currentTime = time;
    waterMat.uniforms.uTime.value = time;

    // 极轻微的荧光灯呼吸感（柔和克制，绝不闪烁吓人）
    for (let i = 0; i < overheadLights.length; i++) {
      const gentleHum = 1.0 + Math.sin(time * 2.1 + i * 1.7) * 0.025;
      overheadLights[i].intensity = 19.5 * gentleHum;
    }

    // 湿气微尘缓慢漂浮
    mistPoints.position.y = Math.sin(time * 0.32) * 0.08;
    mistPoints.position.x = Math.cos(time * 0.18) * 0.12;
    void dt;

    // 渲染实时平面反射（隐藏水面与水下几何，镜像相机对准水面反射方向）
    reflectCamera.fov = camera.fov;
    reflectCamera.aspect = camera.aspect;
    reflectCamera.near = camera.near;
    reflectCamera.far = camera.far;
    reflectCamera.updateProjectionMatrix();

    reflectCamera.position.set(
      camera.position.x,
      2 * WATER_Y - camera.position.y,
      camera.position.z
    );
    reflectCamera.rotation.set(
      -camera.rotation.x,
      camera.rotation.y,
      -camera.rotation.z
    );

    const prevTarget = renderer.getRenderTarget();
    waterMesh.visible = false;
    submergedGroup.visible = false;
    mistPoints.visible = false;

    renderer.setRenderTarget(reflectRT);
    renderer.clear();
    renderer.render(scene, reflectCamera);

    renderer.setRenderTarget(prevTarget);
    waterMesh.visible = true;
    submergedGroup.visible = true;
    mistPoints.visible = true;
  };

  const dispose = (): void => {
    for (const item of disposables) {
      item.dispose();
    }
  };

  return {
    scene,
    colliders,
    bounds: {
      minX: -HALL_HALF_W + 1.0,
      maxX: HALL_HALF_W - 1.0,
      minZ: -HALL_HALF_L + 1.2,
      maxZ: HALL_HALF_L - 1.2,
    },
    waterY: WATER_Y,
    // 出生点位于南侧干瓷砖走道中央，正前方 2.5m 处即瓷砖台阶与浅青绿色水池
    spawnPoint: new THREE.Vector3(0, 0, 15.6),
    getFloorSample: samplePoolFloor,
    addRipple,
    update,
    dispose,
  };
}
