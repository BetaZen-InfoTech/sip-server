import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';
import { WebSocket } from 'ws';

/**
 * Real network probes for the WebRTC stack (no mocked results): a STUN Binding request, a full authenticated TURN
 * allocation (RFC 8656 long-term credentials, as coturn `use-auth-secret` expects) and a WebSocket upgrade with the
 * `sip` subprotocol. Each probe returns a result instead of throwing.
 */
export interface ProbeResult {
  ok: boolean | null;
  detail: string;
  ms: number | null;
}

const MAGIC = 0x2112a442;
const BINDING_REQUEST = 0x0001;
const BINDING_SUCCESS = 0x0101;
const ALLOCATE_REQUEST = 0x0003;
const ALLOCATE_SUCCESS = 0x0103;
const ALLOCATE_ERROR = 0x0113;
const REFRESH_REQUEST = 0x0004;

const A_USERNAME = 0x0006;
const A_MESSAGE_INTEGRITY = 0x0008;
const A_ERROR_CODE = 0x0009;
const A_LIFETIME = 0x000d;
const A_REALM = 0x0014;
const A_NONCE = 0x0015;
const A_XOR_RELAYED = 0x0016;
const A_REQUESTED_TRANSPORT = 0x0019;
const A_XOR_MAPPED = 0x0020;

export interface StunMessage {
  type: number;
  txid: Buffer;
  attrs: Map<number, Buffer>;
}

function attr(type: number, value: Buffer): Buffer {
  const pad = (4 - (value.length % 4)) % 4;
  const h = Buffer.alloc(4);
  h.writeUInt16BE(type, 0);
  h.writeUInt16BE(value.length, 2);
  return Buffer.concat([h, value, Buffer.alloc(pad)]);
}

function header(type: number, bodyLen: number, txid: Buffer): Buffer {
  const h = Buffer.alloc(20);
  h.writeUInt16BE(type, 0);
  h.writeUInt16BE(bodyLen, 2);
  h.writeUInt32BE(MAGIC, 4);
  txid.copy(h, 8);
  return h;
}

export function buildMessage(type: number, txid: Buffer, attrs: Buffer[] = []): Buffer {
  const body = Buffer.concat(attrs);
  return Buffer.concat([header(type, body.length, txid), body]);
}

/** Long-term credential key and MESSAGE-INTEGRITY (RFC 8489 §14.5): HMAC-SHA1 over the message up to the attribute. */
export function longTermKey(username: string, realm: string, password: string): Buffer {
  return createHash('md5').update(`${username}:${realm}:${password}`).digest();
}

export function withIntegrity(type: number, txid: Buffer, attrs: Buffer[], key: Buffer): Buffer {
  const body = Buffer.concat(attrs);
  // The length field counts the MESSAGE-INTEGRITY attribute (24 bytes) itself.
  const head = header(type, body.length + 24, txid);
  const mac = createHmac('sha1', key).update(Buffer.concat([head, body])).digest();
  return Buffer.concat([head, body, attr(A_MESSAGE_INTEGRITY, mac)]);
}

export function parseMessage(buf: Buffer): StunMessage | null {
  if (buf.length < 20 || buf.readUInt32BE(4) !== MAGIC) return null;
  const len = buf.readUInt16BE(2);
  if (buf.length < 20 + len) return null;
  const attrs = new Map<number, Buffer>();
  let off = 20;
  while (off + 4 <= 20 + len) {
    const t = buf.readUInt16BE(off);
    const l = buf.readUInt16BE(off + 2);
    if (off + 4 + l > 20 + len) return null;
    if (!attrs.has(t)) attrs.set(t, buf.subarray(off + 4, off + 4 + l));
    off += 4 + l + ((4 - (l % 4)) % 4);
  }
  return { type: buf.readUInt16BE(0), txid: buf.subarray(8, 20), attrs };
}

export function decodeXorAddress(v: Buffer): string | null {
  if (v.length < 8 || v[1] !== 0x01) return null; // IPv4 only
  const port = v.readUInt16BE(2) ^ (MAGIC >>> 16);
  const ip = v.readUInt32BE(4) ^ MAGIC;
  return `${(ip >>> 24) & 255}.${(ip >>> 16) & 255}.${(ip >>> 8) & 255}.${ip & 255}:${port}`;
}

export function encodeXorAddress(ip: string, port: number): Buffer {
  const b = Buffer.alloc(8);
  b[1] = 0x01;
  b.writeUInt16BE(port ^ (MAGIC >>> 16), 2);
  const parts = ip.split('.').map(Number);
  b.writeUInt32BE((((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0 ^ MAGIC) >>> 0, 4);
  return b;
}

function errorCode(v: Buffer | undefined): number | null {
  return v && v.length >= 4 ? (v[2]! & 7) * 100 + v[3]! : null;
}

/** One UDP request/response exchange matched on the transaction id. */
function exchange(sock: Socket, host: string, port: number, msg: Buffer, txid: Buffer, timeoutMs: number): Promise<StunMessage> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      sock.off('message', onMessage);
      reject(new Error('no response (timeout)'));
    }, timeoutMs);
    const onMessage = (data: Buffer) => {
      const m = parseMessage(data);
      if (!m || !m.txid.equals(txid)) return;
      clearTimeout(timer);
      sock.off('message', onMessage);
      resolve(m);
    };
    sock.on('message', onMessage);
    sock.send(msg, port, host, (err) => {
      if (err) {
        clearTimeout(timer);
        sock.off('message', onMessage);
        reject(err);
      }
    });
  });
}

const elapsed = (t0: number) => Date.now() - t0;
const msg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function openSocket(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = createSocket('udp4');
    s.once('error', reject);
    s.bind(0, () => {
      s.off('error', reject);
      s.on('error', () => undefined);
      resolve(s);
    });
  });
}

export async function stunBinding(host: string, port: number, timeoutMs = 3000): Promise<ProbeResult & { mapped?: string }> {
  const t0 = Date.now();
  let sock: Socket | undefined;
  try {
    sock = await openSocket();
    const txid = randomBytes(12);
    const res = await exchange(sock, host, port, buildMessage(BINDING_REQUEST, txid), txid, timeoutMs);
    if (res.type !== BINDING_SUCCESS) return { ok: false, detail: `unexpected STUN response type 0x${res.type.toString(16)}`, ms: elapsed(t0) };
    const mapped = decodeXorAddress(res.attrs.get(A_XOR_MAPPED) ?? Buffer.alloc(0));
    return { ok: true, detail: mapped ? `STUN answered, reflexive address ${mapped}` : 'STUN answered', ms: elapsed(t0), ...(mapped ? { mapped } : {}) };
  } catch (err) {
    return { ok: false, detail: `STUN failed: ${msg(err)}`, ms: elapsed(t0) };
  } finally {
    sock?.close();
  }
}

/**
 * Allocate → 401 (REALM, NONCE) → Allocate with USERNAME/REALM/NONCE/MESSAGE-INTEGRITY → success with
 * XOR-RELAYED-ADDRESS → Refresh(lifetime=0) to release the allocation. UDP only.
 */
export async function turnAllocate(host: string, port: number, username: string, password: string, timeoutMs = 4000): Promise<ProbeResult & { relayed?: string }> {
  const t0 = Date.now();
  let sock: Socket | undefined;
  try {
    sock = await openSocket();
    const transport = attr(A_REQUESTED_TRANSPORT, Buffer.from([17, 0, 0, 0]));
    const tx1 = randomBytes(12);
    const first = await exchange(sock, host, port, buildMessage(ALLOCATE_REQUEST, tx1, [transport]), tx1, timeoutMs);
    if (first.type === ALLOCATE_SUCCESS) return { ok: false, detail: 'the TURN server allocated without authentication (open relay)', ms: elapsed(t0) };
    if (first.type !== ALLOCATE_ERROR || errorCode(first.attrs.get(A_ERROR_CODE)) !== 401) {
      return { ok: false, detail: `expected a 401 challenge, got ${first.type === ALLOCATE_ERROR ? `error ${errorCode(first.attrs.get(A_ERROR_CODE))}` : `type 0x${first.type.toString(16)}`}`, ms: elapsed(t0) };
    }
    const realm = first.attrs.get(A_REALM);
    const nonce = first.attrs.get(A_NONCE);
    if (!realm || !nonce) return { ok: false, detail: 'the 401 challenge has no REALM/NONCE', ms: elapsed(t0) };
    const key = longTermKey(username, realm.toString('utf8'), password);
    const auth = [attr(A_USERNAME, Buffer.from(username)), attr(A_REALM, realm), attr(A_NONCE, nonce)];
    const tx2 = randomBytes(12);
    const second = await exchange(sock, host, port, withIntegrity(ALLOCATE_REQUEST, tx2, [transport, ...auth], key), tx2, timeoutMs);
    if (second.type === ALLOCATE_ERROR) return { ok: false, detail: `allocation refused: TURN error ${errorCode(second.attrs.get(A_ERROR_CODE)) ?? '?'}`, ms: elapsed(t0) };
    if (second.type !== ALLOCATE_SUCCESS) return { ok: false, detail: `unexpected TURN response type 0x${second.type.toString(16)}`, ms: elapsed(t0) };
    const relayed = decodeXorAddress(second.attrs.get(A_XOR_RELAYED) ?? Buffer.alloc(0));
    const ms = elapsed(t0);
    // Release the allocation (best effort; it also expires on its own).
    const tx3 = randomBytes(12);
    const life = Buffer.alloc(4);
    await exchange(sock, host, port, withIntegrity(REFRESH_REQUEST, tx3, [attr(A_LIFETIME, life), ...auth], key), tx3, 1500).catch(() => undefined);
    return { ok: !!relayed, detail: relayed ? `TURN allocation succeeded, relay address ${relayed}` : 'TURN success without a relay address', ms, ...(relayed ? { relayed } : {}) };
  } catch (err) {
    return { ok: false, detail: `TURN failed: ${msg(err)}`, ms: elapsed(t0) };
  } finally {
    sock?.close();
  }
}

/** WebSocket upgrade with subprotocol `sip`; closes right after the handshake. */
export function wsUpgrade(url: string, opts: { servername?: string; rejectUnauthorized?: boolean; headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<ProbeResult> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: ProbeResult) => {
      if (done) return;
      done = true;
      resolve({ ...r, ms: elapsed(t0) });
    };
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, 'sip', {
        handshakeTimeout: opts.timeoutMs ?? 4000,
        rejectUnauthorized: opts.rejectUnauthorized ?? true,
        ...(opts.servername ? { servername: opts.servername } : {}),
        ...(opts.headers ? { headers: opts.headers } : {}),
      });
    } catch (err) {
      finish({ ok: false, detail: `WebSocket failed: ${msg(err)}`, ms: null });
      return;
    }
    ws.once('open', () => {
      const proto = ws.protocol;
      finish(proto === 'sip' ? { ok: true, detail: 'WebSocket upgraded with subprotocol sip', ms: null } : { ok: false, detail: `WebSocket upgraded without the sip subprotocol (${proto || 'none'})`, ms: null });
      ws.terminate();
    });
    ws.once('unexpected-response', (_req, res) => {
      finish({ ok: false, detail: `WebSocket upgrade refused: HTTP ${res.statusCode ?? '?'}`, ms: null });
      res.resume();
      ws.terminate();
    });
    ws.once('error', (err) => {
      finish({ ok: false, detail: `WebSocket failed: ${msg(err)}`, ms: null });
      ws.terminate();
    });
  });
}
