import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { TestApp, V1Harness } from './app-harness';

/** Two agencies, three workstations, one voice account, call, device, AI agent and IVR flow per workstation. */
export const WORLD_MAPPING = {
  bizenlyApplicationId: 'biz-world',
  agencies: [
    { agencyId: 'ag-A', workstationIds: ['wsA1', 'wsA2'] },
    { agencyId: 'ag-B', workstationIds: ['wsB1'] },
  ],
  storefronts: [
    { host: 'shop.a1.example.com', workstationId: 'wsA1' },
    { host: 'shop.b1.example.com', workstationId: 'wsB1' },
  ],
};
export const WS = ['wsA1', 'wsA2', 'wsB1'] as const;
export type Ws = (typeof WS)[number];

export interface BoundApi {
  status: number;
  body: Record<string, any>;
  token: string;
  get(path: string): request.Test;
  post(path: string, body?: object, key?: string): request.Test;
  patch(path: string, body: object): request.Test;
}

export interface World {
  a: TestApp;
  clientId: string;
  clientSecret: string;
  tenant: Record<Ws, string>;
  va: Record<Ws, string>;
  call: Record<Ws, string>;
  device: Record<Ws, string>;
  agent: Record<Ws, string>;
  flow: Record<Ws, string>;
  sharedAgent: string;
  /** Issues a token with the given parameters (snake_case, as sent to /v1/auth/token). */
  token(params?: Record<string, unknown>): Promise<BoundApi>;
}

export async function bizenlyWorld(h: V1Harness, o: { mapping?: Record<string, unknown> } = {}): Promise<World> {
  const a = await h.mkApp('Bizenly world', { kind: 'bizenly', mapping: o.mapping ?? WORLD_MAPPING });
  await h.ctx.tenancy.importFromMapping(a.app, { type: 'owner', id: 'owner-1' });
  const cred = await h.ctx.apps.createCredential(a.app._id, 'bound clients', 'owner-1');
  const tenants = await h.db.col('tenants').find({ app_id: a.app._id }).toArray();
  const tenant = Object.fromEntries(tenants.map((t) => [t.external_ref, t._id])) as Record<Ws, string>;
  const va = {} as Record<Ws, string>;
  const call = {} as Record<Ws, string>;
  const device = {} as Record<Ws, string>;
  const agent = {} as Record<Ws, string>;
  const flow = {} as Record<Ws, string>;
  const now = new Date();
  for (const ws of WS) {
    const r = await a.post('/v1/voice-accounts', { tenantId: tenant[ws], displayName: `Agent ${ws}` }).expect(201);
    va[ws] = r.body.voiceAccount.id;
  }
  await h.markApplied();
  for (const ws of WS) {
    const ep = (await h.db.col('voice_accounts').findOne({ _id: va[ws] as never }))!.endpoint_id;
    call[ws] = randomUUID();
    await h.db.col('call_sessions').insertOne({
      _id: call[ws], state: 'active', direction: 'inbound', a_channel_id: `ch-${ws}`, legs: [], created_at: now, version: 1,
      app_id: a.app._id, tenant_id: tenant[ws], voice_account_id: va[ws], from: '+919800000001', to: '1001', did: null,
      ringing_at: null, answered_at: now, ended_at: null, talk_seconds: null, end_reason: null,
    } as never);
    device[ws] = randomUUID();
    await h.db.col('devices').insertOne({
      _id: device[ws], app_id: a.app._id, tenant_id: tenant[ws], voice_account_id: va[ws], installation_id: `install-${ws}-0001`, platform: 'web', label: null, app_version: null,
      push_kind: 'none', push_env: null, push_topic: null, push_secret_id: null, push_fingerprint: null, push_suffix: null, last_push_at: null, last_push_error: null, push_failures: 0,
      state: 'active', revoked_at: null, revoked_by: null, revoke_reason: null, last_seen_at: now, created_at: now, updated_at: now,
    } as never);
    agent[ws] = randomUUID();
    await h.db.col('ai_agents').insertOne({
      _id: agent[ws], kind: 'voice_agent', name: `Agent bot ${ws}`, app_id: a.app._id, tenant_id: tenant[ws], draft: {}, draft_rev: 1, draft_updated_at: now, published_version: null, archived_at: null, created_at: now, updated_at: now,
    } as never);
    flow[ws] = randomUUID();
    await h.db.col('ivr_flows').insertOne({
      _id: flow[ws], name: `Flow ${ws}`, app_id: a.app._id, tenant_id: tenant[ws], languages: ['en'], default_language: 'en', draft: {}, draft_rev: 1, draft_updated_at: now, published_version: null, archived_at: null, created_at: now, updated_at: now,
    } as never);
    void ep;
  }
  const sharedAgent = randomUUID();
  await h.db.col('ai_agents').insertOne({
    _id: sharedAgent, kind: 'voice_agent', name: 'Shared bot', app_id: a.app._id, tenant_id: null, draft: {}, draft_rev: 1, draft_updated_at: now, published_version: null, archived_at: null, created_at: now, updated_at: now,
  } as never);

  const token = async (params: Record<string, unknown> = {}): Promise<BoundApi> => {
    const res = await h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret, ...params });
    const t = String(res.body.access_token ?? '');
    const auth = (r: request.Test) => r.set('Authorization', `Bearer ${t}`);
    return {
      status: res.status,
      body: res.body,
      token: t,
      get: (p) => auth(h.v1().get(p)),
      post: (p, body, key) => {
        const r = auth(h.v1().post(p));
        if (key) r.set('Idempotency-Key', key);
        return body === undefined ? r : r.send(body);
      },
      patch: (p, body) => auth(h.v1().patch(p)).send(body),
    };
  };
  return { a, clientId: cred.clientId, clientSecret: cred.clientSecret, tenant, va, call, device, agent, flow, sharedAgent, token };
}
