import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Metrics listener (ADR-40): 127.0.0.1 only, exactly GET /metrics. Nginx does not proxy it. A
 * request whose peer is not loopback, or that carries proxy headers (so it came through a proxy
 * on this host), is refused: scraping happens from the server itself.
 */

const LOOPBACK_PEERS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const PROXY_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip'] as const;

export interface MetricsServerState {
  port: number | null;
  listening: boolean;
  error: string | null;
}

export class MetricsServer {
  private server: Server | null = null;
  private state: MetricsServerState = { port: null, listening: false, error: null };

  constructor(
    private readonly render: () => string,
    private readonly log: (level: 'warn' | 'error', msg: string) => void = () => undefined,
  ) {}

  status(): MetricsServerState {
    return { ...this.state };
  }

  /** Port 0 here means "off" (configuration), use `listenEphemeral` in tests. */
  async start(port: number): Promise<void> {
    if (port === 0 || this.server) return;
    await this.bind(port);
  }

  async listenEphemeral(): Promise<number> {
    await this.bind(0);
    return this.state.port!;
  }

  private bind(port: number): Promise<void> {
    return new Promise((resolve) => {
      const server = createServer((req, res) => {
        const peer = req.socket.remoteAddress ?? '';
        const proxied = PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
        if (!LOOPBACK_PEERS.has(peer) || proxied) {
          res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('forbidden\n');
          return;
        }
        const path = (req.url ?? '').split('?')[0];
        if (req.method !== 'GET' || path !== '/metrics') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('not found\n');
          return;
        }
        let body: string;
        try {
          body = this.render();
        } catch {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('error\n');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).end(body);
      });
      server.on('error', (err) => {
        // Port in use or no permission: the API keeps running without the endpoint.
        this.state = { port: null, listening: false, error: (err as NodeJS.ErrnoException).code ?? 'listen error' };
        this.log('warn', `metrics listener not started: ${this.state.error}`);
        resolve();
      });
      server.listen(port, '127.0.0.1', () => {
        this.server = server;
        this.state = { port: (server.address() as AddressInfo).port, listening: true, error: null };
        resolve();
      });
    });
  }

  async stop(): Promise<void> {
    const s = this.server;
    this.server = null;
    this.state = { ...this.state, listening: false };
    if (!s) return;
    s.closeAllConnections?.();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
}
