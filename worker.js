// Runs Luna Lite's brain in the background so the avatar never freezes while she thinks.
import { WebWorkerMLCEngineHandler } from './webllm.js';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg) => handler.onmessage(msg);
