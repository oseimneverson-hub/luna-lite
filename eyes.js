// Luna Lite's camera + eyes. Turning it on asks for the camera, downloads her eyes
// (about 320 MB, once) and from then on each message you send includes a fresh
// description of what the iPad camera sees.
let worker = null, stream = null, video = null, nextId = 1;
const pending = new Map();
let onProgress = null;

function call(msg, transfer) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...msg, id }, transfer || []);
  });
}

function startWorker() {
  if (worker) return;
  worker = new Worker(new URL('./eyes-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const d = e.data;
    if (d.type === 'progress') { onProgress?.(d); return; }
    const p = pending.get(d.id);
    if (!p) return;
    pending.delete(d.id);
    if (d.type === 'error') p.reject(new Error(d.message)); else p.resolve(d);
  };
  worker.onerror = (e) => { for (const p of pending.values()) p.reject(new Error('Eyes crashed: ' + (e.message || 'unknown'))); pending.clear(); };
}

export function isOn() { return !!stream; }

// Her eyes run on the processor by default: Safari gives one page only a few GB of GPU
// memory, and her brain needs nearly all of it.
let cpuOnly = true;
export function preferCpu(on) { cpuOnly = !!on; }
const device = () => (!cpuOnly && navigator.gpu ? 'webgpu' : 'wasm');

// Turns the camera and eyes on. previewEl: a <video> element to show what she sees.
export async function turnOn(previewEl, progressCb) {
  onProgress = progressCb;
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
  video = previewEl;
  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play().catch(() => {});
  startWorker();
  await call({ type: 'load', device: device() });
}

export function turnOff() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  if (video) video.srcObject = null;
}

// Takes a snapshot and returns a short description of it (or null if the camera is off).
export async function look() {
  if (!stream || !video || !video.videoWidth) return null;
  const scale = Math.min(1, 512 / Math.max(video.videoWidth, video.videoHeight));
  const c = document.createElement('canvas');
  c.width = Math.round(video.videoWidth * scale);
  c.height = Math.round(video.videoHeight * scale);
  const g = c.getContext('2d');
  g.drawImage(video, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  const res = await call({ type: 'caption', blob, device: device() });
  console.log(`Luna saw (${res.ms} ms): ${res.text}`);
  return res.text;
}
