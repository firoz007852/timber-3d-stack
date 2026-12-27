// Procedural Web Audio API soundscape & Android haptic feedback engine.
// Zero external audio files needed — instant startup and offline-ready.

const PENTATONIC_RATIOS = [1, 9 / 8, 5 / 4, 3 / 2, 5 / 3, 2, 9 / 4, 5 / 2, 3];

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.ambientGain = null;
    this.noiseBuffer = null;
    this.windFilter = null;
    this.soundEnabled = true;
    this.vibrationEnabled = true;
    this.ambientStarted = false;
    this.birdTimer = null;
    this.currentBiome = 'countryside';
  }

  setSoundEnabled(enabled) {
    this.soundEnabled = Boolean(enabled);
    if (this.masterGain && this.ctx) {
      const now = this.ctx.currentTime;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setTargetAtTime(this.soundEnabled ? 0.65 : 0.0, now, 0.06);
    }
  }

  setVibrationEnabled(enabled) {
    this.vibrationEnabled = Boolean(enabled);
  }

  setBiome(biomeId) {
    this.currentBiome = biomeId;
    if (this.windFilter && this.ctx) {
      const freqMap = {
        countryside: 420,
        valley: 520,
        forest: 320,
        island: 480,
        snow: 640,
        sunset: 360,
      };
      this.windFilter.frequency.setTargetAtTime(freqMap[biomeId] || 420, this.ctx.currentTime, 1.5);
    }
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.soundEnabled ? 0.65 : 0.0;
      this.masterGain.connect(this.ctx.destination);
      this.noiseBuffer = this._createNoiseBuffer(2.5);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    if (!this.ambientStarted && this.ctx) {
      this._startAmbient();
    }
  }

  _createNoiseBuffer(duration) {
    const sampleRate = this.ctx.sampleRate;
    const length = Math.floor(sampleRate * duration);
    const buffer = this.ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      // Soft pink-ish filtered noise for natural breeze & wood grain friction
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.950 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.09) * 0.9;
    }
    return buffer;
  }

  _startAmbient() {
    this.ambientStarted = true;
    const source = this.ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 420;
    filter.Q.value = 0.7;
    this.windFilter = filter;

    // Very gentle slow LFO to mimic natural breeze gusts
    const lfo = this.ctx.createOscillator();
    const lfoGain = this.ctx.createGain();
    lfo.frequency.value = 0.11;
    lfoGain.gain.value = 135;
    lfo.connect(lfoGain);
    lfoGain.connect(filter.frequency);
    lfo.start();

    this.ambientGain = this.ctx.createGain();
    this.ambientGain.gain.value = 0.09;

    source.connect(filter);
    filter.connect(this.ambientGain);
    this.ambientGain.connect(this.masterGain);
    source.start();

    // Occasional distant gentle birdsong chirps in peaceful daytime biomes
    const scheduleBird = () => {
      const delay = 4800 + Math.random() * 7500;
      this.birdTimer = setTimeout(() => {
        if (this.soundEnabled && this.ctx && this.ctx.state === 'running' && this.currentBiome !== 'snow') {
          this._playBirdChirp();
        }
        scheduleBird();
      }, delay);
    };
    scheduleBird();
  }

  _playBirdChirp() {
    const now = this.ctx.currentTime;
    const baseFreq = this.currentBiome === 'forest' ? 1650 : 2150;
    const notes = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < notes; i++) {
      const t = now + i * 0.13 + Math.random() * 0.04;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      const f = baseFreq + Math.random() * 650;
      osc.frequency.setValueAtTime(f, t);
      osc.frequency.exponentialRampToValueAtTime(f * (1.18 + Math.random() * 0.12), t + 0.045);
      osc.frequency.exponentialRampToValueAtTime(f * 0.94, t + 0.095);

      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.018, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.12);
    }
  }

  playTap() {
    this.unlock();
    this.vibrate(8);
  }

  /**
   * Tactile natural wood knock scaled by block area & material type.
   */
  playPlace(materialType = 'wood', areaRatio = 1.0, combo = 0) {
    if (!this.soundEnabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const sizePitch = 1.0 + (1.0 - Math.min(1, areaRatio)) * 0.48;

    if (materialType === 'marble' || materialType === 'stone') {
      // Crisp resonant stone/marble clink
      const osc = this.ctx.createOscillator();
      const overtone = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      overtone.type = 'sine';
      const base = (materialType === 'marble' ? 320 : 210) * sizePitch;
      osc.frequency.setValueAtTime(base, now);
      osc.frequency.exponentialRampToValueAtTime(base * 0.65, now + 0.09);
      overtone.frequency.setValueAtTime(base * 2.42, now);
      overtone.frequency.exponentialRampToValueAtTime(base * 2.1, now + 0.07);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.22, now + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

      osc.connect(gain);
      overtone.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      overtone.start(now);
      osc.stop(now + 0.13);
      overtone.stop(now + 0.13);
    } else {
      // Warm hollow timber thud + wooden click
      const body = this.ctx.createOscillator();
      const bodyGain = this.ctx.createGain();
      body.type = 'sine';
      const base = (135 + Math.min(8, combo) * 4) * sizePitch;
      body.frequency.setValueAtTime(base * 1.4, now);
      body.frequency.exponentialRampToValueAtTime(base * 0.58, now + 0.085);

      bodyGain.gain.setValueAtTime(0.0001, now);
      bodyGain.gain.linearRampToValueAtTime(0.32, now + 0.003);
      bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);

      body.connect(bodyGain);
      bodyGain.connect(this.masterGain);
      body.start(now);
      body.stop(now + 0.12);

      // Short wooden transient knock
      if (this.noiseBuffer) {
        const snap = this.ctx.createBufferSource();
        snap.buffer = this.noiseBuffer;
        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1100 * sizePitch;
        bp.Q.value = 2.6;
        const sGain = this.ctx.createGain();
        sGain.gain.setValueAtTime(0.24, now);
        sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
        snap.connect(bp);
        bp.connect(sGain);
        sGain.connect(this.masterGain);
        snap.start(now, Math.random() * 0.8, 0.05);
      }
    }
    this.vibrate(10);
  }

  /**
   * Subtle crisp shear sound when an overhanging wood slab slices off.
   */
  playSlice() {
    if (!this.soundEnabled || !this.ctx || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1600, now);
    filter.frequency.exponentialRampToValueAtTime(480, now + 0.12);
    filter.Q.value = 1.6;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.14, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 0.5, 0.16);
  }

  /**
   * Satisfying warm wooden marimba/kalimba harmonic chime rising with streak.
   */
  playPerfect(streak = 1) {
    if (!this.soundEnabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const idx = Math.min(PENTATONIC_RATIOS.length - 1, Math.max(0, streak - 1));
    const rootFreq = 330 * PENTATONIC_RATIOS[idx]; // Warm E4 pentatonic climb

    const playNote = (freq, delay, vol, decay) => {
      const t = now + delay;
      const osc = this.ctx.createOscillator();
      const harm = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      harm.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      harm.frequency.setValueAtTime(freq * 2, t);
      const hGain = this.ctx.createGain();
      hGain.gain.value = 0.16;

      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + decay);

      osc.connect(g);
      harm.connect(hGain);
      hGain.connect(g);
      g.connect(this.masterGain);
      osc.start(t);
      harm.start(t);
      osc.stop(t + decay + 0.02);
      harm.stop(t + decay + 0.02);
    };

    playNote(rootFreq, 0, 0.2, 0.65);
    playNote(rootFreq * 1.5, 0.045, 0.12, 0.55);
    if (streak >= 3) {
      playNote(rootFreq * 2.0, 0.095, 0.11, 0.72);
    }

    this.vibrate(streak >= 3 ? [12, 24, 18] : [12, 22, 10]);
  }

  playBiomeShift() {
    if (!this.soundEnabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const chord = [261.63, 329.63, 392.0, 523.25];
    chord.forEach((f, i) => {
      const t = now + i * 0.09;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.linearRampToValueAtTime(0.06, t + 0.18);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.5);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 1.55);
    });
  }

  playGameOver() {
    if (!this.soundEnabled || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.42);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.48);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.5);

    this.vibrate([26, 36, 48]);
  }

  vibrate(pattern) {
    if (!this.vibrationEnabled) return;
    try {
      if (navigator && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {
      // Ignore unsupported devices
    }
  }

  dispose() {
    if (this.birdTimer) clearTimeout(this.birdTimer);
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
