import { GAME_CONFIG } from './config.js';
import { SoundEngine } from './audio.js';
import { TimberGame } from './game.js';

const $ = (id) => document.getElementById(id);

// Elements
const canvas = $('game-canvas');
const tapZone = $('tap-zone');
const hud = $('hud');
const scoreDisplay = $('score-display');
const hudBest = $('hud-best');
const streakPill = $('streak-pill');
const biomeToast = $('biome-toast');
const biomeName = $('biome-name');
const biomeSub = $('biome-sub');
const perfectBanner = $('perfect-banner');
const tapHint = $('tap-hint');

const menuScreen = $('menu-screen');
const menuBest = $('menu-best');
const btnPlay = $('btn-play');
const btnSoundMenu = $('btn-sound-menu');
const labelSoundMenu = $('label-sound-menu');
const btnVibrateMenu = $('btn-vibrate-menu');
const labelVibrateMenu = $('label-vibrate-menu');

const btnSoundHud = $('btn-sound-hud');
const btnPause = $('btn-pause');

const pauseScreen = $('pause-screen');
const pauseBiomeLabel = $('pause-biome-label');
const btnResume = $('btn-resume');
const btnRestartPause = $('btn-restart-pause');
const btnSoundPause = $('btn-sound-pause');
const stateSoundPause = $('state-sound-pause');
const btnVibratePause = $('btn-vibrate-pause');
const stateVibratePause = $('state-vibrate-pause');

const gameoverScreen = $('gameover-screen');
const newBestRibbon = $('new-best-ribbon');
const goScore = $('go-score');
const goBest = $('go-best');
const goBlocks = $('go-blocks');
const goStreak = $('go-streak');
const goBiome = $('go-biome');
const btnRestart = $('btn-restart');
const btnHome = $('btn-home');

const qualityButtons = Array.from(document.querySelectorAll('.q-btn'));

// Load saved user preferences safely
function loadBool(key, fallback) {
  try {
    const val = localStorage.getItem(key);
    if (val === '0') return false;
    if (val === '1') return true;
  } catch {
    // ignore
  }
  return fallback;
}

function saveBool(key, val) {
  try {
    localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // ignore
  }
}

let soundEnabled = loadBool(GAME_CONFIG.STORAGE_KEYS.SOUND, true);
let vibrationEnabled = loadBool(GAME_CONFIG.STORAGE_KEYS.VIBRATION, true);
let biomeToastTimer = null;
let perfectTimer = null;

const sound = new SoundEngine();
sound.setSoundEnabled(soundEnabled);
sound.setVibrationEnabled(vibrationEnabled);

function syncToggleUI() {
  // Menu pills
  btnSoundMenu.setAttribute('aria-pressed', String(soundEnabled));
  labelSoundMenu.textContent = soundEnabled ? 'Sound On' : 'Sound Off';
  btnVibrateMenu.setAttribute('aria-pressed', String(vibrationEnabled));
  labelVibrateMenu.textContent = vibrationEnabled ? 'Haptics On' : 'Haptics Off';

  // HUD icon
  const onIcon = btnSoundHud.querySelector('.icon-sound-on');
  const offIcon = btnSoundHud.querySelector('.icon-sound-off');
  onIcon.classList.toggle('hidden', !soundEnabled);
  offIcon.classList.toggle('hidden', soundEnabled);

  // Pause toggles
  stateSoundPause.textContent = soundEnabled ? 'On' : 'Off';
  stateSoundPause.classList.toggle('off', !soundEnabled);
  stateVibratePause.textContent = vibrationEnabled ? 'On' : 'Off';
  stateVibratePause.classList.toggle('off', !vibrationEnabled);
}

function syncQualityUI(activeKey) {
  for (const btn of qualityButtons) {
    btn.classList.toggle('active', btn.dataset.quality === activeKey);
  }
}

function showBiomeToast(env) {
  if (!env) return;
  biomeName.textContent = env.name;
  biomeSub.textContent = env.subtitle;
  biomeToast.classList.remove('hidden');
  clearTimeout(biomeToastTimer);
  biomeToastTimer = setTimeout(() => {
    biomeToast.classList.add('hidden');
  }, 2900);
}

function showPerfectWord(streak) {
  perfectBanner.textContent = streak >= 3 ? `Perfect ×${streak}` : 'Perfect';
  perfectBanner.classList.remove('hidden', 'animate');
  // Force reflow so animation restarts crisply on consecutive perfect drops
  void perfectBanner.offsetWidth;
  perfectBanner.classList.add('animate');
  clearTimeout(perfectTimer);
  perfectTimer = setTimeout(() => {
    perfectBanner.classList.add('hidden');
    perfectBanner.classList.remove('animate');
  }, 900);
}

function setScreen(mode) {
  menuScreen.classList.toggle('hidden', mode !== 'menu');
  hud.classList.toggle('hidden', mode !== 'playing' && mode !== 'paused');
  pauseScreen.classList.toggle('hidden', mode !== 'paused');
  gameoverScreen.classList.toggle('hidden', mode !== 'gameover');
  tapZone.style.pointerEvents = mode === 'playing' ? 'auto' : 'none';
}

const game = new TimberGame(canvas, sound, {
  onHudUpdate: ({ score, bestScore, streak, perfectStreak, blocks }) => {
    scoreDisplay.textContent = String(score);
    hudBest.textContent = String(bestScore);
    menuBest.textContent = String(bestScore);

    // Subtle tactile pop on score update
    scoreDisplay.classList.remove('bump');
    void scoreDisplay.offsetWidth;
    scoreDisplay.classList.add('bump');
    setTimeout(() => scoreDisplay.classList.remove('bump'), 160);

    if (streak >= 1) {
      streakPill.textContent = streak >= 2 ? `Perfect ×${streak}` : 'Perfect';
      streakPill.classList.remove('hidden');
    } else {
      streakPill.classList.add('hidden');
    }

    if (perfectStreak > 0) {
      showPerfectWord(perfectStreak);
    }

    if (blocks >= 1) {
      tapHint.classList.add('hidden');
    }
  },
  onBiomeChange: (env) => {
    showBiomeToast(env);
    pauseBiomeLabel.textContent = `${env.name} · ${env.subtitle}`;
  },
  onQualityChange: (qKey) => {
    syncQualityUI(qKey);
  },
  onStateChange: (state) => {
    setScreen(state);
  },
  onGameOver: ({ score, bestScore, isNewBest, blocks, maxStreak, biome }) => {
    goScore.textContent = String(score);
    goBest.textContent = String(bestScore);
    goBlocks.textContent = String(blocks);
    goStreak.textContent = String(maxStreak);
    goBiome.textContent = `${biome.name} · ${biome.subtitle}`;
    newBestRibbon.classList.toggle('hidden', !isNewBest);
    menuBest.textContent = String(bestScore);
    tapHint.classList.add('hidden');
    setTimeout(() => setScreen('gameover'), 420);
  },
});

// Initialize displayed best score & controls
menuBest.textContent = String(game.bestScore);
hudBest.textContent = String(game.bestScore);
syncToggleUI();
syncQualityUI(game.qualityKey);
setScreen('menu');

function startNewRun() {
  sound.unlock();
  setScreen('playing');
  scoreDisplay.textContent = '0';
  streakPill.classList.add('hidden');
  pauseBiomeLabel.textContent = 'Green Countryside · Sunlit Meadow';
  tapHint.classList.remove('hidden');
  game.startGame();
  showBiomeToast(game.world.getActiveEnvironment());
}

// Primary interactive controls
btnPlay.addEventListener('click', startNewRun);
btnRestart.addEventListener('click', startNewRun);
btnRestartPause.addEventListener('click', startNewRun);
btnHome.addEventListener('click', () => {
  game.state = 'menu';
  game._buildShowcaseStack();
  setScreen('menu');
});

btnPause.addEventListener('click', (e) => {
  e.stopPropagation();
  game.pauseGame();
});
btnResume.addEventListener('click', () => game.resumeGame());

function toggleSound() {
  soundEnabled = !soundEnabled;
  saveBool(GAME_CONFIG.STORAGE_KEYS.SOUND, soundEnabled);
  sound.setSoundEnabled(soundEnabled);
  if (soundEnabled) sound.unlock();
  syncToggleUI();
}

function toggleVibration() {
  vibrationEnabled = !vibrationEnabled;
  saveBool(GAME_CONFIG.STORAGE_KEYS.VIBRATION, vibrationEnabled);
  sound.setVibrationEnabled(vibrationEnabled);
  if (vibrationEnabled) sound.vibrate(14);
  syncToggleUI();
}

btnSoundMenu.addEventListener('click', toggleSound);
btnSoundHud.addEventListener('click', (e) => {
  e.stopPropagation();
  toggleSound();
});
btnSoundPause.addEventListener('click', toggleSound);

btnVibrateMenu.addEventListener('click', toggleVibration);
btnVibratePause.addEventListener('click', toggleVibration);

for (const btn of qualityButtons) {
  btn.addEventListener('click', () => {
    game.setQuality(btn.dataset.quality);
  });
}

// Ultra-responsive zero-delay Android tap-anywhere handler
tapZone.addEventListener(
  'pointerdown',
  (e) => {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    game.dropBlock();
  },
  { passive: false }
);

// Prevent accidental pinch-zoom, double-tap zoom, pull-to-refresh, or long-press menu
document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener(
  'touchmove',
  (e) => {
    if (e.touches.length > 1 || game.state === 'playing') {
      e.preventDefault();
    }
  },
  { passive: false }
);

// Auto-pause smoothly when user switches Android apps / locks phone
document.addEventListener('visibilitychange', () => {
  if (document.hidden && game.state === 'playing') {
    game.pauseGame();
  }
});

// Optional convenience for desktop testing (no keyboard ever required on Android)
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && game.state === 'playing') {
    e.preventDefault();
    game.dropBlock();
  } else if (e.code === 'Escape' && game.state === 'playing') {
    game.pauseGame();
  } else if (e.code === 'Escape' && game.state === 'paused') {
    game.resumeGame();
  }
});

// Expose subtle debug hook for automated visual inspection during verification
window.__TIMBER_DEBUG__ = {
  getState: () => ({
    state: game.state,
    score: game.score,
    bestScore: game.bestScore,
    streak: game.streak,
    stackLength: game.stack.length,
    biome: game.world.getActiveEnvironment().id,
    quality: game.qualityKey,
  }),
  setBiome: (index) => {
    const env = game.world.setEnvironment(index, true);
    showBiomeToast(env);
    return env.id;
  },
  drop: () => game.dropBlock(),
  autoStack: (count = 1) => {
    // Helper strictly for inspecting high towers & biome progression
    for (let i = 0; i < count; i++) {
      if (game.state !== 'playing' || !game.movingBlock) break;
      const prev = game.stack[game.stack.length - 1];
      game.movingBlock.x = prev.x;
      game.movingBlock.z = prev.z;
      game.dropBlock();
    }
  },
};
