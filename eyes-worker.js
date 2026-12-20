// Luna Lite's eyes: a small vision model (LFM2.5-VL-450M, the little sibling of the
// LFM2.5-VL model PC Luna uses) that turns a camera snapshot into a short description.
// Runs in its own background worker so the avatar never freezes while it looks.
import { capWasmMemory } from './wasm-cap.js';
capWasmMemory(1024);   // her eyes need a few hundred MB; 1 GB of room
// Loaded on first use (not with top-level await) so no early message gets lost.
let AutoProcessor, AutoModelForImageTextToText, RawImage, env;
const engineReady = import('./transformers.min.js').then((m) => {
  ({ AutoProcessor, AutoModelForImageTextToText, RawImage, env } = m);
  env.allowLocalModels = false;   // always fetch from Hugging Face (cached on the iPad after the first time)
});

const MODEL_ID = 'onnx-community/LFM2.5-VL-450M-ONNX';

let processor = null, model = null, loading = null;

async function load(device) {
  if (model) return;
  if (loading) return loading;
  loading = (async () => {
    await engineReady;
    const progress = (p) => {
      if (p.status === 'progress' && p.total) postMessage({ type: 'progress', file: p.file, loaded: p.loaded, total: p.total });
    };
    processor = await AutoProcessor.from_pretrained(MODEL_ID, { progress_callback: progress });
    // One quick snapshot, not fine detail: no image splitting keeps it fast.
    if (processor.image_processor) processor.image_processor.do_image_splitting = false;
    // Half-precision is fastest; the iPad's GPU supports it. Fall back for GPUs that don't.
    let f16 = false;
    if (device === 'webgpu') {
      try { f16 = !!(await navigator.gpu.requestAdapter())?.features.has('shader-f16'); } catch {}
    }
    const dtype = f16
      ? { embed_tokens: 'fp16', decoder_model_merged: 'q4f16', vision_encoder: 'fp16' }
      : { embed_tokens: 'q4', decoder_model_merged: 'q4', vision_encoder: 'q4' };
    try {
      model = await AutoModelForImageTextToText.from_pretrained(MODEL_ID, { device, dtype, progress_callback: progress });
    } catch (err) {
      if (device !== 'webgpu') throw err;
      // GPU full (Safari caps how much GPU memory one page gets): use the processor instead.
      console.warn('Eyes: GPU load failed, falling back to the processor', err);
      model = await AutoModelForImageTextToText.from_pretrained(MODEL_ID, {
        device: 'wasm', dtype: { embed_tokens: 'q4', decoder_model_merged: 'q4', vision_encoder: 'q4' }, progress_callback: progress,
      });
    }
  })();
  try { await loading; } catch (err) { loading = null; throw err; }
  return loading;
}

const ASK = 'Describe what you see in one or two short sentences: who is there, what they are doing or holding, ' +
  'their expression, and anything notable nearby (pets, food, objects). Plain description only.';

async function caption(blob) {
  const image = await RawImage.fromBlob(blob);
  const messages = [{ role: 'user', content: [{ type: 'image' }, { type: 'text', text: ASK }] }];
  const prompt = processor.apply_chat_template(messages, { add_generation_prompt: true });
  const inputs = await processor(image, prompt, { add_special_tokens: false });
  const out = await model.generate({ ...inputs, max_new_tokens: 70, do_sample: false });
  const text = processor.batch_decode(out.slice(null, [inputs.input_ids.dims.at(-1), null]), { skip_special_tokens: true })[0];
  return text.trim();
}

self.onmessage = async (e) => {
  const { id, type } = e.data;
  try {
    if (type === 'load') {
      await load(e.data.device || 'webgpu');
      postMessage({ id, type: 'ready' });
    } else if (type === 'caption') {
      await load(e.data.device || 'webgpu');
      const t0 = performance.now();
      const text = await caption(e.data.blob);
      postMessage({ id, type: 'caption', text, ms: Math.round(performance.now() - t0) });
    }
  } catch (err) {
    postMessage({ id, type: 'error', message: String(err?.message || err) });
  }
};
