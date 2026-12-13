import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { ManagedCallInfo } from '../../src/voice/contracts';
import { IvrTasksService } from '../../src/voice/ivr-tasks.service';
import { cert, makeEnv, type Env } from '../events/support';

/** AI-01: the signed API tool request and the call-back request (local HTTPS receiver, no network). */

const info = (over: Partial<ManagedCallInfo> = {}): ManagedCallInfo =>
  ({ sessionId: '11111111-1111-4111-8111-111111111111', direction: 'inbound', from: '+919812345678', to: '', did: '+911140000001', trunk: null, appId: null, tenantId: 'ws-1', voiceAccountId: null, partyChannelId: 'a', bridgeId: 'b', mode: 'ivr', modeRef: null, answeredAt: null, legs: [], ...over }) as ManagedCallInfo;
const req = (over: Record<string, unknown> = {}) => ({ flowId: 'f1', node: 'tool', endpointId: 'x', tool: 'lookup', params: { account: '42' }, outputs: ['plan'], timeoutSec: 2, lang: 'en', ...over });

(cert ? describe : describe.skip)('IVR tasks: api_tool and callback', () => {
  let env: Env;
  let server: Server;
  let received: { headers: Record<string, string | string[] | undefined>; body: string }[];
  let reply: { status: number; body: string; delayMs?: number };
  let url: string;
  let tasks: IvrTasksService;

  beforeAll(async () => {
    server = createServer({ key: cert!.key, cert: cert!.cert }, (rq, rs) => {
      let body = '';
      rq.on('data', (c) => (body += c));
      rq.on('end', () => {
        received.push({ headers: rq.headers, body });
        setTimeout(() => {
          rs.writeHead(reply.status, { 'Content-Type': 'application/json' });
          rs.end(reply.body);
        }, reply.delayMs ?? 0);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/tool`;
  });
  afterAll(async () => new Promise<void>((r) => server.close(() => r())));
  beforeEach(async () => {
    env = await makeEnv();
    received = [];
    reply = { status: 200, body: JSON.stringify({ variables: { plan: 'gold' } }) };
    tasks = new IvrTasksService(env.db, env.vault, env.audit, () => new Date(), { allowPrivate: true, ca: cert!.cert });
  });
  afterEach(async () => env.close());

  const appWithEndpoint = async () => {
    const app = await env.apps.create({ name: `Tool app ${Math.random().toString(36).slice(2, 6)}`, kind: 'custom', mapping: {} }, 'o');
    const { endpoint, signingSecret } = await env.webhooks.create(app._id, { url, events: ['call.incoming'] }, 'o');
    return { app, endpoint, secret: signingSecret };
  };

  it('sends a signed request with the call context, validates the answer and returns only the declared variables', async () => {
    const { app, endpoint, secret } = await appWithEndpoint();
    reply.body = JSON.stringify({ variables: { plan: 'gold', other: 'dropped' } });
    const r = await tasks.callTool(info({ appId: app._id }), req({ endpointId: endpoint._id }));
    expect(r).toEqual({ ok: true, vars: { plan: 'gold' } });
    const got = received[0]!;
    const body = JSON.parse(got.body) as Record<string, unknown>;
    expect(body).toMatchObject({ event: 'ivr.tool', tool: 'lookup', callId: '11111111-1111-4111-8111-111111111111', flowId: 'f1', node: 'tool', caller: '+919812345678', did: '+911140000001', language: 'en', params: { account: '42' } });
    // The same signature scheme as a webhook: v1=HMAC-SHA256(secret, "<ts>.<body>").
    const ts = String(got.headers['x-betazen-timestamp']);
    expect(got.headers['x-betazen-signature']).toBe(`v1=${createHmac('sha256', secret).update(`${ts}.${got.body}`).digest('hex')}`);
    expect(got.headers['x-betazen-event']).toBe('ivr.tool');
    // Audited without parameters or answer.
    const audit = await env.db.col('audit_logs').findOne({ action: 'ivr.tool.called' });
    expect(audit).toMatchObject({ result: 'success', details: { node: 'tool', tool: 'lookup', status: 200 } });
    expect(JSON.stringify(audit)).not.toContain('"42"');
    expect(JSON.stringify(audit)).not.toContain('gold');
  });

  it('refuses a call without an application, another application\'s endpoint and a disabled endpoint', async () => {
    const mine = await appWithEndpoint();
    const other = await env.apps.create({ name: 'Other app', kind: 'custom', mapping: {} }, 'o');
    expect((await tasks.callTool(info({ appId: null }), req({ endpointId: mine.endpoint._id }))).reason).toBe('not_application_call');
    expect((await tasks.callTool(info({ appId: other._id }), req({ endpointId: mine.endpoint._id }))).reason).toBe('endpoint_not_found');
    await env.webhooks.update(mine.app._id, mine.endpoint._id, { enabled: false }, 'o');
    expect((await tasks.callTool(info({ appId: mine.app._id }), req({ endpointId: mine.endpoint._id }))).reason).toBe('endpoint_not_found');
    expect(received).toHaveLength(0);
  });

  it('fails on a wrong answer shape, a missing or long value, an HTTP error and a timeout', async () => {
    const { app, endpoint } = await appWithEndpoint();
    const call = () => tasks.callTool(info({ appId: app._id }), req({ endpointId: endpoint._id, timeoutSec: 1 }));
    for (const body of ['not json', JSON.stringify({ variables: {} }), JSON.stringify({ variables: { plan: 'x'.repeat(65) } }), JSON.stringify({ variables: { plan: 'a' }, extra: 1 }), JSON.stringify({ plan: 'gold' })]) {
      reply = { status: 200, body };
      expect(await call()).toMatchObject({ ok: false, reason: 'bad_response' });
    }
    reply = { status: 500, body: '{}' };
    expect(await call()).toMatchObject({ ok: false });
    reply = { status: 200, body: JSON.stringify({ variables: { plan: 'gold' } }), delayMs: 1600 };
    expect(await call()).toMatchObject({ ok: false });
    const failures = await env.db.col('audit_logs').countDocuments({ action: 'ivr.tool.called', result: 'failure' });
    expect(failures).toBe(7);
  });

  it('the SSRF guard applies: without the test override a loopback endpoint is blocked and never contacted', async () => {
    const { app, endpoint } = await appWithEndpoint();
    const strict = new IvrTasksService(env.db, env.vault, env.audit, () => new Date()); // production behaviour
    const r = await strict.callTool(info({ appId: app._id }), req({ endpointId: endpoint._id }));
    expect(r.ok).toBe(false);
    expect(received).toHaveLength(0);
    expect(await env.db.col('audit_logs').findOne({ action: 'ivr.tool.called', result: 'denied' })).toBeTruthy();
  });

  describe('callback', () => {
    it('stores one request for the caller number, once per session and node', async () => {
      const t0 = new Date();
      const a = await tasks.requestCallback(info({ appId: 'app-1' }), { flowId: 'f1', node: 'cb', delayMinutes: 15, lang: 'en' });
      expect(a).toMatchObject({ _id: '11111111-1111-4111-8111-111111111111:cb', number: '+919812345678', app_id: 'app-1', state: 'pending', flow_id: 'f1' });
      expect(a!.due_at.getTime() - t0.getTime()).toBeGreaterThanOrEqual(15 * 60_000 - 2000);
      const seen: { replayed?: boolean } = {};
      const again = await tasks.requestCallback(info({ appId: 'app-1' }), { flowId: 'f1', node: 'cb', delayMinutes: 15, lang: 'en' }, seen);
      expect(again!._id).toBe(a!._id);
      expect(seen.replayed).toBe(true); // a replay is reported, so the call event is not emitted twice
      expect(await env.db.col('ivr_callbacks').countDocuments({})).toBe(1);
      await tasks.requestCallback(info({ appId: 'app-1' }), { flowId: 'f1', node: 'cb2', delayMinutes: 0, lang: 'en' });
      expect((await tasks.list({ appId: 'app-1', state: 'pending', limit: 10 })).map((x) => x.node)).toEqual(expect.arrayContaining(['cb', 'cb2']));
      expect(await env.db.col('audit_logs').countDocuments({ action: 'ivr.callback.requested' })).toBe(2);
    });

    it('refuses a caller that is not a dialable number (extension, hidden)', async () => {
      expect(await tasks.requestCallback(info({ from: '1001' }), { flowId: 'f1', node: 'cb', delayMinutes: 1, lang: 'en' })).toBeNull();
      expect(await tasks.requestCallback(info({ from: '' }), { flowId: 'f1', node: 'cb', delayMinutes: 1, lang: 'en' })).toBeNull();
      expect(await env.db.col('ivr_callbacks').countDocuments({})).toBe(0);
    });
  });
});
