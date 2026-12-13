import type { CallSessionDoc } from '../../src/telephony/call-model';
import type { DidAdmission, DidPolicy, ResolvedTarget } from '../../src/voice/did-routing-model';
import { makeHarness, until, type Harness } from '../support/call-harness';
import { publishedFlow } from '../support/voice-fixtures';

const IN = { context: 'bz-in-jio-main', exten: '+911140000001', caller: '+919000000001', args: ['ep', 'bob'] };

function policy(o: { admission?: DidAdmission; fallback?: (reason: string) => ResolvedTarget | null } = {}): DidPolicy & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    admission: async () => o.admission ?? { action: 'continue', did: '+911140000001', afterSec: null },
    fallback: async (q) => {
      asked.push(q.reason);
      return o.fallback ? o.fallback(q.reason) : null;
    },
  };
}

describe('call runtime: DID business hours and fallback (SIP-06)', () => {
  let h: Harness;
  beforeEach(async () => (h = await makeHarness()));
  afterEach(async () => h.close());

  const ended = (sid: string) =>
    until(async () => {
      const d = await h.session(sid);
      return d && ['failed', 'completed'].includes(d.state) ? d : null;
    });

  it('closed with a reject target: the call is refused and the caller is hung up', async () => {
    h.ctx.calls.attachDidPolicy(policy({ admission: { action: 'reject', did: '+911140000001' } }));
    const a = h.stub.inbound({ ...IN, id: 'a-closed' });
    const d = await until(() => h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
    expect(d.state).toBe('failed');
    expect(d.end_reason).toBe('rejected');
    await until(() => !h.stub.channels.has(a));
    expect([...h.stub.channels.keys()].some((k) => k.endsWith('-b1'))).toBe(false);
  });

  it('closed with an endpoint target: that endpoint is dialled instead of the DID endpoint', async () => {
    h.ctx.calls.attachDidPolicy(policy({ admission: { action: 'endpoint', did: '+911140000001', username: 'carol' } }));
    const c = await h.startCall(IN);
    const d = (await h.session(c.sid))!;
    expect(d.endpoint_usernames).toEqual(['carol']);
    expect(d.legs[1]).toMatchObject({ endpoint: 'carol', role: 'callee' });
    expect(h.stub.requestsMatching('POST', /\/channels\/create$/).some((r) => JSON.stringify(r.query).includes('PJSIP/carol'))).toBe(true);
  });

  it('the fallback ring time is the dial timeout of the primary destination', async () => {
    h.ctx.calls.attachDidPolicy(policy({ admission: { action: 'continue', did: '+911140000001', afterSec: 17 } }));
    const c = await h.startCall(IN);
    expect(h.stub.requestsMatching('POST', new RegExp(`/channels/${c.b}/dial$`))[0]!.query.timeout).toBe('17');
  });

  it('busy primary: the fallback endpoint is dialled into the same call and can answer it', async () => {
    const p = policy({ fallback: (r) => (r === 'busy' ? { kind: 'endpoint', username: 'alice' } : null) });
    h.ctx.calls.attachDidPolicy(p);
    const c = await h.startCall(IN);
    h.stub.busy(c.b);
    const second = `bz-${c.sid}-f1`;
    await until(() => h.stub.channels.get(second)?.state === 'Ringing');
    expect(p.asked).toEqual(['busy']);
    h.stub.answer(second);
    const d = await until(async () => {
      const x = await h.session(c.sid);
      return x?.state === 'active' ? x : null;
    });
    expect(d.endpoint_usernames).toEqual(['bob', 'alice']);
    expect((await h.db.col('call_events').find({ session_id: c.sid, type: 'did_fallback' }).toArray())).toHaveLength(1);
  });

  it('only one fallback per call: when the fallback also fails, the call ends', async () => {
    const p = policy({ fallback: () => ({ kind: 'endpoint', username: 'alice' }) });
    h.ctx.calls.attachDidPolicy(p);
    const c = await h.startCall(IN);
    h.stub.busy(c.b);
    const second = `bz-${c.sid}-f1`;
    await until(() => h.stub.channels.get(second)?.state === 'Ringing');
    h.stub.busy(second);
    const d = await ended(c.sid);
    expect(d.state).toBe('failed');
    expect(p.asked).toHaveLength(1);
  });

  it('a reject fallback ends the call as rejected', async () => {
    h.ctx.calls.attachDidPolicy(policy({ fallback: () => ({ kind: 'reject' }) }));
    const c = await h.startCall(IN);
    h.stub.hangup(c.b, 19);
    const d = await ended(c.sid);
    expect(d.end_reason).toBe('rejected');
  });

  it('no fallback is asked for causes that are not busy, no answer or offline, or when the call was answered', async () => {
    const p = policy({ fallback: () => ({ kind: 'endpoint', username: 'alice' }) });
    h.ctx.calls.attachDidPolicy(p);
    const c1 = await h.startCall(IN);
    h.stub.hangup(c1.b, 21);
    expect((await ended(c1.sid)).end_reason).toBe('rejected');
    const c2 = await h.startCall(IN);
    await h.connect(c2);
    h.stub.hangup(c2.b);
    await ended(c2.sid);
    expect(p.asked).toEqual([]);
  });

  it('a call to a number without any policy behaves exactly as before', async () => {
    h.ctx.calls.attachDidPolicy(policy());
    const c = await h.startCall(IN);
    h.stub.busy(c.b);
    expect((await ended(c.sid)).end_reason).toBe('busy');
  });

  it('fallback to a flow: the unanswered call is answered and handed to the IVR', async () => {
    const flow = await publishedFlow(h.ctx);
    h.ctx.calls.attachDidPolicy(policy({ fallback: () => ({ kind: 'ivr', flowId: flow.id }) }));
    const c = await h.startCall(IN);
    h.stub.hangup(c.b, 19);
    const d = await until(async () => {
      const x = await h.session(c.sid);
      return x?.controller === 'voice' && x.answered_at ? x : null;
    });
    expect(d.mode).toBe('ivr');
    expect(h.stub.requestsMatching('POST', /\/bridges$/)).toHaveLength(1);
  });
});
