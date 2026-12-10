import { request } from 'node:https';

export interface HttpsResponse {
  status: number;
  body: string;
}

/** Minimal HTTPS request with a hard timeout and response cap; `ca` lets tests trust a local certificate authority. */
export function httpsRequest(
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string; timeoutMs: number; ca?: string },
): Promise<HttpsResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') {
      reject(new Error('https required'));
      return;
    }
    const req = request(
      { method: init.method, hostname: u.hostname, port: u.port || 443, path: `${u.pathname}${u.search}`, headers: { ...init.headers, 'content-length': String(Buffer.byteLength(init.body)) }, timeout: init.timeoutMs, ...(init.ca ? { ca: init.ca } : {}) },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > 256_000) {
            req.destroy(new Error('response too large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(init.body);
  });
}
