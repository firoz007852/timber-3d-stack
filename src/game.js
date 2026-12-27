import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { ENVIRONMENTS, GAME_CONFIG, QUALITY_PRESETS } from './config.js';
import { ProceduralTextures } from './textures.js';
import { NaturalWorld } from './environment.js';

// Scales box UVs proportionally to real-world block dimensions so wood grain never stretches when sliced.
function applyWorldUVs(geo, w, h, d, seedOffset = 0) {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  if (!pos || !norm || !uv) return;

  const scale = 0.28;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const nz = Math.abs(norm.getZ(i));

    let u, v;
    if (ny >= nx && ny >= nz) {
      // Top / bottom wood grain plank
      u = (x + w * 0.5) * scale + seedOffset;
      v = (z + d * 0.5) * scale + seedOffset * 0.7;
    } else if (nx >= nz) {
      // Side face
      u = (z + d * 0.5) * scale + seedOffset * 0.5;
      v = (y + h * 0.5) * scale * 1.45 + seedOffset * 0.3;
    } else {
      // Front/back face
      u = (x + w * 0.5) * scale + seedOffset * 0.3;
      v = (y + h * 0.5) * scale * 1.45 + seedOffset * 0.5;
    }
    uv.setXY(i, u, v);
  }
  uv.needsUpdate = true;
}

export class TimberGame {
  constructor(canvas, sound, callbacks = {}) {
    this.canvas = canvas;
    this.sound = sound;
    this.callbacks = callbacks;

    this.state = 'menu'; // 'menu' | 'playing' | 'paused' | 'gameover'
    this.score = 0;
    this.bestScore = this._loadNumber(GAME_CONFIG.STORAGE_KEYS.BEST_SCORE, 0);
    this.streak = 0;
    this.maxStreak = 0;
    this.level = 0;
    this.isNewBest = false;

    this.qualityKey = this._loadQuality();
    this.quality = QUALITY_PRESETS[this.qualityKey];

    this.stack = []; // Array of seated block descriptors
    this.fallingPieces = [];
    this.effects = []; // Sunlit ripple rings & particle bursts
    this.aoMeshes = [];
    this.movingBlock = null;
    this.axis = 'x';
    this.direction = 1;
    this.swingPhase = 0;
    this.speed = GAME_CONFIG.INITIAL_SPEED;

    this.cameraShake = 0;
    this.menuOrbit = 0;
    this.gameOverOrbit = 0;
    this.cameraTargetY = 2.4;
    this.cameraCurY = 2.4;
    this.lastTime = 0;
    this.rafId = null;

    // Gentle FPS tracker for diagnostics / optional smooth fallback
    this._fpsFrames = 0;
    this._fpsAccum = 0;
    this._lowFpsStreak = 0;

    this._initRenderer();
    this._initScene();
    this._buildShowcaseStack();
    this._bindResize();
    this._startLoop();
  }

  _loadNumber(key, fallback) {
    try {
      const v = Number(localStorage.getItem(key));
      return Number.isFinite(v) && v >= 0 ? v : fallback;
    } catch {
      return fallback;
    }
  }

  _loadQuality() {
    try {
      const saved = localStorage.getItem(GAME_CONFIG.STORAGE_KEYS.QUALITY);
      if (saved && QUALITY_PRESETS[saved]) return saved;
    } catch {
      // ignore
    }
    // Smart default for mobile vs desktop
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const cores = navigator.hardwareConcurrency || 4;
    if (isMobile && cores <= 4) return 'medium';
    return 'high';
  }

  _initRenderer() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality.maxDpr));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = this.quality.shadowsEnabled;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
  }

  _initScene() {
    this.scene = new THREE.Scene();

    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(aspect < 0.72 ? 40 : 35, aspect, 0.25, 360);
    this.camera.position.set(11.5, 9.2, 12.2);
    this.camera.lookAt(0, 1.5, 0);

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy?.() || 4;
    this.textures = new ProceduralTextures(this.quality.textureSize, maxAniso);
    this.world = new NaturalWorld(this.scene, this.renderer, this.textures, this.quality);

    this.stackGroup = new THREE.Group();
    this.scene.add(this.stackGroup);

    this.fxGroup = new THREE.Group();
    this.scene.add(this.fxGroup);

    this.aoTex = this.textures.getContactAOTexture();
    this.aoGeo = new THREE.PlaneGeometry(1, 1);
    this.aoGeo.rotateX(-Math.PI / 2);

    this.ringTex = this.textures.getSoftCircleTexture();
    this.particleGeo = new THREE.BoxGeometry(0.1, 0.06, 0.14);
    this._camDesired = new THREE.Vector3();
    this.dropCooldown = 0;
  }

  _createBlockMaterial(spec, env) {
    const texSet =
      spec.type === 'marble'
        ? this.textures.getMarbleSet()
        : spec.type === 'stone'
        ? this.textures.getStoneSet()
        : this.textures.getWoodSet();

    const mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(spec.color),
      map: texSet.map,
      normalMap: texSet.normalMap,
      normalScale:
        spec.type === 'marble'
          ? new THREE.Vector2(0.32, 0.32)
          : spec.type === 'stone'
          ? new THREE.Vector2(0.95, 0.95)
          : new THREE.Vector2(0.72, 0.72),
      roughnessMap: texSet.roughnessMap,
      roughness: spec.rough,
      metalness: spec.type === 'marble' ? 0.06 : 0.02,
      clearcoat: spec.type === 'marble' ? 0.56 : spec.type === 'wood' ? 0.24 : 0.0,
      clearcoatRoughness: spec.type === 'marble' ? 0.16 : 0.34,
      envMapIntensity: spec.type === 'marble' ? 1.2 : 0.92,
    });

    // Store base color so subtle warmth shifts read naturally
    mat.userData = { type: spec.type, colorHex: spec.color, envId: env.id };
    return mat;
  }

  _createBlockMesh(w, h, d, spec, env, uvSeed = 0) {
    const bevel = this.quality.bevelSegments;
    let geo;
    if (bevel > 0 && Math.min(w, h, d) > 0.14) {
      const r = Math.min(0.055, w * 0.18, h * 0.18, d * 0.18);
      geo = new RoundedBoxGeometry(w, h, d, bevel, r);
    } else {
      geo = new THREE.BoxGeometry(w, h, d);
    }
    applyWorldUVs(geo, w, h, d, uvSeed);

    const mat = this._createBlockMaterial(spec, env);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  _addContactAO(x, y, z, w, d) {
    const mat = new THREE.MeshBasicMaterial({
      map: this.aoTex,
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const plane = new THREE.Mesh(this.aoGeo, mat);
    plane.position.set(x, y + 0.005, z);
    // Slightly larger than block footprint to cast soft crevice contact AO onto block below
    plane.scale.set(w * 1.16, 1, d * 1.16);
    this.stackGroup.add(plane);
    this.aoMeshes.push(plane);
    return plane;
  }

  _pickBlockSpec(blockIndex) {
    const envIdx = Math.floor(Math.max(0, blockIndex) / GAME_CONFIG.BIOME_STEP) % ENVIRONMENTS.length;
    const env = ENVIRONMENTS[envIdx];
    const spec = env.blockPalette[blockIndex % env.blockPalette.length];
    return { spec, env };
  }

  _clearTower() {
    while (this.stackGroup.children.length > 0) {
      const obj = this.stackGroup.children[0];
      this.stackGroup.remove(obj);
      if (obj.geometry && obj.geometry !== this.aoGeo) obj.geometry.dispose();
      if (obj.material) obj.material.dispose();
    }
    for (const p of this.fallingPieces) {
      this.scene.remove(p.mesh);
      p.mesh.geometry?.dispose?.();
      p.mesh.material?.dispose?.();
    }
    this.fallingPieces = [];

    for (const fx of this.effects) {
      this.fxGroup.remove(fx.mesh);
      if (fx.mesh.geometry && fx.mesh.geometry !== this.particleGeo) {
        fx.mesh.geometry.dispose();
      }
      fx.mesh.material?.dispose?.();
    }
    this.effects = [];
    this.stack = [];
    this.aoMeshes = [];
    this.movingBlock = null;
  }

  // Beautiful welcoming timber stack visible on the landing screen.
  _buildShowcaseStack() {
    this._clearTower();
    this.world.setEnvironment(0, true);
    const base = GAME_CONFIG.BASE_SIZE;
    const h = GAME_CONFIG.BLOCK_HEIGHT;

    for (let i = 0; i < 4; i++) {
      const w = i === 0 ? base : base - i * 0.06;
      const d = i === 0 ? base : base - i * 0.06;
      const y = i * h + h * 0.5;
      const { spec, env } = this._pickBlockSpec(i);
      const mesh = this._createBlockMesh(w, h, d, spec, env, i * 0.37);
      mesh.position.set(0, y, 0);
      this.stackGroup.add(mesh);
      this._addContactAO(0, i * h, 0, w, d);
      this.stack.push({ mesh, x: 0, y, z: 0, w, h, d, spec, env, uvSeed: i * 0.37 });
    }
    this.cameraTargetY = 2.1;
    this.cameraCurY = 2.1;
  }

  startGame() {
    this.sound.unlock();
    this._clearTower();

    this.state = 'playing';
    this.score = 0;
    this.streak = 0;
    this.maxStreak = 0;
    this.level = 0;
    this.isNewBest = false;
    this.speed = GAME_CONFIG.INITIAL_SPEED;
    this.axis = 'x';
    this.direction = 1;
    this.swingPhase = 0;
    this.cameraShake = 0;

    // Reset world to serene Green Countryside
    const startEnv = this.world.setEnvironment(0, false);
    this.sound.setBiome(startEnv.id);

    // Base foundation timber block seated solidly atop the mossy stone pedestal
    const baseSize = GAME_CONFIG.BASE_SIZE;
    const h = GAME_CONFIG.BLOCK_HEIGHT;
    const { spec, env } = this._pickBlockSpec(0);
    const baseMesh = this._createBlockMesh(baseSize, h, baseSize, spec, env, 0.13);
    baseMesh.position.set(0, h * 0.5, 0);
    this.stackGroup.add(baseMesh);
    this._addContactAO(0, 0, 0, baseSize, baseSize);

    this.stack.push({
      mesh: baseMesh,
      x: 0,
      y: h * 0.5,
      z: 0,
      w: baseSize,
      h,
      d: baseSize,
      spec,
      env,
      uvSeed: 0.13,
    });

    this.cameraTargetY = 1.6;
    this._spawnNextMovingBlock();
    this._emitHud();
  }

  pauseGame() {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.callbacks.onStateChange?.('paused');
  }

  resumeGame() {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.lastTime = performance.now();
    this.callbacks.onStateChange?.('playing');
  }

  setQuality(qualityKey) {
    if (!QUALITY_PRESETS[qualityKey]) return;
    this.qualityKey = qualityKey;
    this.quality = QUALITY_PRESETS[qualityKey];
    try {
      localStorage.setItem(GAME_CONFIG.STORAGE_KEYS.QUALITY, qualityKey);
    } catch {
      // ignore
    }
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.quality.maxDpr));
    this.renderer.shadowMap.enabled = this.quality.shadowsEnabled;
    this.world.applyQuality(this.quality);
    this.callbacks.onQualityChange?.(qualityKey);
  }

  _spawnNextMovingBlock() {
    const prev = this.stack[this.stack.length - 1];
    this.level = this.stack.length;
    this.axis = this.level % 2 === 1 ? 'x' : 'z';
    this.direction = Math.random() > 0.5 ? 1 : -1;

    const h = GAME_CONFIG.BLOCK_HEIGHT;
    const y = prev.y + h;
    const uvSeed = this.level * 0.41;
    const { spec, env } = this._pickBlockSpec(this.level);

    const mesh = this._createBlockMesh(prev.w, h, prev.d, spec, env, uvSeed);
    const startOffset = -this.direction * GAME_CONFIG.SWING_DISTANCE;
    const startX = this.axis === 'x' ? prev.x + startOffset : prev.x;
    const startZ = this.axis === 'z' ? prev.z + startOffset : prev.z;
    mesh.position.set(startX, y, startZ);
    this.stackGroup.add(mesh);

    this.movingBlock = {
      mesh,
      x: startX,
      y,
      z: startZ,
      w: prev.w,
      h,
      d: prev.d,
      spec,
      env,
      uvSeed,
    };

    // Smooth gradual speed ramp capped fairly
    this.speed = Math.min(
      GAME_CONFIG.MAX_SPEED,
      GAME_CONFIG.INITIAL_SPEED + (this.level - 1) * GAME_CONFIG.SPEED_INCREMENT
    );

    // Smoothly shift camera up as tower rises
    this.cameraTargetY = Math.max(1.6, y + 0.55);
    this.dropCooldown = 0.08;
  }

  /**
   * Handles player tap anywhere on screen to drop the active wooden block.
   */
  dropBlock() {
    if (this.state !== 'playing' || !this.movingBlock || this.dropCooldown > 0) return;
    this.sound.playTap();

    const cur = this.movingBlock;
    const prev = this.stack[this.stack.length - 1];
    const axis = this.axis;

    const delta = axis === 'x' ? cur.x - prev.x : cur.z - prev.z;
    const absDelta = Math.abs(delta);
    const size = axis === 'x' ? prev.w : prev.d;
    const overlap = size - absDelta;

    // Complete miss -> realistic tumble into the landscape & Game Over!
    if (overlap <= 0.02) {
      this._detachFallingPiece(
        cur.x,
        cur.y,
        cur.z,
        cur.w,
        cur.h,
        cur.d,
        cur.spec,
        cur.env,
        axis,
        delta >= 0 ? 1 : -1,
        cur.uvSeed,
        true
      );
      this.stackGroup.remove(cur.mesh);
      cur.mesh.geometry?.dispose?.();
      cur.mesh.material?.dispose?.();
      this.movingBlock = null;
      this._triggerGameOver();
      return;
    }

    const isPerfect = absDelta <= GAME_CONFIG.PERFECT_TOLERANCE;
    let newW = cur.w;
    let newD = cur.d;
    let newX = cur.x;
    let newZ = cur.z;

    if (isPerfect) {
      // Snap cleanly into exact alignment!
      newX = prev.x;
      newZ = prev.z;
      this.streak += 1;
      if (this.streak > this.maxStreak) this.maxStreak = this.streak;

      // Classic rewarding Stack mechanic: sustained perfect streak gently regrows platform width!
      if (this.streak >= GAME_CONFIG.PERFECT_STREAK_REGROW) {
        if (axis === 'x' && newW < GAME_CONFIG.BASE_SIZE) {
          newW = Math.min(GAME_CONFIG.BASE_SIZE, newW + GAME_CONFIG.REGROW_AMOUNT);
        } else if (axis === 'z' && newD < GAME_CONFIG.BASE_SIZE) {
          newD = Math.min(GAME_CONFIG.BASE_SIZE, newD + GAME_CONFIG.REGROW_AMOUNT);
        }
      }

      this.score += 1 + Math.min(4, this.streak);
      this.cameraShake = 0.14;
      this.sound.playPerfect(this.streak);
      this._spawnPerfectEffect(newX, cur.y + cur.h * 0.5, newZ, newW, newD, this.streak);
    } else {
      // Realistic overhang slice!
      this.streak = 0;
      const clampedOverlap = Math.max(GAME_CONFIG.MIN_BLOCK_SIZE, overlap);
      if (axis === 'x') {
        newW = clampedOverlap;
        newX = prev.x + delta * 0.5;
        const cutW = cur.w - overlap;
        if (cutW > 0.025) {
          // Exact outer overhang center
          const exactCutX =
            delta > 0
              ? prev.x + prev.w * 0.5 + cutW * 0.5
              : prev.x - prev.w * 0.5 - cutW * 0.5;
          this._detachFallingPiece(
            exactCutX,
            cur.y,
            cur.z,
            cutW,
            cur.h,
            cur.d,
            cur.spec,
            cur.env,
            'x',
            Math.sign(delta),
            cur.uvSeed + 0.25,
            false
          );
          this._spawnSawdustBurst(
            delta > 0 ? prev.x + prev.w * 0.5 : prev.x - prev.w * 0.5,
            cur.y,
            cur.z,
            'x',
            cur.d,
            cur.spec.color
          );
        }
      } else {
        newD = clampedOverlap;
        newZ = prev.z + delta * 0.5;
        const cutD = cur.d - overlap;
        if (cutD > 0.025) {
          const exactCutZ =
            delta > 0
              ? prev.z + prev.d * 0.5 + cutD * 0.5
              : prev.z - prev.d * 0.5 - cutD * 0.5;
          this._detachFallingPiece(
            cur.x,
            cur.y,
            exactCutZ,
            cur.w,
            cur.h,
            cutD,
            cur.spec,
            cur.env,
            'z',
            Math.sign(delta),
            cur.uvSeed + 0.25,
            false
          );
          this._spawnSawdustBurst(
            cur.x,
            cur.y,
            delta > 0 ? prev.z + prev.d * 0.5 : prev.z - prev.d * 0.5,
            'z',
            cur.w,
            cur.spec.color
          );
        }
      }

      this.score += 1;
      this.cameraShake = 0.08;
      this.sound.playSlice();
    }

    // Replace moving mesh with accurately trimmed seated block with crisp world-space UVs
    this.stackGroup.remove(cur.mesh);
    cur.mesh.geometry?.dispose?.();
    cur.mesh.material?.dispose?.();

    const seatedMesh = this._createBlockMesh(newW, cur.h, newD, cur.spec, cur.env, cur.uvSeed);
    seatedMesh.position.set(newX, cur.y, newZ);
    this.stackGroup.add(seatedMesh);
    this._addContactAO(newX, cur.y - cur.h * 0.5, newZ, newW, newD);

    const areaRatio = (newW * newD) / (GAME_CONFIG.BASE_SIZE * GAME_CONFIG.BASE_SIZE);
    if (!isPerfect) {
      this.sound.playPlace(cur.spec.type, areaRatio, this.score);
    }

    // Subtle gentle bounce settle animation stored on the block
    const placedBlock = {
      mesh: seatedMesh,
      x: newX,
      y: cur.y,
      z: newZ,
      w: newW,
      h: cur.h,
      d: newD,
      spec: cur.spec,
      env: cur.env,
      uvSeed: cur.uvSeed,
      settleTime: 0.24,
      regrowPop: isPerfect && this.streak >= GAME_CONFIG.PERFECT_STREAK_REGROW,
    };
    this.stack.push(placedBlock);
    this.movingBlock = null;

    // Update best score
    if (this.score > this.bestScore) {
      this.bestScore = this.score;
      this.isNewBest = true;
      try {
        localStorage.setItem(GAME_CONFIG.STORAGE_KEYS.BEST_SCORE, String(this.bestScore));
      } catch {
        // ignore
      }
    }

    // Trigger natural environment progression every BIOME_STEP blocks!
    const biomeIdx = Math.floor(this.stack.length / GAME_CONFIG.BIOME_STEP) % ENVIRONMENTS.length;
    if (biomeIdx !== this.world.targetEnvIndex) {
      const nextEnv = this.world.setEnvironment(biomeIdx, false);
      this.sound.setBiome(nextEnv.id);
      this.sound.playBiomeShift();
      this.callbacks.onBiomeChange?.(nextEnv);
    }

    this._emitHud(isPerfect ? this.streak : 0);
    this._spawnNextMovingBlock();
  }

  _detachFallingPiece(x, y, z, w, h, d, spec, env, axis, sideSign, uvSeed, isFullMiss) {
    const mesh = this._createBlockMesh(w, h, d, spec, env, uvSeed);
    mesh.position.set(x, y, z);
    this.scene.add(mesh);

    const push = isFullMiss ? 1.45 : 1.15;
    const vx = axis === 'x' ? sideSign * (push + Math.random() * 0.65) : (Math.random() - 0.5) * 0.45;
    const vz = axis === 'z' ? sideSign * (push + Math.random() * 0.65) : (Math.random() - 0.5) * 0.45;
    const vy = isFullMiss ? 0.5 : 0.85;

    // Realistic shear torque tumbling away from the supporting block edge
    const rx = axis === 'z' ? sideSign * (2.2 + Math.random() * 1.4) : (Math.random() - 0.5) * 0.65;
    const rz = axis === 'x' ? -sideSign * (2.2 + Math.random() * 1.4) : (Math.random() - 0.5) * 0.65;

    this.fallingPieces.push({
      mesh,
      vx,
      vy,
      vz,
      rx,
      rz,
      ry: (Math.random() - 0.5) * 0.9,
      life: 0,
      maxLife: 2.6,
    });
  }

  _spawnPerfectEffect(x, topY, z, w, d, streak) {
    // Warm sunlit ivory-gold expansion ripple (natural sunlight sheen, NOT neon!)
    const ringGeo = new THREE.PlaneGeometry(w + 0.5, d + 0.5);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      map: this.ringTex,
      color: streak >= 3 ? 0xffe49e : 0xfff5d6,
      transparent: true,
      opacity: Math.min(0.68, 0.36 + streak * 0.06),
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(x, topY + 0.015, z);
    this.fxGroup.add(ring);

    this.effects.push({
      type: 'ring',
      mesh: ring,
      life: 0,
      maxLife: 0.62,
      startScale: 0.85,
      endScale: 1.55 + Math.min(0.35, streak * 0.06),
      startOpacity: ringMat.opacity,
    });

    // Delicate rising golden pollen sparkles around the seam
    const sparkCount = Math.min(14, 6 + streak * 2);
    for (let i = 0; i < sparkCount; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xfff2c9,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      const chip = new THREE.Mesh(this.particleGeo, mat);
      const angle = (i / sparkCount) * Math.PI * 2 + Math.random() * 0.4;
      const rad = Math.max(w, d) * 0.46;
      chip.position.set(x + Math.cos(angle) * rad, topY + 0.05, z + Math.sin(angle) * rad);
      chip.scale.setScalar(0.55 + Math.random() * 0.5);
      this.fxGroup.add(chip);
      this.effects.push({
        type: 'spark',
        mesh: chip,
        vx: Math.cos(angle) * (0.9 + Math.random() * 1.1),
        vy: 1.4 + Math.random() * 1.6,
        vz: Math.sin(angle) * (0.9 + Math.random() * 1.1),
        life: 0,
        maxLife: 0.68 + Math.random() * 0.25,
      });
    }
  }

  _spawnSawdustBurst(seamX, seamY, seamZ, axis, length, colorHex) {
    const count = 8;
    const dustColor = new THREE.Color(colorHex).lerp(new THREE.Color(0xf2e6d0), 0.35);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: dustColor,
        transparent: true,
        opacity: 0.85,
      });
      const chip = new THREE.Mesh(this.particleGeo, mat);
      const along = (Math.random() - 0.5) * length * 0.85;
      chip.position.set(
        axis === 'x' ? seamX : seamX + along,
        seamY + (Math.random() - 0.5) * 0.25,
        axis === 'z' ? seamZ : seamZ + along
      );
      chip.scale.setScalar(0.5 + Math.random() * 0.6);
      this.fxGroup.add(chip);
      this.effects.push({
        type: 'dust',
        mesh: chip,
        vx: (Math.random() - 0.5) * 2.2,
        vy: 0.8 + Math.random() * 1.8,
        vz: (Math.random() - 0.5) * 2.2,
        life: 0,
        maxLife: 0.62 + Math.random() * 0.25,
      });
    }
  }

  _triggerGameOver() {
    this.state = 'gameover';
    this.gameOverOrbit = 0;
    this.sound.playGameOver();
    this.callbacks.onGameOver?.({
      score: this.score,
      bestScore: this.bestScore,
      isNewBest: this.isNewBest,
      blocks: Math.max(0, this.stack.length - 1),
      maxStreak: this.maxStreak,
      biome: this.world.getActiveEnvironment(),
    });
  }

  _emitHud(perfectStreak = 0) {
    this.callbacks.onHudUpdate?.({
      score: this.score,
      bestScore: this.bestScore,
      streak: this.streak,
      perfectStreak,
      biome: this.world.getActiveEnvironment(),
      blocks: Math.max(0, this.stack.length - 1),
    });
  }

  _bindResize() {
    this._onResize = () => {
      const w = window.innerWidth;
      const h = Math.max(1, window.innerHeight);
      const aspect = w / h;
      this.camera.aspect = aspect;
      this.camera.fov = aspect < 0.72 ? 40 : aspect < 1.0 ? 37 : 34;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h, false);
    };
    window.addEventListener('resize', this._onResize);
    this._onResize();
  }

  _startLoop() {
    this.lastTime = performance.now();
    const tick = (now) => {
      this.rafId = requestAnimationFrame(tick);
      const rawDt = (now - this.lastTime) / 1000;
      this.lastTime = now;
      const dt = Math.min(0.05, Math.max(0.001, rawDt));

      this._update(dt);
      this.renderer.render(this.scene, this.camera);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  _update(dt) {
    // Track gentle mobile FPS stability
    this._fpsFrames++;
    this._fpsAccum += dt;
    if (this._fpsAccum >= 2.0) {
      const fps = this._fpsFrames / this._fpsAccum;
      this._fpsFrames = 0;
      this._fpsAccum = 0;
      if (this.state === 'playing' && fps < 36 && this.qualityKey === 'high') {
        this._lowFpsStreak++;
        if (this._lowFpsStreak >= 3) {
          this.setQuality('medium');
          this._lowFpsStreak = 0;
        }
      } else {
        this._lowFpsStreak = 0;
      }
    }

    if (this.state === 'paused') {
      return;
    }

    if (this.dropCooldown > 0) {
      this.dropCooldown = Math.max(0, this.dropCooldown - dt);
    }

    // Move active block smoothly back and forth
    if (this.state === 'playing' && this.movingBlock) {
      const prev = this.stack[this.stack.length - 1];
      const deltaMove = this.speed * dt * this.direction;
      if (this.axis === 'x') {
        this.movingBlock.x += deltaMove;
        if (this.movingBlock.x > prev.x + GAME_CONFIG.SWING_DISTANCE) {
          this.movingBlock.x = prev.x + GAME_CONFIG.SWING_DISTANCE;
          this.direction = -1;
        } else if (this.movingBlock.x < prev.x - GAME_CONFIG.SWING_DISTANCE) {
          this.movingBlock.x = prev.x - GAME_CONFIG.SWING_DISTANCE;
          this.direction = 1;
        }
      } else {
        this.movingBlock.z += deltaMove;
        if (this.movingBlock.z > prev.z + GAME_CONFIG.SWING_DISTANCE) {
          this.movingBlock.z = prev.z + GAME_CONFIG.SWING_DISTANCE;
          this.direction = -1;
        } else if (this.movingBlock.z < prev.z - GAME_CONFIG.SWING_DISTANCE) {
          this.movingBlock.z = prev.z - GAME_CONFIG.SWING_DISTANCE;
          this.direction = 1;
        }
      }
      this.movingBlock.mesh.position.set(this.movingBlock.x, this.movingBlock.y, this.movingBlock.z);
    }

    // Subtle settle bounce on freshly placed blocks
    const topIdx = this.stack.length - 1;
    if (topIdx >= 0 && this.stack[topIdx].settleTime > 0) {
      const b = this.stack[topIdx];
      b.settleTime = Math.max(0, b.settleTime - dt);
      const t = 1 - b.settleTime / 0.24;
      const bounce = Math.sin(t * Math.PI) * (b.regrowPop ? 0.06 : 0.03);
      b.mesh.scale.set(1 + bounce, 1 - bounce * 1.4, 1 + bounce);
      if (b.settleTime <= 0) {
        b.mesh.scale.set(1, 1, 1);
      }
    }

    // Update tumbling cut-off wood slabs
    for (let i = this.fallingPieces.length - 1; i >= 0; i--) {
      const p = this.fallingPieces[i];
      p.life += dt;
      p.vy -= GAME_CONFIG.GRAVITY * dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.rotation.x += p.rx * dt;
      p.mesh.rotation.y += p.ry * dt;
      p.mesh.rotation.z += p.rz * dt;

      if (p.life > p.maxLife * 0.72) {
        const fade = 1 - (p.life - p.maxLife * 0.72) / (p.maxLife * 0.28);
        p.mesh.material.transparent = true;
        p.mesh.material.opacity = Math.max(0, fade);
      }
      if (p.life >= p.maxLife || p.mesh.position.y < -10) {
        this.scene.remove(p.mesh);
        p.mesh.geometry?.dispose?.();
        p.mesh.material?.dispose?.();
        this.fallingPieces.splice(i, 1);
      }
    }

    // Update sunlit ripple rings, sparkles & sawdust
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.life += dt;
      const progress = Math.min(1, fx.life / fx.maxLife);
      if (fx.type === 'ring') {
        const ease = 1 - Math.pow(1 - progress, 3);
        const s = fx.startScale + (fx.endScale - fx.startScale) * ease;
        fx.mesh.scale.set(s, s, 1);
        fx.mesh.material.opacity = fx.startOpacity * (1 - progress);
      } else if (fx.type === 'spark') {
        fx.mesh.position.x += fx.vx * dt;
        fx.mesh.position.y += fx.vy * dt;
        fx.mesh.position.z += fx.vz * dt;
        fx.vy -= 2.4 * dt;
        fx.mesh.rotation.x += 4 * dt;
        fx.mesh.rotation.y += 5 * dt;
        fx.mesh.material.opacity = Math.max(0, 0.85 * (1 - progress));
      } else {
        fx.mesh.position.x += fx.vx * dt;
        fx.mesh.position.y += fx.vy * dt;
        fx.mesh.position.z += fx.vz * dt;
        fx.vy -= 9.5 * dt;
        fx.mesh.rotation.z += 6 * dt;
        fx.mesh.material.opacity = Math.max(0, 0.85 * (1 - progress));
      }
      if (fx.life >= fx.maxLife) {
        this.fxGroup.remove(fx.mesh);
        if (fx.mesh.geometry && fx.mesh.geometry !== this.particleGeo) {
          fx.mesh.geometry.dispose();
        }
        fx.mesh.material?.dispose?.();
        this.effects.splice(i, 1);
      }
    }

    // Smooth cinematic camera choreography
    const stackTopY = this.stack.length > 0 ? this.stack[this.stack.length - 1].y : 1.0;
    this.cameraCurY += (this.cameraTargetY - this.cameraCurY) * Math.min(1, dt * 4.2);
    this.cameraShake = Math.max(0, this.cameraShake - dt * 0.9);
    const shakeOffset = this.cameraShake > 0 ? Math.sin(performance.now() * 0.055) * this.cameraShake * 0.45 : 0;

    if (this.state === 'menu') {
      this.menuOrbit += dt * 0.14;
      const angle = 0.72 + Math.sin(this.menuOrbit) * 0.28;
      const dist = this.camera.aspect < 0.72 ? 15.6 : 13.8;
      this.camera.position.set(Math.sin(angle) * dist, 7.6 + Math.sin(this.menuOrbit * 0.7) * 0.45, Math.cos(angle) * dist);
      this.camera.lookAt(0, 1.85, 0);
    } else if (this.state === 'gameover') {
      this.gameOverOrbit += dt * 0.22;
      const towerHeight = Math.max(2.5, stackTopY);
      const pullback = Math.min(28, 13.2 + towerHeight * 0.65);
      const angle = 0.76 + this.gameOverOrbit * 0.45;
      const desiredX = Math.sin(angle) * pullback;
      const desiredZ = Math.cos(angle) * pullback;
      const desiredY = Math.max(7.2, towerHeight * 0.72 + 4.8);
      this._camDesired.set(desiredX, desiredY, desiredZ);
      this.camera.position.lerp(this._camDesired, Math.min(1, dt * 2.2));
      this.camera.lookAt(0, towerHeight * 0.48, 0);
    } else {
      // Classic clean diagonal architectural angle framing both axes + lake + mountains behind!
      const isPortrait = this.camera.aspect < 0.75;
      const dist = isPortrait ? 14.2 : 12.2;
      const breathe = Math.sin(performance.now() * 0.00055) * 0.28;
      const camX = dist * 0.70 + breathe;
      const camZ = dist * 0.72 - breathe * 0.5;
      const camY = this.cameraCurY + (isPortrait ? 6.15 : 5.3) + shakeOffset;

      this._camDesired.set(camX, camY, camZ);
      this.camera.position.lerp(this._camDesired, Math.min(1, dt * 5.2));
      this.camera.lookAt(0, this.cameraCurY - 0.15 + shakeOffset * 0.35, 0);
    }

    this.world.update(dt, stackTopY, this.camera.position);
  }

  dispose() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this._onResize);
    this._clearTower();
    this.aoGeo?.dispose?.();
    this.particleGeo?.dispose?.();
    this.world.dispose();
    this.textures.dispose();
    this.renderer.dispose();
  }
}
