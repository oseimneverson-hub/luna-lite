// Luna Lite's brain: a small language model running on the iPad's GPU (WebLLM).
import { CreateWebWorkerMLCEngine, prebuiltAppConfig } from './webllm.js';
import { HISTORY_TURNS, MAX_REPLY_TOKENS } from './config.js';
import { systemPrompt, EXAMPLES } from './persona.js';

let engine = null;
let loadedModel = null;
let lastProgressText = '';

export function isAwake() { return !!engine; }

// Turns whatever was thrown into readable text (Safari sometimes throws non-Error values).
export function describeError(err) {
  if (!err) return 'unknown error';
  if (typeof err === 'string') return err;
  const parts = [err.name, err.message, err.reason?.message, err.error?.message, err.filename && `${err.filename}:${err.lineno}`]
    .filter(Boolean);
  if (!parts.length) { try { parts.push(JSON.stringify(err)); } catch { parts.push(String(err)); } }
  return parts.join(' - ');
}

function savedBackend() { try { return localStorage.getItem('lunaLite.cacheBackend'); } catch { return null; } }
function saveBackend(b) { try { localStorage.setItem('lunaLite.cacheBackend', b); } catch {} }

async function tryLoad(modelId, backend, onProgress) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  // If the worker itself crashes, turn that into a readable error instead of hanging.
  const crashed = new Promise((_, reject) => {
    worker.addEventListener('error', (e) => reject(new Error('Brain worker crashed: ' + describeError(e))));
  });
  const load = CreateWebWorkerMLCEngine(worker, modelId, {
    appConfig: { ...prebuiltAppConfig, cacheBackend: backend },
    initProgressCallback: (p) => { lastProgressText = p.text || ''; onProgress?.({ text: p.text, progress: p.progress ?? 0 }); },
  }, {
    // Her prompt + recent chat fits in 2048 tokens; a smaller window saves GPU memory.
    context_window_size: 2048,
  });
  try {
    return await Promise.race([load, crashed]);
  } catch (err) {
    worker.terminate();
    throw err;
  }
}

// Downloads (first time only) and loads the model. onProgress gets {text, progress 0..1}.
// Tries Safari's Cache storage first, then IndexedDB storage if that fails.
// Already-downloaded pieces are kept, so a retry continues where it stopped.
export async function wake(modelId, onProgress) {
  if (engine && loadedModel === modelId) return;
  if (engine) { try { await engine.unload(); } catch {} engine = null; }
  const order = savedBackend() === 'indexeddb' ? ['indexeddb', 'cache'] : ['cache', 'indexeddb'];
  const errors = [];
  for (const backend of order) {
    try {
      engine = await tryLoad(modelId, backend, onProgress);
      loadedModel = modelId;
      saveBackend(backend);
      return;
    } catch (err) {
      errors.push(`[${backend}] ${describeError(err)}${lastProgressText ? ` (last step: ${lastProgressText})` : ''}`);
      console.warn('Wake failed with', backend, err);
    }
  }
  throw new Error(errors.join(' | '));
}

// Streams a reply. history = [{role:'user'|'assistant', content}]. onToken gets the text so far.
// seeing: optional description of what the iPad camera shows right now (added to his latest message only).
export async function reply(history, onToken, seeing = null) {
  if (!engine) throw new Error('Luna is asleep: wake her first.');
  const recent = history.slice(-HISTORY_TURNS).map((m) => ({ ...m }));
  if (seeing && recent.length && recent[recent.length - 1].role === 'user') {
    recent[recent.length - 1].content += `\n\n(What you can see through the iPad camera right now: ${seeing})`;
  }
  const messages = [
    { role: 'system', content: systemPrompt() },
    ...EXAMPLES,
    ...recent,
  ];
  const stream = await engine.chat.completions.create({
    messages,
    stream: true,
    temperature: 0.7,
    top_p: 0.9,
    frequency_penalty: 0.3,
    presence_penalty: 0.2,
    max_tokens: MAX_REPLY_TOKENS,
  });
  let text = '';
  for await (const chunk of stream) {
    text += chunk.choices[0]?.delta?.content || '';
    onToken?.(text);
  }
  return text.trim();
}

// Asks the browser to keep her files (model, avatar) instead of clearing them when space is tight.
export async function askToKeepFiles() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
