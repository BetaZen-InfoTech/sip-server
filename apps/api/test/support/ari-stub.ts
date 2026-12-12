import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

/**
 * In-memory ARI for tests: HTTP + WebSocket on loopback, with channels, bridges, live and stored
 * recordings (with bytes) and sounds, plus a request log. It models only what the call runtime
 * uses; hooks stand in for the telephone network (a call arriving, an answer, a busy signal...).
 */

export interface StubChannel {
  id: string;
  name: string;
  state: string;
  caller: { name: string; number: string };
  connected: { name: string; number: string };
  dialplan: { context: string; exten: string; priority: number; app_name: string; app_data: string };
  creationtime: string;
  inStasis: boolean;
  appArgs: string[];
  muted: boolean;
  /** Channel variables and functions readable through GET /channels/{id}/variable (e.g. PJSIP_HEADER(read,X-BZ-Join)). */
  variables?: Record<string, string>;
  /** Phase 10: an originated channel enters Stasis (StasisStart) when it is answered. */
  startOnAnswer?: boolean;
  /** Phase 15: a snoop channel created by POST /channels/{id}/snoop. */
  snoop?: { of: string; spy: string; whisper: string };
}
export interface StubPlayback {
  id: string;
  channelId: string;
  media: string;
  state: 'queued' | 'playing' | 'done';
}
export type StubRoute = (req: { method: string; path: string; query: Record<string, string>; body: unknown }) => { status: number; body?: unknown } | null;
export interface StubBridge {
  id: string;
  bridge_type: string;
  channels: string[];
  moh: boolean;
}
export interface StubRecording {
  name: string;
  bridge: string;
  state: 'recording' | 'paused';
  maxDuration: number;
}
export interface LoggedRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
}

const json = (res: ServerResponse, status: number, body?: unknown) => {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
};

export class AriStub {
  readonly user = 'betazen-runtime';
  readonly password = `pw-${randomUUID().slice(0, 8)}`;
  readonly channels = new Map<string, StubChannel>();
  readonly bridges = new Map<string, StubBridge>();
  readonly live = new Map<string, StubRecording>();
  readonly stored = new Map<string, Buffer>();
  readonly requests: LoggedRequest[] = [];
  /** Phase 10: playbacks started through POST /channels/{id}/play. */
  readonly playbacks = new Map<string, StubPlayback>();
  private readonly extraRoutes: StubRoute[] = [];
  sounds: string[] = ['custom/bz-recording-notice'];
  startupTime = new Date().toISOString();
  subscriptions: string[] = [];
  /** path regex source -> status: the next matching request fails with it (once). */
  private failures: { pattern: RegExp; status: number }[] = [];
  private server!: Server;
  private wss!: WebSocketServer;
  private sockets = new Set<WebSocket>();
  private seq = 0;
  port = 0;

  static async start(): Promise<AriStub> {
    const s = new AriStub();
    await s.listen();
    return s;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}/ari`;
  }
  /** Contents of a runtime.env pointing at this stub. */
  envText(): string {
    return `ARI_URL=${this.baseUrl}\nARI_USER=${this.user}\nARI_PASSWORD=${this.password}\n`;
  }
  get socketCount(): number {
    return this.sockets.size;
  }

  private async listen(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res).catch(() => json(res, 500, { message: 'stub failure' })));
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      const url = new URL(req.url ?? '/', 'http://x');
      const key = url.searchParams.get('api_key');
      if (url.pathname !== '/ari/events' || key !== `${this.user}:${this.password}`) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.sockets.add(ws);
        ws.on('close', () => this.sockets.delete(ws));
        ws.on('error', () => undefined);
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const s of this.sockets) s.terminate();
    this.wss.close();
    this.server.closeAllConnections();
    await new Promise<void>((r) => this.server.close(() => r()));
  }

  // ------------------------------------------------------------------ test hooks

  /** Phase 10: extra routes (for example /channels/externalMedia); checked before the built-in ones. Return null to pass. */
  addRoute(fn: StubRoute): void {
    this.extraRoutes.push(fn);
  }

  /** Phase 10: a playback ends (Asterisk reports PlaybackFinished with its state). */
  finishPlayback(id: string, state: 'done' | 'failed' = 'done'): void {
    const p = this.playbacks.get(id);
    if (!p) return;
    p.state = 'done';
    const c = this.channels.get(p.channelId);
    this.emit('PlaybackFinished', { playback: { id, media_uri: p.media, state: state === 'failed' ? 'failed' : 'done', target_uri: `channel:${p.channelId}` }, ...(c ? { channel: this.chanJson(c) } : {}) });
  }

  failNext(pathPattern: RegExp, status: number): void {
    this.failures.push({ pattern: pathPattern, status });
  }

  emit(type: string, extra: Record<string, unknown> = {}): void {
    const msg = JSON.stringify({ type, application: 'bz-calls', timestamp: new Date().toISOString(), asterisk_id: 'stub', ...extra });
    for (const s of this.sockets) if (s.readyState === 1) s.send(msg);
  }

  private chanJson(c: StubChannel) {
    const { id, name, state, caller, connected, dialplan, creationtime } = c;
    return { id, name, state, caller, connected, dialplan, creationtime, language: 'en' };
  }

  /** A call arrives in the dialplan and enters Stasis (as `Stasis(bz-calls,...)` would). */
  inbound(o: { context: string; exten: string; args: string[]; caller?: string; name?: string; id?: string; variables?: Record<string, string> }): string {
    const id = o.id ?? `${Math.floor(Date.now() / 1000)}.${++this.seq}`;
    const ch: StubChannel = {
      id,
      name: o.name ?? `PJSIP/stub-${this.seq.toString(16).padStart(8, '0')}`,
      state: 'Ring',
      caller: { name: '', number: o.caller ?? '1001' },
      connected: { name: '', number: '' },
      dialplan: { context: o.context, exten: o.exten, priority: 1, app_name: 'Stasis', app_data: `bz-calls,${o.args.join(',')}` },
      creationtime: new Date().toISOString(),
      inStasis: true,
      appArgs: o.args,
      muted: false,
      ...(o.variables ? { variables: { ...o.variables } } : {}),
    };
    this.channels.set(id, ch);
    this.emit('StasisStart', { args: o.args, channel: this.chanJson(ch) });
    return id;
  }

  /** Sets a readable channel variable (a SIP header function, for instance). */
  setVariable(id: string, name: string, value: string): void {
    const c = this.channels.get(id);
    if (!c) throw new Error(`no channel ${id}`);
    (c.variables ??= {})[name] = value;
  }

  /** The same StasisStart again (a replayed event): the runtime must treat it as the same call. */
  replayStart(id: string): void {
    const c = this.channels.get(id);
    if (!c) throw new Error(`no channel ${id}`);
    this.emit('StasisStart', { args: c.appArgs, channel: this.chanJson(c) });
  }

  answer(id: string): void {
    const c = this.channels.get(id);
    if (!c) throw new Error(`no channel ${id}`);
    c.state = 'Up';
    this.emit('ChannelStateChange', { channel: this.chanJson(c) });
    if (c.startOnAnswer) {
      c.startOnAnswer = false;
      this.emit('StasisStart', { args: c.appArgs, channel: this.chanJson(c) });
    }
  }

  busy(id: string): void {
    this.hangup(id, 17);
  }

  hangup(id: string, cause = 16): void {
    const c = this.channels.get(id);
    if (!c) return;
    this.channels.delete(id);
    for (const b of this.bridges.values()) {
      if (b.channels.includes(id)) {
        b.channels = b.channels.filter((x) => x !== id);
        this.emit('ChannelLeftBridge', { bridge: this.bridgeJson(b), channel: this.chanJson(c) });
      }
    }
    this.emit('StasisEnd', { channel: this.chanJson(c) });
    this.emit('ChannelDestroyed', { cause, cause_txt: cause === 17 ? 'User busy' : 'Normal Clearing', channel: this.chanJson(c) });
  }

  dtmf(id: string, digit: string): void {
    const c = this.channels.get(id);
    if (c) this.emit('ChannelDtmfReceived', { digit, duration_ms: 100, channel: this.chanJson(c) });
  }

  dropSocket(): void {
    for (const s of this.sockets) s.terminate();
  }

  /** Asterisk restarts: every channel, bridge and live recording is gone, and the sockets drop. */
  restartAsterisk(): void {
    this.channels.clear();
    this.bridges.clear();
    this.live.clear();
    this.startupTime = new Date(Date.now() + 1000).toISOString();
    this.dropSocket();
  }

  /** Another process registered the same application: Asterisk tells us and closes the socket. */
  replaceApp(): void {
    this.emit('ApplicationReplaced', {});
    for (const s of this.sockets) s.close();
  }

  requestsMatching(method: string, re: RegExp): LoggedRequest[] {
    return this.requests.filter((r) => r.method === method && re.test(r.path));
  }

  private bridgeJson(b: StubBridge) {
    return { id: b.id, technology: 'simple_bridge', bridge_type: b.bridge_type, bridge_class: 'stasis', creator: 'Stasis', name: '', channels: b.channels };
  }

  private finishRecording(name: string, state: 'done' | 'failed' = 'done'): void {
    const r = this.live.get(name);
    if (!r) return;
    this.live.delete(name);
    this.stored.set(name, Buffer.from(`RIFF-stub-${name}`));
    this.emit('RecordingFinished', { recording: { name, format: 'wav', state, target_uri: `bridge:${r.bridge}` } });
  }

  // ------------------------------------------------------------------ HTTP

  private async readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString('utf8');
    if (!text) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private authorized(req: IncomingMessage, url: URL): boolean {
    const h = req.headers.authorization;
    if (h?.startsWith('Basic ') && Buffer.from(h.slice(6), 'base64').toString() === `${this.user}:${this.password}`) return true;
    return url.searchParams.get('api_key') === `${this.user}:${this.password}`;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!this.authorized(req, url)) return json(res, 401, { message: 'Authentication required' });
    const path = url.pathname.replace(/^\/ari/, '');
    const method = req.method ?? 'GET';
    const query = Object.fromEntries(url.searchParams.entries());
    const body = await this.readBody(req);
    this.requests.push({ method, path, query, body });
    const fail = this.failures.findIndex((f) => f.pattern.test(`${method} ${path}`));
    if (fail >= 0) {
      const [f] = this.failures.splice(fail, 1);
      return json(res, f!.status, { message: 'injected failure' });
    }
    const q = (k: string) => query[k];
    let m: RegExpExecArray | null;
    for (const r of this.extraRoutes) {
      const hit = r({ method, path, query, body });
      if (hit) return json(res, hit.status, hit.body);
    }

    if (method === 'GET' && path === '/asterisk/info') return json(res, 200, { system: { entity_id: 'stub' }, status: { startup_time: this.startupTime } });
    if (method === 'GET' && path === '/channels') return json(res, 200, [...this.channels.values()].map((c) => this.chanJson(c)));
    if (method === 'GET' && path === '/bridges') return json(res, 200, [...this.bridges.values()].map((b) => this.bridgeJson(b)));
    if (method === 'GET' && path === '/sounds') return json(res, 200, this.sounds.map((id) => ({ id, formats: [{ language: 'en', format: 'wav' }] })));
    if (method === 'GET' && path === '/endpoints/PJSIP') return json(res, 200, []);
    if ((m = /^\/endpoints\/PJSIP\/([^/]+)$/.exec(path)) && method === 'GET') {
      const ep = decodeURIComponent(m[1]!);
      return json(res, 200, { technology: 'PJSIP', resource: ep, state: this.offline.has(ep) ? 'offline' : 'online', channel_ids: [] });
    }
    if (method === 'POST' && (m = /^\/applications\/([^/]+)\/subscription$/.exec(path))) {
      this.subscriptions.push(q('eventSource') ?? '');
      return json(res, 200, { name: m[1] });
    }

    // ---- channels
    if (method === 'POST' && path === '/channels') {
      const id = q('channelId') ?? `${Date.now()}.${++this.seq}`;
      const ch: StubChannel = {
        id,
        name: `${q('endpoint') ?? 'PJSIP/x'}-${(++this.seq).toString(16).padStart(8, '0')}`,
        state: 'Ring',
        caller: { name: '', number: '' },
        connected: { name: '', number: '' },
        dialplan: { context: q('context') ?? '', exten: q('extension') ?? '', priority: 1, app_name: '', app_data: '' },
        creationtime: new Date().toISOString(),
        inStasis: false,
        appArgs: [],
        muted: false,
      };
      if (q('app')) {
        // Phase 10: a channel originated into the Stasis application enters it when answered.
        ch.inStasis = true;
        ch.appArgs = (q('appArgs') ?? '').split(',');
        ch.startOnAnswer = true;
        ch.dialplan = { ...ch.dialplan, app_name: 'Stasis', app_data: `${q('app')},${ch.appArgs.join(',')}` };
      }
      this.channels.set(id, ch);
      return json(res, 200, this.chanJson(ch));
    }
    if (method === 'POST' && path === '/channels/create') {
      const id = q('channelId') ?? `${Date.now()}.${++this.seq}`;
      if (this.channels.has(id)) return json(res, 409, { message: 'Channel exists' });
      const args = (q('appArgs') ?? '').split(',');
      const ch: StubChannel = {
        id,
        name: `${q('endpoint') ?? 'PJSIP/x'}-${(++this.seq).toString(16).padStart(8, '0')}`,
        state: 'Down',
        caller: { name: '', number: '' },
        connected: { name: '', number: '' },
        dialplan: { context: '', exten: '', priority: 1, app_name: 'Stasis', app_data: `bz-calls,${args.join(',')}` },
        creationtime: new Date().toISOString(),
        inStasis: true,
        appArgs: args,
        muted: false,
      };
      this.channels.set(id, ch);
      this.emit('StasisStart', { args, channel: this.chanJson(ch) });
      return json(res, 200, this.chanJson(ch));
    }
    if ((m = /^\/channels\/([^/]+)(?:\/([a-zA-Z]+))?$/.exec(path))) {
      const id = decodeURIComponent(m[1]!);
      const sub = m[2];
      const c = this.channels.get(id);
      if (!c) return json(res, 404, { message: 'Channel not found' });
      if (!sub && method === 'GET') return json(res, 200, this.chanJson(c));
      if (!sub && method === 'DELETE') {
        this.hangup(id, q('reason_code') ? Number(q('reason_code')) : 16);
        return json(res, 204);
      }
      if (sub === 'ring' && method === 'POST') return json(res, 204);
      if (sub === 'answer' && method === 'POST') {
        c.state = 'Up';
        return json(res, 204);
      }
      if (sub === 'continue' && method === 'POST') {
        c.inStasis = false;
        this.emit('StasisEnd', { channel: this.chanJson(c) });
        return json(res, 204);
      }
      if (sub === 'dial' && method === 'POST') {
        c.state = 'Ringing';
        this.emit('ChannelStateChange', { channel: this.chanJson(c) });
        return json(res, 204);
      }
      if (sub === 'variable' && method === 'GET') {
        const v = c.variables?.[q('variable') ?? ''];
        return v === undefined ? json(res, 404, { message: 'Provided variable was not found' }) : json(res, 200, { value: v });
      }
      if (sub === 'dtmf' && method === 'POST') return json(res, 204);
      if (sub === 'snoop' && method === 'POST') {
        // Phase 15: a snoop channel enters the Stasis application at once.
        const sid = q('snoopId') ?? `${Date.now()}.${++this.seq}`;
        if (this.channels.has(sid)) return json(res, 409, { message: 'Channel exists' });
        const args = (q('appArgs') ?? '').split(',');
        const sn: StubChannel = {
          id: sid,
          name: `Snoop/${id}-${(++this.seq).toString(16).padStart(8, '0')}`,
          state: 'Up',
          caller: { name: '', number: '' },
          connected: { name: '', number: '' },
          dialplan: { context: '', exten: '', priority: 1, app_name: 'Stasis', app_data: `${q('app') ?? 'bz-calls'},${args.join(',')}` },
          creationtime: new Date().toISOString(),
          inStasis: true,
          appArgs: args,
          muted: false,
          snoop: { of: id, spy: q('spy') ?? 'none', whisper: q('whisper') ?? 'none' },
        };
        this.channels.set(sid, sn);
        this.emit('StasisStart', { args, channel: this.chanJson(sn) });
        return json(res, 200, this.chanJson(sn));
      }
      if (sub === 'play' && method === 'POST') {
        const pid = q('playbackId') ?? randomUUID();
        this.playbacks.set(pid, { id: pid, channelId: id, media: q('media') ?? '', state: 'playing' });
        this.emit('PlaybackStarted', { playback: { id: pid, media_uri: q('media'), state: 'playing', target_uri: `channel:${id}` }, channel: this.chanJson(c) });
        return json(res, 201, { id: pid, media_uri: q('media'), state: 'playing', target_uri: `channel:${id}` });
      }
      if (sub === 'mute') {
        c.muted = method === 'POST';
        return json(res, 204);
      }
    }

    // ---- playbacks (Phase 10)
    if ((m = /^\/playbacks\/([^/]+)$/.exec(path)) && method === 'DELETE') {
      const pid = decodeURIComponent(m[1]!);
      if (!this.playbacks.has(pid) || this.playbacks.get(pid)!.state === 'done') return json(res, 404, { message: 'Playback not found' });
      this.finishPlayback(pid, 'done');
      return json(res, 204);
    }

    // ---- bridges
    if (method === 'POST' && path === '/bridges') {
      const id = q('bridgeId') ?? randomUUID();
      if (this.bridges.has(id)) return json(res, 409, { message: 'Bridge exists' });
      const b: StubBridge = { id, bridge_type: q('type') ?? 'mixing', channels: [], moh: false };
      this.bridges.set(id, b);
      return json(res, 200, this.bridgeJson(b));
    }
    if ((m = /^\/bridges\/([^/]+)(?:\/([a-zA-Z]+))?$/.exec(path))) {
      const id = decodeURIComponent(m[1]!);
      const sub = m[2];
      const b = this.bridges.get(id);
      if (!b) return json(res, 404, { message: 'Bridge not found' });
      if (!sub && method === 'GET') return json(res, 200, this.bridgeJson(b));
      if (!sub && method === 'DELETE') {
        for (const name of [...this.live.keys()]) if (this.live.get(name)!.bridge === id) this.finishRecording(name);
        this.bridges.delete(id);
        this.emit('BridgeDestroyed', { bridge: this.bridgeJson(b) });
        return json(res, 204);
      }
      if (sub === 'addChannel' && method === 'POST') {
        for (const chId of (q('channel') ?? '').split(',')) {
          const c = this.channels.get(chId);
          if (!c) return json(res, 404, { message: 'Channel not found' });
          for (const other of this.bridges.values()) other.channels = other.channels.filter((x) => x !== chId);
          b.channels.push(chId);
          this.emit('ChannelEnteredBridge', { bridge: this.bridgeJson(b), channel: this.chanJson(c) });
        }
        return json(res, 204);
      }
      if (sub === 'removeChannel' && method === 'POST') {
        const chId = q('channel') ?? '';
        if (!b.channels.includes(chId)) return json(res, 422, { message: 'Channel not in this bridge' });
        b.channels = b.channels.filter((x) => x !== chId);
        const c = this.channels.get(chId);
        if (c) this.emit('ChannelLeftBridge', { bridge: this.bridgeJson(b), channel: this.chanJson(c) });
        return json(res, 204);
      }
      if (sub === 'moh') {
        b.moh = method === 'POST';
        return json(res, method === 'POST' ? 204 : 204);
      }
      if (sub === 'play' && method === 'POST') return json(res, 201, { id: randomUUID(), media_uri: q('media'), state: 'queued' });
      if (sub === 'record' && method === 'POST') {
        const name = q('name') ?? '';
        if (this.live.has(name) || this.stored.has(name)) return json(res, 409, { message: 'Recording already exists' });
        this.live.set(name, { name, bridge: id, state: 'recording', maxDuration: Number(q('maxDurationSeconds') ?? 0) });
        return json(res, 201, { name, format: q('format'), state: 'recording', target_uri: `bridge:${id}` });
      }
    }

    // ---- recordings
    if ((m = /^\/recordings\/live\/([^/]+)\/(pause|stop)$/.exec(path))) {
      const name = decodeURIComponent(m[1]!);
      const r = this.live.get(name);
      if (!r) return json(res, 404, { message: 'Recording not found' });
      if (m[2] === 'pause') {
        if (method === 'POST') r.state = 'paused';
        else if (method === 'DELETE') r.state = 'recording';
        return json(res, 204);
      }
      if (m[2] === 'stop' && method === 'POST') {
        this.finishRecording(name);
        return json(res, 204);
      }
    }
    if ((m = /^\/recordings\/stored\/([^/]+)(\/file)?$/.exec(path))) {
      const name = decodeURIComponent(m[1]!);
      const data = this.stored.get(name);
      if (!data) return json(res, 404, { message: 'Recording not found' });
      if (m[2] && method === 'GET') {
        res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': data.length }).end(data);
        return;
      }
      if (!m[2] && method === 'DELETE') {
        this.stored.delete(name);
        return json(res, 204);
      }
    }
    json(res, 404, { message: 'stub: not implemented' });
  }

  /** Endpoint usernames the stub reports offline. */
  readonly offline = new Set<string>();
}
