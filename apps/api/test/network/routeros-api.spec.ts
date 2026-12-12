import { createServer, type Server } from 'node:tls';
import { createHash } from 'node:crypto';
import { NetError } from '../../src/network/contracts';
import { SentenceDecoder, encodeLength, encodeSentence, fetchFingerprint, normalizeFingerprint, runReadOnly } from '../../src/network/routeros/api-client';
import { localCert } from '../support/local-cert';

describe('RouterOS API word encoding', () => {
  it('encodes lengths at every boundary', () => {
    expect([...encodeLength(0)]).toEqual([0]);
    expect([...encodeLength(0x7f)]).toEqual([0x7f]);
    expect([...encodeLength(0x80)]).toEqual([0x80, 0x80]);
    expect([...encodeLength(0x3fff)]).toEqual([0xbf, 0xff]);
    expect([...encodeLength(0x4000)]).toEqual([0xc0, 0x40, 0x00]);
    expect([...encodeLength(0x1fffff)]).toEqual([0xdf, 0xff, 0xff]);
    expect([...encodeLength(0x200000)]).toEqual([0xe0, 0x20, 0x00, 0x00]);
    expect([...encodeLength(0x10000000)]).toEqual([0xf0, 0x10, 0x00, 0x00, 0x00]);
  });

  it('round-trips sentences, also when bytes arrive in pieces and words are long', () => {
    const long = 'x'.repeat(300);
    const bytes = encodeSentence(['!re', '=name=ether1', `=comment=${long}`]);
    const d = new SentenceDecoder();
    const out: string[][] = [];
    for (let i = 0; i < bytes.length; i += 7) out.push(...d.push(bytes.subarray(i, i + 7)));
    expect(out).toEqual([['!re', '=name=ether1', `=comment=${long}`]]);
  });

  it('refuses replies larger than 1 MB', () => {
    const d = new SentenceDecoder();
    expect(() => d.push(Buffer.alloc(1024 * 1024 + 1))).toThrow(NetError);
  });
});

const cert = localCert();
const maybe = cert ? describe : describe.skip;

maybe('RouterOS API-SSL client against a local TLS server', () => {
  let server: Server;
  let port = 0;
  const received: string[][] = [];
  let fingerprint = '';

  beforeAll(async () => {
    fingerprint = createHash('sha256').update(new (await import('node:crypto')).X509Certificate(cert!.cert).raw).digest('hex');
    server = createServer({ key: cert!.key, cert: cert!.cert }, (sock) => {
      const dec = new SentenceDecoder();
      sock.on('data', (b) => {
        for (const s of dec.push(b)) {
          received.push(s);
          if (s[0] === '/login') sock.write(encodeSentence(['!done']));
          else if (s[0] === '/system/resource/print') sock.write(Buffer.concat([encodeSentence(['!re', '=version=7.14.1 (stable)', '=board-name=CCR2004-16G-2S+']), encodeSentence(['!done'])]));
          else if (s[0] === '/interface/wireguard/peers/print') sock.write(Buffer.concat([encodeSentence(['!re', '=interface=wg-betazen', '=public-key=AAAA']), encodeSentence(['!done'])]));
          else sock.write(encodeSentence(['!trap', '=message=no such command']));
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => (received.length = 0));

  const base = () => ({ host: '127.0.0.1', port, username: 'bz-readonly', password: 'pw-for-test' });

  it('reads the fingerprint without sending anything', async () => {
    expect(await fetchFingerprint('127.0.0.1', port)).toBe(fingerprint);
    expect(received).toHaveLength(0);
  });

  it('runs allowed read-only commands after the pinned certificate matched', async () => {
    const r = await runReadOnly({ ...base(), pin: fingerprint }, [{ cmd: '/system/resource/print' }, { cmd: '/interface/wireguard/peers/print', proplist: ['interface', 'public-key'] }]);
    expect(r.results['/system/resource/print']![0]).toMatchObject({ version: '7.14.1 (stable)', 'board-name': 'CCR2004-16G-2S+' });
    expect(r.results['/interface/wireguard/peers/print']![0]!['public-key']).toBe('AAAA');
    expect(received.map((s) => s[0])).toEqual(['/login', '/system/resource/print', '/interface/wireguard/peers/print']);
    expect(received[2]).toContain('=.proplist=interface,public-key');
  });

  it('accepts the fingerprint in colon form', async () => {
    const colon = fingerprint.match(/../g)!.join(':').toUpperCase();
    expect(normalizeFingerprint(colon)).toBe(fingerprint);
    const r = await runReadOnly({ ...base(), pin: colon }, [{ cmd: '/system/resource/print' }]);
    expect(r.fingerprint).toBe(fingerprint);
  });

  it('refuses a wrong pin and never sends the credentials', async () => {
    await expect(runReadOnly({ ...base(), pin: 'ab'.repeat(32) }, [{ cmd: '/system/resource/print' }])).rejects.toMatchObject({ code: 'routeros_pin_mismatch' });
    expect(received).toHaveLength(0);
  });

  it('refuses any command outside the read-only list before connecting', async () => {
    for (const cmd of ['/system/reset-configuration', '/ip/address/add', '/user/print', '/system/script/run']) {
      await expect(runReadOnly({ ...base(), pin: fingerprint }, [{ cmd: cmd as never }])).rejects.toMatchObject({ code: 'routeros_api_blocked' });
    }
    expect(received).toHaveLength(0);
  });

  it('turns a router !trap into an error', async () => {
    await expect(runReadOnly({ ...base(), pin: fingerprint }, [{ cmd: '/ip/route/print' }])).rejects.toMatchObject({ code: 'routeros_api_failed' });
  });
});
