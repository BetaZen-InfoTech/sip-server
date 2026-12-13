import type { CallSessionDoc } from '../../src/telephony/call-model';
import { makeHarness, until, OWNER, type Harness } from '../support/call-harness';

// Each harness build runs every migration (~260 index creations) on a fresh database; under CPU load that alone takes tens of seconds.
const HOOK_MS = 120_000;
const INTERNAL = { context: 'bz-internal', exten: '1002', caller: '1001', args: ['ep', 'bob'] };

describe('call runtime: controlled calls', () => {
  let h: Harness;
  beforeEach(async () => (h = await makeHarness()), HOOK_MS);
  afterEach(async () => h?.close());
  const reqs = (m: string, re: RegExp) => h.stub.requestsMatching(m, re);

  it('internal call: ring, bridge, dial, answer, active, hangup, final record', async () => {
    const c = await h.startCall(INTERNAL);
    const doc = (await h.session(c.sid))!;
    expect(doc).toMatchObject({ direction: 'internal', from: '1001', to: '1002', controlled: true });
    expect(reqs('POST', new RegExp(`/channels/${c.a}/ring`))).toHaveLength(1);
    const create = h.stub.requests.find((r) => r.path === '/channels/create')!;
    expect(create.query).toMatchObject({ endpoint: 'PJSIP/bob', app: 'bz-calls', appArgs: `leg,${c.sid}`, channelId: c.b, originator: c.a });
    expect(h.stub.requests.find((r) => r.path === `/channels/${c.b}/dial`)!.query).toMatchObject({ caller: c.a, timeout: '30' });
    await until(async () => (await h.session(c.sid))?.state === 'ringing');
    await h.connect(c);
    const act = (await h.session(c.sid))!;
    expect(act.answered_at).not.toBeNull();
    expect(h.stub.bridges.get(`bz-${c.sid}`)!.channels.sort()).toEqual([c.a, c.b].sort());
    expect(reqs('POST', new RegExp(`/channels/${c.a}/answer`))).toHaveLength(1);

    await h.ctx.calls.hangup(c.sid, {}, OWNER);
    const end = await until(async () => {
      const d = await h.session(c.sid);
      return d && d.state === 'completed' ? d : null;
    });
    await h.ctx.calls.idle();
    expect(end.end_reason).toBe('normal');
    expect(end.talk_seconds).not.toBeNull();
    expect(h.stub.bridges.size).toBe(0);
    expect(h.stub.channels.size).toBe(0);
    const events = await h.db.col('call_events').find({ session_id: c.sid }).sort({ seq: 1 }).toArray();
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(['created', 'answered', 'hangup_requested', 'ended']));
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect((await h.ctx.calls.active()).sessions).toHaveLength(0);
  });

  it('inbound call is recognised from the dialplan context and DID', async () => {
    const c = await h.startCall({ context: 'bz-in-jio-main', exten: '+911140000001', caller: '+919000000001', args: ['ep', 'bob'] });
    expect(await h.session(c.sid)).toMatchObject({ direction: 'inbound', trunk_name: 'jio-main', did: '+911140000001', from: '+919000000001' });
  });

  it('unknown or disabled endpoint is refused and recorded', async () => {
    const a = h.stub.inbound({ ...INTERNAL, args: ['ep', 'nobody'] });
    const d = await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
    expect(d.state).toBe('failed');
    await until(() => !h.stub.channels.has(a));
  });

  it('callee busy fails the call and hangs up the caller', async () => {
    const c = await h.startCall(INTERNAL);
    h.stub.busy(c.b);
    const d = await until(async () => {
      const x = await h.session(c.sid);
      return x && x.state === 'failed' ? x : null;
    });
    await h.ctx.calls.idle();
    expect(d.end_reason).toBe('busy');
    expect(d.hangup_cause).toBe(17);
    // The caller hears busy, not normal clearing.
    expect(Number(reqs('DELETE', new RegExp(`/channels/${c.a}$`))[0]!.query.reason_code)).toBe(17);
    expect(h.stub.channels.has(c.a)).toBe(false);
    expect(h.stub.bridges.size).toBe(0);
  });

  it('caller cancels while ringing: canceled, callee leg hung up', async () => {
    const c = await h.startCall(INTERNAL);
    h.stub.hangup(c.a);
    const d = await until(async () => {
      const x = await h.session(c.sid);
      return x && x.state === 'canceled' ? x : null;
    });
    await h.ctx.calls.idle();
    expect(d.end_reason).toBe('canceled');
    expect(h.stub.channels.has(c.b)).toBe(false);
  });

  it('a duplicate StasisStart for the same channel is one call', async () => {
    const a = h.stub.inbound({ ...INTERNAL, id: 'dup-1' });
    h.stub.emit('StasisStart', { args: INTERNAL.args, channel: { id: a, name: 'PJSIP/x-1', state: 'Ring', caller: { number: '1001' }, dialplan: { context: 'bz-internal', exten: '1002' } } });
    await until(async () => (await h.db.col('call_sessions').findOne({ a_channel_id: a }))?.bridge_id);
    await h.ctx.calls.idle();
    expect(await h.db.col('call_sessions').countDocuments({ a_channel_id: a })).toBe(1);
    expect(h.stub.requests.filter((r) => r.path === '/channels/create')).toHaveLength(1);
  });

  describe('controls', () => {
    let c: { a: string; sid: string; b: string };
    beforeEach(async () => {
      c = await h.startCall(INTERNAL);
      await h.connect(c);
    });

    it('hold moves the leg to a holding bridge with MOH, unhold brings it back', async () => {
      await h.ctx.calls.hold(c.sid, c.b, true, OWNER);
      const hold = h.stub.bridges.get(`bz-${c.sid}-hold`)!;
      expect(hold.bridge_type).toBe('holding');
      expect(hold.channels).toEqual([c.b]);
      expect(hold.moh).toBe(true);
      expect(h.stub.requests.find((r) => r.path.endsWith('/moh'))!.query.mohClass).toBe('default');
      expect((await h.session(c.sid))!.state).toBe('held');
      await h.ctx.calls.hold(c.sid, c.b, false, OWNER);
      expect(h.stub.bridges.has(`bz-${c.sid}-hold`)).toBe(false);
      expect(h.stub.bridges.get(`bz-${c.sid}`)!.channels).toContain(c.b);
      expect((await h.session(c.sid))!.state).toBe('active');
    });

    it('mute uses direction=in; dtmf is sent to the leg', async () => {
      await h.ctx.calls.mute(c.sid, c.a, true, OWNER);
      expect(h.stub.channels.get(c.a)!.muted).toBe(true);
      expect(h.stub.requests.find((r) => r.method === 'POST' && r.path === `/channels/${c.a}/mute`)!.query.direction).toBe('in');
      await h.ctx.calls.mute(c.sid, c.a, false, OWNER);
      expect(h.stub.channels.get(c.a)!.muted).toBe(false);
      await h.ctx.calls.dtmf(c.sid, c.b, '123#', OWNER);
      expect(h.stub.requests.find((r) => r.path === `/channels/${c.b}/dtmf`)!.query.dtmf).toBe('123#');
    });

    it('blind transfer to an internal endpoint replaces the callee leg', async () => {
      await h.ctx.calls.transfer(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER);
      expect((await h.session(c.sid))!.state).toBe('transferring');
      const nl = (await h.session(c.sid))!.legs.find((l) => l.role === 'transfer_target')!;
      h.stub.answer(nl.channel_id);
      const d = await until(async () => {
        const x = await h.session(c.sid);
        return x && x.state === 'active' ? x : null;
      });
      expect(d.legs.find((l) => l.channel_id === nl.channel_id)!.role).toBe('callee');
      expect(d.legs.find((l) => l.channel_id === c.b)!.state).toBe('gone');
      expect(h.stub.channels.has(c.b)).toBe(false);
      expect(h.stub.bridges.get(`bz-${c.sid}`)!.channels.sort()).toEqual([c.a, nl.channel_id].sort());
    });

    it('a transferred call survives a reconnect (the replaced leg is not a party that went away)', async () => {
      await h.ctx.calls.transfer(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER);
      const nl = (await h.session(c.sid))!.legs.find((l) => l.role === 'transfer_target')!;
      h.stub.answer(nl.channel_id);
      await until(async () => (await h.session(c.sid))?.state === 'active');
      h.stub.dropSocket();
      await until(() => !h.ctx.calls.isConnected());
      await h.ctx.calls.waitConnected();
      await h.ctx.calls.idle();
      const d = (await h.session(c.sid))!;
      expect(d.state).toBe('active');
      expect(h.stub.channels.has(nl.channel_id)).toBe(true);
      expect(h.stub.bridges.has(`bz-${c.sid}`)).toBe(true);
    });

    it('notes at most 50 DTMF digits per call', async () => {
      for (let i = 0; i < 70; i++) h.stub.dtmf(c.a, '1');
      await until(async () => (await h.db.col('call_events').countDocuments({ session_id: c.sid, type: 'dtmf' })) >= 50);
      await h.ctx.calls.idle();
      expect(await h.db.col('call_events').countDocuments({ session_id: c.sid, type: 'dtmf' })).toBe(50);
    });

    it('a failed transfer leaves the call as it was', async () => {
      await h.ctx.calls.transfer(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER);
      const nl = (await h.session(c.sid))!.legs.find((l) => l.role === 'transfer_target')!;
      h.stub.busy(nl.channel_id);
      await until(async () => (await h.session(c.sid))?.state === 'active');
      expect(h.stub.channels.has(c.b)).toBe(true);
    });

    it('transfer to an offline endpoint is refused', async () => {
      h.stub.offline.add('carol');
      await expect(h.ctx.calls.transfer(c.sid, { legId: c.b, targetEndpointId: h.ids.carol }, OWNER)).rejects.toMatchObject({ code: 'endpoint_offline' });
    });

    it('add and remove a participant; the 10-leg cap holds', async () => {
      await h.ctx.calls.addParticipant(c.sid, h.ids.carol, OWNER);
      const p = (await h.session(c.sid))!.legs.find((l) => l.role === 'participant')!;
      h.stub.answer(p.channel_id);
      await until(async () => (await h.session(c.sid))?.state === 'conference');
      await h.ctx.calls.removeParticipant(c.sid, p.channel_id, OWNER);
      await until(async () => (await h.session(c.sid))?.state === 'active');
      // fill the session to its cap with participants that never answer
      for (let i = 0; i < 8; i++) await h.ctx.calls.addParticipant(c.sid, h.ids.carol, OWNER);
      await expect(h.ctx.calls.addParticipant(c.sid, h.ids.carol, OWNER)).rejects.toMatchObject({ code: 'conflict' });
    });

    it('merge moves the other call legs in and ends its session', async () => {
      const c2 = await h.startCall({ context: 'bz-internal', exten: '1003', caller: '1002', args: ['ep', 'carol'] });
      await h.connect(c2);
      await h.ctx.calls.merge(c.sid, c2.sid, OWNER);
      const m = (await h.session(c.sid))!;
      expect(m.state).toBe('conference');
      expect(m.legs.filter((l) => l.state !== 'gone')).toHaveLength(4);
      const old = (await h.session(c2.sid))!;
      expect(old).toMatchObject({ state: 'completed', merged_into: c.sid });
      expect(h.stub.bridges.get(`bz-${c.sid}`)!.channels).toHaveLength(4);
      expect(h.stub.bridges.has(`bz-${c2.sid}`)).toBe(false);
      await expect(h.ctx.calls.merge(c.sid, c2.sid, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
    });

    it('commands on a vanished call or leg report call_state_changed / not_found', async () => {
      await expect(h.ctx.calls.hold(c.sid, 'nope', true, OWNER)).rejects.toMatchObject({ code: 'not_found' });
      await h.ctx.calls.hangup(c.sid, {}, OWNER);
      await until(async () => (await h.session(c.sid))?.state === 'completed');
      await expect(h.ctx.calls.hold(c.sid, c.b, true, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
    });

    it('an ARI 404 maps to call_state_changed, never success', async () => {
      h.stub.failNext(/POST \/channels\/.*\/mute/, 404);
      await expect(h.ctx.calls.mute(c.sid, c.b, true, OWNER)).rejects.toMatchObject({ code: 'call_state_changed' });
      expect((await h.session(c.sid))!.legs.find((l) => l.channel_id === c.b)!.muted).toBe(false);
    });
  });
});

describe('call runtime: outbound safety', () => {
  let h: Harness;
  beforeEach(async () => {
    h = await makeHarness();
    // Phase 13: the fraud policy's per-endpoint rate (1 call/s) would refuse the second call first; these tests are about the trunk and global limits.
    const p = await h.ctx.fraud.policy();
    await h.ctx.fraud.updatePolicy({ ...p, endpointDefaults: { cps: 100, maxConcurrent: 1000 } }, 'owner-1');
  }, HOOK_MS);
  afterEach(async () => h?.close());
  const out = (o: { dest?: string; caller?: string; name?: string; trunk?: string } = {}) =>
    h.startCall({ context: 'bz-out-jio-main', exten: 's', caller: o.caller ?? '+911140000001', name: o.name ?? 'PJSIP/alice-0000abcd', args: ['out', o.trunk ?? 'jio-main', o.dest ?? '+919876543210'] });

  it('places an allowed call: dial string rebuilt from the database, caller ID set', async () => {
    const c = await out();
    const create = h.stub.requests.find((r) => r.path === '/channels/create')!;
    expect(create.query.endpoint).toBe('PJSIP/+919876543210@trunk-jio-main');
    expect(create.body).toEqual({ variables: { 'CALLERID(num)': '+911140000001', 'CALLERID(name)': '' } });
    expect(h.stub.requests.find((r) => r.path === `/channels/${c.b}/dial`)!.query.timeout).toBe('60');
    expect(await h.session(c.sid)).toMatchObject({ direction: 'outbound', trunk_name: 'jio-main', caller_id_presented: '+911140000001' });
  });

  const refusals: [string, Parameters<typeof out>[0]][] = [
    ['prefix not allowed', { dest: '+14155550123' }],
    ['caller ID is not a DID of the trunk', { caller: '+911140009999' }],
    ['caller not an endpoint channel', { name: 'PJSIP/trunk-jio-main-0000abcd' }],
    ['destination not E.164', { dest: '9876543210' }],
    ['unknown trunk', { trunk: 'nope' }],
  ];
  it.each(refusals)('refuses: %s', async (_n, o) => {
    const c = await out(o);
    const d = (await h.session(c.sid))!;
    expect(d.state).toBe('failed');
    expect(h.stub.requests.filter((r) => r.path === '/channels/create')).toHaveLength(0);
    await until(() => !h.stub.channels.has(c.a));
    expect(await h.db.col('audit_logs').countDocuments({ action: 'calls.outbound.refused' })).toBeGreaterThan(0);
  });

  it('kill switch refuses immediately', async () => {
    await h.ctx.calls.setOutboundBlocked(true, OWNER);
    const c = await out();
    expect((await h.session(c.sid))!.end_reason).toBe('kill_switch');
    await h.ctx.calls.setOutboundBlocked(false, OWNER);
    expect((await h.session((await out()).sid))!.state).not.toBe('failed');
  });

  it('CPS limit per trunk', async () => {
    await h.ctx.calls.updateSettings({ cpsPerTrunk: 1 }, OWNER);
    const first = await out();
    expect((await h.session(first.sid))!.state).not.toBe('failed');
    const second = await out();
    expect((await h.session(second.sid))!.end_reason).toBe('cps_limit');
  });

  it('maxActiveCalls and trunk channel limits', async () => {
    await h.ctx.calls.updateSettings({ maxActiveCalls: 1, cpsPerTrunk: 50 }, OWNER);
    await out();
    const second = await out();
    expect((await h.session(second.sid))!.end_reason).toBe('capacity');
  });
});

describe('call runtime: connection loss and reconciliation', () => {
  let h: Harness;
  afterEach(async () => h?.close());

  it('socket drop: reconnects, keeps live calls controllable, re-subscribes', async () => {
    h = await makeHarness();
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    h.stub.subscriptions.length = 0;
    h.stub.dropSocket();
    await until(() => !h.ctx.calls.isConnected());
    await h.ctx.calls.waitConnected();
    expect(h.stub.subscriptions.join(',')).toContain(`bridge:bz-${c.sid}`);
    await h.ctx.calls.mute(c.sid, c.a, true, OWNER);
    expect((await h.session(c.sid))!.state).toBe('active');
  });

  it('a call that never got a bridge is ended at reconciliation', async () => {
    h = await makeHarness({ start: false });
    const a = h.stub.inbound({ context: 'bz-internal', exten: '1002', args: ['ep', 'bob'], caller: '1001', id: 'stuck-a' });
    const sid = '44444444-4444-4444-8444-444444444444';
    await h.db.col('call_sessions').insertOne({
      _id: sid,
      state: 'routing',
      controlled: true,
      direction: 'internal',
      from: '1001',
      to: '1002',
      a_channel_id: a,
      bridge_id: null,
      hold_bridge_id: null,
      legs: [{ channel_id: a, role: 'caller', kind: 'endpoint', endpoint: 'alice', trunk: null, number: '1001', state: 'dialing', muted: false, held: false, joined_at: null, left_at: null, cause: null, cause_txt: null }],
      created_at: new Date(),
      ringing_at: null,
      answered_at: null,
      ended_at: null,
      talk_seconds: null,
      end_reason: null,
      hangup_cause: null,
      hangup_text: null,
      version: 1,
    } as never);
    h.ctx.calls.start();
    await h.ctx.calls.waitConnected();
    await h.ctx.calls.idle();
    const d = (await h.session(sid))!;
    expect(['failed', 'completed']).toContain(d.state);
    expect(d.end_reason).toBe('runtime_lost');
    await until(() => !h.stub.channels.has(a));
  });

  it('two simultaneous calls cannot both take the last slot', async () => {
    h = await makeHarness();
    await h.ctx.calls.updateSettings({ maxActiveCalls: 1 }, OWNER);
    const a1 = h.stub.inbound({ ...INTERNAL, id: 'race-a1' });
    const a2 = h.stub.inbound({ ...INTERNAL, id: 'race-a2' });
    const docs = await until(async () => {
      const x = await h.db.col<CallSessionDoc>('call_sessions').find({ a_channel_id: { $in: [a1, a2] } }).toArray();
      return x.length === 2 ? x : null;
    });
    await h.ctx.calls.idle();
    expect(docs.filter((d) => d.end_reason === 'capacity')).toHaveLength(1);
  });

  it('reports whether the installed dialplan can enforce the kill switch', async () => {
    h = await makeHarness();
    expect(await h.ctx.calls.status()).toMatchObject({ appliedMode: 'direct', killSwitchEnforced: false });
    await h.db.col('server_settings').updateOne({ _id: 'calls.applied_runtime_mode' as never }, { $set: { value: 'controlled', updated_at: new Date(), updated_by: 'test' } }, { upsert: true });
    expect(await h.ctx.calls.status()).toMatchObject({ appliedMode: 'controlled', killSwitchEnforced: true });
  });

  it('a recording left open by a finished call is closed by the retention sweep', async () => {
    h = await makeHarness();
    const sid = '55555555-5555-4555-8555-555555555555';
    await h.db.col('call_sessions').insertOne({ _id: sid, state: 'completed', direction: 'internal', a_channel_id: 'old-a', ended_at: new Date(Date.now() - 3_600_000), legs: [], created_at: new Date(Date.now() - 4_000_000), version: 1 } as never);
    await h.db.col('recordings').insertOne({ _id: 'rec-1', session_id: sid, name: `bz-${sid}-1`, format: 'wav', state: 'recording', started_by: 'owner', started_at: new Date(Date.now() - 4_000_000), consent: { required: false, announced: false } } as never);
    await h.ctx.recordings.sweep();
    const rec = await h.db.col('recordings').findOne({ _id: 'rec-1' as never });
    expect(rec!.state).toBe('failed'); // Asterisk has no such file: definite failure, retention starts
    expect(rec!.retention_until).toBeTruthy();
  });

  it('commands fail with runtime_unavailable while disconnected', async () => {
    h = await makeHarness({ start: false });
    await expect(h.ctx.calls.hangup('11111111-1111-4111-8111-111111111111', {}, OWNER)).rejects.toMatchObject({ code: 'runtime_unavailable' });
    expect((await h.ctx.calls.status()).connected).toBe(false);
  });

  it('after a restart: orphan inbound continues to the direct dial, orphan outbound is hung up', async () => {
    h = await makeHarness({ start: false });
    const inb = h.stub.inbound({ ...INTERNAL });
    const outb = h.stub.inbound({ context: 'bz-out-jio-main', exten: 's', args: ['out', 'jio-main', '+919876543210'], caller: '+911140000001', name: 'PJSIP/alice-0000abcd' });
    h.ctx.calls.start();
    await h.ctx.calls.waitConnected();
    await until(() => h.stub.requests.some((r) => r.path === `/channels/${inb}/continue`));
    expect(h.stub.requests.find((r) => r.path === `/channels/${inb}/continue`)!.query.label).toBe('direct');
    await until(() => !h.stub.channels.has(outb));
    expect(h.stub.requests.find((r) => r.method === 'DELETE' && r.path === `/channels/${outb}`)!.query.reason_code).toBe('34');
  });

  it('Asterisk restart closes all sessions as asterisk_restart', async () => {
    h = await makeHarness();
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    h.stub.restartAsterisk();
    const d = await until(async () => {
      const x = await h.session(c.sid);
      return x && x.state === 'failed' ? x : null;
    });
    expect(d.end_reason).toBe('asterisk_restart');
  });

  it('API restart: the call is rehydrated from the database and still controllable', async () => {
    h = await makeHarness();
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    await h.ctx.calls.stop();
    h.ctx.calls.start();
    await h.ctx.calls.waitConnected();
    await h.ctx.calls.hold(c.sid, c.b, true, OWNER);
    expect((await h.session(c.sid))!.state).toBe('held');
    h.stub.hangup(c.a);
    await until(async () => (await h.session(c.sid))?.state === 'completed');
  });

  it('API restart: a restored call still holds its slot, and the slot is free again once it ends', async () => {
    h = await makeHarness();
    await h.ctx.calls.updateSettings({ maxActiveCalls: 1 }, OWNER);
    const c = await h.startCall(INTERNAL);
    await h.connect(c);
    await h.ctx.calls.stop();
    h.ctx.calls.start();
    await h.ctx.calls.waitConnected();
    expect(h.ctx.calls.channelsSnapshot().total).toBe(1); // the restored call, counted once (its restart reservation is gone)
    const a2 = h.stub.inbound({ ...INTERNAL, id: 'after-restart-a2' });
    const refused = await until(async () => {
      const x = await h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a2 });
      return x?.end_reason ? x : null;
    });
    expect(refused.end_reason).toBe('capacity');
    h.stub.hangup(c.a);
    await until(async () => (await h.session(c.sid))?.state === 'completed');
    await h.ctx.calls.idle();
    expect(h.ctx.calls.channelsSnapshot().total).toBe(0);
    const c3 = await h.startCall(INTERNAL); // admitted: nothing was left reserved
    expect((await h.session(c3.sid))!.end_reason).toBeNull();
  });

  it('a call that became final without its final event (the process died in between) gets the event at the next start, once', async () => {
    h = await makeHarness({ start: false });
    const row = (id: string) => ({ _id: id, state: 'completed', controlled: true, direction: 'internal', from: '1001', to: '1002', a_channel_id: `gone-${id.slice(0, 4)}`, bridge_id: null, hold_bridge_id: null, legs: [], created_at: new Date(Date.now() - 120_000), ringing_at: null, answered_at: new Date(Date.now() - 100_000), ended_at: new Date(Date.now() - 60_000), talk_seconds: 40, end_reason: 'hangup', hangup_cause: 16, hangup_text: null, version: 3 });
    const lost = '66666666-6666-4666-8666-666666666666';
    const complete = '77777777-7777-4777-8777-777777777777';
    const old = '88888888-8888-4888-8888-888888888888';
    await h.db.col('call_sessions').insertMany([row(lost), row(complete), { ...row(old), ended_at: new Date(Date.now() - 7 * 3_600_000) }] as never);
    await h.db.col('call_events').insertOne({ _id: 'evt-complete-1', session_id: complete, seq: 1, type: 'ended', leg_id: null, at: new Date(), data: { reason: 'hangup', cause: 16 } } as never);
    h.ctx.calls.start();
    await h.ctx.calls.waitConnected();
    const events = (sid: string) => h.db.col('call_events').find({ session_id: sid, type: 'ended' } as never).toArray();
    const written = await until(async () => ((await events(lost)).length ? events(lost) : null));
    expect(written).toHaveLength(1);
    expect(written[0]!.data).toMatchObject({ reason: 'hangup', cause: 16 });
    expect(await events(complete)).toHaveLength(1); // it had its event: untouched
    expect(await events(old)).toHaveLength(0); // outside the window: left alone
    // A reconnect in the same process does not write it again.
    h.stub.dropSocket();
    await until(() => !h.ctx.calls.isConnected());
    await h.ctx.calls.waitConnected();
    expect(await events(lost)).toHaveLength(1);
  });

  it('ApplicationReplaced: disconnects and backs off', async () => {
    h = await makeHarness();
    h.stub.replaceApp();
    await until(() => !h.ctx.calls.isConnected());
    expect((await h.ctx.calls.status()).lastError).toMatch(/ApplicationReplaced/);
    const before = h.stub.requests.filter((r) => r.path === '/asterisk/info').length;
    await new Promise((r) => setTimeout(r, 150));
    expect(h.stub.requests.filter((r) => r.path === '/asterisk/info').length).toBe(before); // still backing off
    await h.ctx.calls.waitConnected(3000);
  });
});

describe('originate', () => {
  let h: Harness;
  beforeEach(async () => (h = await makeHarness()), HOOK_MS);
  afterEach(async () => h?.close());
  it('goes through the endpoint dialplan context, never a trunk directly', async () => {
    const r = await h.ctx.calls.originate(h.ids.alice, '1002', OWNER);
    const req = h.stub.requests.find((x) => x.method === 'POST' && x.path === '/channels')!;
    expect(req.query).toMatchObject({ endpoint: 'PJSIP/alice', context: 'bz-ep-alice', extension: '1002', priority: '1', channelId: r.channelId });
    expect(r.channelId).toMatch(/^bz-o-/);
  });
  it('external destination honours the kill switch; offline endpoint is refused', async () => {
    await h.ctx.calls.setOutboundBlocked(true, OWNER);
    await expect(h.ctx.calls.originate(h.ids.alice, '+919876543210', OWNER)).rejects.toMatchObject({ code: 'outbound_blocked' });
    await h.ctx.calls.originate(h.ids.alice, '1002', OWNER); // internal still fine
    h.stub.offline.add('alice');
    await expect(h.ctx.calls.originate(h.ids.alice, '1002', OWNER)).rejects.toMatchObject({ code: 'endpoint_offline' });
  });
});
