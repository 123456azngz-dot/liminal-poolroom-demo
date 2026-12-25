import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import poolroomMeta from './poolroomMeta.json';
import {
  createCeilingGridTexture,
  createCeilingLightPanelTexture,
  createPoolroomEnvironmentMap,
  createPorcelainTileTextures,
  createWaterCausticsTexture,
} from './textures';

export interface AABBCollider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export interface FloorZone {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  y0: number;
  y1: number;
  rampAxis: string;
  priority: number;
}

export interface FloorSample {
  floorY: number;
  inWater: boolean;
  waterDepth: number;
}

export interface PoolroomScene {
  scene: THREE.Scene;
  colliders: AABBCollider[];
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  waterY: number;
  spawnPoint: THREE.Vector3;
  spawnYaw: number;
  spawnPitch: number;
  autoRoamWaypoints: Array<[number, number]>;
  ready: Promise<void>;
  getFloorSample: (x: number, z: number) => FloorSample;
  addRipple: (x: number, z: number, strength?: number) => void;
  update: (
    time: number,
    dt: number,
    renderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera
  ) => void;
  dispose: () => void;
}

const WATER_Y = poolroomMeta.waterY;
const MAX_RIPPLES = 8;

// 明亮冷白远景雾气（复刻参考图2/图3无尽顶灯消失在明亮冷雾地平线的透视感）
const FOG_COLOR_HEX = 0xdbe3e8;
const FOG_DENSITY = 0.0112;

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

  // 自然非轴对齐多层涌浪与细浪法线（彻底消除网格莫尔纹，呈现图3/图4真实液态丝滑水波）
  vec2 liquidWaveNormal(vec2 p, float t) {
    // 随距离平滑衰减高频法线以抑制远景闪烁
    float distAtten = 1.0 / (1.0 + vFogDepth * 0.035);
    vec2 n = vec2(0.0);

    // 1. 宽幅自然涌浪（旋转非正交方向）
    float w1 = dot(p, vec2(1.18, 0.87)) + t * 1.15;
    float w2 = dot(p, vec2(-0.93, 1.31)) - t * 0.98;
    n += vec2(cos(w1) * 0.022 - sin(w2) * 0.019, sin(w1) * 0.018 + cos(w2) * 0.022);

    // 2. 中频交叉水波（产生图4水面温柔起伏）
    float w3 = dot(p, vec2(2.65, -1.75)) - t * 1.75 + sin(w1 * 0.7);
    float w4 = dot(p, vec2(1.55, 2.85)) + t * 1.55 + cos(w2 * 0.7);
    n += vec2(cos(w3) * 0.018, sin(w4) * 0.018) * distAtten;

    // 3. 细腻表层涟漪（产生图3深色水面细碎顶灯亮白碎闪）
    float w5 = dot(p, vec2(5.4, 3.7)) + t * 2.45;
    float w6 = dot(p, vec2(-4.3, 5.9)) - t * 2.20;
    n += vec2(cos(w5) - sin(w6), sin(w5) + cos(w6)) * 0.0085 * distAtten;

    return n;
  }

  // 与 Blender 模型一致的双深度水域（浅水涉水区 0.26m vs 深水海区 2.40m）
  float estimatePoolDepth(vec2 p) {
    float inShallowX = step(-23.3, p.x) * (1.0 - smoothstep(17.5, 18.2, p.x));
    float inShallowZ = step(-48.1, p.y) * (1.0 - smoothstep(20.5, 21.3, p.y));
    float shallowMask = inShallowX * inShallowZ;
    return mix(2.40, 0.26, shallowMask);
  }

  void main() {
    vec2 p = vWorldPos.xz;
    vec2 normalOffset = liquidWaveNormal(p, uTime);
    float rippleCrest = 0.0;

    // 叠加玩家涉水脚步产生的扩散圆环水纹
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      vec4 rip = uRipples[i];
      if (rip.w > 0.001) {
        float age = uTime - rip.z;
        if (age >= 0.0 && age < 3.6) {
          vec2 diff = p - rip.xy;
          float dist = length(diff);
          float radius = 0.20 + age * 1.45;
          float ringDist = dist - radius;
          float envelope = exp(-ringDist * ringDist * 8.0) * exp(-age * 0.95) * rip.w;
          float wave = sin(ringDist * 16.0 - age * 2.3);
          vec2 dir = dist > 0.001 ? diff / dist : vec2(0.0);
          normalOffset += dir * wave * envelope * 0.14;
          rippleCrest += (0.5 + 0.5 * wave) * envelope * 0.45;
        }
      }
    }

    vec3 N = normalize(vec3(-normalOffset.x * 2.2, 1.0, -normalOffset.y * 2.2));
    vec3 V = normalize(cameraPosition - vWorldPos);
    float ndotv = clamp(dot(N, V), 0.0, 1.0);

    // 菲涅尔反射：近处俯视清澈见底，中远景低掠射角呈丝滑镜面与暗青水色
    float fresnel = 0.10 + 0.86 * pow(1.0 - ndotv, 3.4);

    // 采样 Mipmap 抗锯齿平面反射贴图（适度物理折射偏移，彻底杜绝砖缝线条伪影）
    vec2 ndc = vClipPos.xy / max(vClipPos.w, 0.0001);
    vec2 reflectUV = vec2(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
    reflectUV += normalOffset * 0.072;
    reflectUV = clamp(reflectUV, vec2(0.003), vec2(0.997));
    vec3 reflectCol = texture2D(uReflectMap, reflectUV).rgb;

    // 物理水体吸收色：复刻图3/图4冷青灰绿浅水与深邃墨青深水（自然克制，不过曝不荧光）
    float depth = estimatePoolDepth(p);
    float deepFactor = smoothstep(0.30, 1.60, depth);
    float viewPathDepth = depth / max(ndotv, 0.22);
    float absorb = 1.0 - exp(-viewPathDepth * 0.85);

    vec3 shallowTint = vec3(0.20, 0.42, 0.47);
    vec3 deepTint = vec3(0.032, 0.105, 0.138);
    vec3 waterBody = mix(shallowTint, deepTint, clamp(deepFactor * 0.75 + absorb * 0.35, 0.0, 1.0));

    // 水波顶灯高光碎闪（复刻图3水面白色亮斑）
    vec3 L1 = normalize(vec3(0.24, 1.0, 0.18));
    vec3 H1 = normalize(L1 + V);
    float glint1 = pow(max(dot(N, H1), 0.0), 160.0) * 0.95;

    vec3 L2 = normalize(vec3(-0.18, 1.0, -0.28));
    vec3 H2 = normalize(L2 + V);
    float glint2 = pow(max(dot(N, H2), 0.0), 110.0) * 0.55;

    vec3 color = mix(waterBody, reflectCol * vec3(0.90, 0.96, 0.98), clamp(fresnel, 0.0, 0.92));
    color += vec3(0.94, 0.98, 1.0) * (glint1 + glint2 + rippleCrest * 0.26);

    // 浅水与深水池壁边缘的柔和青蓝过渡带（图2/图3）
    float ledgeDist = min(abs(p.x - 18.0), abs(p.y - (-48.0)));
    float ledgeGlow = (1.0 - smoothstep(0.0, 0.65, ledgeDist)) *
      step(-23.2, p.x) * step(p.x, 18.7) * step(-48.7, p.y) * step(p.y, 21.0);
    color += vec3(0.08, 0.28, 0.34) * ledgeGlow * 0.55;

    // 匹配场景冷白雾气
    float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
    fogFactor = clamp(fogFactor, 0.0, 1.0);
    color = mix(color, uFogColor, fogFactor);

    // 浅水区近处透出水下白瓷砖与柔和阴影，随距离和掠射角渐变为深沉水面
    float baseAlpha = mix(0.56, 0.94, clamp(deepFactor + absorb * 0.3, 0.0, 1.0));
    float alpha = mix(baseAlpha, 0.97, fresnel);
    alpha = clamp(alpha + rippleCrest * 0.14 + fogFactor * 0.45, 0.54, 1.0);

    gl_FragColor = vec4(color, alpha);
  }
`;

const floorZones: FloorZone[] = [...(poolroomMeta.floorZones as FloorZone[])].sort(
  (a, b) => b.priority - a.priority
);

export function samplePoolFloor(x: number, z: number): FloorSample {
  let floorY = poolroomMeta.shallowY;

  for (let i = 0; i < floorZones.length; i++) {
    const zf = floorZones[i];
    if (x >= zf.minX && x <= zf.maxX && z >= zf.minZ && z <= zf.maxZ) {
      if (zf.rampAxis === 'z') {
        const t = THREE.MathUtils.clamp(
          (z - zf.minZ) / Math.max(0.001, zf.maxZ - zf.minZ),
          0,
          1
        );
        floorY = THREE.MathUtils.lerp(zf.y0, zf.y1, t);
      } else if (zf.rampAxis === 'x') {
        const t = THREE.MathUtils.clamp(
          (x - zf.minX) / Math.max(0.001, zf.maxX - zf.minX),
          0,
          1
        );
        floorY = THREE.MathUtils.lerp(zf.y0, zf.y1, t);
      } else {
        floorY = zf.y0;
      }
      break;
    }
  }

  const waterDepth = Math.max(0, WATER_Y - floorY);
  const inWater = waterDepth > 0.05;
  return { floorY, inWater, waterDepth };
}

/**
 * 为白瓷砖 PBR 材质注入柔和墙面水光反射（复刻图4高墙上的粼粼波光）与转角环境光遮蔽感
 */
function injectPorcelainRealism(
  material: THREE.MeshPhysicalMaterial,
  causticsTex: THREE.Texture,
  timeUniform: { value: number },
  mode: 'above' | 'submerged'
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uCausticsMap = { value: causticsTex };
    shader.uniforms.uCausticsTime = timeUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying vec3 vPoolWorldPos;
        varying vec3 vPoolWorldNormal;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 poolWp = modelMatrix * vec4(transformed, 1.0);
        vPoolWorldPos = poolWp.xyz;
        vPoolWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        `
      );

    const effectLogic =
      mode === 'above'
        ? /* glsl */ `
          // 1. 墙根近水与吊顶交界处的柔和建筑环境光遮蔽 (Contact AO)，消除生硬贴边感
          float h = vPoolWorldPos.y - ${WATER_Y.toFixed(2)};
          float waterLineAO = mix(0.84, 1.0, smoothstep(0.0, 0.55, h));
          float ceilingJoinAO = mix(1.0, 0.82, smoothstep(8.2, 9.4, vPoolWorldPos.y));
          outgoingLight *= (waterLineAO * ceilingJoinAO);

          // 2. 近水白砖墙面与斜撑上的闪烁水波反光斑（复刻参考图4墙体高光波纹）
          float wallMask = 1.0 - abs(vPoolWorldNormal.y);
          float heightMask = smoothstep(0.05, 0.8, h) * (1.0 - smoothstep(2.2, 6.8, h));
          if (wallMask * heightMask > 0.01) {
            vec2 cUv1 = vec2(vPoolWorldPos.x * 0.8 + vPoolWorldPos.z * 0.9, h * 1.15) * 0.22
              + vec2(uCausticsTime * 0.042, -uCausticsTime * 0.028);
            vec2 cUv2 = vec2(vPoolWorldPos.x * 0.9 - vPoolWorldPos.z * 0.8, h * 0.95) * 0.29
              + vec2(-uCausticsTime * 0.035, uCausticsTime * 0.024);
            float c1 = texture2D(uCausticsMap, cUv1).b;
            float c2 = texture2D(uCausticsMap, cUv2).b;
            float causticShimmer = pow(c1 * c2 * 2.1, 1.6);
            outgoingLight += vec3(0.86, 0.95, 1.0) * causticShimmer * wallMask * heightMask * 0.36;
          }
        `
        : /* glsl */ `
          // 水下浅水白瓷砖池底柔和自然焦散（避免过曝线条）
          vec2 sUv1 = vPoolWorldPos.xz * 0.24 + vec2(uCausticsTime * 0.04, uCausticsTime * 0.03);
          vec2 sUv2 = vPoolWorldPos.xz * 0.31 - vec2(uCausticsTime * 0.032, -uCausticsTime * 0.038);
          float sc1 = texture2D(uCausticsMap, sUv1).b;
          float sc2 = texture2D(uCausticsMap, sUv2).b;
          float subCaustic = pow(sc1 * sc2 * 1.9, 1.5);
          outgoingLight += vec3(0.45, 0.72, 0.78) * subCaustic * 0.14;
        `;

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform sampler2D uCausticsMap;
        uniform float uCausticsTime;
        varying vec3 vPoolWorldPos;
        varying vec3 vPoolWorldNormal;
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        ${effectLogic}
        #include <opaque_fragment>
        `
      );
  };
}

export function createPoolroomScene(renderer: THREE.WebGLRenderer): PoolroomScene {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(FOG_COLOR_HEX);
  scene.fog = new THREE.FogExp2(FOG_COLOR_HEX, FOG_DENSITY);

  const disposables: Array<{ dispose: () => void }> = [];
  const sharedTimeUniform = { value: 0 };

  // ============ 1. PMREM 环境反射贴图 ============
  const envMap = createPoolroomEnvironmentMap(renderer);
  scene.environment = envMap;
  scene.environmentIntensity = 0.85;
  disposables.push(envMap);

  // ============ 2. 程序化高光白瓷砖 PBR 材质与柔光吊顶 ============
  const porcelainAbove = createPorcelainTileTextures({
    gridCount: 8,
    baseTint: [242, 246, 249],
    groutTint: [60, 70, 78],
    tiltStrength: 0.095,
    bevelStrength: 0.56,
    seed: 2026,
  });
  const porcelainSub = createPorcelainTileTextures({
    gridCount: 8,
    baseTint: [218, 232, 236],
    groutTint: [56, 76, 84],
    tiltStrength: 0.06,
    bevelStrength: 0.45,
    seed: 3038,
  });
  const ceilingTex = createCeilingGridTexture(1, 1);
  const lightPanelTex = createCeilingLightPanelTexture();
  const causticsTex = createWaterCausticsTexture(1, 1);

  const aboveTileMat = new THREE.MeshPhysicalMaterial({
    map: porcelainAbove.map,
    normalMap: porcelainAbove.normalMap,
    normalScale: new THREE.Vector2(0.9, 0.9),
    roughnessMap: porcelainAbove.roughnessMap,
    roughness: 0.76,
    metalness: 0.02,
    clearcoat: 0.92,
    clearcoatRoughness: 0.11,
    clearcoatNormalMap: porcelainAbove.normalMap,
    clearcoatNormalScale: new THREE.Vector2(0.48, 0.48),
    envMapIntensity: 1.32,
    ior: 1.52,
  });
  injectPorcelainRealism(aboveTileMat, causticsTex, sharedTimeUniform, 'above');

  const subTileMat = new THREE.MeshPhysicalMaterial({
    map: porcelainSub.map,
    normalMap: porcelainSub.normalMap,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap: porcelainSub.roughnessMap,
    roughness: 0.85,
    metalness: 0.02,
    clearcoat: 0.45,
    clearcoatRoughness: 0.22,
    envMapIntensity: 0.75,
  });
  injectPorcelainRealism(subTileMat, causticsTex, sharedTimeUniform, 'submerged');

  // 吊顶采用中性浅银灰白 + 柔和环境漫射自发光，彻底消除朝下面发青问题（精准还原图2/图3白色吊顶）
  const ceilingMat = new THREE.MeshStandardMaterial({
    map: ceilingTex,
    color: 0xd8e0e5,
    emissive: new THREE.Color(0xb6c1c8),
    emissiveMap: ceilingTex,
    emissiveIntensity: 0.52,
    roughness: 0.86,
    metalness: 0.02,
    envMapIntensity: 0.35,
  });

  // 嵌入式方形柔光平板灯（带柔和边缘泛光晕，复刻图2/图3顶灯效果）
  const lightPanelMat = new THREE.MeshBasicMaterial({
    map: lightPanelTex,
    color: new THREE.Color(2.25, 2.34, 2.42),
    transparent: true,
    depthWrite: false,
    fog: true,
  });

  disposables.push(
    porcelainAbove.map,
    porcelainAbove.normalMap,
    porcelainAbove.roughnessMap,
    porcelainSub.map,
    porcelainSub.normalMap,
    porcelainSub.roughnessMap,
    ceilingTex,
    lightPanelTex,
    causticsTex,
    aboveTileMat,
    subTileMat,
    ceilingMat,
    lightPanelMat
  );

  // ============ 3. 加载 Blender 4.0 三维模型 (public/models/poolroom.glb) 并开启真实软阴影 ============
  const submergedMeshes: THREE.Object3D[] = [];
  const loader = new GLTFLoader();
  const modelUrl = `${import.meta.env.BASE_URL}models/poolroom.glb`;

  const ready = new Promise<void>((resolve, reject) => {
    loader.load(
      modelUrl,
      (gltf) => {
        gltf.scene.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            const mesh = child as THREE.Mesh;
            if (mesh.name.includes('AboveTiles')) {
              mesh.material = aboveTileMat;
              mesh.castShadow = true;
              mesh.receiveShadow = true;
            } else if (mesh.name.includes('SubmergedTiles')) {
              mesh.material = subTileMat;
              mesh.receiveShadow = true;
              submergedMeshes.push(mesh);
            } else if (mesh.name.includes('CeilingGrid')) {
              mesh.material = ceilingMat;
            } else if (mesh.name.includes('LightPanels')) {
              mesh.material = lightPanelMat;
              mesh.renderOrder = 1;
            }
          }
        });
        scene.add(gltf.scene);
        resolve();
      },
      undefined,
      (err) => {
        console.error('Failed to load Blender poolroom.glb:', err);
        reject(err);
      }
    );
  });

  // ============ 4. 富有体积层次的建筑天光与实时软阴影（复刻图1/图2/图4明暗冷灰立体感） ============
  const hemiLight = new THREE.HemisphereLight(0xf3f8fb, 0x80939e, 0.62);
  scene.add(hemiLight);

  // 主斜射天光 + 跟随玩家的 2048 软阴影（为圆拱内壁、斜撑高墙与涉水门洞投射细腻立体阴影）
  const mainSun = new THREE.DirectionalLight(0xffffff, 1.72);
  mainSun.position.set(24, 30, 18);
  mainSun.castShadow = true;
  mainSun.shadow.mapSize.width = 2048;
  mainSun.shadow.mapSize.height = 2048;
  mainSun.shadow.camera.near = 2;
  mainSun.shadow.camera.far = 110;
  const shadowExtent = 42;
  mainSun.shadow.camera.left = -shadowExtent;
  mainSun.shadow.camera.right = shadowExtent;
  mainSun.shadow.camera.top = shadowExtent;
  mainSun.shadow.camera.bottom = -shadowExtent;
  mainSun.shadow.bias = -0.0005;
  mainSun.shadow.normalBias = 0.028;
  scene.add(mainSun);
  scene.add(mainSun.target);

  // 冷灰蓝暗部漫射补光：让背光瓷砖呈现参考图1/图4中的冷蓝灰色调而非死黑
  const coolFill = new THREE.DirectionalLight(0xc2dae6, 0.42);
  coolFill.position.set(-20, 14, -16);
  scene.add(coolFill);

  // 涉水门洞内殿天井高光
  const sanctumLight = new THREE.PointLight(0xf2fbff, 34, 38, 1.35);
  sanctumLight.position.set(13.0, 12.0, -8.0);
  scene.add(sanctumLight);

  // ============ 5. Mipmap 抗锯齿平面反射 + 双深度丝滑水面 ============
  const reflectRT = new THREE.WebGLRenderTarget(512, 512, {
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    format: THREE.RGBAFormat,
    depthBuffer: true,
    generateMipmaps: true,
  });
  disposables.push(reflectRT);

  const reflectCamera = new THREE.PerspectiveCamera(68, 1, 0.1, 240);
  reflectCamera.rotation.order = 'YXZ';

  const rippleUniforms: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_RIPPLES; i++) {
    rippleUniforms.push(new THREE.Vector4(0, 0, -99, 0));
  }
  let nextRippleIndex = 0;
  let currentTime = 0;

  const wp = poolroomMeta.waterPlane;
  const waterGeo = new THREE.PlaneGeometry(wp.width, wp.length, 1, 1);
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
  waterMesh.position.set(wp.centerX, WATER_Y, wp.centerZ);
  waterMesh.renderOrder = 2;
  scene.add(waterMesh);
  disposables.push(waterGeo, waterMat);

  const addRipple = (x: number, z: number, strength = 1.0): void => {
    rippleUniforms[nextRippleIndex].set(x, z, currentTime, strength);
    nextRippleIndex = (nextRippleIndex + 1) % MAX_RIPPLES;
  };

  const update = (
    time: number,
    dt: number,
    activeRenderer: THREE.WebGLRenderer,
    camera: THREE.PerspectiveCamera
  ): void => {
    currentTime = time;
    sharedTimeUniform.value = time;
    waterMat.uniforms.uTime.value = time;
    void dt;

    // 让软阴影范围始终锚定在玩家附近，保证整条 230m 长廊内近处圆拱与门洞阴影始终锐利
    const snapZ = Math.round(camera.position.z / 4) * 4;
    mainSun.target.position.set(0, 0, snapZ - 10);
    mainSun.position.set(24, 30, snapZ + 8);
    mainSun.target.updateMatrixWorld();

    // 实时平面反射（关闭反射相机阴影刷新以节省移动端 GPU 开销）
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

    const prevTarget = activeRenderer.getRenderTarget();
    const prevShadowAuto = activeRenderer.shadowMap.autoUpdate;
    activeRenderer.shadowMap.autoUpdate = false;
    waterMesh.visible = false;
    for (let i = 0; i < submergedMeshes.length; i++) {
      submergedMeshes[i].visible = false;
    }

    activeRenderer.setRenderTarget(reflectRT);
    activeRenderer.clear();
    activeRenderer.render(scene, reflectCamera);

    activeRenderer.setRenderTarget(prevTarget);
    activeRenderer.shadowMap.autoUpdate = prevShadowAuto;
    waterMesh.visible = true;
    for (let i = 0; i < submergedMeshes.length; i++) {
      submergedMeshes[i].visible = true;
    }
  };

  const dispose = (): void => {
    for (const item of disposables) {
      item.dispose();
    }
  };

  return {
    scene,
    colliders: poolroomMeta.colliders as AABBCollider[],
    bounds: poolroomMeta.bounds,
    waterY: WATER_Y,
    spawnPoint: new THREE.Vector3(
      poolroomMeta.spawn.x,
      poolroomMeta.spawn.y,
      poolroomMeta.spawn.z
    ),
    spawnYaw: poolroomMeta.spawn.yaw,
    spawnPitch: poolroomMeta.spawn.pitch,
    autoRoamWaypoints: poolroomMeta.autoRoamWaypoints as Array<[number, number]>,
    ready,
    getFloorSample: samplePoolFloor,
    addRipple,
    update,
    dispose,
  };
}
