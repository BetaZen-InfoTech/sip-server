import { isMainThread, parentPort } from 'node:worker_threads';
import { AgentSession } from '../runtime/agent-session';
import { TranslationSession } from '../runtime/translation-session';
import { MediaEngine } from './media-engine';
import type { MainToWorker, WorkerToMain } from './protocol';

/** Builds a media engine whose sessions are the real agent and translation sessions. Used by the worker and by the inline mode. */
export function createEngine(emit: (m: WorkerToMain) => void): MediaEngine {
  return new MediaEngine({
    emit,
    createAgent: (key, legs, cfg) => new AgentSession(key, legs[0]!, cfg, emit),
    createTranslation: (key, legs, cfg) => new TranslationSession(key, legs, cfg, emit),
  });
}

// Worker entry: the main thread owns ARI, the database and every decision; this thread owns the RTP sockets, pacing and provider streams.
if (!isMainThread && parentPort) {
  const port = parentPort;
  const engine = createEngine((m) => port.postMessage(m));
  engine.start();
  port.on('message', (m: MainToWorker) => {
    engine.handle(m).catch((e) => port.postMessage({ t: 'error', key: (m as { key?: string }).key ?? '', code: 'worker_error', fatal: true, message: String(e).slice(0, 200) } satisfies WorkerToMain));
  });
  port.postMessage({ t: 'ready' } satisfies WorkerToMain);
}
