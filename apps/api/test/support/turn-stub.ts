import { createHmac, randomBytes } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';
import { buildMessage, encodeXorAddress, longTermKey, parseMessage } from '../../src/rtc/turn-probe';

/**
 * A UDP STUN/TURN server stand-in speaking the real wire format: Binding, Allocate (401 challenge, then long-term
 * credential check with MESSAGE-INTEGRITY and REST-style username/password) and Refresh. Used to test the probe and the
 * TURN credential algorithm against an independent verifier that knows only the shared secret.
 */
export interface TurnStub {
  port: number;
  /** Allocations granted, refreshed with lifetime 0 (released) and requests refused for bad credentials. */
  stats: { allocated: number; released: number; refused: number; unauthenticated: number };
  close(): Promise<void>;
}

const A_USERNAME = 0x0006;
const A_MI = 0x0008;
const A_ERROR = 0x0009;
const A_LIFETIME = 0x000d;
const A_REALM = 0x0014;
const A_NONCE = 0x0015;
const A_RELAYED = 0x0016;
const A_MAPPED = 0x0020;

function attr(type: number, value: Buffer): Buffer {
  const h = Buffer.alloc(4);
  h.writeUInt16BE(type, 0);
  h.writeUInt16BE(value.length, 2);
  return Buffer.concat([h, value, Buffer.alloc((4 - (value.length % 4)) % 4)]);
}

function errorAttr(code: number, text: string): Buffer {
  const v = Buffer.alloc(4);
  v[2] = Math.floor(code / 100);
  v[3] = code % 100;
  return attr(A_ERROR, Buffer.concat([v, Buffer.from(text)]));
}

/** Verifies MESSAGE-INTEGRITY the way a server does: recompute over the bytes before the attribute with the length adjusted. */
function integrityOk(buf: Buffer, key: Buffer): boolean {
  let off = 20;
  while (off + 4 <= buf.length) {
    const t = buf.readUInt16BE(off);
    const l = buf.readUInt16BE(off + 2);
    if (t === A_MI) {
      const head = Buffer.from(buf.subarray(0, off));
      head.writeUInt16BE(off - 20 + 24, 2);
      const mac = createHmac('sha1', key).update(head).digest();
      return mac.equals(buf.subarray(off + 4, off + 4 + 20));
    }
    off += 4 + l + ((4 - (l % 4)) % 4);
  }
  return false;
}

export async function startTurnStub(opts: { secret: string; realm?: string; now?: () => number; relayed?: { ip: string; port: number } }): Promise<TurnStub> {
  const realm = opts.realm ?? 'betazen';
  const now = opts.now ?? (() => Date.now());
  const relayed = opts.relayed ?? { ip: '127.0.0.1', port: 49160 };
  const stats = { allocated: 0, released: 0, refused: 0, unauthenticated: 0 };
  const nonces = new Set<string>();
  const sock: Socket = createSocket('udp4');
  const reply = (to: { port: number; address: string }, m: Buffer) => sock.send(m, to.port, to.address);

  sock.on('message', (data, rinfo) => {
    const m = parseMessage(data);
    if (!m) return;
    if (m.type === 0x0001) {
      reply(rinfo, buildMessage(0x0101, m.txid, [attr(A_MAPPED, encodeXorAddress(rinfo.address, rinfo.port))]));
      return;
    }
    if (m.type !== 0x0003 && m.type !== 0x0004) return;
    const errType = m.type === 0x0003 ? 0x0113 : 0x0114;
    const username = m.attrs.get(A_USERNAME)?.toString('utf8');
    const nonce = m.attrs.get(A_NONCE)?.toString('utf8');
    if (!username || !nonce || !m.attrs.has(A_MI)) {
      stats.unauthenticated++;
      const n = randomBytes(8).toString('hex');
      nonces.add(n);
      reply(rinfo, buildMessage(errType, m.txid, [errorAttr(401, 'Unauthorized'), attr(A_REALM, Buffer.from(realm)), attr(A_NONCE, Buffer.from(n))]));
      return;
    }
    // REST credential: username "<expiry>:<tag>", password base64(HMAC-SHA1(secret, username)).
    const expiry = Number(username.split(':')[0]);
    const password = createHmac('sha1', opts.secret).update(username).digest('base64');
    const good = nonces.has(nonce) && Number.isFinite(expiry) && expiry * 1000 > now() && integrityOk(data, longTermKey(username, realm, password));
    if (!good) {
      stats.refused++;
      reply(rinfo, buildMessage(errType, m.txid, [errorAttr(401, 'Unauthorized'), attr(A_REALM, Buffer.from(realm)), attr(A_NONCE, Buffer.from(nonce))]));
      return;
    }
    if (m.type === 0x0003) {
      stats.allocated++;
      reply(rinfo, buildMessage(0x0103, m.txid, [attr(A_RELAYED, encodeXorAddress(relayed.ip, relayed.port)), attr(A_LIFETIME, Buffer.from([0, 0, 0x0e, 0x10]))]));
    } else {
      if ((m.attrs.get(A_LIFETIME)?.readUInt32BE(0) ?? 1) === 0) stats.released++;
      reply(rinfo, buildMessage(0x0104, m.txid, [attr(A_LIFETIME, Buffer.alloc(4))]));
    }
  });
  await new Promise<void>((resolve) => sock.bind(0, '127.0.0.1', resolve));
  return {
    port: sock.address().port,
    stats,
    close: () => new Promise<void>((resolve) => sock.close(() => resolve())),
  };
}
