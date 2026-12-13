import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Store } from '../../database/mongo';
import { isDuplicateKey } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import type { SecretVault } from '../../security/secret-vault';
import type { MetaCallService } from './call.service';
import type { MetaConnectionService } from './connection.service';
import type { MetaPermissionService } from './permission.service';
import { MetaError, RelayWebhookInput, digitsOf, type MetaConnectionDoc, type MetaWebhookEventDoc } from './model';

/**
 * Meta webhooks (ADR-53): GET handshake and signed POST deliveries, plus a relay for applications that
 * already own the Meta webhook (WAapi, Bizenly) and forward the raw delivery with its signature. The
 * signature is HMAC-SHA256 over the exact raw bytes with the app secret; nothing is parsed before it
 * verifies. Every event is deduplicated, so Meta's retries and a relay of the same delivery are harmless.
 */

const SIG_PREFIX = 'sha256=';
const MAX_FAILURES_PER_DAY_AUDIT = 5;

export type WebhookResult = { accepted: number; duplicates: number };

export interface MetaWebhookServiceDeps {
  store: Store;
  vault: SecretVault;
  audit: AuditLog;
  connections: MetaConnectionService;
  permissions: MetaPermissionService;
  calls: MetaCallService;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class MetaWebhookService {
  constructor(private readonly d: MetaWebhookServiceDeps) {}

  private events() {
    return this.d.store.col<MetaWebhookEventDoc>('meta_webhook_events');
  }

  /** GET handshake. Returns the challenge only for the right token. The connection is the one in the URL. */
  async handshake(hookKey: string, q: { mode?: string; token?: string; challenge?: string }): Promise<string> {
    const c = await this.d.connections.byHookKey(hookKey);
    if (!c || q.mode !== 'subscribe' || !q.challenge || q.challenge.length > 200 || !/^[A-Za-z0-9._~-]+$/.test(q.challenge)) throw new MetaError(403, 'not_found', 'forbidden');
    const expected = c.secrets.verify_token_id ? await this.d.vault.getById(c.secrets.verify_token_id) : null;
    if (!expected || !q.token || !safeEqual(q.token, expected)) {
      await this.d.audit.append({ actorType: 'system', actorId: 'meta-webhook', action: 'meta.webhook.handshake_failed', targetType: 'meta_connection', targetId: c._id, result: 'denied' }).catch(() => undefined);
      throw new MetaError(403, 'not_found', 'forbidden');
    }
    await this.d.connections.touchEvidence(c._id, { webhook_verified_at: this.d.now() });
    return q.challenge;
  }

  private async appSecret(c: MetaConnectionDoc): Promise<string | null> {
    return c.secrets.app_secret_id ? this.d.vault.getById(c.secrets.app_secret_id) : null;
  }

  /** Verifies X-Hub-Signature-256 over the raw bytes. Counts failures per connection and day (audited a few times only). */
  private async verify(c: MetaConnectionDoc, raw: Buffer, header: string | undefined): Promise<boolean> {
    const secret = await this.appSecret(c);
    let ok = false;
    if (secret && header && header.startsWith(SIG_PREFIX)) {
      const mac = createHmac('sha256', secret).update(raw).digest('hex');
      ok = safeEqual(header.slice(SIG_PREFIX.length).toLowerCase(), mac);
    }
    if (!ok) {
      const day = this.d.now().toISOString().slice(0, 10);
      const f = c.evidence.signature_failures.day === day ? c.evidence.signature_failures.count + 1 : 1;
      await this.d.connections.touchEvidence(c._id, { signature_failures: { day, count: f } });
      if (f <= MAX_FAILURES_PER_DAY_AUDIT) {
        await this.d.audit
          .append({ actorType: 'system', actorId: 'meta-webhook', action: 'meta.webhook.signature_failed', targetType: 'meta_connection', targetId: c._id, result: 'denied', details: { reason: secret ? (header ? 'mismatch' : 'missing') : 'no_app_secret' } })
          .catch(() => undefined);
      }
    }
    return ok;
  }

  /** POST delivery. Throws MetaError(401) on a bad signature, 404 on an unknown hook key; never reveals which. */
  async receive(hookKey: string, raw: Buffer, signature: string | undefined, source: 'webhook' | 'relay' = 'webhook'): Promise<WebhookResult> {
    const c = await this.d.connections.byHookKey(hookKey);
    if (!c) throw new MetaError(404, 'not_found', 'not found');
    return this.process(c, raw, signature, source);
  }

  async relay(appId: string, raw: unknown, allowedTenants: string[] | null): Promise<WebhookResult> {
    const input = RelayWebhookInput.parse(raw);
    const c = await this.d.connections.getForApp(appId, input.connectionId, allowedTenants);
    return this.process(c, Buffer.from(input.payload, 'utf8'), input.signature, 'relay');
  }

  private async process(c: MetaConnectionDoc, raw: Buffer, signature: string | undefined, source: 'webhook' | 'relay'): Promise<WebhookResult> {
    // No app secret stored yet: nothing can be verified, and it is not a signature failure. Meta gets 503 so it retries later;
    // an application's relay gets the documented /v1 status of meta_not_ready (409).
    if (!c.secrets.app_secret_id) throw new MetaError(source === 'relay' ? 409 : 503, 'meta_not_ready', 'this connection is not ready to receive events');
    if (!(await this.verify(c, raw, signature))) throw new MetaError(401, 'not_found', 'invalid signature');
    let body: unknown;
    try {
      body = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new MetaError(422, 'validation_failed', 'the payload is not JSON');
    }
    await this.d.connections.touchEvidence(c._id, { last_signed_event_at: this.d.now() });
    const out: WebhookResult = { accepted: 0, duplicates: 0 };
    if (!isObj(body) || body.object !== 'whatsapp_business_account') return out;
    for (const entry of arr(body.entry)) {
      if (!isObj(entry)) continue;
      for (const ch of arr(entry.changes)) {
        if (!isObj(ch) || !isObj(ch.value)) continue;
        const value = ch.value;
        // The delivery must be for this connection's phone number.
        const pnid = isObj(value.metadata) ? str(value.metadata.phone_number_id) : null;
        if (pnid && pnid !== c.phone_number_id) continue;
        const field = ch.field === 'calls' ? 'calls' : ch.field === 'messages' ? 'messages' : 'other';
        if (field === 'calls') {
          for (const call of arr(value.calls)) await this.tally(c, 'calls', source, out, `call:${str(isObj(call) ? call.id : null)}:${str(isObj(call) ? call.event : null)}:${str(isObj(call) ? call.status : null)}:${str(isObj(call) ? call.timestamp : null)}`, 'call', () => this.d.calls.onWebhookCall(c, call));
        } else if (field === 'messages') {
          for (const m of arr(value.messages)) {
            const reply = isObj(m) && isObj(m.interactive) && isObj(m.interactive.call_permission_reply) ? m.interactive.call_permission_reply : null;
            if (!isObj(m)) continue;
            if (reply) {
              await this.tally(c, 'messages', source, out, `msg:${str(m.id)}`, 'call_permission_reply', async () => {
                const from = digitsOf(str(m.from) ?? '');
                if (!/^[1-9][0-9]{6,14}$/.test(from)) return;
                const exp = typeof reply.expiration_timestamp === 'number' ? new Date(reply.expiration_timestamp * 1000) : typeof reply.expiration_timestamp === 'string' && /^\d+$/.test(reply.expiration_timestamp) ? new Date(Number(reply.expiration_timestamp) * 1000) : null;
                const ts = typeof m.timestamp === 'string' && /^\d+$/.test(m.timestamp) ? new Date(Number(m.timestamp) * 1000) : this.d.now();
                await this.d.permissions.applyReply(c, {
                  waId: from,
                  response: reply.response === 'accept' ? 'accept' : 'reject',
                  permanent: reply.is_permanent === true,
                  expiresAt: exp && !Number.isNaN(exp.getTime()) ? exp : null,
                  responseSource: reply.response_source === 'user_action' ? 'user_action' : reply.response_source === 'automatic' ? 'automatic' : null,
                  eventAt: ts,
                  source,
                });
              });
            } else {
              out.accepted++; // not a permission reply: counted, never stored (ADR-52)
            }
          }
        } else {
          await this.tally(c, 'other', source, out, `other:${sha256(JSON.stringify(value)).slice(0, 32)}`, 'other', async () => undefined);
        }
      }
    }
    return out;
  }

  /** Deduplicates one event (by connection and event key) and runs its handler once. */
  private async tally(c: MetaConnectionDoc, field: MetaWebhookEventDoc['field'], source: 'webhook' | 'relay', out: WebhookResult, key: string, kind: string, run: () => Promise<void>): Promise<void> {
    const doc: MetaWebhookEventDoc = { _id: sha256(`${c._id}:${key}`), connection_id: c._id, field, kind, source, received_at: this.d.now() };
    try {
      await this.events().insertOne(doc);
    } catch (err) {
      if (isDuplicateKey(err)) {
        out.duplicates++;
        return;
      }
      throw err;
    }
    out.accepted++;
    try {
      await run();
    } catch (err) {
      // Not processed: forget the dedupe record so Meta's retry (or the relay) runs the handler again.
      await this.events().deleteOne({ _id: doc._id }).catch(() => undefined);
      out.accepted--;
      this.d.log('warn', `whatsapp ${kind} event of ${c._id} could not be processed: ${err instanceof Error ? err.message : String(err)}`);
      throw new MetaError(503, 'runtime_unavailable', 'the event could not be processed; retry');
    }
  }
}
