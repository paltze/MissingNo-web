// MissingNo web frontend: wires the tiling desktop, the WASM core, local
// storage, and the browser input/rendering loop together.

import { Emulator, WIDTH, HEIGHT } from './emulator.js';
import { createDesktop } from './desktop.js';
import {
  MAX_FILE_BYTES,
  crc32,
  formatBytes,
  nameFromFile,
  readHeader,
  verifyRom,
  verificationLabel,
} from './rom.js';
import {
  ACTIONS,
  PALETTES,
  defaultKeys,
  keyName,
  saveSettings,
  settings,
} from './settings.js';
import {
  listGames,
  getGame,
  putGame,
  deleteGame,
  getPicture,
  putPicture,
  getBattery,
  putBattery,
  getState,
  putState,
} from './storage.js';
import { drawShades, drawPacked, packPicture, setColors } from './picture.js';
import { makeTestRom } from './test-rom.js';
import { isMobile, onMobileChange } from './mobile.js';

const $ = (id) => document.getElementById(id);

// 154 x 456 cycles at 4,194,304 Hz = 59.7275 frames per second.
const FRAME_NS = 16742706;
const FRAME_MS = FRAME_NS / 1e6;
const BATTERY_CHECK_FRAMES = 60;
const THUMBNAIL_TICKS = 90;
const SLOT_COUNT = 4;

// ---------------------------------------------------------------------------
// DOM

const screenCanvas = $('screen');
const screenContext = screenCanvas.getContext('2d');
const screenStage = $('screen-stage');
const screenViewport = $('screen-viewport');
const screenIdle = $('screen-idle');
const screenPaused = $('screen-paused');
const screenPausedTitle = $('screen-paused-title');
const touchdeck = $('touchdeck');
const touchButtons = Array.from(document.querySelectorAll('[data-touch]'));

const engineStatus = $('engine-status');
const engineStatusText = $('engine-status-text');
const playStatus = $('play-status');
const playStatusText = $('play-status-text');
const nowPlaying = $('now-playing');

const pauseBtn = $('toggle-pause');
const fastBtn = $('toggle-fast');
const resetBtn = $('reset-console');
const fullscreenBtn = $('toggle-fullscreen');
const resumeBtn = $('resume-game');
const pausedSaveBtn = $('paused-save');
const pausedLoadBtn = $('paused-load');

const cartridgeEmpty = $('cartridge-empty');
const cartridgeLoaded = $('cartridge-loaded');
const cartridgeMapper = $('cartridge-mapper');
const cartridgeTitle = $('cartridge-title');
const cartridgeRom = $('cartridge-rom');
const cartridgeRam = $('cartridge-ram');
const cartridgeBattery = $('cartridge-battery');
const cartridgeVideo = $('cartridge-video');
const cartridgeVerify = $('cartridge-verify');
const cartridgeWarning = $('cartridge-warning');
const ejectBtn = $('eject-cartridge');

const savesEmpty = $('saves-empty');
const slotGrid = $('slot-grid');
const quickHint = $('quick-hint');

const paletteList = $('palette-list');
const integerScaleInput = $('integer-scale');
const pauseOnBlurInput = $('pause-on-blur');
const fastSpeedSelect = $('fast-speed');
const controlsSummary = $('controls-summary');
const openControlsBtn = $('open-controls');

const controlsDialog = $('controls-dialog');
const keysEl = $('keys');
const controlsCloseBtn = $('controls-close');
const controlsDoneBtn = $('controls-done');
const resetKeysBtn = $('reset-keys');

const gameGrid = $('game-grid');
const libraryEmpty = $('library-empty');
const gameCount = $('game-count');
const loadTestRomBtn = $('load-test-rom');

const romInput = $('rom-file');
const dropVeil = $('drop-veil');
const toastEl = $('toast');

const desktop = createDesktop();

// ---------------------------------------------------------------------------
// State

let emulator = null;
let corePromise = null;
let loading = false;

/** @type {null | { id: string, name: string, rom: Uint8Array, header: object, verify: number,
 *   battery: null | { written: Uint8Array, seen: Uint8Array, writing: Promise<void> | null },
 *   frames: number, thumbTicks: number, slots: Array<object | null>, quickSlot: number }} */
let session = null;

const frameCopy = new Uint8Array(WIDTH * HEIGHT);
let hasFrame = false;

const heldKeys = new Set();
let padBits = 0;
let padFast = false;
let touchBits = 0;
const touchPointers = new Map();
let currentBits = 0;
let tappedBits = 0;

let pausedByUser = false;
let blurred = typeof document !== 'undefined' && !document.hasFocus();
let fastLatch = false;

let listening = null;
let libraryGames = [];
const pictures = new Map();
let libraryToken = 0;

let nextFrameTime = 0;
let loopRaf = 0;
let fitRaf = 0;

// ---------------------------------------------------------------------------
// Small helpers

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) return Uint8Array.from(value);
  return new Uint8Array(0);
}

function sameBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function ago(timestamp) {
  if (!timestamp) return 'Just now';
  const ms = timestamp > 1e12 ? timestamp : timestamp * 1000;
  const passed = (Date.now() - ms) / 1000;
  if (passed < 60) return 'Just now';
  if (passed < 3600) return `${Math.floor(passed / 60)} min ago`;
  if (passed < 86400) return `${Math.floor(passed / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

let toastTimer = 0;
function showToast(message) {
  const text = String(message ?? '');
  if (!text) return;
  toastEl.textContent = text;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(
    () => {
      toastEl.hidden = true;
    },
    1800 + text.length * 50
  );
}

// ---------------------------------------------------------------------------
// Emulator core loading

async function initCore() {
  try {
    emulator = await Emulator.load('missingno.wasm');
    setText(engineStatusText, 'Core ready');
    engineStatus.classList.remove('is-paused');
  } catch (error) {
    console.error(error);
    setText(engineStatusText, 'Core unavailable');
    engineStatus.classList.add('is-paused');
    showToast('Could not load the emulator core. Reload the page to try again.');
  }
}

// ---------------------------------------------------------------------------
// Screen fitting and drawing

function clearScreen() {
  screenContext.clearRect(0, 0, screenCanvas.width, screenCanvas.height);
}

function scheduleFit() {
  if (fitRaf) return;
  fitRaf = window.requestAnimationFrame(() => {
    fitRaf = 0;
    fitScreen();
  });
}

function fitScreen() {
  if (!session) return;
  const viewport = screenViewport;
  if (viewport.clientWidth < 8 || viewport.clientHeight < 8) return;

  const cs = getComputedStyle(viewport);
  const padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
  const padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
  const border = 4; // 2px screen frame on each side
  const availW = Math.max(1, viewport.clientWidth - padX - border);
  const availH = Math.max(1, viewport.clientHeight - padY - border);
  const ratio = window.devicePixelRatio || 1;

  let scale = Math.min((availW * ratio) / WIDTH, (availH * ratio) / HEIGHT);
  if (settings.integerScale) scale = Math.max(1, Math.floor(scale));

  const deviceW = Math.max(1, Math.round(WIDTH * scale));
  const deviceH = Math.max(1, Math.round(HEIGHT * scale));

  if (screenCanvas.width !== deviceW || screenCanvas.height !== deviceH) {
    screenCanvas.width = deviceW;
    screenCanvas.height = deviceH;
  }
  screenCanvas.style.width = `${deviceW / ratio}px`;
  screenCanvas.style.height = `${deviceH / ratio}px`;

  if (hasFrame) drawShades(screenCanvas, frameCopy);
  else clearScreen();
}

function captureFrame() {
  if (!emulator) return;
  frameCopy.set(emulator.framebuffer());
  hasFrame = true;
}

function drawCurrentFrame() {
  if (!hasFrame) return;
  drawShades(screenCanvas, frameCopy);
}

// ---------------------------------------------------------------------------
// Palettes and settings

function updatePaletteButtons() {
  paletteList.querySelectorAll('.palette-option').forEach((button) => {
    const on = button.dataset.palette === settings.palette;
    button.setAttribute('aria-checked', String(on));
    button.setAttribute('aria-pressed', String(on));
  });
}

function renderPalettes() {
  paletteList.replaceChildren();
  for (const [name, colors] of Object.entries(PALETTES)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'palette-option';
    button.dataset.palette = name;
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(name === settings.palette));
    button.setAttribute('aria-pressed', String(name === settings.palette));

    const swatch = document.createElement('span');
    swatch.className = 'palette-option__swatch';
    swatch.setAttribute('aria-hidden', 'true');
    const stops = colors.map((color, i) => `${color} ${i * 25}% ${(i + 1) * 25}%`);
    swatch.style.background = `linear-gradient(90deg, ${stops.join(', ')})`;

    const label = document.createElement('span');
    label.className = 'palette-option__name';
    label.textContent = name;

    const mark = document.createElement('span');
    mark.className = 'palette-option__mark';
    mark.setAttribute('aria-hidden', 'true');

    button.append(swatch, label, mark);
    button.addEventListener('click', () => {
      if (settings.palette === name) return;
      settings.palette = name;
      saveSettings();
      applyPalette();
    });
    paletteList.append(button);
  }
}

function applyPalette() {
  const palette = PALETTES[settings.palette] || PALETTES['Pea green'];
  setColors(palette);
  updatePaletteButtons();
  if (session && hasFrame) drawCurrentFrame();
  renderLibraryDom();
  if (session) renderSlotsDom();
}

function updateControlsSummary() {
  const k = settings.keys;
  setText(
    controlsSummary,
    `${keyName(k.up)} ${keyName(k.down)} ${keyName(k.left)} ${keyName(k.right)} move · ` +
      `${keyName(k.a)} A · ${keyName(k.b)} B · ${keyName(k.start)} Start · ` +
      `${keyName(k.select)} Select · ${keyName(k.pause)} pause · gamepad supported`
  );
}

function syncSettingsControls() {
  integerScaleInput.checked = settings.integerScale;
  pauseOnBlurInput.checked = settings.pauseOnBlur;
  fastSpeedSelect.value = String(settings.fastSpeed);
  updateControlsSummary();
}

// ---------------------------------------------------------------------------
// Keyboard rebinding dialog

function renderKeys() {
  listening = null;
  keysEl.replaceChildren();
  for (const action of ACTIONS) {
    const row = document.createElement('div');
    row.className = 'key-row';

    const label = document.createElement('span');
    label.className = 'key-row__label';
    label.textContent = action.label;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ghost key-btn';
    button.dataset.keyAction = action.id;
    button.textContent = `[ ${keyName(settings.keys[action.id])} ]`;
    button.setAttribute(
      'aria-label',
      `${action.label}: ${keyName(settings.keys[action.id])}. Change`
    );

    button.addEventListener('click', () => {
      renderKeys();
      listening = action;
      const active = keysEl.querySelector(`[data-key-action="${action.id}"]`);
      if (active) {
        active.textContent = '[ Press a key ]';
        active.classList.add('is-listening');
        active.setAttribute(
          'aria-label',
          `${action.label}: press a new key. Escape cancels.`
        );
      }
    });

    row.append(label, button);
    keysEl.append(row);
  }
}

function setKey(action, code) {
  // One key does one thing: whoever held this key gets the old key in exchange.
  const other = ACTIONS.find((a) => a.id !== action.id && settings.keys[a.id] === code);
  if (other) settings.keys[other.id] = settings.keys[action.id];
  settings.keys[action.id] = code;
  saveSettings();
  renderKeys();
  updateControlsSummary();
  syncFastUi();
}

function openControlsDialog() {
  if (controlsDialog.open) return;
  releaseAll();
  renderKeys();
  controlsDialog.showModal();
  updatePaused();
}

// ---------------------------------------------------------------------------
// Library

function metaForGame(game) {
  if (typeof game.meta === 'string' && game.meta) return game.meta;
  try {
    const header = readHeader(toBytes(game.rom));
    return `${formatBytes(header.romLen)} · ${header.mapperName}`;
  } catch {
    return 'Game Boy ROM';
  }
}

function renderLibraryDom() {
  const count = libraryGames.length;
  setText(gameCount, `${String(count).padStart(2, '0')} ${count === 1 ? 'game' : 'games'}`);
  const hasGames = count > 0;
  gameGrid.hidden = !hasGames;
  libraryEmpty.hidden = hasGames;
  gameGrid.replaceChildren();

  for (const game of libraryGames) {
    const current = Boolean(session && session.id === game.id);

    const card = document.createElement('div');
    card.className = `game-card${current ? ' is-current' : ''}`;
    card.dataset.gameId = game.id;

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'game-card__open';
    open.title = current ? `${game.name} is running` : `Play ${game.name}`;
    open.setAttribute(
      'aria-label',
      current ? `${game.name} is running. Focus the screen.` : `Play ${game.name}`
    );

    const thumb = document.createElement('span');
    thumb.className = 'game-card__thumb';
    const canvas = document.createElement('canvas');
    canvas.className = 'game-card__canvas';
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    drawPacked(canvas, pictures.get(game.id) || null);
    thumb.append(canvas);

    const name = document.createElement('span');
    name.className = 'game-card__name';
    name.textContent = game.name || 'Game';

    const meta = document.createElement('span');
    meta.className = 'game-card__meta';
    meta.textContent = metaForGame(game);
    meta.title = meta.textContent;

    open.append(thumb, name, meta);
    open.addEventListener('click', () => openLibraryGame(game.id));

    const foot = document.createElement('div');
    foot.className = 'game-card__foot';

    const when = document.createElement('span');
    when.className = 'game-card__when';
    when.textContent = current ? 'Playing now' : ago(game.lastPlayed);

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'ghost';
    remove.textContent = '[ Remove ]';
    remove.title = 'Remove from this list (saves are kept)';
    remove.setAttribute(
      'aria-label',
      `Remove ${game.name || 'game'} from this list (saves are kept)`
    );
    remove.addEventListener('click', () => forgetGame(game.id, game.name || 'Game'));

    foot.append(when, remove);
    card.append(open, foot);
    gameGrid.append(card);
  }
}

async function refreshLibrary() {
  const token = (libraryToken += 1);
  let games = [];
  try {
    games = await listGames();
  } catch {
    games = [];
  }
  if (token !== libraryToken) return;

  libraryGames = games;
  const missing = libraryGames.filter((game) => !pictures.has(game.id));
  if (missing.length) {
    const fetched = await Promise.all(
      missing.map(async (game) => {
        let picture = null;
        try {
          picture = await getPicture(game.id);
        } catch {
          picture = null;
        }
        return [game.id, picture ? toBytes(picture) : null];
      })
    );
    if (token !== libraryToken) return;
    for (const [id, picture] of fetched) pictures.set(id, picture);
  }
  renderLibraryDom();
}

async function openLibraryGame(id) {
  if (loading) return;
  if (!emulator) {
    await corePromise;
    if (!emulator) return;
  }
  if (session && session.id === id) {
    desktop.ensureReady();
    desktop.open('screen');
    showToast(`${session.name} is already running.`);
    return;
  }
  let record = null;
  try {
    record = await getGame(id);
  } catch {
    record = null;
  }
  if (!record || !record.rom) {
    showToast('That game is no longer in the library.');
    await refreshLibrary();
    return;
  }
  await openRomBytes(toBytes(record.rom), record.name || 'Game');
}

async function forgetGame(id, name) {
  try {
    await deleteGame(id);
  } catch {
    /* storage failures should not break the UI */
  }
  pictures.delete(id);
  await refreshLibrary();
  showToast(`${name} removed from the library. Saves kept.`);
}

function updateLibraryThumbnail(id, picture) {
  pictures.set(id, picture);
  if (!libraryGames.some((game) => game.id === id)) return;
  putPicture(id, picture);
  const canvas = gameGrid.querySelector(
    `[data-game-id="${id}"] .game-card__canvas`
  );
  if (canvas) drawPacked(canvas, picture);
}

function captureThumbnail() {
  if (!session || !emulator) return;
  updateLibraryThumbnail(session.id, packPicture(emulator.framebuffer()));
}

// ---------------------------------------------------------------------------
// Battery saves

function writeBattery(current, ram) {
  current.battery.written = ram;
  const promise = putBattery(current.id, ram)
    .catch(() => {})
    .then(() => {
      if (current.battery && current.battery.writing === promise) {
        current.battery.writing = null;
      }
    });
  current.battery.writing = promise;
  return promise;
}

function checkBattery() {
  if (!session || !session.battery || !emulator) return;
  const ram = emulator.readCartRam(session.header.ramLen);
  if (sameBytes(ram, session.battery.seen) && sameBytes(ram, session.battery.written)) {
    if (session.battery.writing) void session.battery.writing;
    return;
  }
  if (sameBytes(ram, session.battery.seen)) {
    void writeBattery(session, ram);
  } else {
    session.battery.seen = ram;
  }
}

async function flushBattery(current) {
  if (!current || !current.battery || !emulator) return;
  const ram = emulator.readCartRam(current.header.ramLen);
  current.battery.seen = ram;
  if (!sameBytes(ram, current.battery.written)) {
    await writeBattery(current, ram);
  } else if (current.battery.writing) {
    await current.battery.writing;
  }
}

async function persistCurrentSession() {
  if (!session || !emulator) return;
  const current = session;
  releaseAll();
  await flushBattery(current);
  const picture = packPicture(emulator.framebuffer());
  pictures.set(current.id, picture);
  if (libraryGames.some((game) => game.id === current.id)) {
    await putPicture(current.id, picture);
  }
}

// ---------------------------------------------------------------------------
// Session UI

function fillCartridge() {
  if (!session) return;
  const { header, name, verify } = session;
  setText(cartridgeMapper, header.mapperName);
  setText(cartridgeTitle, header.title || name);
  setText(cartridgeRom, formatBytes(header.romLen));
  setText(cartridgeRam, header.ramLen ? formatBytes(header.ramLen) : 'None');
  setText(cartridgeBattery, header.battery ? 'Yes · stored in this browser' : 'No');
  setText(cartridgeVideo, header.colorOnly ? 'Game Boy Color' : 'DMG · 160 × 144');

  setText(cartridgeVerify, verificationLabel(verify));
  cartridgeVerify.className = verify === 0 ? 'notice' : 'notice notice--warn';

  cartridgeWarning.hidden = !header.colorOnly;
  if (header.colorOnly) {
    setText(
      cartridgeWarning,
      'WARN: This game is made for Game Boy Color and may not run.'
    );
  }
}

function renderSlotsDom() {
  if (!session) return;
  slotGrid.replaceChildren();
  session.slots.forEach((record, index) => {
    const slot = index + 1;
    const item = document.createElement('li');
    item.className = `slot${slot === session.quickSlot ? ' is-quick' : ''}`;
    item.dataset.slot = String(slot);

    const top = document.createElement('div');
    top.className = 'slot__top';

    if (record && record.picture) {
      const canvas = document.createElement('canvas');
      canvas.className = 'slot__thumb';
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      canvas.setAttribute('aria-label', `Slot ${slot} screenshot`);
      drawPacked(canvas, record.picture);
      top.append(canvas);
    } else {
      const empty = document.createElement('span');
      empty.className = 'slot__thumb slot__thumb--empty';
      empty.setAttribute('aria-hidden', 'true');
      top.append(empty);
    }

    const info = document.createElement('div');
    info.className = 'slot__info';
    const num = document.createElement('span');
    num.className = 'slot__num';
    num.textContent = `Slot ${String(slot).padStart(2, '0')}`;
    const when = document.createElement('span');
    when.className = 'slot__when';
    when.textContent = record ? ago(record.savedAt) : 'Empty';
    info.append(num, when);
    top.append(info);

    const actions = document.createElement('div');
    actions.className = 'slot__actions';

    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'ghost';
    save.textContent = '[ Save ]';
    save.setAttribute('aria-label', `Save to slot ${slot}`);
    save.addEventListener('click', () => saveSlot(slot));

    const load = document.createElement('button');
    load.type = 'button';
    load.className = 'ghost';
    load.textContent = '[ Load ]';
    load.disabled = !record;
    load.setAttribute('aria-label', `Load slot ${slot}`);
    load.addEventListener('click', () => loadSlot(slot));

    actions.append(save, load);
    item.append(top, actions);
    slotGrid.append(item);
  });
  setText(quickHint, `Quick slot ${String(session.quickSlot).padStart(2, '0')}`);
  quickHint.hidden = false;
}

function syncTouchUi() {
  const show = isMobile();
  const has = Boolean(session);
  touchdeck.hidden = !show;
  touchButtons.forEach((button) => {
    button.disabled = !has;
  });
  if ((!show || !has) && (touchBits || touchPointers.size)) {
    clearTouch();
    refreshBits();
  }
}

function syncFullscreenUi() {
  const full = Boolean(document.fullscreenElement);
  const has = Boolean(session);
  fullscreenBtn.disabled = !has;
  setText(fullscreenBtn, full ? '[ Exit fullscreen ]' : '[ Fullscreen ]');
}

function updateSessionUi() {
  const has = Boolean(session);
  screenViewport.classList.toggle('is-idle', !has);
  screenIdle.hidden = has;
  if (!has) {
    hasFrame = false;
    clearScreen();
  }

  setText(nowPlaying, has ? session.name : 'No cartridge loaded');
  nowPlaying.title = has ? session.name : '';
  document.title = has
    ? `${session.name} — MissingNo`
    : 'MissingNo — Game Boy emulator in your browser';

  pauseBtn.disabled = !has;
  fastBtn.disabled = !has;
  resetBtn.disabled = !has;
  fullscreenBtn.disabled = !has;

  cartridgeEmpty.hidden = has;
  cartridgeLoaded.hidden = !has;
  if (has) fillCartridge();

  savesEmpty.hidden = has;
  slotGrid.hidden = !has;
  if (has) {
    renderSlotsDom();
  } else {
    slotGrid.replaceChildren();
    quickHint.hidden = true;
  }

  syncTouchUi();
  syncPausedUi();
  syncFullscreenUi();
}

// ---------------------------------------------------------------------------
// Input, pause, speed and status

function isFastActive() {
  return (
    Boolean(session) &&
    !isPaused() &&
    (fastLatch || padFast || heldKeys.has(settings.keys.fast))
  );
}

function syncFastUi() {
  const active = isFastActive();
  fastBtn.disabled = !session;
  fastBtn.classList.toggle('is-on', active);
  fastBtn.setAttribute('aria-pressed', String(active));
  setText(fastBtn, `[ Fast-forward ${settings.fastSpeed}× ]`);
}

function syncPlayStatus() {
  let text = 'No game';
  let paused = false;
  if (session) {
    paused = isPaused();
    if (paused) text = 'Paused';
    else if (isFastActive()) text = `Running ${settings.fastSpeed}×`;
    else text = 'Running';
  }
  setText(playStatusText, text);
  playStatus.classList.toggle('is-paused', paused || !session);
}

function isPaused() {
  if (!session) return true;
  if (pausedByUser) return true;
  if (controlsDialog.open) return true;
  if (blurred && settings.pauseOnBlur) return true;
  return false;
}

function syncPausedUi() {
  const has = Boolean(session);
  const showOverlay = has && (pausedByUser || (blurred && settings.pauseOnBlur));
  screenPaused.hidden = !showOverlay;
  if (has && showOverlay) setText(screenPausedTitle, session.name);
  setText(pauseBtn, pausedByUser ? '[ Resume ]' : '[ Pause ]');
  pauseBtn.disabled = !has;
  pauseBtn.classList.toggle('is-on', pausedByUser);
  syncPlayStatus();
  syncFastUi();
}

function updatePaused() {
  if (isPaused()) nextFrameTime = 0;
  syncPausedUi();
}

function setPausedByUser(value) {
  if (!session) return;
  const next = Boolean(value);
  if (pausedByUser === next) return;
  pausedByUser = next;
  releaseAll();
  nextFrameTime = 0;
  syncPausedUi();
}

function refreshBits() {
  let next = padBits | touchBits;
  for (const action of ACTIONS) {
    if (action.bit !== undefined && heldKeys.has(settings.keys[action.id])) {
      next |= 1 << action.bit;
    }
  }
  const pressed = next & ~currentBits;
  if (pressed) tappedBits |= pressed;
  currentBits = next;
  syncFastUi();
  syncPlayStatus();
}

function clearTouch() {
  touchPointers.clear();
  touchBits = 0;
  touchButtons.forEach((button) => button.classList.remove('is-pressed'));
}

function touchBitFor(actionId) {
  const action = ACTIONS.find((item) => item.id === actionId);
  return action && action.bit !== undefined ? 1 << action.bit : 0;
}

function updateTouchBits() {
  let next = 0;
  touchPointers.forEach((actionId) => {
    next |= touchBitFor(actionId);
  });
  touchBits = next;
  refreshBits();
}

function pressTouchPointer(key, actionId, button) {
  if (touchPointers.has(key)) return;
  touchPointers.set(key, actionId);
  button.classList.add('is-pressed');
  updateTouchBits();
}

function releaseTouchPointer(key) {
  const actionId = touchPointers.get(key);
  if (actionId === undefined) return;
  touchPointers.delete(key);
  const stillDown = Array.from(touchPointers.values()).includes(actionId);
  if (!stillDown) {
    touchButtons.forEach((button) => {
      if (button.dataset.touch === actionId) button.classList.remove('is-pressed');
    });
  }
  updateTouchBits();
}

function bindTouchControls() {
  touchButtons.forEach((button) => {
    const actionId = button.dataset.touch;

    // Touch Events for fingers: they deliver every active touch separately and
    // avoid pointer-capture quirks that can drop a second finger on mobile.
    button.addEventListener(
      'touchstart',
      (event) => {
        if (button.disabled || !session || isPaused()) return;
        event.preventDefault();
        for (const touch of event.changedTouches || []) {
          pressTouchPointer(`touch:${touch.identifier}`, actionId, button);
        }
      },
      { passive: false }
    );
    button.addEventListener(
      'touchmove',
      (event) => {
        if (touchPointers.size) event.preventDefault();
      },
      { passive: false }
    );

    // Pointer Events cover mouse and pen input; touches are handled above.
    button.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'touch') return;
      if (button.disabled) return;
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      if (!session) return;
      event.preventDefault();
      if (isPaused()) return;
      const key = `pointer:${event.pointerId}`;
      pressTouchPointer(key, actionId, button);
      try {
        button.setPointerCapture(event.pointerId);
      } catch {
        /* pointer capture may be unavailable */
      }
    });
    button.addEventListener('lostpointercapture', (event) => {
      if (event.pointerType === 'touch') return;
      releaseTouchPointer(`pointer:${event.pointerId}`);
    });
    button.addEventListener('contextmenu', (event) => event.preventDefault());
  });

  const releasePointer = (event) => {
    if (event.pointerType === 'touch') return;
    releaseTouchPointer(`pointer:${event.pointerId}`);
  };
  window.addEventListener('pointerup', releasePointer);
  window.addEventListener('pointercancel', releasePointer);

  const releaseTouches = (event) => {
    for (const touch of event.changedTouches || []) {
      releaseTouchPointer(`touch:${touch.identifier}`);
    }
  };
  window.addEventListener('touchend', releaseTouches, { passive: true });
  window.addEventListener('touchcancel', releaseTouches, { passive: true });
}

function releaseAll() {
  heldKeys.clear();
  padBits = 0;
  padFast = false;
  fastLatch = false;
  currentBits = 0;
  tappedBits = 0;
  clearTouch();
  syncFastUi();
  syncPlayStatus();
}

function pollGamepads() {
  let bits = 0;
  let fast = false;
  if (session && !isPaused() && !blurred && navigator.getGamepads) {
    let pads = [];
    try {
      pads = navigator.getGamepads();
    } catch {
      pads = [];
    }
    for (const pad of pads) {
      if (!pad) continue;
      const on = (i) => Boolean(pad.buttons && pad.buttons[i] && pad.buttons[i].pressed);
      const [x = 0, y = 0] = pad.axes || [];
      const held = [
        on(15) || x > 0.5,
        on(14) || x < -0.5,
        on(12) || y < -0.5,
        on(13) || y > 0.5,
        on(1),
        on(0),
        on(8),
        on(9),
      ];
      held.forEach((down, bit) => {
        if (down) bits |= 1 << bit;
      });
      if (on(5) || on(7)) fast = true;
    }
  }
  if (bits !== padBits || fast !== padFast) {
    padBits = bits;
    padFast = fast;
    refreshBits();
  }
}

// ---------------------------------------------------------------------------
// Save states

function normalizeStateRecord(record, id, slot) {
  if (!record || !record.state) return null;
  const state = toBytes(record.state);
  if (!state.length) return null;
  return {
    key: record.key || `${id}:${slot}`,
    id,
    slot,
    state,
    picture: record.picture ? toBytes(record.picture) : null,
    savedAt: Number(record.savedAt) || Date.now(),
  };
}

async function loadSlots(id) {
  let records = [];
  try {
    records = await Promise.all(
      Array.from({ length: SLOT_COUNT }, (_, i) => getState(id, i + 1))
    );
  } catch {
    records = [];
  }
  if (!session || session.id !== id) return;
  session.slots = records.map((record, i) =>
    normalizeStateRecord(record, id, i + 1)
  );
  renderSlotsDom();
}

async function saveSlot(slot) {
  if (loading || !session || !emulator) {
    showToast('No game is running.');
    return false;
  }
  const current = session;
  try {
    const state = emulator.saveState();
    const picture = packPicture(emulator.framebuffer());
    const savedAt = Date.now();
    const record = {
      key: `${current.id}:${slot}`,
      id: current.id,
      slot,
      state,
      picture,
      savedAt,
    };
    await putState(current.id, slot, state, picture, savedAt);
    if (session !== current) return false;
    current.slots[slot - 1] = record;
    current.quickSlot = slot;
    renderSlotsDom();
    showToast(`Saved to slot ${slot}`);
    return true;
  } catch (error) {
    showToast(String(error?.message || error));
    return false;
  }
}

async function loadSlot(slot) {
  if (loading || !session || !emulator) {
    showToast('No game is running.');
    return false;
  }
  const current = session;
  let record = current.slots[slot - 1];
  if (!record) {
    try {
      record = normalizeStateRecord(await getState(current.id, slot), current.id, slot);
    } catch {
      record = null;
    }
  }
  if (session !== current) return false;
  if (!record) {
    showToast(`Slot ${slot} is empty.`);
    return false;
  }
  if (!emulator.loadState(record.state)) {
    showToast('This save state is damaged or belongs to another game.');
    return false;
  }
  current.slots[slot - 1] = record;
  current.quickSlot = slot;
  captureFrame();
  drawCurrentFrame();
  renderSlotsDom();
  showToast(`Loaded slot ${slot}`);
  return true;
}

function quickSave() {
  if (!session) return;
  void saveSlot(session.quickSlot);
}

function quickLoad() {
  if (!session) return;
  void loadSlot(session.quickSlot);
}

// ---------------------------------------------------------------------------
// Game lifecycle

function restorePreviousCore(previous, state) {
  if (!previous || !emulator) return;
  emulator.stageRom(previous.rom);
  emulator.init();
  if (state) emulator.loadState(state);
}

async function openRomBytes(bytes, requestedName) {
  if (!emulator) {
    if (corePromise) await corePromise;
  }
  if (!emulator) {
    showToast('The emulator core is not available.');
    return;
  }
  if (loading) return;

  loading = true;
  const previous = session;
  let previousState = null;
  let attemptedCore = false;
  try {
    if (bytes.length > MAX_FILE_BYTES) {
      throw new Error('This file is too big to be a Game Boy ROM.');
    }

    const header = readHeader(bytes);
    const verify = verifyRom(bytes, header.romLen);
    const id = crc32(bytes);
    const name = (requestedName || nameFromFile('game.gb')).trim() || id;
    previousState = previous ? emulator.saveState() : null;

    await persistCurrentSession();

    attemptedCore = true;
    emulator.stageRom(bytes);
    if (!emulator.init()) {
      throw new Error('MissingNo could not start this ROM.');
    }

    let savedBattery = null;
    if (header.battery) {
      try {
        savedBattery = await getBattery(id);
      } catch {
        savedBattery = null;
      }
    }
    if (header.battery && savedBattery && savedBattery.length) {
      emulator.writeCartRam(toBytes(savedBattery));
    }

    const ram = header.battery
      ? emulator.readCartRam(header.ramLen)
      : null;

    const lastPlayed = Date.now();
    const meta = `${formatBytes(header.romLen)} · ${header.mapperName}`;
    await putGame({ id, name, rom: bytes, lastPlayed, meta });

    let slotRecords = [];
    try {
      slotRecords = await Promise.all(
        Array.from({ length: SLOT_COUNT }, (_, i) => getState(id, i + 1))
      );
    } catch {
      slotRecords = [];
    }

    session = {
      id,
      name,
      rom: bytes,
      header,
      verify,
      battery: header.battery
        ? { written: ram, seen: ram, writing: null }
        : null,
      frames: 0,
      thumbTicks: 0,
      slots: slotRecords.map((record, i) =>
        normalizeStateRecord(record, id, i + 1)
      ),
      quickSlot: 1,
    };

    pausedByUser = false;
    fastLatch = false;
    heldKeys.clear();
    padBits = 0;
    padFast = false;
    currentBits = 0;
    tappedBits = 0;
    clearTouch();
    nextFrameTime = 0;

    captureFrame();
    updateSessionUi();
    fitScreen();
    await refreshLibrary();
    desktop.ensureReady();
    desktop.open('screen');

    if (header.colorOnly) {
      showToast('This game is made for Game Boy Color and may not run.');
    } else {
      showToast(`${name} loaded.`);
    }
  } catch (error) {
    if (attemptedCore && previous) {
      restorePreviousCore(previous, previousState);
    }
    // With no previous session the idle screen stays in place; the core is
    // re-staged the next time a ROM is opened.
    showToast(String(error?.message || error));
  } finally {
    loading = false;
  }
}

async function openRomFile(file) {
  if (!file) return;
  if (file.size > MAX_FILE_BYTES) {
    showToast('This file is too big to be a Game Boy ROM.');
    return;
  }
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    showToast(`Could not open ${file.name || 'this file'}.`);
    return;
  }
  await openRomBytes(bytes, nameFromFile(file.name || 'game.gb'));
}

async function openTestRom() {
  await openRomBytes(makeTestRom(), 'MissingNo Test');
}

function pickRom() {
  if (loading) return;
  romInput.value = '';
  romInput.click();
}

async function ejectGame() {
  if (loading || !session || !emulator) return;
  loading = true;
  const current = session;
  try {
    releaseAll();
    await flushBattery(current);
    const picture = packPicture(emulator.framebuffer());
    pictures.set(current.id, picture);
    if (libraryGames.some((game) => game.id === current.id)) {
      await putPicture(current.id, picture);
    }

    if (document.fullscreenElement) {
      try {
        await document.exitFullscreen();
      } catch {
        /* ignore */
      }
    }

    session = null;
    pausedByUser = false;
    nextFrameTime = 0;
    updateSessionUi();
    await refreshLibrary();
    showToast('Cartridge ejected.');
  } finally {
    loading = false;
  }
}

async function resetConsole() {
  if (loading || !session || !emulator) return;
  const current = session;
  const batteryRam = current.battery
    ? emulator.readCartRam(current.header.ramLen)
    : null;

  emulator.stageRom(current.rom);
  if (!emulator.init()) {
    showToast('MissingNo could not restart this ROM.');
    return;
  }
  if (batteryRam) emulator.writeCartRam(batteryRam);

  current.frames = 0;
  current.thumbTicks = 0;
  tappedBits = 0;
  nextFrameTime = 0;
  pausedByUser = false;
  if (current.battery) {
    // The battery RAM survived, so the next check compares against it.
    current.battery.seen = emulator.readCartRam(current.header.ramLen);
  }
  captureFrame();
  drawCurrentFrame();
  syncPausedUi();
  showToast('Console reset.');
}

async function toggleFullscreen() {
  if (!session) return;
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
    } else {
      const request =
        screenStage.requestFullscreen || screenStage.webkitRequestFullscreen;
      if (!request) throw new Error('Fullscreen is not supported.');
      await request.call(screenStage);
    }
  } catch {
    showToast('Fullscreen is not available in this browser.');
  }
}

// ---------------------------------------------------------------------------
// Main loop

function runTick() {
  if (!emulator || !session) return;
  const speed = isFastActive() ? settings.fastSpeed : 1;

  for (let i = 0; i < speed; i += 1) {
    const bits = currentBits | (i === 0 ? tappedBits : 0);
    if (i === 0) tappedBits = 0;
    emulator.runFrame(bits);
    session.frames += 1;
    if (session.frames >= BATTERY_CHECK_FRAMES) {
      session.frames = 0;
      checkBattery();
    }
  }

  const fb = emulator.framebuffer();
  frameCopy.set(fb);
  hasFrame = true;
  drawShades(screenCanvas, fb);

  session.thumbTicks += 1;
  if (session.thumbTicks >= THUMBNAIL_TICKS) {
    session.thumbTicks = 0;
    captureThumbnail();
  }
}

function loop(now) {
  loopRaf = window.requestAnimationFrame(loop);
  pollGamepads();

  if (loading || !emulator || !session || isPaused()) {
    nextFrameTime = 0;
    return;
  }

  if (!nextFrameTime) nextFrameTime = now;

  let ticks = 0;
  while (now >= nextFrameTime && ticks < 4) {
    runTick();
    nextFrameTime += FRAME_MS;
    ticks += 1;
  }

  if (now >= nextFrameTime) nextFrameTime = now;
}

function startLoop() {
  if (loopRaf) return;
  loopRaf = window.requestAnimationFrame(loop);
}

// ---------------------------------------------------------------------------
// Event wiring

function bindUi() {
  document.querySelectorAll('[data-open-rom]').forEach((button) => {
    button.addEventListener('click', pickRom);
  });

  loadTestRomBtn.addEventListener('click', () => {
    void openTestRom();
  });

  romInput.addEventListener('change', () => {
    const file = romInput.files && romInput.files[0];
    romInput.value = '';
    if (file) void openRomFile(file);
  });

  pauseBtn.addEventListener('click', () => {
    setPausedByUser(!pausedByUser);
  });
  resumeBtn.addEventListener('click', () => setPausedByUser(false));
  pausedSaveBtn.addEventListener('click', () => {
    if (session) void saveSlot(session.quickSlot);
  });
  pausedLoadBtn.addEventListener('click', async () => {
    if (!session) return;
    const ok = await loadSlot(session.quickSlot);
    if (ok) setPausedByUser(false);
  });

  fastBtn.addEventListener('click', () => {
    if (!session) return;
    fastLatch = !fastLatch;
    syncFastUi();
    syncPlayStatus();
  });

  resetBtn.addEventListener('click', () => {
    void resetConsole();
  });
  fullscreenBtn.addEventListener('click', () => {
    void toggleFullscreen();
  });
  ejectBtn.addEventListener('click', () => {
    void ejectGame();
  });

  integerScaleInput.addEventListener('change', () => {
    settings.integerScale = integerScaleInput.checked;
    saveSettings();
    fitScreen();
  });
  pauseOnBlurInput.addEventListener('change', () => {
    settings.pauseOnBlur = pauseOnBlurInput.checked;
    saveSettings();
    updatePaused();
  });
  fastSpeedSelect.addEventListener('change', () => {
    const value = Number(fastSpeedSelect.value);
    settings.fastSpeed = [2, 4, 8].includes(value) ? value : 4;
    saveSettings();
    syncFastUi();
    syncPlayStatus();
  });

  openControlsBtn.addEventListener('click', openControlsDialog);
  controlsCloseBtn.addEventListener('click', () => controlsDialog.close());
  controlsDoneBtn.addEventListener('click', () => controlsDialog.close());
  resetKeysBtn.addEventListener('click', () => {
    settings.keys = defaultKeys();
    saveSettings();
    renderKeys();
    updateControlsSummary();
    syncFastUi();
  });
  controlsDialog.addEventListener('close', () => {
    listening = null;
    nextFrameTime = 0;
    updatePaused();
  });
  controlsDialog.addEventListener('cancel', () => {
    listening = null;
  });

  window.addEventListener('keydown', onKeyDown, { capture: true });
  window.addEventListener('keyup', onKeyUp, { capture: true });
  bindTouchControls();
  onMobileChange(() => {
    syncTouchUi();
    scheduleFit();
  });

  window.addEventListener('blur', () => {
    blurred = true;
    releaseAll();
    updatePaused();
  });
  window.addEventListener('focus', () => {
    blurred = false;
    nextFrameTime = 0;
    updatePaused();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      releaseAll();
      blurred = true;
      updatePaused();
      if (session && emulator) {
        void flushBattery(session);
        captureThumbnail();
      }
    } else if (document.hasFocus()) {
      blurred = false;
      nextFrameTime = 0;
      updatePaused();
    }
  });
  window.addEventListener('pagehide', () => {
    if (session && emulator) {
      void flushBattery(session);
      captureThumbnail();
    }
  });

  window.addEventListener('resize', scheduleFit);
  document.addEventListener('fullscreenchange', () => {
    syncFullscreenUi();
    scheduleFit();
  });

  if ('ResizeObserver' in window) {
    const observer = new ResizeObserver(scheduleFit);
    observer.observe(screenViewport);
  }

  let dragDepth = 0;
  const hasFiles = (event) =>
    Boolean(event.dataTransfer) &&
    Array.from(event.dataTransfer.types || []).includes('Files');

  window.addEventListener('dragenter', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    dropVeil.hidden = false;
  });
  window.addEventListener('dragover', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (event) => {
    if (!hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropVeil.hidden = true;
  });
  window.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    dropVeil.hidden = true;
    const files = Array.from(event.dataTransfer.files || []);
    const file =
      files.find((item) => /\.(gb|gbc)$/i.test(item.name || '')) || files[0];
    if (file) void openRomFile(file);
    else showToast('That drop did not include a ROM file.');
  });
}

function onKeyDown(event) {
  // While rebinding, the next key goes to the selected action.
  if (listening) {
    event.preventDefault();
    event.stopPropagation();
    if (event.code === 'Escape') {
      renderKeys();
      return;
    }
    if (event.code) setKey(listening, event.code);
    return;
  }

  if ((event.ctrlKey || event.metaKey) && event.code === 'KeyO') {
    event.preventDefault();
    pickRom();
    return;
  }

  if (event.code === settings.keys.fullscreen) {
    if (session) {
      event.preventDefault();
      if (!event.repeat) void toggleFullscreen();
    }
    return;
  }

  const target = event.target;
  const inField =
    target instanceof Element &&
    target.closest('input, select, textarea, [contenteditable="true"]');
  if (inField) {
    if (event.code === 'F5' || ((event.ctrlKey || event.metaKey) && event.code === 'KeyR')) {
      event.preventDefault();
    }
    return;
  }

  if (controlsDialog.open) {
    if (event.code === 'F5' || ((event.ctrlKey || event.metaKey) && event.code === 'KeyR')) {
      event.preventDefault();
    }
    return;
  }

  if (!session) {
    if (event.code === 'F5' || ((event.ctrlKey || event.metaKey) && event.code === 'KeyR')) {
      event.preventDefault();
    }
    return;
  }

  if (pausedByUser) {
    if (event.code === 'Escape' || event.code === settings.keys.pause) {
      event.preventDefault();
      setPausedByUser(false);
      return;
    }
    if (event.code === 'F5' || ((event.ctrlKey || event.metaKey) && event.code === 'KeyR')) {
      event.preventDefault();
    }
    return;
  }

  if (isPaused()) return;

  // Playing: the emulator claims the keyboard so browser shortcuts and buttons
  // do not fire while a game has focus.
  event.preventDefault();
  if (event.repeat) return;

  if (event.code === 'Escape' || event.code === settings.keys.pause) {
    setPausedByUser(true);
    return;
  }
  if (event.code === settings.keys.save) {
    quickSave();
    return;
  }
  if (event.code === settings.keys.load) {
    quickLoad();
    return;
  }

  heldKeys.add(event.code);
  refreshBits();
}

function onKeyUp(event) {
  if (heldKeys.delete(event.code)) refreshBits();
}

// ---------------------------------------------------------------------------
// Boot

renderPalettes();
applyPalette();
syncSettingsControls();
syncTouchUi();
bindUi();
desktop.boot();
startLoop();
corePromise = initCore();
void refreshLibrary();
