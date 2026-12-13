import { DidRoutesService } from '../../src/voice/did-routes.service';
import { fallbackReasonOf } from '../../src/voice/did-routing-model';
import { renderAsterisk } from '../../src/telephony/asterisk-render';
import { makeV1Harness, type V1Harness } from '../support/app-harness';
import { publishedFlow } from '../support/voice-fixtures';

const MON_10_IST = new Date('2026-12-14T04:30:00Z'); // Monday 10:00 Asia/Kolkata
const MON_20_IST = new Date('2026-12-14T14:30:00Z'); // Monday 20:00 Asia/Kolkata
const DID = '+911140000001';
const WEEKDAYS = { tz: 'Asia/Kolkata', weekly: [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }] };

describe('DID business hours and fallback (SIP-06)', () => {
  let h: V1Harness;
  let clock: Date;
  let svc: DidRoutesService;
  beforeEach(async () => {
    h = await makeV1Harness();
    clock = MON_10_IST;
    svc = new DidRoutesService(h.db, h.ctx.audit, () => clock);
  });
  afterEach(async () => h.closeAll());

  it('stores a schedule and a fallback, audits both and refuses bad input', async () => {
    const r = await svc.setSchedule(DID, { ...WEEKDAYS, holidays: ['2026-12-25', '2026-12-25'], closedTarget: { kind: 'reject' } }, 'owner-1');
    expect(r.schedule).toMatchObject({ tz: 'Asia/Kolkata', holidays: ['2026-12-25'], closedTarget: { kind: 'reject' } });
    await svc.setFallback(DID, { afterSec: 20, onNoAnswer: { kind: 'endpoint', endpointId: h.ids.alice } }, 'owner-1');
    expect(await h.db.col('audit_logs').countDocuments({ action: { $in: ['sip.did.schedule_set', 'sip.did.fallback_set'] } })).toBe(2);
    await expect(svc.setSchedule(DID, { ...WEEKDAYS, tz: 'Mars/Base', closedTarget: { kind: 'reject' } }, 'owner-1')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(svc.setSchedule(DID, { ...WEEKDAYS, closedTarget: { kind: 'reject' }, extra: 1 }, 'owner-1')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(svc.setSchedule(DID, { tz: 'Asia/Kolkata', weekly: [{ days: [1], from: '18:00', to: '09:00' }], closedTarget: { kind: 'reject' } }, 'owner-1')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(svc.setFallback(DID, { afterSec: 20 }, 'owner-1')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(svc.setSchedule('+919999999999', { ...WEEKDAYS, closedTarget: { kind: 'reject' } }, 'owner-1')).rejects.toMatchObject({ code: 'not_found' });
    await expect(svc.setFallback(DID, { onBusy: { kind: 'endpoint', endpointId: '11111111-1111-4111-8111-111111111111' } }, 'owner-1')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('admission: open = continue (with the fallback ring time), closed reject / endpoint / flow', async () => {
    await svc.setSchedule(DID, { ...WEEKDAYS, closedTarget: { kind: 'reject' } }, 'owner-1');
    await svc.setFallback(DID, { afterSec: 15, onBusy: { kind: 'reject' } }, 'owner-1');
    const q = { trunk: 'jio-main', exten: DID };
    expect(await svc.admission(q)).toEqual({ action: 'continue', did: DID, afterSec: 15 });
    clock = MON_20_IST;
    expect(await svc.admission(q)).toEqual({ action: 'reject', did: DID });
    for (const f of ["01140000001", "1140000001"]) expect((await svc.admission({ trunk: "jio-main", exten: f })).action).toBe("reject");
    svc.invalidate();
    await svc.setSchedule(DID, { ...WEEKDAYS, closedTarget: { kind: 'endpoint', endpointId: h.ids.carol } }, 'owner-1');
    expect(await svc.admission(q)).toEqual({ action: 'endpoint', did: DID, username: 'carol' });
    // holiday closes a whole open day
    clock = MON_10_IST;
    expect((await svc.admission(q)).action).toBe('continue');
    await svc.setSchedule(DID, { ...WEEKDAYS, holidays: ['2026-12-14'], closedTarget: { kind: 'reject' } }, 'owner-1');
    expect((await svc.admission(q)).action).toBe('reject');
    // unknown number or trunk: nothing to decide
    expect(await svc.admission({ trunk: 'jio-main', exten: '+911149999999' })).toEqual({ action: 'continue', did: null, afterSec: null });
  });

  it('a closed-hours target that is no longer usable refuses the call instead of ringing the office', async () => {
    await svc.setSchedule(DID, { ...WEEKDAYS, closedTarget: { kind: 'endpoint', endpointId: h.ids.carol } }, 'owner-1');
    clock = MON_20_IST;
    await h.db.col('sip_endpoints').updateOne({ _id: h.ids.carol as never }, { $set: { enabled: false } });
    expect((await svc.admission({ trunk: 'jio-main', exten: DID })).action).toBe('reject');
  });

  it('decide: a closed flow wins over the normal route; other closed targets leave the decision to the runtime', async () => {
    const closedFlow = await publishedFlow(h.ctx);
    const dayFlow = await publishedFlow(h.ctx);
    await h.ctx.voice.didRoutes.set(DID, { kind: 'owner' }, { kind: 'ivr', flowId: dayFlow.id }, { type: 'owner', id: 'owner-1', appId: null });
    svc.invalidate();
    await svc.setSchedule(DID, { ...WEEKDAYS, closedTarget: { kind: 'ivr', flowId: closedFlow.id } }, 'owner-1');
    const runnable = async () => true;
    expect((await svc.decide('jio-main', DID, runnable)).decision).toEqual({ kind: 'ivr', flowId: dayFlow.id });
    clock = MON_20_IST;
    expect((await svc.decide('jio-main', DID, runnable)).decision).toEqual({ kind: 'ivr', flowId: closedFlow.id });
    // the closed flow got archived: the call is refused, never sent to the day route
    expect((await svc.decide('jio-main', DID, async (t) => t.kind === 'ivr' && t.flow_id === dayFlow.id)).decision).toBeNull();
    await h.db.col('ivr_flows').updateOne({ _id: closedFlow.id as never }, { $set: { archived_at: new Date() } });
    expect((await svc.admission({ trunk: 'jio-main', exten: DID })).action).toBe('reject');
    await h.db.col('ivr_flows').updateOne({ _id: closedFlow.id as never }, { $set: { archived_at: null } });
    // closed to an endpoint: no managed decision (the runtime rings the endpoint)
    await svc.setSchedule(DID, { ...WEEKDAYS, closedTarget: { kind: 'endpoint', endpointId: h.ids.carol } }, 'owner-1');
    expect((await svc.decide('jio-main', DID, runnable)).decision).toBeNull();
  });

  it('fallback resolves per reason and returns null when none is configured or the target is gone', async () => {
    await svc.setFallback(DID, { onBusy: { kind: 'endpoint', endpointId: h.ids.alice }, onNoAnswer: { kind: 'reject' } }, 'owner-1');
    const q = { trunk: 'jio-main', exten: DID };
    expect(await svc.fallback({ ...q, reason: 'busy' })).toEqual({ kind: 'endpoint', username: 'alice' });
    expect(await svc.fallback({ ...q, reason: 'no_answer' })).toEqual({ kind: 'reject' });
    expect(await svc.fallback({ ...q, reason: 'offline' })).toBeNull();
    await h.db.col('sip_endpoints').updateOne({ _id: h.ids.alice as never }, { $set: { enabled: false } });
    expect(await svc.fallback({ ...q, reason: 'busy' })).toBeNull();
  });

  it('clear removes the document when nothing is left; listRouting reports direct mode as inactive', async () => {
    await svc.setSchedule(DID, { ...WEEKDAYS, closedTarget: { kind: 'reject' } }, 'owner-1');
    await svc.setFallback(DID, { onBusy: { kind: 'reject' } }, 'owner-1');
    await svc.clearSchedule(DID, 'owner-1');
    expect(await h.db.col('did_routing').countDocuments()).toBe(1);
    await svc.clearFallback(DID, 'owner-1');
    expect(await h.db.col('did_routing').countDocuments()).toBe(0);
    await expect(svc.clearFallback(DID, 'owner-1')).rejects.toMatchObject({ code: 'not_found' });
    await svc.setSchedule(DID, { ...WEEKDAYS, closedTarget: { kind: 'reject' } }, 'owner-1');
    const on = await svc.listRouting();
    expect(on).toMatchObject({ active: true, inactiveReason: null });
    expect(on.items[0]).toMatchObject({ did: DID, closedNow: false });
    await h.db.col('server_settings').updateOne({ _id: 'calls.applied_runtime_mode' as never }, { $set: { value: 'direct', updated_at: new Date(), updated_by: 'owner-1' } }, { upsert: true });
    const off = await svc.listRouting();
    expect(off.active).toBe(false);
    expect(off.inactiveReason).toMatch(/direct mode/);
  });

  it('a number with business hours but no endpoint is rendered into the call runtime (controlled mode only)', async () => {
    await h.ctx.sip.createDid({ number: '+911140000002', trunkId: h.ids.trunk }, 'owner-1');
    expect(await h.ctx.sip.preview().then((p) => p.dialplan)).not.toContain('did,+911140000002');
    await svc.setSchedule('+911140000002', { ...WEEKDAYS, closedTarget: { kind: 'reject' } }, 'owner-1');
    const preview = await h.ctx.sip.preview();
    expect(preview.dialplan).toContain('Stasis(bz-calls,did,+911140000002)');
    const input = await h.ctx.sip.buildRenderInput(9);
    expect(renderAsterisk({ ...input, callRuntime: 'direct' }).dialplan).not.toContain('did,+911140000002');
  });

  it('refuses a holiday that is not a real calendar date', async () => {
    await expect(svc.setSchedule(DID, { ...WEEKDAYS, holidays: ['2026-02-31'], closedTarget: { kind: 'reject' } }, 'owner-1')).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('maps hangup causes to fallback reasons', () => {
    expect(fallbackReasonOf(17)).toBe('busy');
    expect(fallbackReasonOf(19)).toBe('no_answer');
    expect(fallbackReasonOf(20)).toBe('offline');
    expect(fallbackReasonOf(21)).toBeNull();
    expect(fallbackReasonOf(34)).toBeNull();
    expect(fallbackReasonOf(null)).toBeNull();
  });
});
