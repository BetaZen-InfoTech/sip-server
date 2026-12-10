import { renderAsterisk, type RenderInput } from '../../src/telephony/asterisk-render';
import { inboundForms } from '../../src/telephony/sip-model';
import { OWNER } from '../support/call-harness';
import { makeV1Harness, type V1Harness } from '../support/app-harness';
import { publishedFlow, VOICE_ACTOR } from '../support/voice-fixtures';

const trunkInput = (managed: boolean, mode: 'controlled' | 'direct'): RenderInput => ({
  revision: 1,
  callRuntime: mode,
  endpoints: [],
  trunks: [
    {
      name: 'jio-main', operator: 'jio', authMode: 'ip', host: '203.0.113.10', port: 5060, transport: 'udp', matchCidrs: ['203.0.113.0/28'], codecs: ['alaw'], dtmfMode: 'rfc4733', numberFormat: 'national0', maxChannels: 5, username: null, password: null, fromDomain: null,
      dids: [{ e164: '+911140000002', endpointUsername: null, label: '', managed }],
    },
  ],
});

describe('DID routes: dialplan', () => {
  it('a managed DID without an endpoint enters Stasis in controlled mode only; direct mode is unchanged', () => {
    const on = renderAsterisk(trunkInput(true, 'controlled')).dialplan;
    expect(on).toContain('Stasis(bz-calls,did,+911140000002)');
    expect(on).toContain('Gosub(bz-limit,s,1(jio-main,5))');
    const off = renderAsterisk(trunkInput(false, 'controlled')).dialplan;
    expect(off).not.toContain('did,+911140000002');
    expect(off).toContain('Hangup(21)');
    expect(renderAsterisk(trunkInput(true, 'direct')).dialplan).toBe(renderAsterisk(trunkInput(false, 'direct')).dialplan);
  });

  it('every national form of the DID is covered by the same Stasis line', () => {
    const dp = renderAsterisk(trunkInput(true, 'controlled')).dialplan;
    for (const f of inboundForms('+911140000002')) expect(dp).toContain(`exten => ${f},1,`);
  });
});

describe('DID routes: service', () => {
  let h: V1Harness;
  beforeEach(async () => (h = await makeV1Harness()));
  afterEach(async () => h.closeAll());
  const routes = () => h.ctx.voice.didRoutes;

  it('the owner routes a number to a published flow; unpublished or unknown targets are refused', async () => {
    const f = await publishedFlow(h.ctx);
    const view = await routes().set('+911140000001', { kind: 'owner' }, { kind: 'ivr', flowId: f.id }, VOICE_ACTOR);
    expect(view).toMatchObject({ did: '+911140000001', endpoint: 'bob', target: { kind: 'ivr', flowId: f.id, publishedVersion: 1 }, effective: 'managed' });
    const draft = await h.ctx.voice.ivr.create({ kind: 'owner' }, { name: 'Unpublished', languages: ['en'], defaultLanguage: 'en' }, VOICE_ACTOR);
    await expect(routes().set('+911140000001', { kind: 'owner' }, { kind: 'ivr', flowId: draft.id }, VOICE_ACTOR)).rejects.toMatchObject({ code: 'flow_not_published' });
    await expect(routes().set('+911140000001', { kind: 'owner' }, { kind: 'ivr', flowId: '11111111-1111-4111-8111-111111111111' }, VOICE_ACTOR)).rejects.toMatchObject({ code: 'not_found' });
    await expect(routes().set('+919999999999', { kind: 'owner' }, { kind: 'ivr', flowId: f.id }, VOICE_ACTOR)).rejects.toMatchObject({ code: 'not_found' });
    await expect(routes().set('bad', { kind: 'owner' }, { kind: 'ivr', flowId: f.id }, VOICE_ACTOR)).rejects.toMatchObject({ code: 'validation_failed' });
    const audit = await h.db.col('audit_logs').find({ action: 'ivr.did_route.set' }).toArray();
    expect(audit).toHaveLength(1);
  });

  it('decide() intercepts a DID that has an endpoint, in every national form, and ignores unknown numbers', async () => {
    const f = await publishedFlow(h.ctx);
    await routes().set('+911140000001', { kind: 'owner' }, { kind: 'ivr', flowId: f.id }, VOICE_ACTOR);
    const runnable = async () => true;
    for (const form of inboundForms('+911140000001')) {
      const r = await routes().decide('jio-main', form, runnable);
      expect(r.decision).toEqual({ kind: 'ivr', flowId: f.id });
      expect(r.did).toBe('+911140000001');
    }
    expect((await routes().decide('jio-main', '+911149999999', runnable)).decision).toBeNull();
    expect((await routes().decide('other-trunk', '+911140000001', runnable)).decision).toBeNull();
    expect((await routes().decide(null, '+911140000001', runnable)).decision).toBeNull();
    // A target that is no longer runnable falls back to the Phase 7 route.
    expect((await routes().decide('jio-main', '+911140000001', async () => false)).decision).toBeNull();
  });

  it('clearing a route restores the endpoint route', async () => {
    const f = await publishedFlow(h.ctx);
    await routes().set('+911140000001', { kind: 'owner' }, { kind: 'ivr', flowId: f.id }, VOICE_ACTOR);
    await routes().clear('+911140000001', { kind: 'owner' }, VOICE_ACTOR);
    expect((await routes().list({ kind: 'owner' })).find((v) => v.did === '+911140000001')).toMatchObject({ target: null, effective: 'endpoint' });
    await expect(routes().clear('+911140000001', { kind: 'owner' }, VOICE_ACTOR)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a DID without an endpoint needs an apply until the dialplan has been applied; direct mode makes the route inactive', async () => {
    const f = await publishedFlow(h.ctx);
    await h.ctx.sip.createDid({ number: '+911140000002', trunkId: h.ids.trunk }, OWNER);
    await routes().set('+911140000002', { kind: 'owner' }, { kind: 'ivr', flowId: f.id }, VOICE_ACTOR);
    expect((await routes().list({ kind: 'owner' })).find((v) => v.did === '+911140000002')!.effective).toBe('apply_required');
    const preview = await h.ctx.sip.preview();
    expect(preview.dialplan).toContain('Stasis(bz-calls,did,+911140000002)');
    await h.db.col('server_settings').updateOne({ _id: 'calls.applied_runtime_mode' as never }, { $set: { value: 'direct', updated_at: new Date(), updated_by: 'owner-1' } }, { upsert: true });
    expect((await routes().list({ kind: 'owner' })).find((v) => v.did === '+911140000002')!.effective).toBe('inactive_direct_mode');
  });

  it('applications: only allocated numbers, only their own flows', async () => {
    const own = await publishedFlow(h.ctx);
    const a1 = await h.mkApp('app one');
    const a2 = await h.mkApp('app two');
    const other = await h.ctx.voice.ivr.create({ kind: 'app', appId: a2.app._id }, { name: 'Theirs', languages: ['en'], defaultLanguage: 'en', appId: a2.app._id }, { type: 'application', id: a2.app._id, appId: a2.app._id });
    const now = new Date();
    await h.db.col('did_allocations').insertOne({ _id: '+911140000001', app_id: a1.app._id, tenant_id: null, note: '', allocated_at: now, allocated_by: 'o' } as never);
    const app1 = { kind: 'app' as const, appId: a1.app._id };
    const actor = { type: 'application' as const, id: a1.app._id, appId: a1.app._id };
    // Owner flow is not the application's flow.
    await expect(routes().set('+911140000001', app1, { kind: 'ivr', flowId: own.id }, actor)).rejects.toMatchObject({ code: 'not_found' });
    await expect(routes().set('+911140000001', app1, { kind: 'ivr', flowId: other.id }, actor)).rejects.toMatchObject({ code: 'not_found' });
    // A number that is not allocated to it does not exist for it.
    await h.ctx.sip.createDid({ number: '+911140000003', trunkId: h.ids.trunk }, OWNER);
    await expect(routes().set('+911140000003', app1, { kind: 'ivr', flowId: own.id }, actor)).rejects.toMatchObject({ code: 'not_found' });
    expect((await routes().list(app1)).map((v) => v.did)).toEqual(['+911140000001']);
    expect((await routes().list({ kind: 'app', appId: 'app-9' }))).toEqual([]);
  });
});
