import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { AppError, type ApplicationService } from '../apps/application.service';
import { clientIpOfRaw, ipAllowed } from '../apps/ip-allow'; // D13
import type { StreamAuth, StreamFilter } from '../apps/binding'; // Phase 11
import type { UsageRecorder } from '../apps/contracts';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { OutboxEventBus, OutboxDoc } from './event-bus';
import { OUTBOX } from './event-bus';

export const STREAM_PATH = '/v1/events';
export const STREAM_PROTOCOL = 'bz.events.v1';
export const STREAM_SCOPE = 'events:read';

export interface StreamOptions {
  heartbeatMs: number;
  pongTimeoutMs: number;
  tokenRecheckMs: number;
  maxPerApp: number;
  maxTotal: number;
  highWaterBytes: number;
  lowWaterBytes: number;
  hardLimitBytes: number;
  slowCloseMs: number;
  pollMs: number;
  batch: number;
}

export const CLOSE = { shutdown: 1001, tooBig: 1009, invalidCursor: 4400, tokenInvalid: 4401, resync: 4409, slow: 4429 } as const;

interface Conn {
  ws: WebSocket;
  appId: string;
  tokenId: string;
  token: string;
  expiresAt: Date | null;
  types: string[] | null;
  lastSent: number;
  sent: number;
  busy: boolean;
  again: boolean;
  paused: boolean;
  overSince: number | null;
  lastPong: number;
  nextHeartbeat: number;
  nextRecheck: number;
  closing: boolean;
  /** False until the start position is known: nudges before that must not send anything. */
  ready: boolean;
  /** Why the server closed it (audit); null when the peer closed. */
  closeReason: string | null;
  /** Phase 11: a bound token only receives the events of its tenants; null = everything of the application. */
  filter: StreamFilter | null;
  /** D13: client address at upgrade; an allow-list change closes streams from addresses that fall outside it. */
  ip: string | null;
}

type Log = (level: 'info' | 'warn' | 'error', msg: string) => void;

export interface StreamDeps {
  store: Store;
  apps: ApplicationService;
  audit: AuditLog;
  usage: UsageRecorder;
  bus: OutboxEventBus;
  now: () => Date;
  options: StreamOptions;
  log: Log;
}

function matches(types: string[] | null, event: string): boolean {
  if (!types) return true;
  return types.some((t) => t === '*' || t === event || (t.endsWith('.*') && event.startsWith(t.slice(0, -1))));
}

/** `types=call.*,recording.completed` → list, or null when invalid. */
export function parseTypes(raw: string | null): string[] | null | 'invalid' {
  if (raw === null || raw === '') return null;
  const list = raw.split(',').map((s) => s.trim());
  if (list.length > 30 || list.some((t) => !/^(\*|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*(\.\*)?)$/.test(t))) return 'invalid';
  return list;
}

function httpError(socket: Duplex, status: number, reason: string, code: string, message: string, extra: Record<string, string> = {}): void {
  const body = JSON.stringify({ error: { code, message } });
  const headers = [`HTTP/1.1 ${status} ${reason}`, 'Content-Type: application/json', `Content-Length: ${Buffer.byteLength(body)}`, 'Connection: close', 'Cache-Control: no-store'];
  for (const [k, v] of Object.entries(extra)) headers.push(`${k}: ${v}`);
  socket.end(`${headers.join('\r\n')}\r\n\r\n${body}`, () => socket.destroy());
}

/**
 * WebSocket event stream at GET /v1/events (HOOK-04). The database is the source of truth: a
 * connection never sends from memory, it reads `event_outbox` rows with `sequence > lastSent` in
 * order, so what a client sees equals what a webhook receiver sees, resume after a reconnect is
 * exact, and one application can never see another's rows (every query carries app_id).
 */
export class EventStream {
  private wss: WebSocketServer | null = null;
  private server: Server | null = null;
  private upgradeListener: ((req: IncomingMessage, socket: Duplex, head: Buffer) => void) | null = null;
  private readonly conns = new Set<Conn>();
  private bindingFilter: ((auth: StreamAuth) => Promise<StreamFilter | null>) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(private readonly d: StreamDeps) {}

  attach(server: Server): void {
    if (this.server) return;
    this.server = server;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: 4096,
      perMessageDeflate: false,
      handleProtocols: (protocols) => (protocols.has(STREAM_PROTOCOL) ? STREAM_PROTOCOL : false),
    });
    this.upgradeListener = (req, socket, head) => {
      const path = (req.url ?? '').split('?')[0];
      if (path !== STREAM_PATH) {
        socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n', () => socket.destroy());
        return;
      }
      this.onUpgrade(req, socket, head).catch((err) => {
        this.d.log('error', `event stream upgrade: ${err instanceof Error ? err.message : String(err)}`);
        if (!socket.destroyed) httpError(socket, 500, 'Internal Server Error', 'internal_error', 'internal error');
      });
    };
    server.on('upgrade', this.upgradeListener);
    this.unsubscribe = this.d.bus.onNudge((appId) => {
      for (const c of this.conns) if (c.appId === appId) void this.pump(c);
    });
    const tick = Math.max(20, Math.min(this.d.options.pollMs, this.d.options.tokenRecheckMs, this.d.options.heartbeatMs));
    this.timer = setInterval(() => void this.tickAll(), tick);
    this.timer.unref();
  }

  /** Phase 11: resolves the event filter of a token binding. Without it, bound tokens are refused (fail closed). */
  useBindingFilter(fn: (auth: StreamAuth) => Promise<StreamFilter | null>): void {
    this.bindingFilter = fn;
  }

  status(): { connections: number; byApp: Record<string, number> } {
    const byApp: Record<string, number> = {};
    for (const c of this.conns) byApp[c.appId] = (byApp[c.appId] ?? 0) + 1;
    return { connections: this.conns.size, byApp };
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.server && this.upgradeListener) this.server.off('upgrade', this.upgradeListener);
    this.upgradeListener = null;
    this.server = null;
    const closed = [...this.conns].map((c) => this.closeConn(c, CLOSE.shutdown, 'server shutting down'));
    await Promise.allSettled(closed);
    await new Promise<void>((resolve) => (this.wss ? this.wss.close(() => resolve()) : resolve()));
    this.wss = null;
  }

  // ---------------------------------------------------------------------------- upgrade

  private readonly pending = new Map<string, number>();
  private pendingTotal = 0;

  private tokenFrom(req: IncomingMessage): string | null {
    const h = /^Bearer ([A-Za-z0-9_-]{1,200})$/.exec(String(req.headers.authorization ?? ''));
    if (h) return h[1]!;
    const protocols = String(req.headers['sec-websocket-protocol'] ?? '')
      .split(',')
      .map((s) => s.trim());
    for (const p of protocols) {
      const m = /^bz\.bearer\.([A-Za-z0-9_-]{1,200})$/.exec(p);
      if (m) return m[1]!;
    }
    return null;
  }

  private async onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const o = this.d.options;
    const token = this.tokenFrom(req);
    if (!token) return httpError(socket, 401, 'Unauthorized', 'unauthenticated', 'bearer token required', { 'WWW-Authenticate': 'Bearer realm="betazen"' });
    let auth;
    try {
      auth = await this.d.apps.authenticate(token);
    } catch (err) {
      if (err instanceof AppError) return httpError(socket, 401, 'Unauthorized', 'invalid_token', 'invalid or expired token', { 'WWW-Authenticate': 'Bearer realm="betazen", error="invalid_token"' });
      throw err;
    }
    // D13: per-application IP allow-list (same client address rule as the REST guard: loopback proxy hops only).
    const clientIp = clientIpOfRaw(req);
    if (!(await this.d.apps.checkIp(auth.app, clientIp, { surface: 'stream', key: `stream:${auth.tokenId}` }))) return httpError(socket, 403, 'Forbidden', 'ip_not_allowed', 'requests from this address are not allowed for this application');
    if (!(auth.scopes as string[]).includes(STREAM_SCOPE)) return httpError(socket, 403, 'Forbidden', 'insufficient_scope', `this token lacks the ${STREAM_SCOPE} scope`);
    // Phase 11: a token bound to an agency, workstation or voice account only receives events of its own tenants.
    let filter: StreamFilter | null = null;
    if (auth.binding && !this.bindingFilter) return httpError(socket, 403, 'Forbidden', 'binding_not_allowed', 'a bound token cannot use the event stream');
    if (this.bindingFilter) {
      try {
        filter = await this.bindingFilter({ app: auth.app, binding: auth.binding ?? null });
      } catch (err) {
        if (typeof err === 'object' && err !== null && (err as { status?: unknown }).status === 403) return httpError(socket, 403, 'Forbidden', String((err as { code?: unknown }).code ?? 'binding_not_allowed'), err instanceof Error ? err.message : 'not allowed');
        throw err;
      }
    }
    const url = new URL(req.url ?? '', 'http://localhost');
    const cursorRaw = url.searchParams.get('cursor');
    if (cursorRaw !== null && !/^\d{1,15}$/.test(cursorRaw)) return httpError(socket, 400, 'Bad Request', 'validation_failed', 'cursor must be a non-negative integer');
    const types = parseTypes(url.searchParams.get('types'));
    if (types === 'invalid') return httpError(socket, 400, 'Bad Request', 'validation_failed', 'types must be a comma-separated list of event names (a trailing .* is allowed)');
    // Pending upgrades count: the slot is taken before the next await and released when the connection is registered or fails.
    const perApp = [...this.conns].filter((c) => c.appId === auth.app._id).length + (this.pending.get(auth.app._id) ?? 0);
    if (perApp >= o.maxPerApp) return httpError(socket, 429, 'Too Many Requests', 'rate_limited', `at most ${o.maxPerApp} event streams per application`, { 'Retry-After': '5' });
    if (this.conns.size + this.pendingTotal >= o.maxTotal) return httpError(socket, 503, 'Service Unavailable', 'unavailable', 'too many event streams', { 'Retry-After': '5' });
    const appId = auth.app._id;
    this.pending.set(appId, (this.pending.get(appId) ?? 0) + 1);
    this.pendingTotal++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.pendingTotal--;
      const n = (this.pending.get(appId) ?? 1) - 1;
      if (n <= 0) this.pending.delete(appId);
      else this.pending.set(appId, n);
    };
    socket.once('close', release);
    try {
      const tokenDoc = await this.d.store.col<{ _id: string; expires_at: Date }>('app_access_tokens').findOne({ _id: auth.tokenId }, { projection: { expires_at: 1 } });
      if (socket.destroyed || !this.wss) return release();
      const cursor = cursorRaw === null ? null : Number(cursorRaw);
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        void this.onConnection(ws, { appId, tokenId: auth.tokenId, token, expiresAt: tokenDoc?.expires_at ?? null, types, cursor, filter, ip: clientIp });
        release(); // the connection is registered synchronously by onConnection
      });
    } catch (err) {
      release();
      throw err;
    }
  }

  // ---------------------------------------------------------------------------- connection

  private async latest(appId: string): Promise<number> {
    const c = await this.d.store.col<{ _id: string; seq: number }>('counters').findOne({ _id: `webhook_seq:${appId}` });
    return c?.seq ?? 0;
  }

  private async oldest(appId: string): Promise<number | null> {
    const r = await this.d.store.col<OutboxDoc>(OUTBOX).findOne({ app_id: appId }, { sort: { sequence: 1 }, projection: { sequence: 1 } });
    return r ? r.sequence : null;
  }

  private async onConnection(ws: WebSocket, p: { appId: string; tokenId: string; token: string; expiresAt: Date | null; types: string[] | null; cursor: number | null; filter: StreamFilter | null; ip: string | null }): Promise<void> {
    const o = this.d.options;
    const nowMs = Date.now();
    const conn: Conn = {
      ws,
      appId: p.appId,
      tokenId: p.tokenId,
      token: p.token,
      expiresAt: p.expiresAt,
      types: p.types,
      lastSent: 0,
      sent: 0,
      busy: false,
      again: false,
      paused: false,
      overSince: null,
      lastPong: nowMs,
      nextHeartbeat: nowMs + o.heartbeatMs,
      nextRecheck: nowMs + o.tokenRecheckMs,
      closing: false,
      ready: false,
      closeReason: null,
      filter: p.filter,
      ip: p.ip,
    };
    this.conns.add(conn);
    ws.on('pong', () => (conn.lastPong = Date.now()));
    ws.on('message', () => (conn.lastPong = Date.now())); // client frames are ignored
    ws.on('error', () => undefined);
    ws.on('close', (code) => {
      this.conns.delete(conn);
      void this.d.audit
        .append({ actorType: 'application', actorId: conn.appId, action: 'events.stream_closed', targetType: 'application', targetId: conn.appId, result: 'success', details: { code, sent: conn.sent, reason: conn.closeReason } })
        .catch(() => undefined);
    });
    try {
      const [latest, oldest] = await Promise.all([this.latest(p.appId), this.oldest(p.appId)]);
      const oldestSeq = oldest ?? latest + 1;
      await this.d.audit.append({
        actorType: 'application',
        actorId: p.appId,
        action: 'events.stream_connected',
        targetType: 'application',
        targetId: p.appId,
        result: 'success',
        details: { cursor: p.cursor, types: p.types },
      });
      if (p.cursor !== null && p.cursor > latest) return void (await this.closeConn(conn, CLOSE.invalidCursor, 'invalid_cursor'));
      if (p.cursor !== null && p.cursor < oldestSeq - 1) {
        this.send(conn, JSON.stringify({ type: 'resync_required', oldestSequence: oldestSeq }));
        return void (await this.closeConn(conn, CLOSE.resync, 'resync_required'));
      }
      this.send(conn, JSON.stringify({ type: 'ready', latestSequence: latest, oldestSequence: oldestSeq, resumedFrom: p.cursor }));
      conn.lastSent = p.cursor ?? latest;
      conn.ready = true;
      await this.pump(conn);
    } catch (err) {
      this.d.log('warn', `event stream connect: ${err instanceof Error ? err.message : String(err)}`);
      await this.closeConn(conn, 1011, 'internal_error');
    }
  }

  private send(c: Conn, frame: string): void {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(frame);
  }

  /** Sends every stored event after lastSent, in order, until the socket applies back-pressure. */
  private async pump(c: Conn): Promise<void> {
    if (c.closing || !c.ready) return;
    if (c.busy) {
      c.again = true;
      return;
    }
    c.busy = true;
    const o = this.d.options;
    try {
      do {
        c.again = false;
        if (c.paused && c.ws.bufferedAmount < o.lowWaterBytes) {
          c.paused = false;
          c.overSince = null;
        }
        if (c.paused) break;
        const rows = await this.d.store
          .col<OutboxDoc>(OUTBOX)
          .find({ app_id: c.appId, sequence: { $gt: c.lastSent } }, { sort: { sequence: 1 }, limit: o.batch, projection: { sequence: 1, type: 1, body: 1 } })
          .toArray();
        let sent = 0;
        for (const r of rows) {
          if (c.closing) break;
          if (c.ws.bufferedAmount > o.highWaterBytes) {
            c.paused = true;
            c.overSince ??= Date.now();
            break;
          }
          c.lastSent = r.sequence; // filtered rows advance the position too
          if (!matches(c.types, r.type)) continue;
          if (c.filter) {
            let env: { tenantId: string | null; data: Record<string, unknown> };
            try {
              env = JSON.parse(r.body) as { tenantId: string | null; data: Record<string, unknown> };
            } catch {
              continue; // an unreadable event is never sent to a bound token
            }
            if (!c.filter(env)) continue;
          }
          this.send(c, `{"type":"event","sequence":${r.sequence},"event":${r.body}}`);
          c.sent++;
          sent++;
        }
        if (sent > 0) this.d.usage.recordStreamEvents(c.appId, sent);
        if (c.ws.bufferedAmount > o.hardLimitBytes) {
          await this.closeConn(c, CLOSE.slow, 'consumer_too_slow');
          return;
        }
        if (rows.length === o.batch && !c.paused) c.again = true;
      } while (c.again && !c.closing);
    } catch (err) {
      this.d.log('warn', `event stream pump: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      c.busy = false;
    }
  }

  private async tickAll(): Promise<void> {
    const o = this.d.options;
    const nowMs = Date.now();
    const now = this.d.now();
    for (const c of [...this.conns]) {
      if (c.closing) continue;
      if (c.ws.readyState !== c.ws.OPEN) continue;
      if (c.expiresAt && c.expiresAt.getTime() <= now.getTime()) {
        void this.closeConn(c, CLOSE.tokenInvalid, 'token_expired');
        continue;
      }
      if (nowMs - c.lastPong > o.pongTimeoutMs) {
        c.closing = true;
        c.ws.terminate();
        continue;
      }
      if (c.overSince !== null && nowMs - c.overSince > o.slowCloseMs) {
        void this.closeConn(c, CLOSE.slow, 'consumer_too_slow');
        continue;
      }
      if (nowMs >= c.nextHeartbeat) {
        c.nextHeartbeat = nowMs + o.heartbeatMs;
        c.ws.ping();
        this.send(c, JSON.stringify({ type: 'heartbeat', at: now.toISOString(), latestSequence: await this.latest(c.appId).catch(() => c.lastSent) }));
      }
      if (nowMs >= c.nextRecheck) {
        c.nextRecheck = nowMs + o.tokenRecheckMs;
        // Revoking a credential, disabling the application or removing the scope deletes or empties the token.
        const ok = await this.d.apps
          .authenticate(c.token)
          .then(async (a) => {
            if (this.bindingFilter) c.filter = await this.bindingFilter({ app: a.app, binding: a.binding ?? null }); // Phase 11: mapping changes narrow the stream; a profile that now requires binding throws 403 (stream closed)
            return (a.scopes as string[]).includes(STREAM_SCOPE) && ipAllowed(a.app.allowed_cidrs, c.ip);
          })
          .catch((err) => !(err instanceof AppError) && (err as { status?: unknown } | null)?.status !== 403); // a database error keeps the stream; the next recheck tries again
        if (!ok) {
          void this.closeConn(c, CLOSE.tokenInvalid, 'token_invalid');
          continue;
        }
      }
      void this.pump(c);
    }
  }

  private closeConn(c: Conn, code: number, reason: string): Promise<void> {
    if (c.closing && c.ws.readyState === c.ws.CLOSED) return Promise.resolve();
    c.closing = true;
    c.closeReason ??= reason;
    return new Promise<void>((resolve) => {
      if (c.ws.readyState === c.ws.CLOSED) return resolve();
      c.ws.once('close', () => resolve());
      try {
        c.ws.close(code, reason);
      } catch {
        c.ws.terminate();
      }
      // A peer that never answers the close handshake is cut after a short grace period.
      setTimeout(() => {
        if (c.ws.readyState !== c.ws.CLOSED) c.ws.terminate();
      }, 2000).unref();
    });
  }
}
