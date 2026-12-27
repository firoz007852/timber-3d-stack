import * as THREE from 'three';

// Deterministic fast hash / value noise utilities for procedural PBR maps.
function hash2(x, y, seed = 1337) {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function valueNoise(x, y, seed = 1337, periodX = 0, periodY = 0) {
  let x0 = Math.floor(x);
  let y0 = Math.floor(y);
  let x1 = x0 + 1;
  let y1 = y0 + 1;
  const fx = smoothstep(x - x0);
  const fy = smoothstep(y - y0);

  if (periodX > 0) {
    x0 = ((x0 % periodX) + periodX) % periodX;
    x1 = ((x1 % periodX) + periodX) % periodX;
  }
  if (periodY > 0) {
    y0 = ((y0 % periodY) + periodY) % periodY;
    y1 = ((y1 % periodY) + periodY) % periodY;
  }

  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

function fbm(x, y, octaves = 4, seed = 1337, periodX = 0, periodY = 0) {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise(x * freq, y * freq, seed + i * 97, periodX * freq, periodY * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return value / norm;
}

function makeCanvas(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function heightToNormalCanvas(heights, size, strength = 2.0) {
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const data = img.data;

  const sample = (x, y) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heights[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const invLen = 1.0 / Math.sqrt(dx * dx + dy * dy + dz * dz);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function finalizeTexture(canvas, { isColor = true, repeat = 1, anisotropy = 4 } = {}) {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = anisotropy;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates seamless realistic PBR texture sets (color, normal, roughness)
 * that can be tinted per-material with rich physical surface detail.
 */
export class ProceduralTextures {
  constructor(size = 512, maxAnisotropy = 4) {
    this.size = size;
    this.anisotropy = Math.min(8, maxAnisotropy);
    this.cache = {};
  }

  getWoodSet() {
    if (this.cache.wood) return this.cache.wood;
    const size = this.size;
    const colorCanvas = makeCanvas(size);
    const roughCanvas = makeCanvas(size);
    const cCtx = colorCanvas.getContext('2d');
    const rCtx = roughCanvas.getContext('2d');
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    // Subtle knot positions
    const knotX = 0.28 + 0.1 * hash2(1, 2, 77);
    const knotY = 0.48 + 0.12 * hash2(3, 4, 99);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;

        // Domain-warped organic wood fibers running horizontally along U
        const warp = fbm(u * 2.0, v * 5.0, 4, 17, 2, 5) * 0.18;
        const fineWarp = fbm(u * 8.0, v * 16.0, 3, 43, 8, 16) * 0.035;

        // Subtle knot distortion
        const du = Math.min(Math.abs(u - knotX), 1 - Math.abs(u - knotX)) * 1.4;
        const dv = Math.min(Math.abs(v - knotY), 1 - Math.abs(v - knotY)) * 3.8;
        const dist = Math.sqrt(du * du + dv * dv);
        const knotPush = Math.exp(-dist * dist * 42.0) * 0.16;

        const ringCoord = (v + warp + fineWarp + knotPush) * 14.0;
        const ringWave = 0.5 + 0.5 * Math.sin(ringCoord * Math.PI * 2.0);
        const ringSharp = Math.pow(ringWave, 0.55);

        // Micro wood pores and longitudinal grain streaks
        const streaks = fbm(u * 3.0, v * 72.0, 2, 101, 3, 72);
        const pores = Math.pow(fbm(u * 24.0, v * 96.0, 2, 211, 24, 96), 2.8);
        const plankTone = fbm(u * 2.0, v * 2.0, 2, 307, 2, 2);

        // Subtle darkening inside the knot core
        const knotCore = Math.exp(-dist * dist * 165.0) * 0.34;

        // Subtle neutral luminance modulation (tinted by material.color!)
        let lum = 0.78 + 0.18 * ringSharp + 0.08 * (streaks - 0.5) - 0.14 * pores - knotCore + 0.05 * (plankTone - 0.5);
        lum = Math.max(0.32, Math.min(1.0, lum));

        // Slight warm-cool variation between earlywood and latewood
        const r = Math.min(255, Math.round(lum * 255));
        const g = Math.min(255, Math.round((lum * 0.96 - (1 - ringSharp) * 0.04) * 255));
        const b = Math.min(255, Math.round((lum * 0.90 - (1 - ringSharp) * 0.07) * 255));

        const idx = (y * size + x) * 4;
        cImg.data[idx] = r;
        cImg.data[idx + 1] = g;
        cImg.data[idx + 2] = b;
        cImg.data[idx + 3] = 255;

        // Height for normal map: latewood slightly proud, pores recessed
        heights[y * size + x] = 0.55 * ringSharp + 0.28 * streaks - 0.55 * pores - knotCore * 0.3;

        // Roughness: smoother polished ridges, rougher recessed pores
        const rough = Math.max(0.38, Math.min(0.95, 0.70 - ringSharp * 0.14 + pores * 0.30 + knotCore * 0.15));
        const rVal = Math.round(rough * 255);
        rImg.data[idx] = rVal;
        rImg.data[idx + 1] = rVal;
        rImg.data[idx + 2] = rVal;
        rImg.data[idx + 3] = 255;
      }
    }

    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const nCanvas = heightToNormalCanvas(heights, size, 1.55);

    this.cache.wood = {
      map: finalizeTexture(colorCanvas, { isColor: true, anisotropy: this.anisotropy }),
      normalMap: finalizeTexture(nCanvas, { isColor: false, anisotropy: this.anisotropy }),
      roughnessMap: finalizeTexture(roughCanvas, { isColor: false, anisotropy: this.anisotropy }),
    };
    return this.cache.wood;
  }

  getWoodEndGrainSet() {
    if (this.cache.woodEnd) return this.cache.woodEnd;
    const size = Math.min(256, this.size);
    const colorCanvas = makeCanvas(size);
    const cCtx = colorCanvas.getContext('2d');
    const cImg = cCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const ny = (y / size) * 2 - 1;
      for (let x = 0; x < size; x++) {
        const nx = (x / size) * 2 - 1;
        const dist = Math.sqrt(nx * nx * 1.1 + ny * ny * 1.1);
        const angle = Math.atan2(ny, nx);
        const wobble = fbm(Math.cos(angle) * 2 + 4, Math.sin(angle) * 2 + 4, 3, 51) * 0.12;
        const rings = 0.5 + 0.5 * Math.sin((dist + wobble) * 42.0);
        const rays = 0.5 + 0.5 * Math.sin(angle * 28.0 + fbm(x * 0.04, y * 0.04, 2, 77) * 3.0);
        const lum = Math.max(0.45, Math.min(1.0, 0.72 + rings * 0.2 + (rays - 0.5) * 0.06));
        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.round(lum * 255);
        cImg.data[idx + 1] = Math.round(lum * 0.94 * 255);
        cImg.data[idx + 2] = Math.round(lum * 0.87 * 255);
        cImg.data[idx + 3] = 255;
        heights[y * size + x] = rings * 0.6 + rays * 0.15;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    const nCanvas = heightToNormalCanvas(heights, size, 1.3);
    this.cache.woodEnd = {
      map: finalizeTexture(colorCanvas, { isColor: true, anisotropy: this.anisotropy }),
      normalMap: finalizeTexture(nCanvas, { isColor: false, anisotropy: this.anisotropy }),
    };
    return this.cache.woodEnd;
  }

  getMarbleSet() {
    if (this.cache.marble) return this.cache.marble;
    const size = this.size;
    const colorCanvas = makeCanvas(size);
    const roughCanvas = makeCanvas(size);
    const cCtx = colorCanvas.getContext('2d');
    const rCtx = roughCanvas.getContext('2d');
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const n1 = fbm(u * 4, v * 4, 5, 61, 4, 4);
        const n2 = fbm(u * 8 + n1 * 1.4, v * 8 + n1 * 1.2, 4, 83, 8, 8);
        const veinRaw = Math.abs(Math.sin((u * 2.0 + v * 1.5 + n2 * 1.65) * Math.PI * 2.0));
        const vein = Math.pow(1.0 - veinRaw, 9.0);
        const subtleVein = Math.pow(1.0 - Math.abs(Math.sin((u * 3 - v * 2 + n1 * 2.1) * Math.PI * 2.0)), 6.0) * 0.45;
        const cloud = fbm(u * 3, v * 3, 3, 129, 3, 3);

        const lum = Math.max(0.55, Math.min(1.0, 0.90 + cloud * 0.1 - vein * 0.34 - subtleVein * 0.18));
        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.round(lum * 255);
        cImg.data[idx + 1] = Math.round(lum * 0.99 * 255);
        cImg.data[idx + 2] = Math.round((lum * 0.97 + vein * 0.02) * 255);
        cImg.data[idx + 3] = 255;

        heights[y * size + x] = 0.7 - vein * 0.25 + cloud * 0.1;
        const rVal = Math.round(Math.max(40, Math.min(145, 70 + vein * 60 + (1 - cloud) * 20)));
        rImg.data[idx] = rVal;
        rImg.data[idx + 1] = rVal;
        rImg.data[idx + 2] = rVal;
        rImg.data[idx + 3] = 255;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const nCanvas = heightToNormalCanvas(heights, size, 0.75);

    this.cache.marble = {
      map: finalizeTexture(colorCanvas, { isColor: true, anisotropy: this.anisotropy }),
      normalMap: finalizeTexture(nCanvas, { isColor: false, anisotropy: this.anisotropy }),
      roughnessMap: finalizeTexture(roughCanvas, { isColor: false, anisotropy: this.anisotropy }),
    };
    return this.cache.marble;
  }

  getStoneSet() {
    if (this.cache.stone) return this.cache.stone;
    const size = this.size;
    const colorCanvas = makeCanvas(size);
    const roughCanvas = makeCanvas(size);
    const cCtx = colorCanvas.getContext('2d');
    const rCtx = roughCanvas.getContext('2d');
    const cImg = cCtx.createImageData(size, size);
    const rImg = rCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const macro = fbm(u * 5, v * 5, 4, 151, 5, 5);
        const grit = fbm(u * 24, v * 24, 3, 193, 24, 24);
        const pits = Math.pow(fbm(u * 14, v * 14, 2, 233, 14, 14), 3.4);
        const speckle = hash2(x, y, 277) * 0.08;

        const lum = Math.max(0.45, Math.min(1.0, 0.72 + (macro - 0.5) * 0.25 + (grit - 0.5) * 0.16 - pits * 0.35 + speckle));
        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.round(lum * 255);
        cImg.data[idx + 1] = Math.round(lum * 0.99 * 255);
        cImg.data[idx + 2] = Math.round(lum * 0.96 * 255);
        cImg.data[idx + 3] = 255;

        heights[y * size + x] = macro * 0.5 + grit * 0.35 - pits * 0.55;
        const rVal = Math.round(Math.max(130, Math.min(248, 195 + (1 - macro) * 28 + pits * 30)));
        rImg.data[idx] = rVal;
        rImg.data[idx + 1] = rVal;
        rImg.data[idx + 2] = rVal;
        rImg.data[idx + 3] = 255;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);
    const nCanvas = heightToNormalCanvas(heights, size, 2.2);

    this.cache.stone = {
      map: finalizeTexture(colorCanvas, { isColor: true, anisotropy: this.anisotropy }),
      normalMap: finalizeTexture(nCanvas, { isColor: false, anisotropy: this.anisotropy }),
      roughnessMap: finalizeTexture(roughCanvas, { isColor: false, anisotropy: this.anisotropy }),
    };
    return this.cache.stone;
  }

  getTerrainDetailSet() {
    if (this.cache.terrain) return this.cache.terrain;
    const size = Math.min(256, this.size);
    const colorCanvas = makeCanvas(size);
    const cCtx = colorCanvas.getContext('2d');
    const cImg = cCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const clump = fbm(u * 8, v * 8, 4, 313, 8, 8);
        const blade = fbm(u * 32, v * 32, 2, 349, 32, 32);
        const lum = Math.max(0.68, Math.min(1.0, 0.84 + (clump - 0.5) * 0.24 + (blade - 0.5) * 0.16));
        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.round(lum * 255);
        cImg.data[idx + 1] = Math.round(lum * 255);
        cImg.data[idx + 2] = Math.round(lum * 255);
        cImg.data[idx + 3] = 255;
        heights[y * size + x] = clump * 0.6 + blade * 0.4;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    const nCanvas = heightToNormalCanvas(heights, size, 1.8);

    this.cache.terrain = {
      map: finalizeTexture(colorCanvas, { isColor: true, repeat: 18, anisotropy: this.anisotropy }),
      normalMap: finalizeTexture(nCanvas, { isColor: false, repeat: 18, anisotropy: this.anisotropy }),
    };
    return this.cache.terrain;
  }

  getBarkSet() {
    if (this.cache.bark) return this.cache.bark;
    const size = Math.min(256, this.size);
    const colorCanvas = makeCanvas(size);
    const cCtx = colorCanvas.getContext('2d');
    const cImg = cCtx.createImageData(size, size);
    const heights = new Float32Array(size * size);

    for (let y = 0; y < size; y++) {
      const v = y / size;
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const furrow = fbm(u * 14, v * 3.5, 4, 401, 14, 4);
        const ridge = Math.pow(0.5 + 0.5 * Math.sin((u * 12 + furrow * 1.6) * Math.PI * 2), 0.7);
        const lum = 0.52 + ridge * 0.35 + (furrow - 0.5) * 0.14;
        const idx = (y * size + x) * 4;
        cImg.data[idx] = Math.round(lum * 165);
        cImg.data[idx + 1] = Math.round(lum * 132);
        cImg.data[idx + 2] = Math.round(lum * 102);
        cImg.data[idx + 3] = 255;
        heights[y * size + x] = ridge * 0.75 + furrow * 0.25;
      }
    }
    cCtx.putImageData(cImg, 0, 0);
    const nCanvas = heightToNormalCanvas(heights, size, 2.4);

    this.cache.bark = {
      map: finalizeTexture(colorCanvas, { isColor: true, anisotropy: this.anisotropy }),
      normalMap: finalizeTexture(nCanvas, { isColor: false, anisotropy: this.anisotropy }),
    };
    return this.cache.bark;
  }

  // Soft rectangular contact ambient-occlusion shadow placed between stacked blocks.
  getContactAOTexture() {
    if (this.cache.contactAO) return this.cache.contactAO;
    const size = 128;
    const canvas = makeCanvas(size);
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(size, size);

    for (let y = 0; y < size; y++) {
      const ny = Math.abs((y / (size - 1)) * 2 - 1);
      for (let x = 0; x < size; x++) {
        const nx = Math.abs((x / (size - 1)) * 2 - 1);
        const edge = Math.max(nx, ny);
        const corner = Math.sqrt(Math.max(0, nx - 0.72) ** 2 + Math.max(0, ny - 0.72) ** 2);
        // Stronger shadow right around the perimeter seam and softly fading outward
        const outerFade = 1.0 - smoothstep(Math.max(0, Math.min(1, (edge - 0.76) / 0.24)));
        const seam = Math.exp(-Math.pow((edge - 0.74) / 0.14, 2)) * 0.32;
        const inner = (1.0 - edge * 0.25) * 0.32;
        const alpha = Math.max(0, Math.min(1, (inner + seam) * outerFade * (1.0 - Math.min(1, corner * 1.4))));
        const idx = (y * size + x) * 4;
        img.data[idx] = 26;
        img.data[idx + 1] = 20;
        img.data[idx + 2] = 15;
        img.data[idx + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.contactAO = tex;
    return tex;
  }

  // Soft billowing cloud puff sprite texture for organic volumetric skies.
  getCloudPuffTexture() {
    if (this.cache.cloudPuff) return this.cache.cloudPuff;
    const size = 256;
    const canvas = makeCanvas(size);
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(size, size);

    for (let y = 0; y < size; y++) {
      const ny = (y / (size - 1)) * 2 - 1;
      for (let x = 0; x < size; x++) {
        const nx = (x / (size - 1)) * 2 - 1;
        const dist = Math.sqrt(nx * nx * 0.9 + ny * ny * 1.35);
        const n = fbm(x * 0.02 + 3.1, y * 0.02 + 1.7, 4, 521);
        const alpha = Math.max(0, Math.min(1, (1.0 - dist + (n - 0.48) * 0.55) * 1.25));
        const soft = alpha * alpha * (3 - 2 * alpha);
        // Subtle top-lit shading baked softly into sprite
        const topLight = Math.max(0.76, Math.min(1.0, 0.92 - ny * 0.16 + (n - 0.5) * 0.12));
        const idx = (y * size + x) * 4;
        img.data[idx] = Math.round(topLight * 255);
        img.data[idx + 1] = Math.round(topLight * 255);
        img.data[idx + 2] = Math.round(topLight * 255);
        img.data[idx + 3] = Math.round(soft * 235);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.cloudPuff = tex;
    return tex;
  }

  // Soft circular radial glow for subtle sunlight bloom / pollen / ripples.
  getSoftCircleTexture() {
    if (this.cache.softCircle) return this.cache.softCircle;
    const size = 64;
    const canvas = makeCanvas(size);
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.35, 'rgba(255,250,240,0.6)');
    grad.addColorStop(0.7, 'rgba(255,245,220,0.16)');
    grad.addColorStop(1.0, 'rgba(255,245,220,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.softCircle = tex;
    return tex;
  }

  // Subtle dappled leaf/cloud shadow mask for ground realism.
  getSunHaloTexture() {
    if (this.cache.sunHalo) return this.cache.sunHalo;
    const size = 256;
    const canvas = makeCanvas(size);
    const ctx = canvas.getContext('2d');
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(255,252,240,0.95)');
    grad.addColorStop(0.16, 'rgba(255,242,210,0.52)');
    grad.addColorStop(0.45, 'rgba(255,225,175,0.14)');
    grad.addColorStop(1.0, 'rgba(255,215,155,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.sunHalo = tex;
    return tex;
  }

  // Subtle volumetric light-shaft gradient texture for natural crepuscular god rays.
  getGodRayTexture() {
    if (this.cache.godRay) return this.cache.godRay;
    const w = 128;
    const h = 256;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y++) {
      const v = y / (h - 1);
      // Soft fade at top source and bottom end
      const vFade = Math.sin(v * Math.PI) * Math.pow(1 - v, 0.45);
      for (let x = 0; x < w; x++) {
        const u = Math.abs((x / (w - 1)) * 2 - 1);
        const hFade = Math.pow(Math.max(0, 1 - u), 2.2);
        const streak = 0.72 + 0.28 * Math.sin(x * 0.22) * Math.cos(x * 0.09);
        const a = Math.max(0, Math.min(1, vFade * hFade * streak));
        const idx = (y * w + x) * 4;
        img.data[idx] = 255;
        img.data[idx + 1] = 246;
        img.data[idx + 2] = 224;
        img.data[idx + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.cache.godRay = tex;
    return tex;
  }

  // Subtle shadow-softening leaf mask for realistic canopy texture.
  dispose() {
    Object.values(this.cache).forEach((entry) => {
      if (entry instanceof THREE.Texture) {
        entry.dispose();
      } else if (entry && typeof entry === 'object') {
        Object.values(entry).forEach((t) => t?.dispose?.());
      }
    });
    this.cache = {};
  }
}
