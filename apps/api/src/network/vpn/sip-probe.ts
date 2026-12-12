import { createSocket } from 'node:dgram';
import { randomBytes } from 'node:crypto';

export interface SipProbeResult {
  target: string;
  status: number | null;
  reason: string | null;
  rttMs: number | null;
  note: string;
}

export interface SipProbeOptions {
  timeoutMs?: number;
  /** Tests only: allow a loopback target and bind to it. */
  allowLoopback?: boolean;
}

/** One OPTIONS request over UDP; "no answer" is explained, not treated as a failure of the tunnel. */
export async function sipOptionsProbe(input: { ip: string; port: number; viaIp: string }, opts: SipProbeOptions = {}): Promise<SipProbeResult> {
  const timeoutMs = opts.timeoutMs ?? 3000;
  const target = `${input.ip}:${input.port}`;
  const branch = `z9hG4bK${randomBytes(6).toString('hex')}`;
  const tag = randomBytes(5).toString('hex');
  const callId = `${randomBytes(8).toString('hex')}@betazen-probe`;
  return new Promise<SipProbeResult>((resolve) => {
    const sock = createSocket('udp4');
    let done = false;
    const finish = (r: SipProbeResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {
        /* already closed */
      }
      resolve(r);
    };
    const started = Date.now();
    const timer = setTimeout(
      () =>
        finish({
          target,
          status: null,
          reason: null,
          rttMs: null,
          note: 'No SIP answer within the time limit. Many carriers do not answer OPTIONS from unknown addresses, the carrier may not allow probing, or the path is down. This alone is not proof of failure: check the WireGuard handshake and route lookup, then run a test call.',
        }),
      timeoutMs,
    );
    sock.on('error', (e) => finish({ target, status: null, reason: null, rttMs: null, note: `Could not send the probe: ${e.message}` }));
    sock.on('message', (msg, rinfo) => {
      if (rinfo.address !== input.ip) return;
      const first = msg.toString('utf8', 0, Math.min(msg.length, 200)).split('\r\n')[0] ?? '';
      const m = /^SIP\/2\.0 (\d{3}) ?(.*)$/.exec(first);
      if (!m) return;
      finish({ target, status: Number(m[1]), reason: (m[2] ?? '').slice(0, 60), rttMs: Date.now() - started, note: 'The SIP server answered over this path.' });
    });
    sock.bind(0, opts.allowLoopback ? '127.0.0.1' : '0.0.0.0', () => {
      const lport = sock.address().port;
      const body = [
        `OPTIONS sip:${input.ip}:${input.port} SIP/2.0`,
        `Via: SIP/2.0/UDP ${input.viaIp}:${lport};branch=${branch};rport`,
        'Max-Forwards: 70',
        `From: <sip:probe@${input.viaIp}>;tag=${tag}`,
        `To: <sip:${input.ip}:${input.port}>`,
        `Call-ID: ${callId}`,
        'CSeq: 1 OPTIONS',
        'User-Agent: BetaZen-Probe',
        'Content-Length: 0',
        '',
        '',
      ].join('\r\n');
      sock.send(body, input.port, input.ip, (err) => {
        if (err) finish({ target, status: null, reason: null, rttMs: null, note: `Could not send the probe: ${err.message}` });
      });
    });
  });
}
