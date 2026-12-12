import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect as tlsConnect } from 'node:tls';
import type { DiagContext, DiagFix, DiagOutcome, DiscoveryLite } from '../catalog';
import { SNAPSHOT_MAX_AGE_MS } from '../catalog';

export const pass = (evidence: string): DiagOutcome => ({ status: 'pass', evidence });
export const warn = (evidence: string, fix?: DiagFix): DiagOutcome => ({ status: 'warn', evidence, ...(fix ? { fix } : {}) });
export const fail = (evidence: string, fix?: DiagFix): DiagOutcome => ({ status: 'fail', evidence, ...(fix ? { fix } : {}) });
export const blocked = (evidence: string, fix?: DiagFix): DiagOutcome => ({ status: 'blocked', evidence, ...(fix ? { fix } : {}) });
export const skipped = (evidence: string): DiagOutcome => ({ status: 'skipped', evidence });
export const fixOf = (text: string, page: string | null = null, runbook: string | null = null): DiagFix => ({ text, page, runbook });

export const REFRESH_DISCOVERY = fixOf('Refresh the server discovery snapshot (Server page, "Refresh").', '#/server', 'runbooks/server-discovery-and-services');

/** The discovery snapshot, or an outcome explaining why a test cannot use it (missing or older than 24 hours). */
export async function freshSnapshot(c: DiagContext): Promise<{ data: DiscoveryLite; at: string } | DiagOutcome> {
  const s = await c.discovery();
  if (!s) return warn('No privileged discovery snapshot exists yet.', REFRESH_DISCOVERY);
  const age = c.now().getTime() - new Date(s.at).getTime();
  if (!Number.isFinite(age) || age > SNAPSHOT_MAX_AGE_MS) return warn(`The discovery snapshot is ${Math.round(age / 3_600_000)} hours old, so it cannot prove the current state.`, REFRESH_DISCOVERY);
  return s;
}
export const isOutcome = (v: unknown): v is DiagOutcome => typeof v === 'object' && v !== null && 'status' in v && 'evidence' in v && !('data' in v);

export interface HttpResult {
  status: number;
  body: string;
}

/** GET with a hard timeout and a 64 KiB body cap. Targets are fixed by the caller (loopback), never owner input. */
export function httpGet(url: string, o: { timeoutMs: number; servername?: string; hostHeader?: string; insecure?: boolean }): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const secure = u.protocol === 'https:';
    const req = (secure ? httpsRequest : httpRequest)(
      {
        host: u.hostname,
        port: u.port || (secure ? 443 : 80),
        path: u.pathname + u.search,
        method: 'GET',
        timeout: o.timeoutMs,
        headers: { host: o.hostHeader ?? u.host, 'user-agent': 'betazen-diagnostics', accept: 'application/json' },
        ...(secure ? { servername: o.servername ?? u.hostname, rejectUnauthorized: !o.insecure } : {}),
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => {
          if (body.length < 65_536) body += d;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end();
  });
}

/** TLS connect with certificate verification; resolves with the peer certificate summary. */
export function tlsVerified(host: string, port: number, servername: string, timeoutMs: number): Promise<{ authorized: boolean; error: string | null; daysLeft: number | null; san: string | null; issuer: string | null }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: Parameters<typeof resolve>[0]) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };
    const s = tlsConnect({ host, port, servername, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const cert = s.getPeerCertificate();
      const days = cert?.valid_to ? Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86_400_000) : null;
      const out = {
        authorized: s.authorized,
        error: s.authorized ? null : String(s.authorizationError ?? 'not trusted'),
        daysLeft: days,
        san: cert?.subjectaltname ?? null,
        issuer: (cert?.issuer as { O?: string; CN?: string } | undefined)?.O ?? (cert?.issuer as { CN?: string } | undefined)?.CN ?? null,
      };
      s.end();
      finish(out);
    });
    s.on('timeout', () => {
      s.destroy();
      finish({ authorized: false, error: 'timed out', daysLeft: null, san: null, issuer: null });
    });
    s.on('error', (e) => finish({ authorized: false, error: e.message.slice(0, 120), daysLeft: null, san: null, issuer: null }));
  });
}

export const mb = (n: number) => `${Math.round(n / 1_048_576)} MiB`;
