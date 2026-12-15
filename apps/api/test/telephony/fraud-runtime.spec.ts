import { makeHarness, until, OWNER, type Harness } from '../support/call-harness';

/** The call runtime with the real FraudGuardService attached (app-context wires it). A simulated carrier: the ARI stub. */
describe('call runtime with SIP fraud protection', () => {
  let h: Harness;
  // The clock follows real time unless a test freezes it: "inside one second" must not depend on how loaded the machine is.
  const clock: { frozenAt: number | null } = { frozenAt: null };
  beforeEach(async () => {
    clock.frozenAt = null;
    h = await makeHarness({ appOpts: { now: () => new Date(clock.frozenAt ?? Date.now()) } });
    // alice may dial +91 and a blocked range, so only the fraud policy can refuse it
    await h.ctx.sip.updateEndpoint(h.ids.alice, { allowedPrefixes: ['+91', '+979', '+44'] }, OWNER);
  });
  afterEach(async () => h.close());
  const out = (dest: string, name = 'PJSIP/alice-0000abcd') =>
    h.startCall({ context: 'bz-out-jio-main', exten: 's', caller: '+911140000001', name, args: ['out', 'jio-main', dest] });

  it('refuses a blocked destination without ever creating the trunk leg', async () => {
    const c = await out('+97912345678');
    const d = (await h.session(c.sid))!;
    expect(d.state).toBe('failed');
    expect(d.end_reason).toBe('fraud_blocked');
    expect(h.stub.requests.filter((r) => r.path === '/channels/create')).toHaveLength(0);
    await h.ctx.fraud.flush();
    expect(await h.db.col('fraud_events').countDocuments({ reason: 'destination_blocked', path: 'sip_outbound' })).toBe(1);
  });

  it('international is refused by default even when the endpoint allows the prefix, and passes once allow-listed', async () => {
    expect((await h.session((await out('+442012345678')).sid))!.end_reason).toBe('fraud_blocked');
    const p = await h.ctx.fraud.policy();
    await h.ctx.fraud.updatePolicy({ ...p, international: 'allow_listed', internationalAllow: ['+44'] }, 'owner-1');
    const c = await out('+442012345678');
    expect((await h.session(c.sid))!.state).not.toBe('failed');
  });

  it('the second call of an endpoint inside one second is refused (default 1 call per second)', async () => {
    clock.frozenAt = Date.now(); // both calls happen in the same instant
    const first = await out('+919876543210');
    expect((await h.session(first.sid))!.state).not.toBe('failed');
    const second = await out('+919876543211');
    expect((await h.session(second.sid))!.end_reason).toBe('fraud_blocked');
    await h.ctx.fraud.flush();
    expect(await h.db.col('fraud_events').countDocuments({ reason: 'endpoint_cps' })).toBe(1);
  });

  it('concurrent calls per endpoint: refused beyond the limit, allowed again when a call ends', async () => {
    await h.ctx.fraud.putLimit('endpoint:alice', { cps: 50, maxConcurrent: 1 }, 'owner-1');
    const first = await out('+919876543210');
    await h.connect(first);
    const second = await out('+919876543211');
    expect((await h.session(second.sid))!.end_reason).toBe('fraud_blocked');
    await h.ctx.calls.hangup(first.sid, {}, OWNER);
    await until(async () => (await h.session(first.sid))?.state === 'completed');
    const third = await out('+919876543212');
    expect((await h.session(third.sid))!.state).not.toBe('failed');
  });

  it('terminateForPolicy ends a live call with the policy reason and hangs up the legs', async () => {
    await h.ctx.fraud.putLimit('endpoint:alice', { cps: 50 }, 'owner-1');
    const c = await out('+919876543210');
    await h.connect(c);
    expect(h.ctx.calls.activeSessions({ direction: 'outbound' }).map((s) => s._id)).toContain(c.sid);
    expect(await h.ctx.calls.terminateForPolicy(c.sid, 'spend_cap')).toBe(true);
    const end = await until(async () => {
      const d = await h.session(c.sid);
      return d && d.state === 'completed' ? d : null;
    });
    expect(end.end_reason).toBe('spend_cap');
    expect(await h.ctx.calls.terminateForPolicy(c.sid, 'spend_cap')).toBe(false); // already over
    expect(await h.db.col('audit_logs').countDocuments({ action: 'calls.policy_terminated' })).toBeGreaterThan(0);
  });

  it('the API originate refuses a blocked external destination before any phone rings', async () => {
    await expect(h.ctx.calls.originate(h.ids.alice, '+97912345678', OWNER)).rejects.toMatchObject({ code: 'fraud_blocked' });
    expect(h.stub.requests.filter((r) => r.method === 'POST' && r.path === '/channels')).toHaveLength(0);
    await h.ctx.calls.originate(h.ids.alice, '1002', OWNER); // internal destinations are not subject to the destination policy
  });

  it('inbound calls over the trunk rate limit are refused', async () => {
    const refused: string[] = [];
    for (let i = 0; i < 25; i++) {
      const a = h.stub.inbound({ context: 'bz-in-jio-main', exten: '+911140000001', args: ['ep', 'bob'], caller: '+919800000000', id: `in-${i}` });
      refused.push(a);
    }
    await until(async () => (await h.db.col('call_sessions').countDocuments()) >= 25);
    await h.ctx.fraud.flush();
    expect(await h.db.col('fraud_events').countDocuments({ reason: 'trunk_inbound_cps' })).toBeGreaterThan(0);
  });
});
