import type { CallSessionDoc } from '../../src/telephony/call-model';
import type { RingSessionDoc } from '../../src/rtc/ring-model';
import { until } from '../support/call-harness';
import { eventData, eventTypes, inboundCall, internalCall, joinInvite, makeRingEnv, ringRow, sha256, type RingEnv } from '../support/ring-harness';

import { RingService } from '../../src/rtc/ring.service';
let e: RingEnv;
afterEach(async () => {
  if (e) await e.close();
});

const answer = (env: RingEnv, sid: string, body: object) => env.A.post(`/v1/calls/${sid}/answer`, body);
const sess = (env: RingEnv, sid: string) => env.h.session(sid);

describe('ring session: offering an incoming call', () => {
  it('keeps the caller ringing in one session, opens a ring row and publishes call.ringing with the ring object; nobody is dialled', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const row = (await ringRow(e, sid))!;
    expect(row).toMatchObject({ _id: sid, app_id: e.A.app._id, state: 'ringing', target_voice_account_id: e.callee.id, end_cause: null });
    expect(row.expires_at.getTime() - row.offered_at.getTime()).toBe(30_000);
    expect(e.h.stub.requestsMatching('POST', /^\/channels\/create$/)).toHaveLength(0); // no SIP leg
    expect(e.h.stub.bridges.has(`bz-${sid}`)).toBe(true);
    const s = (await sess(e, sid))!;
    expect(s.legs).toHaveLength(1);
    expect(s.state).toBe('ringing');
    await until(async () => (await eventTypes(e, sid)).includes('call.ringing'));
    expect(await eventTypes(e, sid)).toEqual(['call.created', 'call.ringing']);
    const [ringing] = await eventData(e, sid, 'call.ringing');
    expect(ringing).toMatchObject({ id: sid, state: 'ringing', ring: { mode: 'claim', targetVoiceAccountId: e.callee.id, answerPath: `/v1/calls/${sid}/answer` } });
    expect((ringing!.ring as { expiresAt: string }).expiresAt).toBe(row.expires_at.toISOString());
  });

  it('a callee in sip mode (or with the ring policy off) is dialled to its SIP contacts exactly as before', async () => {
    e = await makeRingEnv({ calleeMode: 'sip' });
    const a = e.h.stub.inbound({ context: 'bz-internal', exten: e.callee.extension, caller: e.caller.extension, args: ['ep', e.callee.username], name: `PJSIP/${e.caller.username}-00000001` });
    const doc = await until(() => e.h.db.col('call_sessions').findOne({ a_channel_id: a } as never));
    await until(() => e.h.stub.requestsMatching('POST', /^\/channels\/create$/).length === 1);
    expect(await ringRow(e, (doc as unknown as { _id: string })._id)).toBeNull();
    await e.close();

    e = await makeRingEnv({ ring: { enabled: false } });
    const b = e.h.stub.inbound({ context: 'bz-internal', exten: e.callee.extension, caller: e.caller.extension, args: ['ep', e.callee.username], name: `PJSIP/${e.caller.username}-00000002` });
    const doc2 = await until(() => e.h.db.col('call_sessions').findOne({ a_channel_id: b } as never));
    await until(() => e.h.stub.requestsMatching('POST', /^\/channels\/create$/).length === 1);
    expect(await ringRow(e, (doc2 as unknown as { _id: string })._id)).toBeNull();
  });

  it('duplicate inbound events create no second ring session and no second ringing event', async () => {
    e = await makeRingEnv();
    const { a, sid } = await internalCall(e);
    e.h.stub.replayStart(a);
    e.h.stub.replayStart(a);
    await e.h.ctx.calls.idle();
    await new Promise((r) => setTimeout(r, 100));
    expect(await e.h.db.col('ring_sessions').countDocuments({})).toBe(1);
    expect(await e.h.db.col('call_sessions').countDocuments({})).toBe(1);
    expect((await eventTypes(e, sid)).filter((t) => t === 'call.ringing')).toHaveLength(1);
    expect(await e.h.db.col('call_events').countDocuments({ session_id: sid, type: 'created' } as never)).toBe(1);
  });
});

describe('ring session: the first answer wins', () => {
  it('claim, join with the token: both parties end up in the original bridge and the events come in order', async () => {
    e = await makeRingEnv();
    const { a, sid } = await internalCall(e);
    const r = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({
      callId: sid,
      state: 'claimed',
      join: { header: 'X-BZ-Join', extension: 'bzjoin' },
      sip: { username: e.callee.username, extension: e.callee.extension, wssUrl: 'wss://203.0.113.7/rtc/ws', certificateTrusted: false },
      iceTransportPolicy: 'all',
    });
    expect(r.body.join.token).toMatch(/^bzj_[A-Za-z0-9_-]{43}$/);
    expect(r.body.iceServers.length).toBeGreaterThan(1);
    const row = (await ringRow(e, sid))!;
    expect(row.state).toBe('claimed');
    expect(row.join!.token_hash).toBe(sha256(r.body.join.token)); // only the hash is stored
    expect(JSON.stringify(row)).not.toContain(r.body.join.token);

    const j = joinInvite(e, e.callee.username, r.body.join.token);
    await until(async () => (await sess(e, sid))?.state === 'active');
    const s = (await sess(e, sid))!;
    expect(s.legs.map((l) => [l.role, l.state])).toEqual([['caller', 'up'], ['callee', 'up']]);
    expect(s.legs[1]!.channel_id).toBe(j);
    expect(e.h.stub.bridges.get(`bz-${sid}`)!.channels.sort()).toEqual([a, j].sort());
    expect(e.h.stub.channels.get(a)!.state).toBe('Up');
    const after = (await ringRow(e, sid))!;
    expect(after).toMatchObject({ state: 'connected', join: { used: true } });
    expect(after.connected_at).not.toBeNull();
    await until(async () => (await eventTypes(e, sid)).includes('call.answered'));
    expect(await eventTypes(e, sid)).toEqual(['call.created', 'call.ringing', 'call.claimed', 'call.ring_cancelled', 'call.answered']);
    const [claimed] = await eventData(e, sid, 'call.claimed');
    expect(claimed).toMatchObject({ claim: { voiceAccountId: e.callee.id } });
    expect(JSON.stringify(claimed)).not.toContain(r.body.join.token);
    const [cancelled] = await eventData(e, sid, 'call.ring_cancelled');
    expect(cancelled).toMatchObject({ ring: { reason: 'answered_elsewhere', answeredBy: { voiceAccountId: e.callee.id }, fallback: null } });
    const [answered] = await eventData(e, sid, 'call.answered');
    expect(answered).toMatchObject({ claim: { voiceAccountId: e.callee.id } });

    // hang up from the device: one completed call, the ring row is completed too
    e.h.stub.hangup(j);
    await until(async () => (await sess(e, sid))?.state === 'completed');
    await e.h.ctx.calls.idle();
    expect(await ringRow(e, sid)).toMatchObject({ state: 'completed', end_cause: 'call_ended' });
    expect((await eventTypes(e, sid)).at(-1)).toBe('call.completed');
    const [done] = await eventData(e, sid, 'call.completed');
    expect(done).toMatchObject({ ring: { state: 'completed', endCause: 'call_ended' } });
  });

  it('concurrent answers (two devices of one account and another voice account) give exactly one winner', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const dev = async (inst: string) =>
      ((await e.A.post('/v1/devices/register', { voiceAccountId: e.callee.id, installationId: inst, platform: 'android', push: { kind: 'fcm', token: `fcm-token-${'x'.repeat(30)}-${inst}` } }).expect(200)).body.device.id as string);
    const [d1, d2] = [await dev('inst-0001'), await dev('inst-0002')];
    const results = await Promise.all([
      answer(e, sid, { voiceAccountId: e.callee.id, deviceId: d1 }),
      answer(e, sid, { voiceAccountId: e.callee.id, deviceId: d2 }),
      answer(e, sid, { voiceAccountId: e.other.id }),
    ]);
    const ok = results.filter((r) => r.status === 200);
    const lost = results.filter((r) => r.status === 409);
    expect(ok).toHaveLength(1);
    expect(lost.length).toBe(2);
    for (const l of lost) expect(l.body.error).toMatchObject({ code: 'already_answered', state: 'claimed' });
    const winner = (await ringRow(e, sid))!.claim!.voice_account_id;
    for (const l of lost) expect(l.body.error.answeredBy.voiceAccountId).toBe(winner);
    expect(await e.h.db.col('call_events').countDocuments({ session_id: sid, type: 'ring_claimed' } as never)).toBe(1);
  });

  it('the same claimant asking again gets a new token and the old one stops working; a different claimant is refused', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const first = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    const second = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    expect(second.body.join.token).not.toBe(first.body.join.token);
    expect(second.body.join.expiresAt).toBe(first.body.join.expiresAt); // the join deadline does not move
    expect((await ringRow(e, sid))!.claim!.attempt).toBe(2);
    const stale = joinInvite(e, e.callee.username, first.body.join.token);
    await until(() => !e.h.stub.channels.has(stale));
    expect((await sess(e, sid))!.state).toBe('ringing');
    joinInvite(e, e.callee.username, second.body.join.token);
    await until(async () => (await sess(e, sid))?.state === 'active');
    const third = await answer(e, sid, { voiceAccountId: e.other.id }).expect(409);
    expect(third.body.error.code).toBe('already_answered');
    // once connected the same claimant is told it is answered, not given another first-join token
    expect((await answer(e, sid, { voiceAccountId: e.callee.id }).expect(409)).body.error.code).toBe('already_answered');
  });

  it('a join with a wrong user name, a reused token, an unknown token or no token is refused (hang-up 21) and a token works once', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const r = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    const token = r.body.join.token as string;
    // another account presenting the token
    const wrongUser = joinInvite(e, e.other.username, token);
    await until(() => !e.h.stub.channels.has(wrongUser));
    expect(e.h.stub.requestsMatching('DELETE', new RegExp(`^/channels/${wrongUser}$`))[0]!.query.reason_code).toBe('21');
    const unknown = joinInvite(e, e.callee.username, `bzj_${'A'.repeat(43)}`);
    await until(() => !e.h.stub.channels.has(unknown));
    const none = joinInvite(e, e.callee.username, undefined);
    await until(() => !e.h.stub.channels.has(none));
    const malformed = joinInvite(e, e.callee.username, 'not-a-token');
    await until(() => !e.h.stub.channels.has(malformed));
    expect((await ringRow(e, sid))!.state).toBe('claimed');
    // two INVITEs at once with the right token: one is attached, the other is hung up
    const j1 = joinInvite(e, e.callee.username, token);
    const j2 = joinInvite(e, e.callee.username, token);
    await until(async () => (await sess(e, sid))?.state === 'active');
    // The loser's refusal runs off the call queue (its Stasis start is processed on its own), so idle()
    // need not have reached it yet on a loaded machine: wait until exactly one join channel remains.
    // A real double-join (both kept) never satisfies this and the test times out.
    await until(() => [j1, j2].filter((j) => e.h.stub.channels.has(j)).length === 1);
    await e.h.ctx.calls.idle();
    const alive = [j1, j2].filter((j) => e.h.stub.channels.has(j));
    expect(alive).toHaveLength(1);
    expect((await sess(e, sid))!.legs.filter((l) => l.role === 'callee' && l.state !== 'gone')).toHaveLength(1);
    // the token is used up
    const again = joinInvite(e, e.callee.username, token);
    await until(() => !e.h.stub.channels.has(again));
    expect((await sess(e, sid))!.state).toBe('active');
  });

  it('too many refused joins block the user name for a while (token guessing)', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const r = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    for (let i = 0; i < 10; i++) {
      const j = joinInvite(e, e.callee.username, `bzj_${String(i).repeat(43).slice(0, 43)}`);
      await until(() => !e.h.stub.channels.has(j));
    }
    expect(await e.h.db.col('audit_logs').countDocuments({ action: 'rtc.join.refused' } as never)).toBe(1);
    // even the right token is refused now
    const blocked = joinInvite(e, e.callee.username, r.body.join.token);
    await until(() => !e.h.stub.channels.has(blocked));
    expect((await sess(e, sid))!.state).toBe('ringing');
  });

  it('another application can never see, answer, reject or rejoin a foreign ring; a foreign voice account or device is refused', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const B = await e.h.mkApp('Other app');
    await B.get(`/v1/calls/${sid}/ring`).expect(404);
    await B.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id }).expect(404);
    await B.post(`/v1/calls/${sid}/reject`, {}).expect(404);
    await B.post(`/v1/calls/${sid}/rejoin`, { voiceAccountId: e.callee.id }).expect(404);
    expect((await ringRow(e, sid))!.state).toBe('ringing');
    // own call, but a voice account of the other application
    const t2 = await e.h.ctx.tenancy.createTenant(B.app, { name: 'Tenant B', externalRef: 'x' }, { type: 'owner', id: 'owner-1' });
    const bva = (await B.post('/v1/voice-accounts', { tenantId: t2.id, displayName: 'B agent' }).expect(201)).body.voiceAccount.id as string;
    await e.h.markApplied();
    await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: bva }).expect(404);
    await e.A.post(`/v1/calls/${sid}/answer`, { voiceAccountId: e.callee.id, deviceId: '11111111-1111-4111-8111-111111111111' }).expect(404);
    expect((await ringRow(e, sid))!.state).toBe('ringing');
  });

  it('a voice account of another tenant is not eligible for a call that belongs to a tenant', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const t2 = await e.h.ctx.tenancy.createTenant(e.A.app, { name: 'Second', externalRef: 'ws-2' }, { type: 'owner', id: 'owner-1' });
    const x = (await e.A.post('/v1/voice-accounts', { tenantId: t2.id, displayName: 'Elsewhere' }).expect(201)).body.voiceAccount.id as string;
    await e.h.markApplied();
    expect((await answer(e, sid, { voiceAccountId: x }).expect(403)).body.error.code).toBe('not_eligible');
    expect((await ringRow(e, sid))!.state).toBe('ringing');
  });

  it('a ring session belongs to the callee tenant: the callee tenant can answer a call from another tenant, the caller tenant cannot', async () => {
    e = await makeRingEnv();
    const t2 = await e.h.ctx.tenancy.createTenant(e.A.app, { name: 'Second', externalRef: 'ws-3' }, { type: 'owner', id: 'owner-1' });
    const r = await e.A.post('/v1/voice-accounts', { tenantId: t2.id, displayName: 'Remote', incomingMode: 'claim', webrtc: true }).expect(201);
    const vaId = r.body.voiceAccount.id as string;
    await e.h.markApplied();
    const a = e.h.stub.inbound({ context: 'bz-internal', exten: r.body.voiceAccount.sip.extension, caller: e.caller.extension, args: ['ep', r.body.sip.username], name: `PJSIP/${e.caller.username}-cafe0001`, id: `a-${Date.now()}` });
    const doc = await until(() => e.h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
    const ring = await until(() => e.h.db.col<RingSessionDoc>('ring_sessions').findOne({ _id: doc._id }));
    expect(ring.tenant_id).toBe(t2.id);
    expect((await answer(e, doc._id, { voiceAccountId: e.other.id }).expect(403)).body.error.code).toBe('not_eligible');
    await answer(e, doc._id, { voiceAccountId: vaId }).expect(200);
  });

  it('refuses a claim while the runtime is not connected, before claiming anything', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    await e.h.ctx.calls.stop();
    expect((await answer(e, sid, { voiceAccountId: e.callee.id }).expect(503)).body.error.code).toBe('runtime_unavailable');
    expect((await ringRow(e, sid))!.state).toBe('ringing');
  });
});

describe('ring session: cancellation, timeouts, reject and fallback', () => {
  it('the caller hangs up while the phone rings: ring cancelled (caller_hangup), call.ring_cancelled then call.missed, and a late answer is refused', async () => {
    e = await makeRingEnv();
    const { a, sid } = await inboundCall(e);
    e.h.stub.hangup(a, 16);
    await until(async () => (await sess(e, sid))?.state === 'canceled');
    await e.h.ctx.calls.idle();
    expect(await ringRow(e, sid)).toMatchObject({ state: 'cancelled', end_cause: 'caller_hangup' });
    const types = await eventTypes(e, sid);
    expect(types).toEqual(['call.incoming', 'call.ringing', 'call.ring_cancelled', 'call.missed']);
    const [c] = await eventData(e, sid, 'call.ring_cancelled');
    expect(c).toMatchObject({ ring: { reason: 'caller_hangup', answeredBy: null } });
    const [missed] = await eventData(e, sid, 'call.missed');
    expect(missed).toMatchObject({ ring: { state: 'cancelled', endCause: 'caller_hangup' } });
    const late = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(409);
    expect(late.body.error).toMatchObject({ code: 'ring_not_active', state: 'cancelled', endCause: 'caller_hangup' });
    expect(e.h.stub.bridges.has(`bz-${sid}`)).toBe(false);
  });

  it('nobody answers in time: missed call (no_answer), the caller hears the no-answer cause, and the answer comes too late', async () => {
    e = await makeRingEnv({ ringDb: { ring_timeout_s: 1 } });
    const { a, sid } = await inboundCall(e);
    await until(async () => (await sess(e, sid))?.state === 'failed', 5000);
    await e.h.ctx.calls.idle();
    expect(await sess(e, sid)).toMatchObject({ end_reason: 'no_answer', hangup_cause: 19 });
    expect(await ringRow(e, sid)).toMatchObject({ state: 'missed', end_cause: 'timeout' });
    expect(e.h.stub.requestsMatching('DELETE', new RegExp(`^/channels/${a}$`))[0]!.query.reason_code).toBe('19');
    expect(await eventTypes(e, sid)).toEqual(['call.incoming', 'call.ringing', 'call.ring_cancelled', 'call.missed']);
    const [c] = await eventData(e, sid, 'call.ring_cancelled');
    expect(c).toMatchObject({ ring: { reason: 'timeout', fallback: null } });
    expect((await answer(e, sid, { voiceAccountId: e.callee.id }).expect(409)).body.error.code).toBe('ring_not_active');
  });

  it('the ring timeout with fallback "sip" dials the voice account SIP contacts into the same call; answering there connects it', async () => {
    e = await makeRingEnv({ ring: { fallback: 'sip' }, ringDb: { ring_timeout_s: 1 } });
    const { a, sid } = await inboundCall(e);
    await until(() => e.h.stub.requestsMatching('POST', /^\/channels\/create$/).length === 1, 5000);
    const create = e.h.stub.requestsMatching('POST', /^\/channels\/create$/)[0]!;
    expect(create.query).toMatchObject({ endpoint: `PJSIP/${e.callee.username}`, appArgs: `leg,${sid}`, channelId: `bz-${sid}-b1`, originator: a });
    expect(await ringRow(e, sid)).toMatchObject({ state: 'fallback', end_cause: 'timeout' });
    const [c] = await eventData(e, sid, 'call.ring_cancelled');
    expect(c).toMatchObject({ ring: { reason: 'timeout', fallback: 'sip' } });
    e.h.stub.answer(`bz-${sid}-b1`);
    await until(async () => (await sess(e, sid))?.state === 'active');
    expect(e.h.stub.bridges.get(`bz-${sid}`)!.channels).toHaveLength(2);
    e.h.stub.hangup(a);
    await until(async () => (await sess(e, sid))?.state === 'completed');
    await e.h.ctx.calls.idle();
    const fin = await ringRow(e, sid); // the fallback leg answered and the call completed: the ring row reaches a final state
    expect(fin).toMatchObject({ state: 'completed' });
    expect(fin!.ended_at).toBeTruthy();
  });

  it('reject: busy ends the call as busy (cause 17); declined with fallback "sip" dials the SIP contacts instead', async () => {
    e = await makeRingEnv();
    const { a, sid } = await inboundCall(e);
    await e.A.post(`/v1/calls/${sid}/reject`, { reason: 'busy' }, 'reject-key-0001').expect(200, { ok: true });
    await until(async () => (await sess(e, sid))?.state === 'failed');
    await e.h.ctx.calls.idle();
    expect(await sess(e, sid)).toMatchObject({ end_reason: 'busy', hangup_cause: 17 });
    expect(await ringRow(e, sid)).toMatchObject({ state: 'missed', end_cause: 'rejected' });
    expect(e.h.stub.requestsMatching('DELETE', new RegExp(`^/channels/${a}$`))[0]!.query.reason_code).toBe('17');
    // an identical retry replays the stored response; a new key on the finished ring is a 409
    await e.A.post(`/v1/calls/${sid}/reject`, { reason: 'busy' }, 'reject-key-0001').expect(200, { ok: true });
    expect((await e.A.post(`/v1/calls/${sid}/reject`, { reason: 'busy' }, 'reject-key-0002').expect(409)).body.error.code).toBe('ring_not_active');
    await e.close();

    e = await makeRingEnv({ ring: { fallback: 'sip' } });
    const c2 = await inboundCall(e);
    await e.A.post(`/v1/calls/${c2.sid}/reject`, {}).expect(200);
    await until(() => e.h.stub.requestsMatching('POST', /^\/channels\/create$/).length === 1);
    expect(await ringRow(e, c2.sid)).toMatchObject({ state: 'fallback', end_cause: 'rejected' });
  });

  it('a claim whose device never joins times out (join_timeout): missed call', async () => {
    e = await makeRingEnv({ ringDb: { join_timeout_s: 1 } });
    const { sid } = await inboundCall(e);
    await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    await until(async () => (await sess(e, sid))?.state === 'failed', 5000);
    await e.h.ctx.calls.idle();
    expect(await ringRow(e, sid)).toMatchObject({ state: 'missed', end_cause: 'join_timeout' });
    expect(await sess(e, sid)).toMatchObject({ end_reason: 'no_answer' });
    const types = await eventTypes(e, sid);
    expect(types).toContain('call.claimed');
    expect(types.at(-1)).toBe('call.missed');
    // a join that arrives after the timeout is refused
  });

  it('an API restart while ringing re-arms the timer from the database (a deadline in the past fires at once)', async () => {
    e = await makeRingEnv({ ringDb: { ring_timeout_s: 3 } });
    const { sid } = await inboundCall(e);
    await e.h.ctx.calls.stop();
    await new Promise((r) => setTimeout(r, 3300));
    expect((await sess(e, sid))!.state).toBe('ringing'); // nothing ran while the runtime was down
    e.h.ctx.calls.start();
    await e.h.ctx.calls.waitConnected();
    await until(async () => (await sess(e, sid))?.state === 'failed', 5000);
    expect(await ringRow(e, sid)).toMatchObject({ state: 'missed', end_cause: 'timeout' });
  });
});

describe('ring session: losing and regaining the agent connection', () => {
  async function connected() {
    e = await makeRingEnv();
    const { a, sid } = await internalCall(e);
    const r = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    const j = joinInvite(e, e.callee.username, r.body.join.token);
    await until(async () => (await sess(e, sid))?.state === 'active');
    return { a, sid, j };
  }

  it('a lost connection (cause 34) puts the caller on hold music and waits; a rejoin replaces the leg and the call continues', async () => {
    const { a, sid, j } = await connected();
    e.h.stub.hangup(j, 34);
    await until(async () => (await ringRow(e, sid))?.state === 'reconnecting');
    await e.h.ctx.calls.idle();
    expect(e.h.stub.bridges.get(`bz-${sid}`)!.moh).toBe(true);
    expect((await sess(e, sid))!.state).toBe('active'); // the call is not over
    expect(e.h.stub.channels.has(a)).toBe(true);
    await until(async () => (await eventTypes(e, sid)).includes('call.reconnecting'));
    const [lost] = await eventData(e, sid, 'call.reconnecting');
    expect(lost).toMatchObject({ reconnect: { deadline: expect.any(String) } });
    // owner commands other than hangup wait while the agent is away
    await e.h.ctx.calls.mute(sid, a, true, 'owner-1').then(
      () => { throw new Error('should have been refused'); },
      (err: { code: string }) => expect(err.code).toBe('call_state_changed'),
    );
    const r = await e.A.post(`/v1/calls/${sid}/rejoin`, { voiceAccountId: e.callee.id }).expect(200);
    expect(r.body.state).toBe('reconnecting');
    const j2 = joinInvite(e, e.callee.username, r.body.join.token);
    await until(async () => (await ringRow(e, sid))?.state === 'connected');
    await e.h.ctx.calls.idle();
    expect(e.h.stub.bridges.get(`bz-${sid}`)!.moh).toBe(false);
    expect(e.h.stub.bridges.get(`bz-${sid}`)!.channels.sort()).toEqual([a, j2].sort());
    expect((await ringRow(e, sid))!.reconnects).toBe(1);
    await until(async () => (await eventTypes(e, sid)).includes('call.reconnected'));
    expect(await eventTypes(e, sid)).toEqual(['call.created', 'call.ringing', 'call.claimed', 'call.ring_cancelled', 'call.answered', 'call.reconnecting', 'call.reconnected']);
    // the reused token is refused
    const reuse = joinInvite(e, e.callee.username, r.body.join.token);
    await until(() => !e.h.stub.channels.has(reuse));
    e.h.stub.hangup(j2);
    await until(async () => (await sess(e, sid))?.state === 'completed');
  });

  it('a rejoin while still connected replaces the old leg', async () => {
    const { a, sid, j } = await connected();
    const r = await e.A.post(`/v1/calls/${sid}/rejoin`, { voiceAccountId: e.callee.id }).expect(200);
    expect(r.body.state).toBe('connected');
    const j2 = joinInvite(e, e.callee.username, r.body.join.token);
    await until(() => !e.h.stub.channels.has(j));
    await e.h.ctx.calls.idle();
    expect((await sess(e, sid))!.state).toBe('active');
    expect(e.h.stub.bridges.get(`bz-${sid}`)!.channels.sort()).toEqual([a, j2].sort());
    const legs = (await sess(e, sid))!.legs;
    expect(legs.filter((l) => l.role === 'callee' && l.state !== 'gone')).toHaveLength(1);
    expect(legs.find((l) => l.channel_id === j)!.cause_txt).toBe('rejoined');
    // only the answering voice account may rejoin
    expect((await e.A.post(`/v1/calls/${sid}/rejoin`, { voiceAccountId: e.other.id }).expect(403)).body.error.code).toBe('not_eligible');
  });

  it('a person hanging up (cause 16) ends the call; no reconnect window', async () => {
    const { sid, j } = await connected();
    e.h.stub.hangup(j, 16);
    await until(async () => (await sess(e, sid))?.state === 'completed');
    await e.h.ctx.calls.idle();
    expect(await ringRow(e, sid)).toMatchObject({ state: 'completed', end_cause: 'call_ended' });
  });

  it('when the agent does not come back the call fails after the reconnect window (agent_lost)', async () => {
    e = await makeRingEnv({ ringDb: { reconnect_s: 1 } });
    const { sid } = await internalCall(e);
    const r = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    const j = joinInvite(e, e.callee.username, r.body.join.token);
    await until(async () => (await sess(e, sid))?.state === 'active');
    e.h.stub.hangup(j, 34);
    await until(async () => (await sess(e, sid))?.state === 'completed', 5000);
    await e.h.ctx.calls.idle();
    expect(await sess(e, sid)).toMatchObject({ end_reason: 'failed' });
    expect(await ringRow(e, sid)).toMatchObject({ state: 'completed', end_cause: 'agent_lost' });
    expect((await eventTypes(e, sid)).at(-1)).toBe('call.failed');
    expect((await e.A.post(`/v1/calls/${sid}/rejoin`, { voiceAccountId: e.callee.id }).expect(409)).body.error.code).toBe('ring_not_active');
  });

  it('with reconnectSec 0 a lost connection ends the call at once', async () => {
    e = await makeRingEnv({ ringDb: { reconnect_s: 0 } });
    const { sid } = await internalCall(e);
    const r = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    const j = joinInvite(e, e.callee.username, r.body.join.token);
    await until(async () => (await sess(e, sid))?.state === 'active');
    e.h.stub.hangup(j, 34);
    await until(async () => (await sess(e, sid))?.state === 'completed');
  });
});

describe('ring session: a controller handover re-offer', () => {
  const policy = { ringTimeoutSec: 30, joinTimeoutSec: 20, reconnectSec: 30, fallback: 'none' as const, directPush: false, pushTargets: 'voice_account' as const };

  it('open() over a reconnecting row is refused: the row stays reconnecting and the reconnect window is untouched', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const r = await answer(e, sid, { voiceAccountId: e.callee.id }).expect(200);
    const j = joinInvite(e, e.callee.username, r.body.join.token);
    await until(async () => (await sess(e, sid))?.state === 'active');
    e.h.stub.hangup(j, 34);
    await until(async () => (await ringRow(e, sid))?.state === 'reconnecting');
    const before = (await ringRow(e, sid))!;
    const doc = (await sess(e, sid))!;
    const out = await e.h.ctx.ring.open(doc, policy, e.other.username);
    expect(out.targetVoiceAccountId).toBe(e.callee.id); // the existing row's target, not the offered one
    const after = (await ringRow(e, sid))!;
    expect(after).toMatchObject({ state: 'reconnecting', target_voice_account_id: e.callee.id, version: before.version });
    expect(after.offered_at.getTime()).toBe(before.offered_at.getTime());
    expect(after.reconnect_deadline).toEqual(before.reconnect_deadline);
  });

  it('a re-offer that replaces the row while the first incoming push is in flight cancels the old targets only', async () => {
    e = await makeRingEnv();
    const { sid } = await internalCall(e);
    const doc = (await sess(e, sid))!;
    await e.h.ctx.ring.expire(sid); // the first offer ended unanswered: handover may offer again
    const target = (deviceId: string) => ({ deviceId, platform: 'android' as const, kind: 'fcm' as const, token: `tok-${deviceId}`, environment: null, topic: null });
    const byAccount: Record<string, ReturnType<typeof target>[]> = { [e.callee.id]: [target('dev-old')], [e.other.id]: [target('dev-new')] };
    const sent: { type: string; deviceIds: string[] }[] = [];
    let gate!: () => void;
    const held = new Promise<void>((res) => (gate = res));
    let first = true;
    const svc = new RingService({
      store: e.h.ctx.store,
      audit: e.h.ctx.audit,
      now: () => new Date(),
      tenancy: e.h.ctx.tenancy,
      policies: e.h.ctx.policies,
      devices: { targetsFor: async (_a: string, _t: string | null, va: string) => byAccount[va] ?? [], markPushResult: async () => undefined } as never,
      rtc: e.h.ctx.rtc,
      push: {
        send: async (_app: string, targets: { deviceId: string }[], msg: { type: string }) => {
          sent.push({ type: msg.type, deviceIds: targets.map((t) => t.deviceId) });
          if (msg.type === 'bz.incoming_call' && first) {
            first = false;
            await held;
          }
          return targets.map((t) => ({ deviceId: t.deviceId, ok: true, status: 200, error: null, tokenInvalid: false }));
        },
      } as never,
      runtime: () => e.h.ctx.calls as never,
    });
    const pushing = { ...policy, directPush: true };
    await svc.open(doc, pushing, e.callee.username); // replaces the missed row; its push to dev-old is held
    await until(() => sent.length === 1);
    await e.h.db.col('ring_sessions').updateOne({ _id: sid as never }, { $set: { state: 'missed' } });
    await new Promise((r) => setTimeout(r, 5)); // a different offered_at
    await svc.open(doc, pushing, e.other.username); // the re-offer replaces the row again; push to dev-new
    await until(() => sent.length === 2);
    gate();
    await until(() => sent.length === 3);
    await new Promise((r) => setTimeout(r, 50));
    expect(sent).toEqual([
      { type: 'bz.incoming_call', deviceIds: ['dev-old'] },
      { type: 'bz.incoming_call', deviceIds: ['dev-new'] },
      { type: 'bz.call_cancelled', deviceIds: ['dev-old'] },
    ]);
    expect(await ringRow(e, sid)).toMatchObject({ state: 'ringing', target_voice_account_id: e.other.id });
  });
});
