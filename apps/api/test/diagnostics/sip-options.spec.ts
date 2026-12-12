import { createSocket } from 'node:dgram';
import { buildOptions, parseStatusLine, sipOptionsUdp } from '../../src/diagnostics/sip-options';

/** A local UDP stub standing in for Asterisk: answers 200 OK to OPTIONS. */
function stub(mode: 'ok' | 'silent' | 'wrong-callid'): Promise<{ port: number; close: () => void; seen: string[] }> {
  return new Promise((resolve) => {
    const s = createSocket('udp4');
    const seen: string[] = [];
    s.on('message', (msg, r) => {
      const text = msg.toString();
      seen.push(text);
      if (mode === 'silent') return;
      const get = (h: string) => new RegExp(`^${h}: (.*)$`, 'mi').exec(text)?.[1]?.trim() ?? '';
      const callId = mode === 'wrong-callid' ? 'other@x' : get('Call-ID');
      const reply = ['SIP/2.0 200 OK', `Via: ${get('Via')}`, `From: ${get('From')}`, `To: ${get('To')};tag=abc`, `Call-ID: ${callId}`, `CSeq: ${get('CSeq')}`, 'Content-Length: 0', '', ''].join('\r\n');
      s.send(reply, r.port, r.address);
    });
    s.bind(0, '127.0.0.1', () => resolve({ port: s.address().port, close: () => s.close(), seen }));
  });
}

describe('SIP OPTIONS probe', () => {
  it('builds a valid OPTIONS request', () => {
    const { message, branch } = buildOptions('127.0.0.1', 5060, 40000);
    expect(message.startsWith('OPTIONS sip:127.0.0.1:5060 SIP/2.0\r\n')).toBe(true);
    expect(branch.startsWith('z9hG4bK')).toBe(true);
    expect(message).toContain('CSeq: 1 OPTIONS');
    expect(message).toContain('Max-Forwards: 70');
    expect(message).toContain('Content-Length: 0');
    expect(message.endsWith('\r\n\r\n')).toBe(true);
  });

  it('parses status lines', () => {
    expect(parseStatusLine('SIP/2.0 200 OK\r\nVia: x')).toEqual({ status: 200, line: 'SIP/2.0 200 OK' });
    expect(parseStatusLine('garbage')).toBeNull();
  });

  it('passes when the target answers', async () => {
    const t = await stub('ok');
    const r = await sipOptionsUdp('127.0.0.1', t.port, 1500);
    t.close();
    expect(r).toMatchObject({ ok: true, status: 200 });
    expect(t.seen[0]).toContain('OPTIONS');
  });

  it('fails on silence and ignores replies for another Call-ID', async () => {
    const silent = await stub('silent');
    const a = await sipOptionsUdp('127.0.0.1', silent.port, 300);
    silent.close();
    expect(a.ok).toBe(false);
    const wrong = await stub('wrong-callid');
    const b = await sipOptionsUdp('127.0.0.1', wrong.port, 300);
    wrong.close();
    expect(b.ok).toBe(false);
  });
});
