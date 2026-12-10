import type { EventEnvelope } from './webhooks.ts';

export interface EventsOptions {
  /** Returns a valid access token; called on every (re)connect. */
  getToken: () => Promise<string>;
  /** WebSocket URL, e.g. wss://sip-events.example.com/v1/events. */
  url: string;
  onEvent: (e: EventEnvelope) => void;
  /** The server could not replay from the cursor: re-read state through the REST API. */
  onResync?: () => void;
  onError?: (err: unknown) => void;
  /** Resume after this event sequence. */
  cursor?: number;
  /** Replace the WebSocket implementation (tests, older runtimes). */
  WebSocketImpl?: new (url: string, protocols?: string | string[]) => WebSocketLike;
  /** Reconnect delays in ms, doubled up to maxDelayMs. */
  baseDelayMs?: number;
  maxDelayMs?: number;
}

export interface WebSocketLike {
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  close(code?: number, reason?: string): void;
}

export interface EventsConnection {
  close(): void;
  /** Highest sequence delivered so far. */
  readonly cursor: number | undefined;
}

/**
 * Connects to the event stream with the token carried in a subprotocol (never in the URL),
 * reconnects with backoff, resumes from the last delivered sequence and refreshes the token
 * after a 4401 close.
 */
export function connectEvents(o: EventsOptions): EventsConnection {
  const Impl = o.WebSocketImpl ?? (globalThis as unknown as { WebSocket: NonNullable<EventsOptions['WebSocketImpl']> }).WebSocket;
  let cursor = o.cursor;
  let closed = false;
  let ws: WebSocketLike | null = null;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const base = o.baseDelayMs ?? 500;
  const max = o.maxDelayMs ?? 30_000;

  const schedule = () => {
    if (closed) return;
    const delay = Math.min(max, base * 2 ** attempt++);
    timer = setTimeout(open, delay);
  };

  const open = async () => {
    if (closed) return;
    let token: string;
    try {
      token = await o.getToken();
    } catch (err) {
      o.onError?.(err);
      schedule();
      return;
    }
    if (closed) return;
    const u = new URL(o.url);
    if (cursor !== undefined) u.searchParams.set('cursor', String(cursor));
    const sock = new Impl(u.toString(), ['bz.events.v1', `bz.bearer.${token}`]);
    ws = sock;
    sock.onopen = () => {
      attempt = 0;
    };
    sock.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as EventEnvelope & { type?: string };
        if (msg.type === 'resync_required') {
          cursor = undefined;
          o.onResync?.();
          return;
        }
        if (msg.type === 'ready' || msg.type === 'heartbeat') return;
        if (typeof msg.sequence !== 'number') return;
        if (cursor !== undefined && msg.sequence <= cursor) return;
        cursor = msg.sequence;
        o.onEvent(msg);
      } catch (err) {
        o.onError?.(err);
      }
    };
    sock.onerror = (e) => o.onError?.(e);
    sock.onclose = (ev) => {
      if (ws === sock) ws = null;
      if (closed) return;
      // 4401: token expired or revoked; getToken() is called again on reconnect.
      // 4400/4409: the cursor is unusable; resume from the live position and tell the caller to re-read state.
      if (ev.code === 4400 || ev.code === 4409) {
        cursor = undefined;
        o.onResync?.();
      }
      schedule();
    };
  };

  void open();
  return {
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close(1000, 'client closed');
    },
    get cursor() {
      return cursor;
    },
  };
}
