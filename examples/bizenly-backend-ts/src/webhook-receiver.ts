import { createServer } from 'node:http';
import { verifyWebhook, WebhookVerificationError, isBizenlyEvent, type EventEnvelope } from '../../../sdk/typescript/src/index.ts';

/** Replace with your database. `seen` must survive restarts (unique index on eventId). */
export interface WebhookStore {
  markSeen(eventId: string): Promise<boolean>; // true when new, false when already processed
  currentVersion(resourceType: string, resourceId: string): Promise<number>;
  saveVersion(resourceType: string, resourceId: string, version: number): Promise<void>;
}

export function startWebhookReceiver(opts: { port: number; secrets: string[]; store: WebhookStore; handle: (e: EventEnvelope) => Promise<void> }) {
  return createServer(async (req, res) => {
    if (req.method !== 'POST') return void res.writeHead(405).end();
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const rawBody = Buffer.concat(chunks).toString('utf8'); // the exact bytes: never re-serialise before verifying
    let event: EventEnvelope;
    try {
      // secrets: current and, while the owner rotates, the previous one.
      event = verifyWebhook({ rawBody, headers: req.headers, secrets: opts.secrets });
    } catch (e) {
      if (e instanceof WebhookVerificationError) return void res.writeHead(401).end();
      throw e;
    }
    try {
      if (!(await opts.store.markSeen(event.eventId))) return void res.writeHead(200).end(); // duplicate: acknowledge
      if (event.resource) {
        // Out-of-order protection: ignore an event older than the version you already hold.
        const have = await opts.store.currentVersion(event.resource.type, event.resource.id);
        if (event.resource.version < have) return void res.writeHead(200).end();
        await opts.store.saveVersion(event.resource.type, event.resource.id, event.resource.version);
      }
      if (isBizenlyEvent(event.event) || event.event.startsWith('call.')) await opts.handle(event);
      res.writeHead(200).end(); // unknown event names are acknowledged and ignored
    } catch {
      res.writeHead(500).end(); // the controller retries with backoff
    }
  }).listen(opts.port);
}
