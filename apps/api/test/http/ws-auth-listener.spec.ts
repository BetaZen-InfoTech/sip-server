import { request } from 'node:http';
import { isLoopbackHost, startWsAuthServer, type WsAuthDecider } from '../../src/security/ws-auth-server';

function get(port: number, path: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; body: string; headers: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers }));
    });
    r.on('error', reject);
    r.end();
  });
}

describe('loopback ws-auth listener (nginx auth_request target)', () => {
  const calls: { originalUri: string | undefined; clientIp: string | undefined }[] = [];
  let verdict: () => Promise<204 | 401 | 403> = async () => 204;
  const decider: WsAuthDecider = {
    authorize: async (h) => {
      calls.push(h);
      return verdict();
    },
  };
  let srv: Awaited<ReturnType<typeof startWsAuthServer>>;

  beforeEach(async () => {
    calls.length = 0;
    verdict = async () => 204;
    srv = await startWsAuthServer(decider, { host: '127.0.0.1', port: 0 });
  });
  afterEach(async () => {
    await srv.close();
  });

  it('refuses to bind a non-loopback address', async () => {
    await expect(startWsAuthServer(decider, { host: '0.0.0.0', port: 0 })).rejects.toThrow(/loopback/);
    await expect(startWsAuthServer(decider, { host: '203.0.113.7', port: 0 })).rejects.toThrow(/loopback/);
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('10.0.0.1')).toBe(false);
  });

  it('passes the original URI and the real client address to the decision, with an empty no-store answer', async () => {
    const r = await get(srv.port, '/ws-auth', { 'X-Original-URI': '/rtc/ws?bzt=abc', 'X-BZ-Client-IP': '198.51.100.7' });
    expect(r.status).toBe(204);
    expect(r.body).toBe('');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(calls).toEqual([{ originalUri: '/rtc/ws?bzt=abc', clientIp: '198.51.100.7' }]);
  });

  it('relays 401 and 403 and ignores a client address that is not an IP', async () => {
    verdict = async () => 401;
    expect((await get(srv.port, '/ws-auth', { 'X-BZ-Client-IP': '1.2.3.4' })).status).toBe(401);
    verdict = async () => 403;
    expect((await get(srv.port, '/ws-auth', { 'X-BZ-Client-IP': 'not-an-ip; DROP' })).status).toBe(403);
    expect(calls[1]!.clientIp).toBeUndefined();
  });

  it('answers 404 for every other path and method', async () => {
    expect((await get(srv.port, '/')).status).toBe(404);
    expect((await get(srv.port, '/ws-auth/x')).status).toBe(404);
    expect((await get(srv.port, '/ws-auth', {}, 'POST')).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('fails closed (403) when the decision throws', async () => {
    verdict = async () => {
      throw new Error('database down');
    };
    expect((await get(srv.port, '/ws-auth', { 'X-BZ-Client-IP': '1.2.3.4' })).status).toBe(403);
  });
});
