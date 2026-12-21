// Luna Lite's natural voice (Kokoro). Splits a reply into sentences, makes the audio for the
// next sentence while the current one plays, and hands each clip to playClip() so your own
// lip-sync (audioManager.js) moves her mouth to the real sound.
export const VOICES = [
  { id: 'af_heart', label: 'Heart (warm, US)' },
  { id: 'af_bella', label: 'Bella (lively, US)' },
  { id: 'af_nicole', label: 'Nicole (soft, close-mic, US)' },
  { id: 'af_sarah', label: 'Sarah (US)' },
  { id: 'af_sky', label: 'Sky (light, US)' },
  { id: 'bf_emma', label: 'Emma (British)' },
  { id: 'bf_isabella', label: 'Isabella (British)' },
];

let worker = null, nextId = 1, ready = false, loadingPromise = null;
const pending = new Map();
let onProgress = null;
let lastStage = '', onStage = null;
export function setStageListener(fn) { onStage = fn; }
export function getLastStage() { return lastStage; }
// Her voice tries the GPU first (it loads before her brain, so there's room), then the processor.
const device = () => (navigator.gpu ? 'webgpu' : 'wasm');

// Every request gives up after a while, so a stuck engine can't leave her silently waiting.
function call(msg, timeoutMs = 60000) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`her voice engine did not answer within ${Math.round(timeoutMs / 1000)} s`));
      worker?.terminate(); worker = null; ready = false; loadingPromise = null;
    }, timeoutMs);
    pending.set(id, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    worker.postMessage({ ...msg, id });
  });
}
function startWorker() {
  if (worker) return;
  worker = new Worker(new URL('./voice-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const d = e.data;
    if (d.type === 'progress') { onProgress?.(d); return; }
    if (d.type === 'stage') { lastStage = d.text; onStage?.(d.text); return; }
    const p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    if (d.type === 'error') p.reject(new Error(d.message)); else p.resolve(d);
  };
  worker.onerror = (e) => {
    for (const p of pending.values()) p.reject(new Error('Voice crashed: ' + (e.message || 'unknown')));
    pending.clear(); worker?.terminate(); worker = null; ready = false; loadingPromise = null;
  };
}

export function isReady() { return ready; }

// Downloads (first time, ~90 MB) and loads her voice.
export function load(progressCb) {
  onProgress = progressCb;
  if (ready) return Promise.resolve();
  if (!loadingPromise) {
    startWorker();
    loadingPromise = call({ type: 'load', device: device() }, 180000)
      .then(() => { ready = true; })
      .catch((err) => { loadingPromise = null; throw err; });
  }
  return loadingPromise;
}

function sentences(text) {
  const parts = text.replace(/\s+/g, ' ').match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) || [text];
  // Merge very short bits so she doesn't pause after every word.
  const out = [];
  for (const p of parts.map((s) => s.trim()).filter(Boolean)) {
    if (out.length && (out[out.length - 1].length < 25 || p.length < 8)) out[out.length - 1] += ' ' + p;
    else out.push(p);
  }
  return out;
}

// 24 kHz float samples -> WAV file blob URL.
function toWavUrl(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

// Speaks text with the chosen voice. playClip(url) must play one clip and resolve when it ends.
export async function speak(text, { voice = 'af_heart', speed = 1 } = {}, playClip) {
  await load(onProgress);
  const parts = sentences(text);
  let next = call({ type: 'speak', text: parts[0], voice, speed, device: device() }, 180000);
  for (let i = 0; i < parts.length; i++) {
    const clip = await next;
    if (i + 1 < parts.length) next = call({ type: 'speak', text: parts[i + 1], voice, speed, device: device() }, 180000);
    const url = toWavUrl(clip.samples, clip.rate);
    try { await playClip(url); } finally { URL.revokeObjectURL(url); }
  }
}
