import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';

/**
 * A minimal RFC 3261 OPTIONS probe over UDP. Any SIP status line from the target counts as "the SIP
 * stack answers". Replies from any other address are ignored.
 */

export interface OptionsResult {
  ok: boolean;
  status: number | null;
  line: string | null;
  error: string | null;
  ms: number;
}

export function buildOptions(host: string, port: number, localPort: number, localIp = '127.0.0.1'): { message: string; callId: string; branch: string } {
  const branch = `z9hG4bK${randomBytes(8).toString('hex')}`;
  const tag = randomBytes(6).toString('hex');
  const callId = `${randomBytes(10).toString('hex')}@betazen-diagnostics`;
  const message = [
    `OPTIONS sip:${host}:${port} SIP/2.0`,
    `Via: SIP/2.0/UDP ${localIp}:${localPort};branch=${branch};rport`,
    'Max-Forwards: 70',
    `From: <sip:diagnostics@${localIp}>;tag=${tag}`,
    `To: <sip:${host}:${port}>`,
    `Call-ID: ${callId}`,
    'CSeq: 1 OPTIONS',
    'User-Agent: BetaZen-Diagnostics',
    'Content-Length: 0',
    '',
    '',
  ].join('\r\n');
  return { message, callId, branch };
}

export function parseStatusLine(reply: string): { status: number; line: string } | null {
  const line = reply.split('\r\n')[0] ?? '';
  const m = /^SIP\/2\.0 (\d{3}) /.exec(line);
  return m ? { status: Number(m[1]), line: line.slice(0, 80) } : null;
}

export function sipOptionsUdp(host: string, port: number, timeoutMs = 3000): Promise<OptionsResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const sock = createSocket('udp4');
    let settled = false;
    const done = (r: Omit<OptionsResult, 'ms'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        /* already closed */
      }
      resolve({ ...r, ms: Date.now() - started });
    };
    const timer = setTimeout(() => done({ ok: false, status: null, line: null, error: 'no reply within the timeout', }), timeoutMs);
    let callId = '';
    sock.on('error', (e) => done({ ok: false, status: null, line: null, error: e.message.slice(0, 100) }));
    sock.on('message', (msg, rinfo) => {
      if (rinfo.address !== host || rinfo.port !== port) return; // only the target may answer
      const text = msg.toString('utf8', 0, Math.min(msg.length, 4096));
      if (!text.includes(`Call-ID: ${callId}`)) return;
      const s = parseStatusLine(text);
      if (s) done({ ok: true, status: s.status, line: s.line, error: null });
    });
    sock.bind(0, '127.0.0.1', () => {
      const local = sock.address().port;
      const built = buildOptions(host, port, local);
      callId = built.callId;
      sock.send(built.message, port, host, (err) => {
        if (err) done({ ok: false, status: null, line: null, error: err.message.slice(0, 100) });
      });
    });
  });
}
