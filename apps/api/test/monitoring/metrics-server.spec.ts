import http from 'node:http';
import { MetricsServer } from '../../src/monitoring/metrics-server';

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; body: string; type: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode!, body, type: res.headers['content-type'] }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('metrics listener', () => {
  let server: MetricsServer;
  let port: number;
  beforeEach(async () => {
    server = new MetricsServer(() => 'bz_up 1\n');
    port = await server.listenEphemeral();
  });
  afterEach(async () => server.stop());

  it('serves /metrics on loopback', async () => {
    const r = await get(port, '/metrics');
    expect(r.status).toBe(200);
    expect(r.body).toBe('bz_up 1\n');
    expect(r.type).toBe('text/plain; version=0.0.4; charset=utf-8');
    expect(server.status()).toMatchObject({ listening: true, port });
  });

  it('refuses requests that came through a proxy', async () => {
    for (const h of ['x-forwarded-for', 'forwarded', 'x-real-ip']) expect((await get(port, '/metrics', { [h]: '203.0.113.9' })).status).toBe(403);
  });

  it('answers 404 for every other path and method', async () => {
    expect((await get(port, '/')).status).toBe(404);
    expect((await get(port, '/metrics/extra')).status).toBe(404);
    expect((await get(port, '/metrics', {}, 'POST')).status).toBe(404);
    expect((await get(port, '/admin/v1/health')).status).toBe(404);
  });

  it('a port that is in use is reported, not thrown', async () => {
    const second = new MetricsServer(() => '');
    const warn = jest.fn();
    const s2 = new MetricsServer(() => '', warn);
    await s2.start(port);
    expect(s2.status()).toMatchObject({ listening: false, error: 'EADDRINUSE' });
    expect(warn).toHaveBeenCalled();
    void second;
  });

  it('does not listen when the port is 0 (off)', async () => {
    const off = new MetricsServer(() => '');
    await off.start(0);
    expect(off.status().listening).toBe(false);
  });
});
