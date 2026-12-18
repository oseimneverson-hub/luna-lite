// Luna Lite's brain: a small language model running on the iPad's GPU (WebLLM).
import { CreateWebWorkerMLCEngine } from './webllm.js';
import { HISTORY_TURNS, MAX_REPLY_TOKENS } from './config.js';
import { systemPrompt } from './persona.js';

let engine = null;
let loadedModel = null;

export function isAwake() { return !!engine; }

// Downloads (first time only) and loads the model. onProgress gets {text, progress 0..1}.
export async function wake(modelId, onProgress) {
  if (engine && loadedModel === modelId) return;
  if (engine) { try { await engine.unload(); } catch {} engine = null; }
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  engine = await CreateWebWorkerMLCEngine(worker, modelId, {
    initProgressCallback: (p) => onProgress?.({ text: p.text, progress: p.progress ?? 0 }),
  });
  loadedModel = modelId;
}

// Streams a reply. history = [{role:'user'|'assistant', content}]. onToken gets the text so far.
export async function reply(history, onToken) {
  if (!engine) throw new Error('Luna is asleep: wake her first.');
  const messages = [
    { role: 'system', content: systemPrompt() },
    ...history.slice(-HISTORY_TURNS),
  ];
  const stream = await engine.chat.completions.create({
    messages,
    stream: true,
    temperature: 0.85,
    top_p: 0.95,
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
