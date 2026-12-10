import { randomUUID } from 'node:crypto';
import net from 'node:net';
import tls, { type ConnectionOptions, type TLSSocket } from 'node:tls';

/**
 * Minimal SMTP submission client (ADR-41). TLS is mandatory: implicit TLS (port 465) or STARTTLS
 * before any credentials are sent (if the server does not offer STARTTLS the session is aborted
 * with `smtp_tls_unavailable`). Certificates are verified, TLS 1.2 or newer. Errors carry the reply
 * code and the first reply line only, never the password.
 */

export class SmtpError extends Error {
  override readonly name = 'SmtpError';
  constructor(
    readonly code: 'smtp_failed' | 'smtp_tls_unavailable' | 'smtp_auth_failed' | 'smtp_timeout' | 'smtp_invalid_message',
    message: string,
  ) {
    super(message);
  }
}

export interface SmtpConnection {
  host: string;
  port: number;
  security: 'starttls' | 'tls';
  username: string;
  password: string;
  from: string;
  /** Tests only: extra TLS options (a private CA). Verification stays on. */
  tlsOptions?: ConnectionOptions;
  commandTimeoutMs?: number;
  totalTimeoutMs?: number;
  ehloName?: string;
}

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

const MAX_BODY = 64 * 1024;
const ADDR = /^[^\s<>@"\r\n]{1,64}@[^\s<>@"\r\n]{1,255}$/;

export const isMailAddress = (s: string): boolean => ADDR.test(s) && s.length <= 254;

/** RFC 2047 B-encoding for header text that is not plain printable ASCII. */
export function encodeHeader(text: string): string {
  if (/^[\x20-\x7e]*$/.test(text)) return text;
  // Each encoded word stays within 75 characters; split on code point boundaries.
  const words: string[] = [];
  let cur = '';
  for (const ch of text) {
    if (Buffer.byteLength(cur + ch) > 36) {
      words.push(cur);
      cur = '';
    }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}

/** Wire form of the message: headers, blank line, base64 body in 76-char lines. */
export function buildMessage(from: string, msg: MailMessage, now: Date = new Date()): string {
  for (const v of [from, msg.to, msg.subject]) if (/[\r\n]/.test(v)) throw new SmtpError('smtp_invalid_message', 'header values must be single lines');
  if (!isMailAddress(from) || !isMailAddress(msg.to)) throw new SmtpError('smtp_invalid_message', 'invalid address');
  const body = Buffer.from(msg.text.replace(/\r?\n/g, '\r\n'), 'utf8');
  if (body.length > MAX_BODY) throw new SmtpError('smtp_invalid_message', 'message too large');
  const b64 = body.toString('base64').replace(/(.{76})/g, '$1\r\n');
  return [
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomUUID()}@betazen-sip>`,
    `From: ${from}`,
    `To: ${msg.to}`,
    `Subject: ${encodeHeader(msg.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    b64,
  ].join('\r\n');
}

/** Dot-stuffing and the DATA terminator. */
export function dotStuff(data: string): string {
  const body = data.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
  return `${body.endsWith('\r\n') ? body : `${body}\r\n`}.\r\n`;
}

interface Reply {
  code: number;
  lines: string[];
}

class Session {
  private buf = '';
  private pending: { resolve: (r: Reply) => void; reject: (e: Error) => void } | null = null;
  private partial: string[] = [];
  private ended: Error | null = null;
  constructor(
    public sock: net.Socket | TLSSocket,
    private readonly cmdTimeout: number,
  ) {
    this.attach(sock);
  }

  private attach(sock: net.Socket | TLSSocket) {
    sock.setEncoding('utf8');
    sock.on('data', (d: string) => {
      this.buf += d;
      this.drain();
    });
    sock.on('error', (e) => this.fail(new SmtpError('smtp_failed', `connection error: ${(e as NodeJS.ErrnoException).code ?? 'error'}`)));
    sock.on('close', () => this.fail(new SmtpError('smtp_failed', 'connection closed by server')));
  }

  /** Replaces the socket after STARTTLS (the old socket's listeners must not report a close). */
  swap(sock: TLSSocket) {
    this.sock.removeAllListeners('data');
    this.sock.removeAllListeners('close');
    this.sock.removeAllListeners('error');
    this.sock.on('error', () => undefined);
    this.sock = sock;
    this.buf = '';
    this.attach(sock);
  }

  private fail(e: Error) {
    if (this.ended) return;
    this.ended = e;
    this.pending?.reject(e);
    this.pending = null;
  }

  private drain() {
    for (;;) {
      const i = this.buf.indexOf('\n');
      if (i < 0) return;
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      const m = /^(\d{3})([ -])(.*)$/.exec(line);
      if (!m) continue;
      this.partial.push(m[3]!);
      if (m[2] === ' ') {
        const reply = { code: Number(m[1]), lines: this.partial };
        this.partial = [];
        const p = this.pending;
        this.pending = null;
        p?.resolve(reply);
      }
    }
  }

  reply(): Promise<Reply> {
    if (this.ended) return Promise.reject(this.ended);
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        reject(new SmtpError('smtp_timeout', 'server did not answer in time'));
      }, this.cmdTimeout);
      this.pending = {
        resolve: (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      };
    });
  }

  async cmd(line: string): Promise<Reply> {
    if (this.ended) throw this.ended;
    const p = this.reply();
    this.sock.write(`${line}\r\n`);
    return p;
  }

  write(raw: string): void {
    this.sock.write(raw);
  }
}

export async function sendMail(conn: SmtpConnection, msg: MailMessage, now: Date = new Date()): Promise<void> {
  const cmdTimeout = conn.commandTimeoutMs ?? 15_000;
  const total = conn.totalTimeoutMs ?? 60_000;
  const wire = buildMessage(conn.from, msg, now);
  const redact = (s: string) => (conn.password.length >= 4 ? s.split(conn.password).join('***') : s).slice(0, 200);
  const fail = (r: Reply, what: string, code: SmtpError['code'] = 'smtp_failed') => new SmtpError(code, redact(`${what}: ${r.code} ${r.lines[0] ?? ''}`.trim()));

  let session: Session | null = null;
  let overall: NodeJS.Timeout | undefined;
  const run = async (): Promise<void> => {
    const tlsOpts: ConnectionOptions = { host: conn.host, servername: conn.host, minVersion: 'TLSv1.2', rejectUnauthorized: true, ...conn.tlsOptions };
    let sock: net.Socket | TLSSocket;
    try {
      sock = await new Promise<net.Socket | TLSSocket>((resolve, reject) => {
        const s: net.Socket | TLSSocket =
          conn.security === 'tls' ? tls.connect({ ...tlsOpts, port: conn.port }, () => resolve(s)) : net.connect({ host: conn.host, port: conn.port }, () => resolve(s));
        s.once('error', (e) => reject(new SmtpError('smtp_failed', `cannot connect: ${(e as NodeJS.ErrnoException).code ?? e.message}`.slice(0, 200))));
        s.setTimeout(cmdTimeout, () => {
          s.destroy();
          reject(new SmtpError('smtp_timeout', 'connection timed out'));
        });
      });
      sock.setTimeout(0);
    } catch (e) {
      if (e instanceof SmtpError) throw e;
      throw new SmtpError('smtp_failed', 'cannot connect');
    }
    session = new Session(sock, cmdTimeout);
    const greet = await session.reply();
    if (greet.code !== 220) throw fail(greet, 'greeting');
    const name = conn.ehloName ?? 'betazen-sip';
    let ehlo = await session.cmd(`EHLO ${name}`);
    if (ehlo.code !== 250) throw fail(ehlo, 'EHLO');
    if (conn.security === 'starttls') {
      if (!ehlo.lines.some((l) => /^STARTTLS$/i.test(l.trim()))) throw new SmtpError('smtp_tls_unavailable', 'the server does not offer STARTTLS; credentials are never sent unencrypted');
      const st = await session.cmd('STARTTLS');
      if (st.code !== 220) throw fail(st, 'STARTTLS', 'smtp_tls_unavailable');
      const upgraded = await new Promise<TLSSocket>((resolve, reject) => {
        const t = tls.connect({ ...tlsOpts, socket: session!.sock as net.Socket }, () => resolve(t));
        t.once('error', (e) => reject(new SmtpError('smtp_tls_unavailable', `TLS handshake failed: ${(e as NodeJS.ErrnoException).code ?? e.message}`.slice(0, 200))));
      });
      session.swap(upgraded);
      ehlo = await session.cmd(`EHLO ${name}`);
      if (ehlo.code !== 250) throw fail(ehlo, 'EHLO');
    }
    if (conn.username) {
      const auth = ehlo.lines.find((l) => /^AUTH\b/i.test(l.trim()))?.toUpperCase() ?? '';
      if (!auth) throw new SmtpError('smtp_auth_failed', 'the server does not offer authentication');
      if (/\bPLAIN\b/.test(auth)) {
        const r = await session.cmd(`AUTH PLAIN ${Buffer.from(`\0${conn.username}\0${conn.password}`, 'utf8').toString('base64')}`);
        if (r.code !== 235) throw fail(r, 'authentication', 'smtp_auth_failed');
      } else if (/\bLOGIN\b/.test(auth)) {
        const a = await session.cmd('AUTH LOGIN');
        if (a.code !== 334) throw fail(a, 'authentication', 'smtp_auth_failed');
        const u = await session.cmd(Buffer.from(conn.username, 'utf8').toString('base64'));
        if (u.code !== 334) throw fail(u, 'authentication', 'smtp_auth_failed');
        const p = await session.cmd(Buffer.from(conn.password, 'utf8').toString('base64'));
        if (p.code !== 235) throw fail(p, 'authentication', 'smtp_auth_failed');
      } else {
        throw new SmtpError('smtp_auth_failed', 'no supported authentication mechanism (PLAIN, LOGIN)');
      }
    }
    const mf = await session.cmd(`MAIL FROM:<${conn.from}>`);
    if (mf.code !== 250) throw fail(mf, 'MAIL FROM');
    const rt = await session.cmd(`RCPT TO:<${msg.to}>`);
    if (rt.code !== 250 && rt.code !== 251) throw fail(rt, 'RCPT TO');
    const data = await session.cmd('DATA');
    if (data.code !== 354) throw fail(data, 'DATA');
    const done = session.reply();
    session.write(dotStuff(wire));
    const fin = await done;
    if (fin.code !== 250) throw fail(fin, 'message rejected');
    try {
      await session.cmd('QUIT');
    } catch {
      /* the message is already accepted */
    }
  };
  try {
    await Promise.race([
      run(),
      new Promise<never>((_, reject) => {
        overall = setTimeout(() => reject(new SmtpError('smtp_timeout', 'SMTP session took too long')), total);
      }),
    ]);
  } finally {
    clearTimeout(overall);
    (session as Session | null)?.sock.destroy();
  }
}
