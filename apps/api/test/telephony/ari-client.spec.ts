import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AriClient, AriError, loadAriConfig, seg } from '../../src/telephony/ari-client';
import { AriStub } from '../support/ari-stub';

describe('ARI client', () => {
  let stub: AriStub;
  beforeEach(async () => (stub = await AriStub.start()));
  afterEach(async () => stub.close());
  const client = () => new AriClient({ baseUrl: stub.baseUrl, user: stub.user, password: stub.password }, { timeoutMs: 1000 });

  it('loads config only for loopback URLs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bz-ari-'));
    const f = join(dir, 'runtime.env');
    writeFileSync(f, stub.envText());
    expect(loadAriConfig(f)).toMatchObject({ ok: true });
    writeFileSync(f, 'ARI_URL=http://203.0.113.5:8088/ari\nARI_USER=a\nARI_PASSWORD=b\n');
    expect(loadAriConfig(f)).toEqual({ ok: false, error: 'ARI_URL must point to loopback' });
    expect(loadAriConfig(join(dir, 'missing.env'))).toEqual({ ok: false, error: 'ARI is not configured' });
  });
  it('rejects unsafe path segments', () => {
    expect(() => seg('../asterisk')).toThrow(AriError);
    expect(() => seg('a/b')).toThrow(AriError);
    expect(() => seg('..')).toThrow(AriError);
    expect(() => seg('.')).toThrow(AriError);
    expect(() => seg('..')).toThrow(expect.objectContaining({ status: 400 }));
    expect(seg('bz-1.2_x')).toBe('bz-1.2_x');
  });
  it('REST: success, 404 and auth failure', async () => {
    expect((await client().info()).status?.startup_time).toBe(stub.startupTime);
    await expect(client().request('GET', '/channels/nope')).rejects.toMatchObject({ status: 404 });
    const bad = new AriClient({ baseUrl: stub.baseUrl, user: 'x', password: 'y' });
    await expect(bad.info()).rejects.toMatchObject({ status: 401 });
  });
  it('stream: the deadline covers the headers, not a slow body', async () => {
    const slowBody = (async (_url: unknown, init?: { signal?: AbortSignal }) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          const t = setTimeout(() => {
            controller.enqueue(new Uint8Array([1, 2, 3]));
            controller.close();
          }, 300);
          init?.signal?.addEventListener('abort', () => {
            clearTimeout(t);
            controller.error(new Error('aborted'));
          });
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const c = new AriClient({ baseUrl: stub.baseUrl, user: stub.user, password: stub.password }, { timeoutMs: 100, fetchImpl: slowBody });
    const res = await c.stream('/recordings/stored/x/file');
    let size = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) size += chunk.length;
    expect(size).toBe(3);
  });
  it('unreachable maps to status 0', async () => {
    const c = new AriClient({ baseUrl: 'http://127.0.0.1:1/ari', user: 'a', password: 'b' }, { timeoutMs: 500 });
    await expect(c.info()).rejects.toMatchObject({ status: 0 });
  });
  it('event socket delivers events and reports close', async () => {
    const events: string[] = [];
    let closed = '';
    const opened = new Promise<void>((r) => {
      client().connectSocket('bz-calls', { onOpen: r, onEvent: (e) => events.push(e.type), onClose: (m) => (closed = m) });
    });
    await opened;
    stub.inbound({ context: 'bz-internal', exten: '1002', args: ['ep', 'bob'] });
    await new Promise((r) => setTimeout(r, 100));
    expect(events).toContain('StasisStart');
    stub.dropSocket();
    await new Promise((r) => setTimeout(r, 200));
    expect(closed).toMatch(/closed|error/);
  });
  it('socket with bad credentials never opens', async () => {
    let opened = false;
    const done = new Promise<void>((r) => {
      new AriClient({ baseUrl: stub.baseUrl, user: 'x', password: 'y' }).connectSocket('bz-calls', { onOpen: () => (opened = true), onEvent: () => undefined, onClose: () => r() });
    });
    await done;
    expect(opened).toBe(false);
  });
});
