// Palettes, key bindings and persisted user settings.

export const PALETTES = {
  'Pea green': ['#d8e6a0', '#93b356', '#3f6b3a', '#14261c'],
  Grey: ['#ffffff', '#aaaaaa', '#555555', '#000000'],
  Pocket: ['#e6e3cf', '#a9a68c', '#5c5a48', '#1c1b15'],
  Berry: ['#ffe9e0', '#f09aa0', '#8a3f73', '#241333'],
  Ice: ['#eaf6ff', '#8cc2e6', '#3c6aa8', '#121a3a'],
};

// `bit` is the button's place in the byte handed to the emulator.
export const ACTIONS = [
  { id: 'up', label: 'Up', bit: 2, key: 'ArrowUp' },
  { id: 'down', label: 'Down', bit: 3, key: 'ArrowDown' },
  { id: 'left', label: 'Left', bit: 1, key: 'ArrowLeft' },
  { id: 'right', label: 'Right', bit: 0, key: 'ArrowRight' },
  { id: 'a', label: 'A', bit: 4, key: 'KeyZ' },
  { id: 'b', label: 'B', bit: 5, key: 'KeyX' },
  { id: 'start', label: 'Start', bit: 7, key: 'Enter' },
  { id: 'select', label: 'Select', bit: 6, key: 'ShiftRight' },
  { id: 'fast', label: 'Fast-forward', key: 'Tab' },
  { id: 'pause', label: 'Pause', key: 'KeyP' },
  { id: 'save', label: 'Quick save', key: 'F5' },
  { id: 'load', label: 'Quick load', key: 'F8' },
  { id: 'fullscreen', label: 'Fullscreen', key: 'F11' },
];

export const defaultKeys = () => Object.fromEntries(ACTIONS.map((a) => [a.id, a.key]));

const STORAGE_KEY = 'missingno-web-settings';

function readStored() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
  } catch {
    return {};
  }
}

const stored = readStored();

export const settings = {
  palette: Object.prototype.hasOwnProperty.call(PALETTES, stored.palette)
    ? stored.palette
    : 'Pea green',
  integerScale: stored.integerScale ?? false,
  pauseOnBlur: stored.pauseOnBlur ?? true,
  fastSpeed: [2, 4, 8].includes(Number(stored.fastSpeed)) ? Number(stored.fastSpeed) : 4,
  keys: { ...defaultKeys(), ...(stored.keys && typeof stored.keys === 'object' ? stored.keys : {}) },
};

export function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* storage can be unavailable in private modes */
  }
}

export function keyName(code) {
  const names = {
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    ShiftLeft: 'Left Shift',
    ShiftRight: 'Right Shift',
    ControlLeft: 'Left Ctrl',
    ControlRight: 'Right Ctrl',
    AltLeft: 'Left Alt',
    AltRight: 'Right Alt',
    Space: 'Space',
    Escape: 'Esc',
  };
  return names[code] ?? String(code ?? '').replace(/^(Key|Digit)/, '');
}
