import { createSign } from 'node:crypto';
import { connect, type ClientHttp2Session } from 'node:http2';
import type { PushMessage, PushResult } from '../contracts';
import { apnsVoipTopic, payloadFields, type ApnsCredential } from './push-model';

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const JWT_TTL_MS = 50 * 60_000; // Apple: refresh no more than every 20 min and no less than every 60 min

export interface ApnsOptions {
  productionUrl?: string;
  sandboxUrl?: string;
  ca?: string;
  timeoutMs?: number;
}

/** ES256 provider token: header {alg, kid}, claims {iss: teamId, iat}; raw r||s signature (RFC 7515 §3.4). */
export function signApnsJwt(cred: ApnsCredential, nowSec: number): string {
  const head = b64u(JSON.stringify({ alg: 'ES256', kid: cred.keyId }));
  const claims = b64u(JSON.stringify({ iss: cred.teamId, iat: nowSec }));
  const sig = createSign('SHA256').update(`${head}.${claims}`).sign({ key: cred.privateKeyPem, dsaEncoding: 'ieee-p1363' });
  return `${head}.${claims}.${b64u(sig)}`;
}

/**
 * APNs token-based VoIP push over HTTP/2. VoIP pushes are only sent for incoming calls and tests: iOS requires every
 * VoIP push to report a new CallKit call, so a cancellation is never sent this way (ADR-33).
 */
export class ApnsClient {
  private readonly jwts = new Map<string, { jwt: string; at: number }>();

  constructor(
    private readonly now: () => Date,
    private readonly opts: ApnsOptions = {},
  ) {}

  forget(appId: string): void {
    this.jwts.delete(appId);
  }

  private jwt(appId: string, cred: ApnsCredential): string {
    const t = this.now().getTime();
    const hit = this.jwts.get(appId);
    if (hit && t - hit.at < JWT_TTL_MS) return hit.jwt;
    const jwt = signApnsJwt(cred, Math.floor(t / 1000));
    this.jwts.set(appId, { jwt, at: t });
    return jwt;
  }

  async send(appId: string, cred: ApnsCredential, target: { deviceId: string; token: string; environment: 'sandbox' | 'production' | null; topic: string | null }, msg: PushMessage, ttlSeconds: number): Promise<PushResult> {
    const { deviceId } = target;
    if (msg.type === 'bz.call_cancelled') return { deviceId, ok: false, status: null, error: 'skipped_voip_cancel', tokenInvalid: false };
    const env = target.environment ?? cred.environment;
    const url = env === 'sandbox' ? (this.opts.sandboxUrl ?? 'https://api.development.push.apple.com') : (this.opts.productionUrl ?? 'https://api.push.apple.com');
    // The topic is the app's bundle id + .voip. A stored topic that no longer matches (bundle id changed) is never sent (ADR-65).
    if (target.topic && target.topic !== apnsVoipTopic(cred.bundleId)) return { deviceId, ok: false, status: null, error: 'topic_mismatch', tokenInvalid: false };
    const topic = apnsVoipTopic(cred.bundleId);
    const sentAt = this.now().toISOString();
    const fields = payloadFields(msg, sentAt);
    const body = JSON.stringify({ aps: {}, bz: fields });
    const timeoutMs = this.opts.timeoutMs ?? 8000;
    let session: ClientHttp2Session | undefined;
    try {
      session = connect(url, this.opts.ca ? { ca: this.opts.ca } : {});
      session.on('error', () => undefined);
      const headers: Record<string, string | number> = {
        ':method': 'POST',
        ':path': `/3/device/${target.token}`,
        authorization: `bearer ${this.jwt(appId, cred)}`,
        'apns-push-type': 'voip',
        'apns-topic': topic,
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(this.now().getTime() / 1000) + Math.max(1, Math.floor(ttlSeconds))),
        'content-type': 'application/json',
        ...(msg.type === 'bz.incoming_call' ? { 'apns-collapse-id': msg.callId } : {}),
      };
      const out = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = session!.request(headers);
        const timer = setTimeout(() => req.close(), timeoutMs);
        let status = 0;
        const chunks: Buffer[] = [];
        req.on('response', (h) => {
          status = Number(h[':status'] ?? 0);
        });
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          clearTimeout(timer);
          resolve({ status, body: Buffer.concat(chunks).toString('utf8') });
        });
        req.on('error', (e) => {
          clearTimeout(timer);
          reject(e);
        });
        req.on('close', () => {
          clearTimeout(timer);
          if (!status) reject(new Error('timeout or connection closed'));
        });
        req.end(body);
      });
      if (out.status === 200) return { deviceId, ok: true, status: 200, error: null, tokenInvalid: false };
      let reason = '';
      try {
        reason = (JSON.parse(out.body) as { reason?: string }).reason ?? '';
      } catch {
        /* no body */
      }
      if (out.status === 403) this.jwts.delete(appId);
      const invalid = out.status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered' || reason === 'DeviceTokenNotForTopic';
      return { deviceId, ok: false, status: out.status, error: reason || `HTTP ${out.status}`, tokenInvalid: invalid };
    } catch (err) {
      return { deviceId, ok: false, status: null, error: err instanceof Error ? err.message : 'request failed', tokenInvalid: false };
    } finally {
      session?.close();
    }
  }
}
