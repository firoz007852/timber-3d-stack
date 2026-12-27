import * as THREE from 'three';
import { ENVIRONMENTS, GAME_CONFIG } from './config.js';

function seededRand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function noise2D(x, z) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function smoothNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = noise2D(ix, iz);
  const b = noise2D(ix + 1, iz);
  const c = noise2D(ix, iz + 1);
  const d = noise2D(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2D(x, z, octaves = 4) {
  let v = 0;
  let a = 0.5;
  let f = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    v += a * smoothNoise(x * f, z * f);
    norm += a;
    a *= 0.5;
    f *= 2.04;
  }
  return v / norm;
}

// Shared terrain elevation helper so trees, rocks, grass, and flowers sit flush on the ground.
export function sampleTerrainHeight(x, z) {
  const r = Math.sqrt(x * x + z * z);

  // Flat peaceful stone clearing right beneath the tower
  const clearingBlend = Math.max(0, Math.min(1, (r - 5.2) / 5.5));
  const clearing = clearingBlend * clearingBlend * (3 - 2 * clearingBlend);

  // Gentle rolling countryside hills
  const rolling = (fbm2D(x * 0.048 + 7.3, z * 0.048 + 13.1, 4) - 0.42) * 5.2;

  // Scenic lake / winding river basin in the mid-ground (-Z / -X sector framed behind stack)
  const lakeDx = (x + 12.5) / 16.5;
  const lakeDz = (z + 18.0) / 14.0;
  const lakeDist = Math.sqrt(lakeDx * lakeDx + lakeDz * lakeDz);
  const lakeCarve = Math.exp(-lakeDist * lakeDist * 1.45) * 3.1;

  // Secondary gentle river bend extending to the right-back horizon
  const riverZ = -23.0 + Math.sin(x * 0.085) * 6.5;
  const riverDist = Math.abs(z - riverZ) / 6.2;
  const riverMask = x > -22 && x < 42 ? Math.exp(-riverDist * riverDist * 2.1) * 2.1 : 0;

  // Rising mountain valley amphitheater around the far perimeter
  const rimStart = Math.max(0, (r - 24.0) / 36.0);
  const ridgeNoise = Math.pow(fbm2D(x * 0.032 + 22.0, z * 0.032 + 5.0, 5), 1.35);
  const angle = Math.atan2(z, x);
  // Keep camera side slightly lower so hills frame cleanly from behind the tower
  const backBias = 0.72 + 0.38 * Math.max(0, -Math.sin(angle * 0.8 + 0.6));
  const mountains = Math.pow(rimStart, 1.85) * (10.5 + ridgeNoise * 30.0) * backBias;

  let h = (rolling - Math.max(lakeCarve, riverMask)) * clearing + mountains * Math.min(1, clearing + 0.1);
  // Keep pedestal island slightly elevated above water
  h -= 0.18 * (1 - clearing);
  return h;
}

const SKY_VERTEX = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uMid;
  uniform vec3 uHorizon;
  uniform vec3 uSunColor;
  uniform vec3 uSunGlow;
  uniform vec3 uSunDir;
  uniform vec3 uCloudLit;
  uniform vec3 uCloudShadow;
  uniform float uCloudDensity;
  uniform float uTime;
  uniform vec3 uGroundBounce;

  varying vec3 vWorldPos;

  float hash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
      mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
      u.y
    );
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = rot * p * 2.04 + vec2(1.7, 9.2);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldPos);
    float y = clamp(dir.y, -0.15, 1.0);

    // Rayleigh-inspired smooth atmospheric gradient
    float hBand = smoothstep(-0.08, 0.24, y);
    float zBand = smoothstep(0.14, 0.86, y);
    vec3 sky = mix(uHorizon, uMid, hBand);
    sky = mix(sky, uZenith, zBand);

    // Lower hemisphere natural terrain bounce for realistic GI / PMREM reflections
    if (dir.y < 0.0) {
      sky = mix(uHorizon, uGroundBounce, smoothstep(0.0, -0.45, dir.y));
    }

    // Mie solar scattering halo + soft crisp sun disc
    float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
    float wideHalo = pow(sunDot, 4.5) * 0.32;
    float tightHalo = pow(sunDot, 28.0) * 0.48;
    float sunDisc = smoothstep(0.9972, 0.9991, sunDot);
    sky += uSunGlow * wideHalo * smoothstep(-0.1, 0.2, dir.y);
    sky += uSunColor * tightHalo;
    sky += uSunColor * sunDisc * 2.2;

    // Layered procedural billowing volumetric-style clouds
    if (dir.y > 0.015) {
      vec2 uv = dir.xz / (dir.y + 0.16);
      vec2 drift = vec2(uTime * 0.0085, uTime * 0.0032);
      float c1 = fbm(uv * 1.15 + drift);
      float c2 = fbm(uv * 2.3 - drift * 0.65 + vec2(4.1, 2.3));
      float cloudField = c1 * 0.72 + c2 * 0.28;

      float threshold = 1.0 - uCloudDensity;
      float density = smoothstep(threshold, threshold + 0.34, cloudField);
      // Fade clouds gently toward horizon so fog blends seamlessly
      float horizonMask = smoothstep(0.02, 0.22, dir.y);
      density *= horizonMask;

      // Approximate directional self-shadowing across cloud toward sun
      vec2 sunStep = normalize(uSunDir.xz + vec2(0.0001)) * 0.14;
      float cSun = fbm((uv + sunStep) * 1.15 + drift);
      float litFactor = clamp(0.62 + (c1 - cSun) * 2.6 + pow(sunDot, 6.0) * 0.38, 0.0, 1.0);
      vec3 cColor = mix(uCloudShadow, uCloudLit, litFactor);
      // Silver-lining forward scatter near the sun
      cColor += uSunGlow * pow(sunDot, 10.0) * 0.35 * (1.0 - density * 0.5);

      sky = mix(sky, cColor, density * 0.88);
    }

    // Subtle warm horizon veil
    float veil = exp(-abs(y) * 9.0) * 0.18;
    sky = mix(sky, uHorizon, veil);

    gl_FragColor = vec4(sky, 1.0);
  }
`;

const WATER_VERTEX = /* glsl */ `
  uniform float uTime;
  varying vec3 vWorldPos;
  varying float vWave;
  void main() {
    vec3 pos = position;
    vec4 wp = modelMatrix * vec4(pos, 1.0);
    float w1 = sin(wp.x * 0.45 + uTime * 1.2) * cos(wp.z * 0.38 + uTime * 0.9) * 0.035;
    float w2 = sin(wp.x * 1.1 - wp.z * 0.85 + uTime * 1.8) * 0.018;
    wp.y += w1 + w2;
    vWave = w1 + w2;
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAGMENT = /* glsl */ `
  uniform float uTime;
  uniform vec3 uDeepColor;
  uniform vec3 uShallowColor;
  uniform vec3 uFoamColor;
  uniform vec3 uSkyColor;
  uniform vec3 uSunColor;
  uniform vec3 uSunDir;
  uniform vec3 uFogColor;
  uniform float uFogDensity;

  varying vec3 vWorldPos;
  varying float vWave;

  float waveHeight(vec2 p, float t) {
    float a = sin(p.x * 0.9 + t * 1.25) * 0.5 + cos(p.y * 0.72 - t * 1.05) * 0.5;
    float b = sin(p.x * 2.1 - p.y * 1.65 + t * 2.0) * 0.35;
    float c = cos(p.x * 3.8 + p.y * 3.2 - t * 2.6) * 0.2;
    return (a + b + c) * 0.12;
  }

  void main() {
    vec2 p = vWorldPos.xz;
    float eps = 0.18;
    float hL = waveHeight(p - vec2(eps, 0.0), uTime);
    float hR = waveHeight(p + vec2(eps, 0.0), uTime);
    float hD = waveHeight(p - vec2(0.0, eps), uTime);
    float hU = waveHeight(p + vec2(0.0, eps), uTime);
    vec3 normal = normalize(vec3(hL - hR, 0.65, hD - hU));

    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float ndotv = max(dot(normal, viewDir), 0.0);
    float fresnel = pow(1.0 - ndotv, 3.2);

    // Distance-based shallow/deep absorption tinting
    float distCenter = length(vWorldPos.xz - vec2(0.0, 0.0));
    float shallowMask = smoothstep(22.0, 8.0, distCenter) * 0.55 + 0.25 * (0.5 + 0.5 * sin(distCenter * 0.25));
    vec3 waterCol = mix(uDeepColor, uShallowColor, clamp(shallowMask + vWave * 3.0, 0.0, 1.0));

    // Sky reflection
    vec3 reflCol = mix(uSkyColor * 0.85, uSunColor * 0.9, 0.12);
    waterCol = mix(waterCol, reflCol, clamp(0.18 + fresnel * 0.72, 0.0, 0.86));

    // Crisp sun specular glitter path across ripples
    vec3 sunDir = normalize(uSunDir);
    vec3 halfVec = normalize(sunDir + viewDir);
    float specBroad = pow(max(dot(normal, halfVec), 0.0), 42.0) * 0.36;
    float specTight = pow(max(dot(normal, halfVec), 0.0), 260.0) * 1.45;
    waterCol += uSunColor * (specBroad + specTight);

    // Subtle animated foam ripples
    float foam = smoothstep(0.036, 0.055, abs(vWave)) * 0.16;
    waterCol = mix(waterCol, uFoamColor, foam);

    // Exponential atmospheric fog matching scene FogExp2
    float camDist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-pow(camDist * uFogDensity, 2.0));
    waterCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

    gl_FragColor = vec4(waterCol, 0.92);
  }
`;

export class NaturalWorld {
  constructor(scene, renderer, textures, quality) {
    this.scene = scene;
    this.renderer = renderer;
    this.textures = textures;
    this.quality = quality;

    this.root = new THREE.Group();
    this.scene.add(this.root);

    this.currentEnvIndex = 0;
    this.targetEnvIndex = 0;
    this.transition = 1.0; // 1 = settled on currentEnv
    this.envFrom = ENVIRONMENTS[0];
    this.envTo = ENVIRONMENTS[0];

    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileEquirectangularShader();
    this.envRenderTarget = null;
    this.envBakeTimer = 0;

    // Interpolated reusable color objects
    this._cA = new THREE.Color();
    this._cB = new THREE.Color();
    this._sunDir = new THREE.Vector3(0.5, 0.45, -0.7).normalize();
    this._dummy = new THREE.Object3D();

    this.treeGroups = [];
    this.clouds = [];
    this.godRays = [];
    this.lastCameraY = 0;
    this.time = 0;

    this._setupLighting();
    this._buildSkyDome();
    this._buildSunHaloAndGodRays();
    this._buildTerrain();
    this._buildPedestal();
    this._buildWater();
    this._buildForestAndFlora();
    this._buildCloudBanks();
    this._buildAmbientParticles();

    // Initialize immediately to Green Countryside
    this._applyInterpolatedEnv(1.0);
    this._bakeEnvironmentMap();
  }

  _setupLighting() {
    // Primary directional sunlight with high-quality PCF soft shadows
    this.dirLight = new THREE.DirectionalLight(0xffe4b8, 3.1);
    this.dirLight.position.set(16, 20, -10);
    this.dirLight.castShadow = this.quality.shadowsEnabled;
    this.dirLight.shadow.mapSize.set(this.quality.shadowSize, this.quality.shadowSize);
    this.dirLight.shadow.camera.near = 2;
    this.dirLight.shadow.camera.far = 78;
    const d = 14;
    this.dirLight.shadow.camera.left = -d;
    this.dirLight.shadow.camera.right = d;
    this.dirLight.shadow.camera.top = d;
    this.dirLight.shadow.camera.bottom = -d;
    this.dirLight.shadow.bias = -0.00035;
    this.dirLight.shadow.normalBias = 0.025;
    this.dirLight.shadow.radius = 2.6;
    this.scene.add(this.dirLight);
    this.scene.add(this.dirLight.target);

    // Sky-to-ground natural hemisphere bounce (global illumination feel)
    this.hemiLight = new THREE.HemisphereLight(0x99c8f2, 0x6f7f46, 1.15);
    this.scene.add(this.hemiLight);

    // Subtle warm opposing bounce fill light representing sunlight reflected from meadow/water
    this.bounceLight = new THREE.DirectionalLight(0xf2d9a8, 0.52);
    this.bounceLight.position.set(-14, 6, 16);
    this.bounceLight.castShadow = false;
    this.scene.add(this.bounceLight);

    // Atmospheric distance fog
    this.fog = new THREE.FogExp2(0xdfe9e3, 0.0085);
    this.scene.fog = this.fog;
    this._terrainRecolorTimer = 0;
  }

  _buildSkyDome() {
    this.skyUniforms = {
      uZenith: { value: new THREE.Color(ENVIRONMENTS[0].skyZenith) },
      uMid: { value: new THREE.Color(ENVIRONMENTS[0].skyMid) },
      uHorizon: { value: new THREE.Color(ENVIRONMENTS[0].skyHorizon) },
      uSunColor: { value: new THREE.Color(ENVIRONMENTS[0].sunColor) },
      uSunGlow: { value: new THREE.Color(ENVIRONMENTS[0].sunGlow) },
      uSunDir: { value: this._sunDir.clone() },
      uCloudLit: { value: new THREE.Color(ENVIRONMENTS[0].cloudLit) },
      uCloudShadow: { value: new THREE.Color(ENVIRONMENTS[0].cloudShadow) },
      uCloudDensity: { value: ENVIRONMENTS[0].cloudDensity },
      uTime: { value: 0 },
      uGroundBounce: { value: new THREE.Color(ENVIRONMENTS[0].hemiGroundColor) },
    };

    const skyGeo = new THREE.SphereGeometry(220, 32, 24);
    const skyMat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      vertexShader: SKY_VERTEX,
      fragmentShader: SKY_FRAGMENT,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.root.add(this.skyMesh);

    // Dedicated mini scene for clean PMREM environment reflection baking
    this.pmremScene = new THREE.Scene();
    this.pmremSkyMat = skyMat.clone();
    this.pmremSkyMat.uniforms = {
      uZenith: { value: new THREE.Color(ENVIRONMENTS[0].skyZenith) },
      uMid: { value: new THREE.Color(ENVIRONMENTS[0].skyMid) },
      uHorizon: { value: new THREE.Color(ENVIRONMENTS[0].skyHorizon) },
      uSunColor: { value: new THREE.Color(ENVIRONMENTS[0].sunColor) },
      uSunGlow: { value: new THREE.Color(ENVIRONMENTS[0].sunGlow) },
      uSunDir: { value: this._sunDir.clone() },
      uCloudLit: { value: new THREE.Color(ENVIRONMENTS[0].cloudLit) },
      uCloudShadow: { value: new THREE.Color(ENVIRONMENTS[0].cloudShadow) },
      uCloudDensity: { value: ENVIRONMENTS[0].cloudDensity },
      uTime: { value: 0 },
      uGroundBounce: { value: new THREE.Color(ENVIRONMENTS[0].hemiGroundColor) },
    };
    this.pmremScene.add(new THREE.Mesh(new THREE.SphereGeometry(40, 20, 14), this.pmremSkyMat));
  }

  _buildSunHaloAndGodRays() {
    this.sunHaloSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.textures.getSunHaloTexture(),
        color: 0xffe4b8,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
      })
    );
    this.sunHaloSprite.scale.set(42, 42, 1);
    this.root.add(this.sunHaloSprite);

    // Subtle photographic crepuscular god-ray shafts slanting behind the tower
    this.godRayGroup = new THREE.Group();
    const rayTex = this.textures.getGodRayTexture();
    const rayCount = 4;
    for (let i = 0; i < rayCount; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: rayTex,
        color: 0xffe7b3,
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        fog: false,
      });
      const width = 10 + i * 3.8;
      const height = 56 + i * 6;
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
      mesh.userData = {
        offsetX: (i - 1.5) * 9.5,
        offsetY: -3 + (i % 2) * 3,
        tilt: 0.42 + (i - 1.5) * 0.055,
        baseOpacity: 0.68 + (i % 2) * 0.25,
      };
      this.godRayGroup.add(mesh);
      this.godRays.push(mesh);
    }
    this.godRayGroup.visible = this.quality.godRays;
    this.root.add(this.godRayGroup);
  }

  _buildTerrain() {
    const detail = this.textures.getTerrainDetailSet();
    const segs = 104;
    const size = 185;
    const geo = new THREE.PlaneGeometry(size, size, segs, segs);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const heights = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const y = sampleTerrainHeight(x, z);
      pos.setY(i, y);
      heights[i] = y;
    }
    geo.computeVertexNormals();

    // Store normalized elevation + slope factors so biome transitions recolor smoothly!
    const normals = geo.attributes.normal;
    const elevAttr = new Float32Array(pos.count);
    const slopeAttr = new Float32Array(pos.count);
    const noiseAttr = new Float32Array(pos.count);
    const colors = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i++) {
      elevAttr[i] = heights[i];
      slopeAttr[i] = 1.0 - normals.getY(i);
      noiseAttr[i] = fbm2D(pos.getX(i) * 0.09 + 4.1, pos.getZ(i) * 0.09 + 2.7, 3);
      colors[i * 3] = 0.5;
      colors[i * 3 + 1] = 0.6;
      colors[i * 3 + 2] = 0.4;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.terrainGeo = geo;
    this.terrainMeta = { elevAttr, slopeAttr, noiseAttr, count: pos.count };

    this.terrainMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: detail.map,
      normalMap: detail.normalMap,
      normalScale: new THREE.Vector2(0.42, 0.42),
      roughness: 0.94,
      metalness: 0.02,
      envMapIntensity: 0.55,
    });
    this.terrainMesh = new THREE.Mesh(geo, this.terrainMat);
    this.terrainMesh.receiveShadow = true;
    this.root.add(this.terrainMesh);

    // Distant softly silhouetted mountain ring for grand scale & depth
    const farGeo = new THREE.CylinderGeometry(128, 148, 36, 64, 4, true);
    const fPos = farGeo.attributes.position;
    for (let i = 0; i < fPos.count; i++) {
      const y = fPos.getY(i);
      if (y > -10) {
        const angle = Math.atan2(fPos.getZ(i), fPos.getX(i));
        const ridge =
          Math.sin(angle * 7.0 + 0.5) * 9.0 +
          Math.cos(angle * 13.0 - 1.2) * 5.8 +
          Math.sin(angle * 23.0 + 2.4) * 3.1;
        const topFactor = Math.max(0, (y + 18) / 36);
        fPos.setY(i, y + ridge * topFactor);
      }
    }
    farGeo.computeVertexNormals();
    this.farMountainMat = new THREE.MeshStandardMaterial({
      color: 0x6d879e,
      roughness: 0.98,
      metalness: 0.0,
      side: THREE.BackSide,
      envMapIntensity: 0.3,
    });
    this.farMountains = new THREE.Mesh(farGeo, this.farMountainMat);
    this.farMountains.position.y = 4.5;
    this.root.add(this.farMountains);
  }

  _recolorTerrain(gLow, gHigh, rock, peak) {
    const colors = this.terrainGeo.attributes.color.array;
    const { elevAttr, slopeAttr, noiseAttr, count } = this.terrainMeta;
    const tmp = new THREE.Color();

    for (let i = 0; i < count; i++) {
      const h = elevAttr[i];
      const slope = slopeAttr[i];
      const n = noiseAttr[i];

      // Meadow / sand variation
      const meadowMix = Math.max(0, Math.min(1, (h + 0.8) / 5.5 + (n - 0.5) * 0.4));
      tmp.lerpColors(gLow, gHigh, meadowMix);

      // Rock on steep cliffs or medium mountain heights
      const rockMask = Math.max(
        Math.max(0, Math.min(1, (slope - 0.14) / 0.24)),
        Math.max(0, Math.min(1, (h - 7.5) / 8.0)) * 0.72
      );
      tmp.lerp(rock, rockMask);

      // High altitude peaks / frost / alpine ridge caps
      const peakMask = Math.max(0, Math.min(1, (h - 14.5 + (n - 0.5) * 4.5) / 9.0));
      tmp.lerp(peak, peakMask * (1.0 - slope * 0.35));

      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    this.terrainGeo.attributes.color.needsUpdate = true;
  }

  _buildPedestal() {
    const stone = this.textures.getStoneSet();
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0xa7a298,
      map: stone.map,
      normalMap: stone.normalMap,
      normalScale: new THREE.Vector2(0.75, 0.75),
      roughnessMap: stone.roughnessMap,
      roughness: 0.84,
      metalness: 0.04,
      envMapIntensity: 0.7,
    });
    const mossStoneMat = new THREE.MeshStandardMaterial({
      color: 0x868a7a,
      map: stone.map,
      normalMap: stone.normalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 0.9,
      metalness: 0.02,
    });

    this.pedestalGroup = new THREE.Group();

    // Wide stepped circular stone courtyard beneath the wooden tower
    const outerTerrace = new THREE.Mesh(new THREE.CylinderGeometry(5.8, 6.6, 0.75, 24), mossStoneMat);
    outerTerrace.position.y = -0.36;
    outerTerrace.receiveShadow = true;
    this.pedestalGroup.add(outerTerrace);

    const innerRing = new THREE.Mesh(new THREE.CylinderGeometry(4.0, 4.5, 0.42, 16), stoneMat);
    innerRing.position.y = 0.06;
    innerRing.receiveShadow = true;
    this.pedestalGroup.add(innerRing);

    // Carved square stone base foundation supporting the very first wooden block at y = 0
    const plinthSize = GAME_CONFIG.BASE_SIZE + 0.55;
    const basePlinth = new THREE.Mesh(
      new THREE.BoxGeometry(plinthSize, GAME_CONFIG.PEDESTAL_HEIGHT, plinthSize),
      stoneMat
    );
    basePlinth.position.y = -GAME_CONFIG.PEDESTAL_HEIGHT * 0.5;
    basePlinth.castShadow = true;
    basePlinth.receiveShadow = true;
    this.pedestalGroup.add(basePlinth);

    // Smooth chamfered stone edge collar framing y = 0
    const collarGeo = new THREE.BoxGeometry(GAME_CONFIG.BASE_SIZE + 0.16, 0.14, GAME_CONFIG.BASE_SIZE + 0.16);
    const collarMat = new THREE.MeshStandardMaterial({
      color: 0xc2b9a9,
      map: stone.map,
      normalMap: stone.normalMap,
      roughness: 0.62,
      metalness: 0.05,
    });
    const collar = new THREE.Mesh(collarGeo, collarMat);
    collar.position.y = -0.07;
    collar.castShadow = true;
    collar.receiveShadow = true;
    this.pedestalGroup.add(collar);

    // Scattered natural river pebbles & small garden boulders around the clearing
    const rand = seededRand(9001);
    const rockGeo = new THREE.DodecahedronGeometry(0.45, 1);
    for (let i = 0; i < 18; i++) {
      const angle = (i / 18) * Math.PI * 2 + (rand() - 0.5) * 0.35;
      const dist = 4.6 + rand() * 5.2;
      const rx = Math.cos(angle) * dist;
      const rz = Math.sin(angle) * dist;
      const ry = Math.max(-0.08, sampleTerrainHeight(rx, rz));
      const rock = new THREE.Mesh(rockGeo, i % 2 === 0 ? stoneMat : mossStoneMat);
      const sx = 0.45 + rand() * 1.15;
      const sy = 0.28 + rand() * 0.55;
      const sz = 0.45 + rand() * 1.0;
      rock.scale.set(sx, sy, sz);
      rock.position.set(rx, ry + sy * 0.14, rz);
      rock.rotation.set(rand() * 0.4, rand() * Math.PI * 2, rand() * 0.4);
      rock.castShadow = true;
      rock.receiveShadow = true;
      this.pedestalGroup.add(rock);
    }

    this.root.add(this.pedestalGroup);
  }

  _buildWater() {
    this.waterUniforms = {
      uTime: { value: 0 },
      uDeepColor: { value: new THREE.Color(ENVIRONMENTS[0].waterDeep) },
      uShallowColor: { value: new THREE.Color(ENVIRONMENTS[0].waterShallow) },
      uFoamColor: { value: new THREE.Color(ENVIRONMENTS[0].waterFoam) },
      uSkyColor: { value: new THREE.Color(ENVIRONMENTS[0].skyMid) },
      uSunColor: { value: new THREE.Color(ENVIRONMENTS[0].sunColor) },
      uSunDir: { value: this._sunDir.clone() },
      uFogColor: { value: new THREE.Color(ENVIRONMENTS[0].fogColor) },
      uFogDensity: { value: ENVIRONMENTS[0].fogDensity },
    };

    const segs = this.quality.waterDetail >= 0.85 ? 56 : 28;
    const waterGeo = new THREE.PlaneGeometry(150, 150, segs, segs);
    waterGeo.rotateX(-Math.PI / 2);

    this.waterMat = new THREE.ShaderMaterial({
      uniforms: this.waterUniforms,
      vertexShader: WATER_VERTEX,
      fragmentShader: WATER_FRAGMENT,
      transparent: true,
      depthWrite: false,
    });
    this.waterMesh = new THREE.Mesh(waterGeo, this.waterMat);
    this.waterMesh.position.y = ENVIRONMENTS[0].waterLevel;
    this.root.add(this.waterMesh);
  }

  _buildForestAndFlora() {
    const rand = seededRand(2026);
    const bark = this.textures.getBarkSet();
    this.trunkMat = new THREE.MeshStandardMaterial({
      color: 0x7b5c43,
      map: bark.map,
      normalMap: bark.normalMap,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.foliageMats = [0, 1, 2, 3].map(
      () =>
        new THREE.MeshStandardMaterial({
          color: 0x457532,
          roughness: 0.86,
          metalness: 0.0,
          envMapIntensity: 0.55,
        })
    );

    // Pre-build natural tree geometries (conifer tier, broadleaf puff, palm frond)
    const pineConeGeo = new THREE.ConeGeometry(1.15, 2.5, 7);
    const oakCrownGeo = new THREE.DodecahedronGeometry(1.18, 1);
    const trunkGeo = new THREE.CylinderGeometry(0.14, 0.24, 1.0, 6);
    const palmFrondGeo = new THREE.PlaneGeometry(2.6, 0.68, 4, 1);
    // Curve palm frond gracefully downward along its length
    const pfPos = palmFrondGeo.attributes.position;
    for (let i = 0; i < pfPos.count; i++) {
      const px = pfPos.getX(i) + 1.3; // shift base to origin
      const t = px / 2.6;
      pfPos.setX(i, px);
      pfPos.setY(i, Math.sin(t * Math.PI) * 0.42 - t * t * 0.65);
      // Taper tip
      pfPos.setZ(i, pfPos.getZ(i) * (1.0 - t * 0.88));
    }
    palmFrondGeo.computeVertexNormals();
    this.palmFrondMat = new THREE.MeshStandardMaterial({
      color: 0x4e943a,
      roughness: 0.72,
      side: THREE.DoubleSide,
    });

    this.treeContainer = new THREE.Group();
    const targetTrees = this.quality.treeCount;
    let placed = 0;
    let attempts = 0;

    while (placed < targetTrees && attempts < targetTrees * 14) {
      attempts++;
      const angle = rand() * Math.PI * 2;
      const dist = 8.4 + Math.pow(rand(), 0.72) * 44.0;
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;
      const y = sampleTerrainHeight(x, z);

      // Don't plant trees underwater or directly in front of the foreground camera sightline
      if (y < -0.25 || y > 13.5) continue;
      if (z > 8 && Math.abs(x) < 9.5 && dist < 24) continue;

      const treeGroup = new THREE.Group();
      const scale = 0.85 + rand() * 0.9;
      treeGroup.position.set(x, y - 0.08, z);
      treeGroup.rotation.y = rand() * Math.PI * 2;

      const matIdx = Math.floor(rand() * this.foliageMats.length);
      const foliageMat = this.foliageMats[matIdx];

      // Build dual-style sub-groups so biomes can gracefully show pines, oaks, or palms!
      const meadowSet = new THREE.Group();
      const pineSet = new THREE.Group();
      const palmSet = new THREE.Group();

      // Trunk shared base
      const trunk = new THREE.Mesh(trunkGeo, this.trunkMat);
      const isTall = rand() > 0.45;
      const tHeight = isTall ? 2.6 : 1.7;
      trunk.scale.set(1, tHeight, 1);
      trunk.position.y = tHeight * 0.5;
      trunk.castShadow = dist < 24;
      trunk.receiveShadow = true;
      treeGroup.add(trunk);

      // Broadleaf oak canopy
      const c1 = new THREE.Mesh(oakCrownGeo, foliageMat);
      c1.position.set(0, tHeight + 0.65, 0);
      c1.scale.set(1.25, 0.95, 1.15);
      c1.castShadow = dist < 22;
      meadowSet.add(c1);

      const c2 = new THREE.Mesh(oakCrownGeo, this.foliageMats[(matIdx + 1) % 4]);
      c2.position.set(0.68, tHeight + 0.35, 0.38);
      c2.scale.set(0.82, 0.72, 0.8);
      meadowSet.add(c2);

      const c3 = new THREE.Mesh(oakCrownGeo, this.foliageMats[(matIdx + 2) % 4]);
      c3.position.set(-0.62, tHeight + 0.42, -0.25);
      c3.scale.set(0.75, 0.68, 0.78);
      meadowSet.add(c3);

      // Layered alpine spruce / conifer pine
      for (let tier = 0; tier < 3; tier++) {
        const cone = new THREE.Mesh(pineConeGeo, tier === 2 ? this.foliageMats[Math.min(3, matIdx + 1)] : foliageMat);
        const s = 1.0 - tier * 0.24;
        cone.scale.set(s, 0.85 + tier * 0.08, s);
        cone.position.y = tHeight * 0.62 + tier * 1.15 + 0.5;
        cone.castShadow = dist < 22;
        pineSet.add(cone);
      }

      // Curved tropical palm fronds
      for (let f = 0; f < 6; f++) {
        const frond = new THREE.Mesh(palmFrondGeo, this.palmFrondMat);
        frond.position.y = tHeight + 0.08;
        frond.rotation.y = (f / 6) * Math.PI * 2 + (rand() - 0.5) * 0.2;
        frond.rotation.z = 0.22 + (f % 2) * 0.14;
        palmSet.add(frond);
      }

      treeGroup.add(meadowSet);
      treeGroup.add(pineSet);
      treeGroup.add(palmSet);
      treeGroup.scale.setScalar(scale);

      treeGroup.userData = {
        meadowSet,
        pineSet,
        palmSet,
        prefersPine: rand() > 0.36,
        phase: rand() * Math.PI * 2,
        swaySpeed: 0.7 + rand() * 0.55,
      };
      this.treeContainer.add(treeGroup);
      this.treeGroups.push(treeGroup);
      placed++;
    }
    this.root.add(this.treeContainer);

    // Instanced wild grass tufts around the peaceful clearing
    const grassGeo = new THREE.ConeGeometry(0.06, 0.42, 3);
    grassGeo.translate(0, 0.21, 0);
    this.grassMat = new THREE.MeshStandardMaterial({
      color: 0x6f9442,
      roughness: 0.9,
      metalness: 0.0,
    });
    this.grassMesh = new THREE.InstancedMesh(grassGeo, this.grassMat, this.quality.grassCount);
    let gIdx = 0;
    while (gIdx < this.quality.grassCount) {
      const a = rand() * Math.PI * 2;
      const r = 4.2 + Math.pow(rand(), 0.75) * 14.5;
      const gx = Math.cos(a) * r;
      const gz = Math.sin(a) * r;
      const gy = sampleTerrainHeight(gx, gz);
      if (gy < -0.15) continue;
      this._dummy.position.set(gx, gy - 0.02, gz);
      this._dummy.rotation.set((rand() - 0.5) * 0.25, rand() * Math.PI * 2, (rand() - 0.5) * 0.25);
      const gs = 0.7 + rand() * 0.85;
      this._dummy.scale.set(gs, gs * (0.85 + rand() * 0.65), gs);
      this._dummy.updateMatrix();
      this.grassMesh.setMatrixAt(gIdx, this._dummy.matrix);
      gIdx++;
    }
    this.grassMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.grassMesh);

    // Delicate instanced wildflowers scattered across the meadow near the pedestal
    const flowerGeo = new THREE.DodecahedronGeometry(0.075, 0);
    this.flowerMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.72,
      metalness: 0.0,
    });
    this.flowerMesh = new THREE.InstancedMesh(flowerGeo, this.flowerMat, this.quality.flowerCount);
    let fIdx = 0;
    while (fIdx < this.quality.flowerCount) {
      const a = rand() * Math.PI * 2;
      const r = 4.4 + Math.pow(rand(), 0.82) * 11.5;
      const fx = Math.cos(a) * r;
      const fz = Math.sin(a) * r;
      const fy = sampleTerrainHeight(fx, fz);
      if (fy < -0.12) continue;
      this._dummy.position.set(fx, fy + 0.24 + rand() * 0.14, fz);
      this._dummy.rotation.set(rand(), rand(), rand());
      this._dummy.scale.setScalar(0.65 + rand() * 0.85);
      this._dummy.updateMatrix();
      this.flowerMesh.setMatrixAt(fIdx, this._dummy.matrix);
      fIdx++;
    }
    this.flowerMesh.instanceMatrix.needsUpdate = true;
    this.root.add(this.flowerMesh);
  }

  _updateTreeStyles(style) {
    for (const tree of this.treeGroups) {
      const { meadowSet, pineSet, palmSet, prefersPine } = tree.userData;
      if (style === 'tropical') {
        meadowSet.visible = false;
        pineSet.visible = false;
        palmSet.visible = true;
      } else if (style === 'alpine' || style === 'snow') {
        meadowSet.visible = false;
        pineSet.visible = true;
        palmSet.visible = false;
      } else if (style === 'forest') {
        meadowSet.visible = !prefersPine;
        pineSet.visible = prefersPine;
        palmSet.visible = false;
      } else {
        // meadow / sunset mix
        meadowSet.visible = !prefersPine;
        pineSet.visible = prefersPine;
        palmSet.visible = false;
      }
    }
  }

  _buildCloudBanks() {
    const tex = this.textures.getCloudPuffTexture();
    const rand = seededRand(777);
    this.cloudGroup = new THREE.Group();

    for (let i = 0; i < this.quality.cloudCount; i++) {
      const mat = new THREE.SpriteMaterial({
        map: tex,
        color: 0xfff8eb,
        transparent: true,
        opacity: 0.42 + rand() * 0.28,
        depthWrite: false,
        fog: false,
      });
      const sprite = new THREE.Sprite(mat);
      const angle = (i / this.quality.cloudCount) * Math.PI * 2 + (rand() - 0.5) * 0.3;
      const dist = 48 + rand() * 44;
      const baseH = 22 + rand() * 24;
      const sx = 24 + rand() * 26;
      sprite.scale.set(sx, sx * (0.34 + rand() * 0.14), 1);
      sprite.position.set(Math.cos(angle) * dist, baseH, Math.sin(angle) * dist);
      sprite.userData = {
        angle,
        dist,
        baseH,
        speed: 0.006 + rand() * 0.011,
      };
      this.cloudGroup.add(sprite);
      this.clouds.push(sprite);
    }
    this.root.add(this.cloudGroup);
  }

  _buildAmbientParticles() {
    const count = this.quality.particleCount;
    const rand = seededRand(3333);
    const positions = new Float32Array(count * 3);
    this.particleVel = new Float32Array(count * 3);

    for (let i = 0; i < count; i++) {
      positions[i * 3] = (rand() - 0.5) * 28;
      positions[i * 3 + 1] = rand() * 18;
      positions[i * 3 + 2] = (rand() - 0.5) * 28;
      this.particleVel[i * 3] = (rand() - 0.5) * 0.55;
      this.particleVel[i * 3 + 1] = (rand() - 0.2) * 0.45;
      this.particleVel[i * 3 + 2] = (rand() - 0.5) * 0.55;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    this.particleMat = new THREE.PointsMaterial({
      color: 0xfff1c1,
      map: this.textures.getSoftCircleTexture(),
      size: 0.22,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.particles = new THREE.Points(geo, this.particleMat);
    this.root.add(this.particles);
  }

  setEnvironment(index, instant = false) {
    const clamped = ((index % ENVIRONMENTS.length) + ENVIRONMENTS.length) % ENVIRONMENTS.length;
    if (instant) {
      this.currentEnvIndex = clamped;
      this.targetEnvIndex = clamped;
      this.envFrom = ENVIRONMENTS[clamped];
      this.envTo = ENVIRONMENTS[clamped];
      this.transition = 1.0;
      this._applyInterpolatedEnv(1.0);
      this._updateTreeStyles(this.envTo.treeStyle);
      this._bakeEnvironmentMap();
      return this.envTo;
    }
    if (clamped === this.targetEnvIndex) return this.envTo;
    this.envFrom = this.envTo;
    this.currentEnvIndex = this.targetEnvIndex;
    this.targetEnvIndex = clamped;
    this.envTo = ENVIRONMENTS[clamped];
    this.transition = 0.0;
    this._updateTreeStyles(this.envTo.treeStyle);
    return this.envTo;
  }

  getActiveEnvironment() {
    return this.envTo;
  }

  _lerpColor(target, hexA, hexB, t) {
    this._cA.setHex(hexA);
    this._cB.setHex(hexB);
    target.lerpColors(this._cA, this._cB, t);
  }

  _applyInterpolatedEnv(rawT) {
    const t = rawT * rawT * (3 - 2 * rawT);
    const a = this.envFrom;
    const b = this.envTo;

    // Sky uniforms
    this._lerpColor(this.skyUniforms.uZenith.value, a.skyZenith, b.skyZenith, t);
    this._lerpColor(this.skyUniforms.uMid.value, a.skyMid, b.skyMid, t);
    this._lerpColor(this.skyUniforms.uHorizon.value, a.skyHorizon, b.skyHorizon, t);
    this._lerpColor(this.skyUniforms.uSunColor.value, a.sunColor, b.sunColor, t);
    this._lerpColor(this.skyUniforms.uSunGlow.value, a.sunGlow, b.sunGlow, t);
    this._lerpColor(this.skyUniforms.uCloudLit.value, a.cloudLit, b.cloudLit, t);
    this._lerpColor(this.skyUniforms.uCloudShadow.value, a.cloudShadow, b.cloudShadow, t);
    this.skyUniforms.uCloudDensity.value = a.cloudDensity + (b.cloudDensity - a.cloudDensity) * t;

    this._lerpColor(this.skyUniforms.uGroundBounce.value, a.hemiGroundColor, b.hemiGroundColor, t);

    // Mirror to PMREM sky
    this.pmremSkyMat.uniforms.uZenith.value.copy(this.skyUniforms.uZenith.value);
    this.pmremSkyMat.uniforms.uMid.value.copy(this.skyUniforms.uMid.value);
    this.pmremSkyMat.uniforms.uHorizon.value.copy(this.skyUniforms.uHorizon.value);
    this.pmremSkyMat.uniforms.uSunColor.value.copy(this.skyUniforms.uSunColor.value);
    this.pmremSkyMat.uniforms.uSunGlow.value.copy(this.skyUniforms.uSunGlow.value);
    this.pmremSkyMat.uniforms.uCloudLit.value.copy(this.skyUniforms.uCloudLit.value);
    this.pmremSkyMat.uniforms.uCloudShadow.value.copy(this.skyUniforms.uCloudShadow.value);
    this.pmremSkyMat.uniforms.uCloudDensity.value = this.skyUniforms.uCloudDensity.value;
    this.pmremSkyMat.uniforms.uGroundBounce.value.copy(this.skyUniforms.uGroundBounce.value);

    // Sun position
    const elev = a.sunElevation + (b.sunElevation - a.sunElevation) * t;
    const azim = a.sunAzimuth + (b.sunAzimuth - a.sunAzimuth) * t;
    // Place sun behind-right/left of the tower so golden rim light grazes blocks toward camera
    this._sunDir.set(
      Math.cos(elev) * Math.sin(azim),
      Math.sin(elev),
      -Math.cos(elev) * Math.cos(azim)
    ).normalize();
    this.skyUniforms.uSunDir.value.copy(this._sunDir);
    this.pmremSkyMat.uniforms.uSunDir.value.copy(this._sunDir);

    // Lighting
    this._lerpColor(this.dirLight.color, a.dirLightColor, b.dirLightColor, t);
    this.baseDirIntensity = a.dirLightIntensity + (b.dirLightIntensity - a.dirLightIntensity) * t;
    this.dirLight.intensity = this.baseDirIntensity;

    this._lerpColor(this.hemiLight.color, a.hemiSkyColor, b.hemiSkyColor, t);
    this._lerpColor(this.hemiLight.groundColor, a.hemiGroundColor, b.hemiGroundColor, t);
    this.hemiLight.intensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * t;

    this._lerpColor(this.bounceLight.color, a.bounceColor, b.bounceColor, t);
    this.bounceLight.intensity = a.bounceIntensity + (b.bounceIntensity - a.bounceIntensity) * t;
    this.bounceLight.position.set(-this._sunDir.x * 16, 6, -this._sunDir.z * 16);

    // Fog
    this._lerpColor(this.fog.color, a.fogColor, b.fogColor, t);
    this.fog.density = a.fogDensity + (b.fogDensity - a.fogDensity) * t;
    this.scene.background = this.fog.color;

    // Tone mapping exposure
    this.renderer.toneMappingExposure =
      (a.exposure + (b.exposure - a.exposure) * t) * this.quality.exposureBoost;

    // Water
    this._lerpColor(this.waterUniforms.uDeepColor.value, a.waterDeep, b.waterDeep, t);
    this._lerpColor(this.waterUniforms.uShallowColor.value, a.waterShallow, b.waterShallow, t);
    this._lerpColor(this.waterUniforms.uFoamColor.value, a.waterFoam, b.waterFoam, t);
    this.waterUniforms.uSkyColor.value.copy(this.skyUniforms.uMid.value);
    this.waterUniforms.uSunColor.value.copy(this.skyUniforms.uSunColor.value);
    this.waterUniforms.uSunDir.value.copy(this._sunDir);
    this.waterUniforms.uFogColor.value.copy(this.fog.color);
    this.waterUniforms.uFogDensity.value = this.fog.density;
    this.waterMesh.position.y = a.waterLevel + (b.waterLevel - a.waterLevel) * t;

    // Distant mountains
    this._lerpColor(this.farMountainMat.color, a.mountainFar, b.mountainFar, t);

    // Terrain colors (throttled during crossfade for zero mobile stutter, flushed at t === 1)
    const gLow = new THREE.Color();
    const gHigh = new THREE.Color();
    const rock = new THREE.Color();
    const peak = new THREE.Color();
    this._lerpColor(gLow, a.grassLow, b.grassLow, t);
    this._lerpColor(gHigh, a.grassHigh, b.grassHigh, t);
    this._lerpColor(rock, a.rockColor, b.rockColor, t);
    this._lerpColor(peak, a.peakColor, b.peakColor, t);
    if (rawT >= 1.0 || this._terrainRecolorTimer >= 0.06) {
      this._terrainRecolorTimer = 0;
      this._recolorTerrain(gLow, gHigh, rock, peak);
    }

    // Trees, grass, flowers
    for (let i = 0; i < this.foliageMats.length; i++) {
      this._lerpColor(this.foliageMats[i].color, a.treePalette[i], b.treePalette[i], t);
    }
    this._lerpColor(this.palmFrondMat.color, a.treePalette[1], b.treePalette[1], t);
    this.grassMat.color.copy(gHigh).lerp(gLow, 0.35);

    for (let i = 0; i < this.quality.flowerCount; i++) {
      const fHex = b.flowerColors[i % b.flowerColors.length];
      this.flowerMesh.setColorAt(i, this._cA.setHex(fHex));
    }
    if (this.flowerMesh.instanceColor) this.flowerMesh.instanceColor.needsUpdate = true;

    // Clouds color
    for (const c of this.clouds) {
      c.material.color.copy(this.skyUniforms.uCloudLit.value);
    }

    // Sun halo & god rays
    this.sunHaloSprite.material.color.copy(this.skyUniforms.uSunGlow.value);
    this.baseGodRayOpacity = a.godRayOpacity + (b.godRayOpacity - a.godRayOpacity) * t;
    for (const ray of this.godRays) {
      this._lerpColor(ray.material.color, a.godRayColor, b.godRayColor, t);
      ray.material.opacity = this.baseGodRayOpacity * ray.userData.baseOpacity;
    }

    // Ambient particles
    this._lerpColor(this.particleMat.color, a.particleColor, b.particleColor, t);
    if (b.particleType === 'snow') {
      this.particleMat.size = 0.25;
      this.particleMat.opacity = 0.85;
      this.particleMat.blending = THREE.NormalBlending;
    } else if (b.particleType === 'leaf') {
      this.particleMat.size = 0.34;
      this.particleMat.opacity = 0.8;
      this.particleMat.blending = THREE.NormalBlending;
    } else {
      this.particleMat.size = 0.22;
      this.particleMat.opacity = 0.65;
      this.particleMat.blending = THREE.AdditiveBlending;
    }
  }

  _bakeEnvironmentMap() {
    try {
      const prev = this.envRenderTarget;
      this.envRenderTarget = this.pmremGenerator.fromScene(this.pmremScene, 0.04);
      this.scene.environment = this.envRenderTarget.texture;
      if (prev) prev.dispose();
    } catch {
      // Fallback cleanly if PMREM fails on exotic driver
    }
  }

  applyQuality(quality) {
    this.quality = quality;
    this.dirLight.castShadow = quality.shadowsEnabled;
    if (this.dirLight.shadow.mapSize.x !== quality.shadowSize) {
      this.dirLight.shadow.mapSize.set(quality.shadowSize, quality.shadowSize);
      if (this.dirLight.shadow.map) {
        this.dirLight.shadow.map.dispose();
        this.dirLight.shadow.map = null;
      }
      this.dirLight.shadow.needsUpdate = true;
    }
    this.godRayGroup.visible = quality.godRays;
    this.renderer.toneMappingExposure =
      this.envTo.exposure * quality.exposureBoost;
  }

  update(dt, stackTopY, cameraPos) {
    this.time += dt;
    this.lastCameraY = stackTopY;

    // Smooth crossfade between natural environments over ~3.6 seconds
    if (this.transition < 1.0) {
      this._terrainRecolorTimer += dt;
      this.transition = Math.min(1.0, this.transition + dt * 0.28);
      this._applyInterpolatedEnv(this.transition);
      this.envBakeTimer += dt;
      if (this.envBakeTimer > 0.85 || this.transition >= 1.0) {
        this.envBakeTimer = 0;
        this._bakeEnvironmentMap();
      }
    }

    // Keep sky dome & directional shadow frustum smoothly centered on action height
    this.skyMesh.position.set(0, stackTopY * 0.5, 0);
    this.skyUniforms.uTime.value = this.time;
    this.waterUniforms.uTime.value = this.time;

    // Subtle drifting cloud shadow modulation across the sunlight
    const cloudDapple = 0.94 + 0.06 * Math.sin(this.time * 0.34) * Math.cos(this.time * 0.21);
    this.dirLight.intensity = this.baseDirIntensity * cloudDapple;

    // Keep sun light shadow box tightly wrapped around the active top of the tower
    const shadowCenterY = stackTopY;
    this.dirLight.target.position.set(0, shadowCenterY, 0);
    this.dirLight.position.set(
      this._sunDir.x * 34,
      shadowCenterY + this._sunDir.y * 34 + 6,
      this._sunDir.z * 34
    );

    // Position sun halo and crepuscular god rays along the sun vector behind the stack
    const haloDist = 148;
    this.sunHaloSprite.position.set(
      this._sunDir.x * haloDist,
      stackTopY * 0.5 + this._sunDir.y * haloDist,
      this._sunDir.z * haloDist
    );

    if (this.godRayGroup.visible) {
      this.godRayGroup.position.set(
        this._sunDir.x * 46,
        stackTopY + 12,
        this._sunDir.z * 46
      );
      this.godRayGroup.lookAt(cameraPos.x, stackTopY + 2, cameraPos.z);
      for (let i = 0; i < this.godRays.length; i++) {
        const ray = this.godRays[i];
        const shimmer = 0.85 + 0.15 * Math.sin(this.time * 0.55 + i * 1.4);
        ray.position.set(ray.userData.offsetX, ray.userData.offsetY, 0);
        ray.rotation.z = ray.userData.tilt;
        ray.material.opacity = this.baseGodRayOpacity * ray.userData.baseOpacity * shimmer;
      }
    }

    // Drift 3D cloud banks lazily across the distant mountain sky
    for (const cloud of this.clouds) {
      cloud.userData.angle += cloud.userData.speed * dt;
      cloud.position.set(
        Math.cos(cloud.userData.angle) * cloud.userData.dist,
        cloud.userData.baseH + stackTopY * 0.32,
        Math.sin(cloud.userData.angle) * cloud.userData.dist
      );
    }

    // Gentle breeze sway on nearby trees
    for (let i = 0; i < this.treeGroups.length; i++) {
      const tree = this.treeGroups[i];
      const sway = Math.sin(this.time * tree.userData.swaySpeed + tree.userData.phase) * 0.022;
      tree.rotation.z = sway;
      tree.rotation.x = sway * 0.6;
    }

    // Drift ambient natural particles around the active stack top
    const posAttr = this.particles.geometry.attributes.position;
    const pArr = posAttr.array;
    const pType = this.envTo.particleType;
    const minY = stackTopY - 4;
    const maxY = stackTopY + 14;
    for (let i = 0; i < posAttr.count; i++) {
      const i3 = i * 3;
      if (pType === 'snow') {
        pArr[i3] += (this.particleVel[i3] * 0.8 + Math.sin(this.time + i) * 0.35) * dt;
        pArr[i3 + 1] -= (1.0 + Math.abs(this.particleVel[i3 + 1])) * dt;
        pArr[i3 + 2] += (this.particleVel[i3 + 2] * 0.8 + Math.cos(this.time * 0.8 + i) * 0.25) * dt;
      } else if (pType === 'leaf') {
        pArr[i3] += (this.particleVel[i3] * 1.4 + Math.sin(this.time * 1.6 + i) * 0.65) * dt;
        pArr[i3 + 1] -= (0.72 + Math.abs(this.particleVel[i3 + 1]) * 0.7) * dt;
        pArr[i3 + 2] += (this.particleVel[i3 + 2] + Math.cos(this.time * 1.2 + i) * 0.45) * dt;
      } else {
        // Peaceful golden pollen floating gently upward
        pArr[i3] += (this.particleVel[i3] * 0.7 + Math.sin(this.time * 0.9 + i) * 0.22) * dt;
        pArr[i3 + 1] += (0.28 + Math.sin(this.time * 0.7 + i * 2.0) * 0.18) * dt;
        pArr[i3 + 2] += (this.particleVel[i3 + 2] * 0.7 + Math.cos(this.time * 0.8 + i) * 0.22) * dt;
      }

      if (pArr[i3 + 1] < minY) pArr[i3 + 1] = maxY;
      if (pArr[i3 + 1] > maxY) pArr[i3 + 1] = minY;
      if (pArr[i3] > 14) pArr[i3] = -14;
      if (pArr[i3] < -14) pArr[i3] = 14;
      if (pArr[i3 + 2] > 14) pArr[i3 + 2] = -14;
      if (pArr[i3 + 2] < -14) pArr[i3 + 2] = 14;
    }
    posAttr.needsUpdate = true;
  }

  dispose() {
    if (this.envRenderTarget) this.envRenderTarget.dispose();
    this.pmremGenerator.dispose();
  }
}
