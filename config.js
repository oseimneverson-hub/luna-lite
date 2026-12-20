// Shown in settings so you can tell which version the iPad is running.
export const VERSION = 'v2g';

// Luna Lite settings.
// Same name the PC frontend uses, so audioManager.js works unchanged.
export const MOUTH_THRESHOLD = 5;

// Brains Luna Lite can use. All run on the iPad's GPU, offline after the first download.
// sizeGB is roughly what gets downloaded once (do the first download on Wi-Fi).
export const MODELS = [
  { id: 'Hermes-3-Llama-3.2-3B-q4f16_1-MLC', label: 'Hermes 3B: quick, playful (default)', sizeGB: 1.9 },
  { id: 'Llama-3.2-3B-Instruct-q4f16_1-MLC', label: 'Llama 3B: quick, plainer', sizeGB: 1.9 },
  { id: 'Hermes-3-Llama-3.1-8B-q4f16_1-MLC', label: 'Hermes 8B: smartest, slower', sizeGB: 4.6 },
];
export const DEFAULT_MODEL = MODELS[0].id;

// How many past messages she keeps in her head at once (her context is small).
export const HISTORY_TURNS = 10;
// Longest reply in tokens (about 0.75 words each).
export const MAX_REPLY_TOKENS = 180;
