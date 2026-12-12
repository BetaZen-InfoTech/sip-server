import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import type { AddressInfo } from 'node:net';

/**
 * The loopback listener nginx's auth_request asks before it upgrades /rtc/ws (ADR-59). Plain node:http, no framework, no body:
 * `GET /ws-auth` with `X-Original-URI` (carries the ticket) and `X-BZ-Client-IP` (the real client address). Anything else is 404.
 * Answers carry no body: 204 allow, 401 no valid ticket, 403 refused. A decision that takes longer than 2 s is a 403 (fail closed).
 */
export interface WsAuthDecider {
  authorize(h: { originalUri: string | undefined; clientIp: string | undefined }): Promise<204 | 401 | 403>;
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|\[::1\]|localhost)$/i;
const HANDLER_TIMEOUT_MS = 2000;

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.test(host);
}

export async function startWsAuthServer(decider: WsAuthDecider, opts: { host: string; port: number; log?: (msg: string) => void }): Promise<{ server: Server; port: number; close(): Promise<void> }> {
  if (!isLoopbackHost(opts.host)) throw new Error('the WebSocket ticket listener must be bound to a loopback address');
  const header = (req: IncomingMessage, name: string): string | undefined => {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  };
  const reply = (res: ServerResponse, code: number) => {
    if (res.headersSent || res.writableEnded) return;
    res.writeHead(code, { 'Content-Length': '0', 'Cache-Control': 'no-store', Connection: 'close' });
    res.end();
  };
  const server = createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0];
    if (req.method !== 'GET' || url !== '/ws-auth') return reply(res, 404);
    req.resume(); // never reads a body
    let finished = false;
    const timer = setTimeout(() => {
      if (!finished) {
        finished = true;
        reply(res, 403);
      }
    }, HANDLER_TIMEOUT_MS);
    const clientIp = header(req, 'x-bz-client-ip');
    void decider
      .authorize({ originalUri: header(req, 'x-original-uri'), clientIp: clientIp && isIP(clientIp) ? clientIp : undefined })
      .catch((err) => {
        opts.log?.(`ws-auth decision failed: ${err instanceof Error ? err.message : String(err)}`);
        return 403 as const;
      })
      .then((code) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reply(res, code);
      });
  });
  server.keepAliveTimeout = 1000;
  server.headersTimeout = 3000;
  server.requestTimeout = 5000;
  server.maxHeadersCount = 40;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host.replace(/^\[|\]$/g, ''), () => {
      server.off('error', reject);
      resolve();
    });
  });
  const port = (server.address() as AddressInfo).port;
  return { server, port, close: () => new Promise<void>((resolve) => (server.close(() => resolve()), server.closeAllConnections?.())) };
}
