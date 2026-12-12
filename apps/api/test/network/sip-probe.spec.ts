import { createSocket } from 'node:dgram';
import { sipOptionsProbe } from '../../src/network/vpn/sip-probe';

function responder(reply: boolean): Promise<{ port: number; got: string[]; close: () => void }> {
  return new Promise((resolve) => {
    const s = createSocket('udp4');
    const got: string[] = [];
    s.on('message', (msg, rinfo) => {
      got.push(msg.toString());
      if (!reply) return;
      const text = msg.toString();
      const via = /^Via: (.*)$/m.exec(text)![1];
      const callId = /^Call-ID: (.*)$/m.exec(text)![1];
      s.send(`SIP/2.0 200 OK\r\nVia: ${via}\r\nCall-ID: ${callId}\r\nCSeq: 1 OPTIONS\r\nContent-Length: 0\r\n\r\n`, rinfo.port, rinfo.address);
    });
    s.bind(0, '127.0.0.1', () => resolve({ port: s.address().port, got, close: () => s.close() }));
  });
}

describe('SIP OPTIONS probe', () => {
  it('sends a well-formed OPTIONS and reports the answer', async () => {
    const r = await responder(true);
    const res = await sipOptionsProbe({ ip: '127.0.0.1', port: r.port, viaIp: '10.240.20.1' }, { timeoutMs: 1500, allowLoopback: true });
    r.close();
    expect(res.status).toBe(200);
    expect(res.reason).toBe('OK');
    expect(res.rttMs).not.toBeNull();
    const req = r.got[0]!;
    expect(req).toMatch(/^OPTIONS sip:127\.0\.0\.1:\d+ SIP\/2\.0\r\n/);
    expect(req).toMatch(/Max-Forwards: 70/);
    expect(req).toMatch(/User-Agent: BetaZen-Probe/);
    expect(req).toMatch(/Via: SIP\/2\.0\/UDP 10\.240\.20\.1:\d+;branch=z9hG4bK[0-9a-f]+;rport/);
    expect(req).toMatch(/CSeq: 1 OPTIONS/);
  });

  it('explains a missing answer instead of calling it a failure of the tunnel', async () => {
    const r = await responder(false);
    const res = await sipOptionsProbe({ ip: '127.0.0.1', port: r.port, viaIp: '10.240.20.1' }, { timeoutMs: 300, allowLoopback: true });
    r.close();
    expect(res.status).toBeNull();
    expect(res.note).toMatch(/No SIP answer/);
    expect(res.note).toMatch(/not proof of failure/);
  });
});
