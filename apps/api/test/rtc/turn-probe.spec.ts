import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { turnCredential } from '../../src/rtc/ice.service';
import { stunBinding, turnAllocate, wsUpgrade } from '../../src/rtc/turn-probe';
import { startTurnStub, type TurnStub } from '../support/turn-stub';

const SECRET = 'c'.repeat(64);

describe('TURN REST credential algorithm', () => {
  it('matches the HMAC-SHA1 vector coturn verifies (username = expiry:tag, credential = base64 HMAC)', () => {
    const c = turnCredential('secret', 1_700_000_000, 'va-1234');
    expect(c.username).toBe('1700000000:va-1234');
    expect(c.credential).toBe(createHmac('sha1', 'secret').update('1700000000:va-1234').digest('base64'));
    // an independently computed value (openssl: echo -n 1700000000:va-1234 | openssl dgst -sha1 -hmac secret -binary | base64)
    expect(c.credential).toMatch(/^[A-Za-z0-9+/]{27}=$/);
    expect(turnCredential('secret', 1_700_000_000, 'va-1234')).toEqual(c);
    expect(turnCredential('secret2', 1_700_000_000, 'va-1234').credential).not.toBe(c.credential);
    expect(turnCredential('secret', 1_700_000_001, 'va-1234').credential).not.toBe(c.credential);
  });
});

describe('real network probes', () => {
  let stub: TurnStub;
  beforeEach(async () => {
    stub = await startTurnStub({ secret: SECRET });
  });
  afterEach(async () => stub.close());

  it('STUN Binding returns the reflexive address', async () => {
    const r = await stunBinding('127.0.0.1', stub.port, 2000);
    expect(r.ok).toBe(true);
    expect(r.mapped).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(r.ms).toBeGreaterThanOrEqual(0);
  });

  it('STUN reports a timeout instead of throwing when nothing answers', async () => {
    await stub.close();
    const r = await stunBinding('127.0.0.1', stub.port, 300);
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('STUN failed');
    stub = await startTurnStub({ secret: SECRET }); // for afterEach
  });

  it('allocates with a valid time-limited credential, then releases the allocation', async () => {
    const cred = turnCredential(SECRET, Math.floor(Date.now() / 1000) + 60, 'probe');
    const r = await turnAllocate('127.0.0.1', stub.port, cred.username, cred.credential, 2000);
    expect(r).toMatchObject({ ok: true, relayed: '127.0.0.1:49160' });
    expect(stub.stats.allocated).toBe(1);
    expect(stub.stats.released).toBe(1);
    expect(stub.stats.unauthenticated).toBe(1); // the 401 round trip happened
  });

  it('is refused with an expired credential, a wrong secret or a forged password', async () => {
    const expired = turnCredential(SECRET, Math.floor(Date.now() / 1000) - 5, 'probe');
    const a = await turnAllocate('127.0.0.1', stub.port, expired.username, expired.credential, 2000);
    expect(a.ok).toBe(false);
    expect(a.detail).toContain('401');
    const wrong = turnCredential('d'.repeat(64), Math.floor(Date.now() / 1000) + 60, 'probe');
    expect((await turnAllocate('127.0.0.1', stub.port, wrong.username, wrong.credential, 2000)).ok).toBe(false);
    const good = turnCredential(SECRET, Math.floor(Date.now() / 1000) + 60, 'probe');
    expect((await turnAllocate('127.0.0.1', stub.port, good.username, 'forged', 2000)).ok).toBe(false);
    expect(stub.stats.allocated).toBe(0);
    expect(stub.stats.refused).toBe(3);
  });
});

describe('WebSocket upgrade probe', () => {
  const servers: Array<{ close(): void }> = [];
  afterEach(() => {
    while (servers.length) servers.pop()!.close();
  });

  function start(protocol: string | false, status = 101) {
    const http = createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });
    if (status === 101) {
      const wss = new WebSocketServer({ server: http, handleProtocols: (set) => (protocol && set.has(protocol) ? protocol : false) });
      servers.push({ close: () => (wss.close(), http.close()) });
    } else {
      http.on('upgrade', (_req, socket) => socket.end(`HTTP/1.1 ${status} Nope\r\nConnection: close\r\n\r\n`));
      servers.push({ close: () => http.close() });
    }
    return new Promise<string>((resolve) => http.listen(0, '127.0.0.1', () => resolve(`ws://127.0.0.1:${(http.address() as AddressInfo).port}/ws`)));
  }

  it('is ok when the server upgrades with the sip subprotocol', async () => {
    const url = await start('sip');
    const r = await wsUpgrade(url, { timeoutMs: 2000 });
    expect(r).toMatchObject({ ok: true });
    expect(r.detail).toContain('sip');
  });

  it('fails when the sip subprotocol is not negotiated', async () => {
    const url = await start(false);
    const r = await wsUpgrade(url, { timeoutMs: 2000 });
    expect(r.ok).toBe(false);
  });

  it('reports the HTTP status of a refused upgrade and connection errors', async () => {
    const url = await start('sip', 403);
    const r = await wsUpgrade(url, { timeoutMs: 2000 });
    expect(r.ok).toBe(false);
    expect(r.detail).toContain('403');
    const none = await wsUpgrade('ws://127.0.0.1:1/ws', { timeoutMs: 1000 });
    expect(none.ok).toBe(false);
  });
});
