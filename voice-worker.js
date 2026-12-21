// Luna Lite's voice: Kokoro (a small, natural-sounding speech model) running on the iPad.
// Runs in its own background worker so the avatar keeps moving while she "inhales".
import { capWasmMemory } from './wasm-cap.js';
capWasmMemory(512);   // her voice model is ~90 MB; 512 MB of room is plenty
// Loaded on first use (not with top-level await) so no early message gets lost.
let KokoroTTS = null;
const engineReady = import('./kokoro.web.js').then((m) => { KokoroTTS = m.KokoroTTS; });

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts = null, loading = null, engine = '';

async function load(device) {
  if (tts) return;
  if (loading) return loading;
  loading = (async () => {
    await engineReady;
    const progress = (p) => {
      if (p.status === 'progress' && p.total) postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
    };
    // Try the GPU first (half precision if the GPU supports it), then the processor (8-bit).
    const tries = [];
    if (device === 'webgpu' && self.navigator?.gpu) {
      let f16 = false;
      try { f16 = !!(await navigator.gpu.requestAdapter())?.features.has('shader-f16'); } catch {}
      tries.push({ device: 'webgpu', dtype: f16 ? 'fp16' : 'fp32' });
    }
    tries.push({ device: 'wasm', dtype: 'q8' });
    let lastErr = null;
    for (const t of tries) {
      try {
        postMessage({ type: 'stage', text: `loading her voice on the ${t.device === 'webgpu' ? 'GPU' : 'processor'} (${t.dtype})` });
        tts = await KokoroTTS.from_pretrained(MODEL_ID, { ...t, progress_callback: progress });
        engine = `${t.device === 'webgpu' ? 'GPU' : 'processor'} ${t.dtype}`;
        postMessage({ type: 'stage', text: 'voice ready on the ' + engine });
        return;
      } catch (err) { lastErr = err; console.warn('Voice load failed on', t, err); }
    }
    throw lastErr;
  })();
  try { await loading; } catch (err) { loading = null; throw err; }
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === 'load') {
      await load(e.data.device);
      postMessage({ id, type: 'ready' });
    } else if (type === 'speak') {
      await load(e.data.device);
      const t0 = performance.now();
      postMessage({ type: 'stage', text: 'making her voice for: "' + e.data.text.slice(0, 40) + '"' });
      const audio = await tts.generate(e.data.text, { voice: e.data.voice, speed: e.data.speed || 1 });
      const samples = audio.audio;   // Float32Array of the waveform
      const ms = Math.round(performance.now() - t0);
      postMessage({ type: 'stage', text: `made ${(samples.length / audio.sampling_rate).toFixed(1)} s of audio in ${(ms / 1000).toFixed(1)} s on the ${engine}` });
      postMessage({ id, type: 'audio', samples, rate: audio.sampling_rate, ms }, [samples.buffer]);
    }
  } catch (err) {
    postMessage({ id, type: 'error', message: String(err?.message || err) });
  }
};
