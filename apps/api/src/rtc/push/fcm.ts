import { createSign } from 'node:crypto';
import type { PushMessage, PushResult } from '../contracts';
import { httpsRequest } from './https-client';
import { collapseKey, payloadFields, type FcmCredential } from './push-model';

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export interface FcmOptions {
  tokenUrl?: string;
  sendBaseUrl?: string;
  ca?: string;
  timeoutMs?: number;
}

/** RS256 JWT bearer assertion (RFC 7523) for a Google service account. */
export function signServiceAccountJwt(cred: FcmCredential, audience: string, nowSec: number): string {
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64u(JSON.stringify({ iss: cred.clientEmail, scope: SCOPE, aud: audience, iat: nowSec, exp: nowSec + 3600 }));
  const sig = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(cred.privateKeyPem);
  return `${head}.${claims}.${b64u(sig)}`;
}

/** FCM HTTP v1 sender. The OAuth access token is cached per application until 60 s before it expires. */
export class FcmClient {
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    private readonly now: () => Date,
    private readonly opts: FcmOptions = {},
  ) {}

  private get tokenUrl() {
    return this.opts.tokenUrl ?? 'https://oauth2.googleapis.com/token';
  }

  forget(appId: string): void {
    this.tokens.delete(appId);
  }

  private async accessToken(appId: string, cred: FcmCredential): Promise<string> {
    const t = this.now().getTime();
    const hit = this.tokens.get(appId);
    if (hit && hit.expiresAt - 60_000 > t) return hit.token;
    const assertion = signServiceAccountJwt(cred, this.tokenUrl, Math.floor(t / 1000));
    const res = await httpsRequest(this.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(assertion)}`,
      timeoutMs: this.opts.timeoutMs ?? 8000,
      ...(this.opts.ca ? { ca: this.opts.ca } : {}),
    });
    let body: { access_token?: string; expires_in?: number } = {};
    try {
      body = JSON.parse(res.body) as typeof body;
    } catch {
      /* handled below */
    }
    if (res.status !== 200 || !body.access_token) throw new Error(`OAuth token request refused (HTTP ${res.status})`);
    this.tokens.set(appId, { token: body.access_token, expiresAt: t + (body.expires_in ?? 3600) * 1000 });
    return body.access_token;
  }

  async send(appId: string, cred: FcmCredential, deviceId: string, token: string, msg: PushMessage, ttlSeconds: number): Promise<PushResult> {
    try {
      const access = await this.accessToken(appId, cred);
      const base = this.opts.sendBaseUrl ?? 'https://fcm.googleapis.com';
      const body = {
        message: {
          token,
          android: { priority: 'HIGH', ttl: `${Math.max(1, Math.floor(ttlSeconds))}s`, collapse_key: collapseKey(msg) },
          data: payloadFields(msg, this.now().toISOString()),
        },
      };
      const res = await httpsRequest(`${base}/v1/projects/${encodeURIComponent(cred.projectId)}/messages:send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${access}` },
        body: JSON.stringify(body),
        timeoutMs: this.opts.timeoutMs ?? 8000,
        ...(this.opts.ca ? { ca: this.opts.ca } : {}),
      });
      if (res.status === 200) return { deviceId, ok: true, status: 200, error: null, tokenInvalid: false };
      let code = '';
      try {
        const e = JSON.parse(res.body) as { error?: { status?: string; details?: { errorCode?: string }[] } };
        code = e.error?.details?.find((d) => d.errorCode)?.errorCode ?? e.error?.status ?? '';
      } catch {
        /* non-JSON error body */
      }
      if (res.status === 401) this.tokens.delete(appId);
      const invalid = res.status === 404 || code === 'UNREGISTERED' || code === 'NOT_FOUND';
      return { deviceId, ok: false, status: res.status, error: code || `HTTP ${res.status}`, tokenInvalid: invalid };
    } catch (err) {
      return { deviceId, ok: false, status: null, error: err instanceof Error ? err.message : 'request failed', tokenInvalid: false };
    }
  }
}
