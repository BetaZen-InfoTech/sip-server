import { randomUUID } from 'node:crypto';
import { CallMetadata, CreateCallInput } from '../../src/apps/call-requests.service';
import type { CallEventDoc, CallSessionDoc } from '../../src/telephony/call-model';
import type { IvrRunDoc } from '../../src/voice/ivr.service';
import { makeEnv, type Env } from '../events/support';

const APP = 'app-parity';
const T_WS = randomUUID();
const T_PLAIN = randomUUID();

describe('0.9.0 event parity in the existing runtime', () => {
  let env: Env;
  beforeEach(async () => {
    env = await makeEnv();
    const now = new Date();
    await env.db.col('tenants').insertMany([
      { _id: T_WS, app_id: APP, name: 'ws', external_ref: 'ws-1', agency_id: 'ag-1', workstation_id: 'ws-1', status: 'active', created_at: now, updated_at: now },
      { _id: T_PLAIN, app_id: APP, name: 'plain', external_ref: 'x', agency_id: null, status: 'active', created_at: now, updated_at: now },
    ] as never);
  });
  afterEach(async () => {
    await env.close();
  });

  const session = (o: Partial<CallSessionDoc>): CallSessionDoc =>
    ({ _id: randomUUID(), direction: 'inbound', answered_at: null, end_reason: null, did: '+911140000001', legs: [], app_id: APP, tenant_id: T_WS, voice_account_id: null, app_metadata: null, state: 'ended', from: '+919000000001', to: '+911140000001', created_at: new Date(), talk_seconds: 0, ...o }) as unknown as CallSessionDoc;
  let seq = 1;
  const ev = (s: CallSessionDoc, type: string, data: CallEventDoc['data'] = {}): CallEventDoc => ({ _id: randomUUID(), session_id: s._id, seq: seq++, type, leg_id: null, at: new Date(), data }) as CallEventDoc;
  const run = (s: CallSessionDoc, e: CallEventDoc) => env.db.transaction(async (tx) => env.events.router.onCallEvent(s, e, tx));
  const rows = () => env.db.col<{ type: string; body: string; dedupe_key: string | null }>('event_outbox').find({ app_id: APP }).sort({ sequence: 1 }).toArray();
  const types = async () => (await rows()).map((r) => r.type);

  it('call.rejected is emitted next to call.missed / call.failed, once, with the reason', async () => {
    const inbound = session({ end_reason: 'rejected' });
    await run(inbound, ev(inbound, 'ended'));
    await run(inbound, ev(inbound, 'ended')); // replay
    expect(await types()).toEqual(['call.missed', 'call.rejected']);
    const outbound = session({ direction: 'outbound', end_reason: 'rejected' });
    await run(outbound, ev(outbound, 'ended'));
    expect((await types()).slice(2)).toEqual(['call.failed', 'call.rejected']);
    const answered = session({ end_reason: 'rejected', answered_at: new Date() });
    await run(answered, ev(answered, 'ended'));
    expect((await types()).slice(4)).toEqual(['call.failed']);
    const refused = session({ end_reason: 'rejected' });
    await run(refused, ev(refused, 'refused', { reason: 'rejected' }));
    const cap = session({ end_reason: 'capacity' });
    await run(cap, ev(cap, 'refused', { reason: 'capacity' }));
    const all = await rows();
    expect(all.slice(5).map((r) => r.type)).toEqual(['call.failed', 'call.rejected', 'call.failed', 'channel.limit.reached']);
    expect(JSON.parse(all[1]!.body).data).toMatchObject({ reason: 'rejected', direction: 'inbound' });
  });

  it('IVR execution started / completed carry flow, version, entry DID, outcome and duration', async () => {
    const s = session({});
    const t0 = new Date('2026-01-01T00:00:00Z');
    await env.db.col<IvrRunDoc>('ivr_runs').insertOne({ _id: s._id, flow_id: 'flow-1', version: 3, started_at: t0, ended_at: new Date(t0.getTime() + 4200), outcome: 'transferred', path: [] } as never);
    await run(s, ev(s, 'ivr_started', { flowId: 'flow-1', version: 3 }));
    await run(s, ev(s, 'ivr_ended', { outcome: 'transferred' }));
    const r = await rows();
    expect(r.map((x) => x.type)).toEqual(['ivr.execution.started', 'ivr.execution.completed']);
    expect(JSON.parse(r[0]!.body).data.ivr).toEqual({ flowId: 'flow-1', version: 3, entryDid: '+911140000001' });
    expect(JSON.parse(r[1]!.body).data.ivr).toEqual({ outcome: 'transferred', entryDid: '+911140000001', flowId: 'flow-1', version: 3, durationMs: 4200 });
  });

  it('ai.session.* are emitted in addition to ai.started / ai.completed; provider failures are ai.session.failed', async () => {
    const s = session({});
    await run(s, ev(s, 'ai_started', { aiSessionId: 'a1', agentId: 'ag', agentVersion: 2, origin: 'ivr' }));
    await run(s, ev(s, 'ai_ended', { aiSessionId: 'a1', endReason: 'completed', audioInMs: 10, audioOutMs: 20 }));
    const s2 = session({});
    await run(s2, ev(s2, 'ai_ended', { aiSessionId: 'a2', endReason: 'provider_error' }));
    const r = await rows();
    expect(r.map((x) => x.type)).toEqual(['ai.started', 'ai.session.started', 'ai.completed', 'ai.session.completed', 'ai.completed', 'ai.session.failed']);
    expect(JSON.parse(r[1]!.body).data).toMatchObject({ aiSessionId: 'a1', agentId: 'ag', origin: 'ivr' });
    expect(JSON.parse(r[3]!.body).data).toMatchObject({ aiSessionId: 'a1', endReason: 'completed', usage: { audioInMs: 10, audioOutMs: 20 } });
    expect(JSON.parse(r[5]!.body).data).toMatchObject({ aiSessionId: 'a2', endReason: 'provider_error' });
  });

  it('the envelope carries workstationId / agencyId / correlationId only when known', async () => {
    const withAll = session({ app_metadata: { correlationId: 'corr-42', module: 'crm' } });
    await run(withAll, ev(withAll, 'created'));
    const plainTenant = session({ tenant_id: T_PLAIN });
    await run(plainTenant, ev(plainTenant, 'created'));
    const noTenant = session({ tenant_id: null });
    await run(noTenant, ev(noTenant, 'created'));
    const [a, b, c] = (await rows()).map((r) => JSON.parse(r.body));
    expect(a).toMatchObject({ workstationId: 'ws-1', agencyId: 'ag-1', correlationId: 'corr-42' });
    for (const x of [b, c]) {
      expect(x).not.toHaveProperty('workstationId');
      expect(x).not.toHaveProperty('agencyId');
      expect(x).not.toHaveProperty('correlationId');
    }
  });

  it('a tenant of another application never supplies workstation or agency', async () => {
    const s = session({ app_id: 'other-app' });
    await run(s, ev(s, 'created'));
    const r = await env.db.col<{ body: string }>('event_outbox').find({ app_id: 'other-app' }).toArray();
    expect(JSON.parse(r[0]!.body)).not.toHaveProperty('workstationId');
  });
});

describe('call metadata (D13)', () => {
  const base = { voiceAccountId: randomUUID(), destination: '+911140000001' };
  it('accepts the well-known keys and keeps the existing limits', () => {
    const ok = { module: 'crm', entityType: 'lead', entityId: 'L-1', initiatedBy: 'user-9', correlationId: 'c-1' };
    expect(CreateCallInput.safeParse({ ...base, metadata: ok }).success).toBe(true);
    const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, 'v']));
    expect(CallMetadata.safeParse(eleven).success).toBe(false);
    expect(CallMetadata.safeParse({ a: 'x'.repeat(257) }).success).toBe(false);
    expect(CallMetadata.safeParse({ correlationId: 'x'.repeat(129) }).success).toBe(false);
    expect(CallMetadata.safeParse({ correlationId: 'x'.repeat(128) }).success).toBe(true);
    expect(CallMetadata.safeParse({ 'bad key': 'x' }).success).toBe(false);
  });
  it('metadata cannot override ownership: top-level ownership fields stay rejected', () => {
    expect(CreateCallInput.safeParse({ ...base, appId: 'x' }).success).toBe(false);
    expect(CreateCallInput.safeParse({ ...base, tenantId: 't' }).success).toBe(false);
    expect(CreateCallInput.safeParse({ ...base, workstationId: 'w' }).success).toBe(false);
  });
});
