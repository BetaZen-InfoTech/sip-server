import { betazen } from './client.ts';

/** Replace with a table row per application: the cursor must survive restarts. */
let stored: string | null = null;

export function startSync(signal: AbortSignal, apply: { upsert: (type: string, id: string, version: number, view: unknown) => Promise<void>; remove: (type: string, id: string) => Promise<void> }) {
  return betazen.bizenly.syncLoop({
    signal,
    intervalMs: 15_000,
    store: { load: async () => stored, save: async (c) => void (stored = c) },
    onSnapshot: async (resource, items) => {
      for (const v of items) await apply.upsert(resource, String(v.id ?? v.workstationId), Number(v.version ?? 0), v);
    },
    // Idempotent: a batch may be replayed after a crash. Compare versions in `upsert`.
    onChanges: async (changes) => {
      for (const ch of changes) {
        if (ch.op === 'delete') await apply.remove(ch.resourceType, ch.resourceId);
        else await apply.upsert(ch.resourceType, ch.resourceId, ch.version, ch.data);
      }
    },
    onError: (e) => console.error('sync failed, will retry', e),
  });
}
