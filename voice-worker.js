// Luna Lite's voice: Kokoro (a small, natural-sounding speech model) running on the iPad.
// Runs in its own background worker so the avatar keeps moving while she "inhales".
import { capWasmMemory } from './wasm-cap.js';
capWasmMemory(512);   // her voice model is ~90 MB; 512 MB of room is plenty
// Loaded on first use (not with top-level await) so no early message gets lost.
let KokoroTTS = null;
const engineReady = import('./kokoro.web.js').then((m) => { KokoroTTS = m.KokoroTTS; });

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let tts = null, loading = null;

async function load(device) {
  if (tts) return;
  if (loading) return loading;
  loading = (async () => {
    await engineReady;
    const progress = (p) => {
      if (p.status === 'progress' && p.total) postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
    };
    // The GPU path wants full precision; the CPU fallback uses the small 8-bit version.
    tts = await KokoroTTS.from_pretrained(MODEL_ID, {
      dtype: device === 'webgpu' ? 'fp32' : 'q8',
      device,
      progress_callback: progress,
    });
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
      const audio = await tts.generate(e.data.text, { voice: e.data.voice, speed: e.data.speed || 1 });
      const samples = audio.audio;   // Float32Array of the waveform
      postMessage({ id, type: 'audio', samples, rate: audio.sampling_rate }, [samples.buffer]);
    }
  } catch (err) {
    postMessage({ id, type: 'error', message: String(err?.message || err) });
  }
};
