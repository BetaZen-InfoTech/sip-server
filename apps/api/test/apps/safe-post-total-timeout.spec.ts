import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { safePost } from '../../src/apps/safe-https';
import { localCert } from '../support/local-cert';

const cert = localCert();
(cert ? describe : describe.skip)('safePost total time limit (api_tool node)', () => {
  let server: Server;
  let url: string;
  const timers: NodeJS.Timeout[] = [];
  beforeAll(async () => {
    server = createServer({ key: cert!.key, cert: cert!.cert }, (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('{');
      // one byte every 100 ms: never idle for longer than the idle timeout
      const t = setInterval(() => res.write(' '), 100);
      timers.push(t);
      res.on('close', () => clearInterval(t));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/tool`;
  });
  afterAll(async () => {
    timers.forEach(clearInterval);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('a slowly dripping response is cut at the total limit and reported as a failure', async () => {
    const started = Date.now();
    const r = await safePost(url, '{}', { headers: {}, timeoutMs: 5_000, totalTimeoutMs: 700, testing: { allowPrivate: true, ca: cert!.cert } });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/timed out|ETIMEDOUT/);
    expect(Date.now() - started).toBeLessThan(3_000);
  });
});
