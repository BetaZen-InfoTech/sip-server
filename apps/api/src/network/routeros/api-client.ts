import { connect as tlsConnect, type TLSSocket } from 'node:tls';
import { NetError } from '../contracts';

/**
 * Read-only RouterOS API-SSL client (ADR-72). Only the commands in READ_ONLY_COMMANDS can be sent;
 * credentials are sent only to a server whose certificate matches the pinned SHA-256 fingerprint.
 */

export const READ_ONLY_COMMANDS = [
  '/system/resource/print',
  '/system/routerboard/print',
  '/interface/print',
  '/interface/bridge/print',
  '/interface/bridge/port/print',
  '/interface/bridge/vlan/print',
  '/interface/wireguard/peers/print',
  '/ip/address/print',
  '/ip/route/print',
] as const;
export type ReadOnlyCommand = (typeof READ_ONLY_COMMANDS)[number];

const MAX_REPLY = 1024 * 1024;
const TIMEOUT_MS = 10_000;

export function encodeLength(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  if (n < 0x4000) return Buffer.from([(n >> 8) | 0x80, n & 0xff]);
  if (n < 0x200000) return Buffer.from([(n >> 16) | 0xc0, (n >> 8) & 0xff, n & 0xff]);
  if (n < 0x10000000) return Buffer.from([(n >> 24) | 0xe0, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
  return Buffer.from([0xf0, (n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}

export function encodeSentence(words: string[]): Buffer {
  const parts: Buffer[] = [];
  for (const w of words) {
    const b = Buffer.from(w, 'utf8');
    parts.push(encodeLength(b.length), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

/** Incremental decoder: feed bytes, get complete sentences. */
export class SentenceDecoder {
  private buf = Buffer.alloc(0);
  private words: string[] = [];
  total = 0;

  push(chunk: Buffer): string[][] {
    this.total += chunk.length;
    if (this.total > MAX_REPLY) throw new NetError('routeros_api_failed', 'the router reply is larger than 1 MB');
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: string[][] = [];
    for (;;) {
      const len = this.readLength();
      if (len === null) break;
      if (len.value === 0) {
        this.buf = this.buf.subarray(len.size);
        out.push(this.words);
        this.words = [];
        continue;
      }
      if (this.buf.length < len.size + len.value) break;
      this.words.push(this.buf.subarray(len.size, len.size + len.value).toString('utf8'));
      this.buf = this.buf.subarray(len.size + len.value);
    }
    return out;
  }

  private readLength(): { value: number; size: number } | null {
    const b = this.buf;
    if (b.length === 0) return null;
    const c = b[0]!;
    const size = c < 0x80 ? 1 : c < 0xc0 ? 2 : c < 0xe0 ? 3 : c < 0xf0 ? 4 : 5;
    if (b.length < size) return null;
    let value: number;
    if (size === 1) value = c;
    else if (size === 2) value = ((c & 0x3f) << 8) | b[1]!;
    else if (size === 3) value = ((c & 0x1f) << 16) | (b[1]! << 8) | b[2]!;
    else if (size === 4) value = ((c & 0x0f) << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!;
    else value = b.readUInt32BE(1);
    return { value, size };
  }
}

export type ConnectFn = (o: { host: string; port: number; servername?: string }) => TLSSocket;
const realConnect: ConnectFn = (o) => tlsConnect({ host: o.host, port: o.port, rejectUnauthorized: false, servername: o.servername });

export const normalizeFingerprint = (f: string) => f.replace(/:/g, '').toLowerCase();

function open(host: string, port: number, connect: ConnectFn): Promise<{ socket: TLSSocket; fingerprint: string }> {
  return new Promise((resolve, reject) => {
    let socket: TLSSocket;
    const timer = setTimeout(() => {
      socket?.destroy();
      reject(new NetError('routeros_api_failed', 'connection to the router timed out'));
    }, TIMEOUT_MS);
    try {
      socket = connect({ host, port });
    } catch (e) {
      clearTimeout(timer);
      reject(new NetError('routeros_api_failed', e instanceof Error ? e.message : 'connect failed'));
      return;
    }
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate();
      const fp = cert && typeof cert.fingerprint256 === 'string' ? normalizeFingerprint(cert.fingerprint256) : '';
      if (!fp) {
        socket.destroy();
        reject(new NetError('routeros_api_failed', 'the router presented no certificate'));
        return;
      }
      socket.on('error', () => undefined);
      resolve({ socket, fingerprint: fp });
    });
    socket.once('error', (e) => {
      clearTimeout(timer);
      reject(new NetError('routeros_api_failed', `could not connect: ${e.message}`));
    });
  });
}

/** Only reads the certificate fingerprint. Sends nothing, so no credential reaches an unverified server. */
export async function fetchFingerprint(host: string, port: number, connect: ConnectFn = realConnect): Promise<string> {
  const { socket, fingerprint } = await open(host, port, connect);
  socket.destroy();
  return fingerprint;
}

export interface ApiQuery {
  cmd: ReadOnlyCommand;
  /** For wireguard peers: never request key fields. */
  proplist?: string[];
}
export type ApiRow = Record<string, string>;

export async function runReadOnly(
  c: { host: string; port: number; username: string; password: string; pin: string },
  queries: ApiQuery[],
  connect: ConnectFn = realConnect,
): Promise<{ fingerprint: string; results: Record<string, ApiRow[]> }> {
  for (const q of queries) if (!(READ_ONLY_COMMANDS as readonly string[]).includes(q.cmd)) throw new NetError('routeros_api_blocked', `command ${q.cmd} is not allowed (read-only list)`);
  const { socket, fingerprint } = await open(c.host, c.port, connect);
  if (fingerprint !== normalizeFingerprint(c.pin)) {
    socket.destroy();
    throw new NetError('routeros_pin_mismatch', 'the router certificate is not the one you confirmed; credentials were not sent');
  }
  const decoder = new SentenceDecoder();
  const waiters: ((s: string[]) => void)[] = [];
  const queue: string[][] = [];
  let failure: Error | null = null;
  const pump = () => {
    while (queue.length && waiters.length) waiters.shift()!(queue.shift()!);
  };
  socket.on('data', (d: Buffer) => {
    try {
      for (const s of decoder.push(d)) queue.push(s);
      pump();
    } catch (e) {
      failure = e as Error;
      socket.destroy();
      while (waiters.length) waiters.shift()!(['!fatal']);
    }
  });
  socket.on('error', (e) => {
    failure = e;
    while (waiters.length) waiters.shift()!(['!fatal']);
  });
  socket.on('close', () => {
    while (waiters.length) waiters.shift()!(['!fatal']);
  });
  const next = () =>
    new Promise<string[]>((resolve, reject) => {
      const t = setTimeout(() => reject(new NetError('routeros_api_failed', 'the router did not answer in time')), TIMEOUT_MS);
      waiters.push((s) => {
        clearTimeout(t);
        resolve(s);
      });
      pump();
    });
  const attrs = (s: string[]): ApiRow => {
    const row: ApiRow = {};
    for (const w of s) {
      const m = /^=([^=]+)=(.*)$/s.exec(w);
      if (m) row[m[1]!] = m[2]!;
    }
    return row;
  };
  try {
    socket.write(encodeSentence(['/login', `=name=${c.username}`, `=password=${c.password}`]));
    const login = await next();
    if (login[0] !== '!done') throw new NetError('routeros_api_failed', 'login was refused by the router (check the dedicated read-only user)');
    const results: Record<string, ApiRow[]> = {};
    for (const q of queries) {
      const words: string[] = [q.cmd];
      if (q.proplist?.length) words.push(`=.proplist=${q.proplist.join(',')}`);
      socket.write(encodeSentence(words));
      const rows: ApiRow[] = [];
      for (;;) {
        const s = await next();
        const kind = s[0];
        if (kind === '!re') rows.push(attrs(s));
        else if (kind === '!done') break;
        else if (kind === '!trap') throw new NetError('routeros_api_failed', `the router refused ${q.cmd}: ${attrs(s).message ?? 'error'}`);
        else throw new NetError('routeros_api_failed', (failure as Error | null)?.message ?? 'connection closed by the router');
      }
      results[q.cmd] = rows;
    }
    return { fingerprint, results };
  } finally {
    socket.destroy();
  }
}
