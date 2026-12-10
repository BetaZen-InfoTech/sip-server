import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { CallSessionDoc } from '../../src/telephony/call-model';
import type { RingSessionDoc } from '../../src/rtc/ring-model';
import { OWNER_ACTOR, makeV1Harness, type TestApp, type V1Harness } from './app-harness';
import { until } from './call-harness';

export const JOIN_VAR = 'PJSIP_HEADER(read,X-BZ-Join)';

export interface TestVa {
  id: string;
  username: string;
  extension: string;
  endpointId: string;
}

export interface RingEnv {
  h: V1Harness;
  A: TestApp;
  tenantId: string;
  caller: TestVa;
  callee: TestVa;
  /** A second voice account of the same tenant (the "other device"). */
  other: TestVa;
  did: string;
  close(): Promise<void>;
}

/** An application with a calling account (sip mode), a callee in claim mode, a second claim account and an allocated DID routed to the callee. */
export async function makeRingEnv(o: { ring?: Record<string, unknown>; ringDb?: Record<string, unknown>; rtc?: boolean; appName?: string; calleeMode?: 'sip' | 'claim' } = {}): Promise<RingEnv> {
  const h = await makeV1Harness();
  if (o.rtc !== false) {
    appendFileSync(h.envFile, `RTC_PUBLIC_IPV4=203.0.113.7\nTURN_SECRET=${'ab'.repeat(32)}\nTURN_ENABLED=1\nTURN_RELAY_MIN=49152\nTURN_RELAY_MAX=49999\n`);
  }
  const A = await h.mkApp(o.appName ?? 'Ring app');
  const t = await h.ctx.tenancy.createTenant(A.app, { name: 'Main', externalRef: 'ws-1' }, OWNER_ACTOR);
  const mk = async (name: string, extra: object = {}): Promise<TestVa> => {
    const r = await A.post('/v1/voice-accounts', { tenantId: t.id, displayName: name, ...extra }).expect(201);
    const doc = await h.db.col('voice_accounts').findOne({ _id: r.body.voiceAccount.id as never });
    return { id: r.body.voiceAccount.id, username: r.body.sip.username, extension: r.body.voiceAccount.sip.extension, endpointId: (doc as unknown as { endpoint_id: string }).endpoint_id };
  };
  const caller = await mk('Caller');
  const callee = await mk('Callee', { incomingMode: o.calleeMode ?? 'claim', webrtc: true });
  const other = await mk('Other', { incomingMode: 'claim', webrtc: true });
  await h.markApplied();
  if (o.ring) await h.ctx.policies.put(A.app._id, { maxVoiceAccounts: 10, maxConcurrentCalls: 5, callsPerMinute: 60, requestsPerMinute: 6000, allowOutbound: true, allowedPrefixes: ['+91'], extensionRange: { from: 2000, to: 2099 }, ring: o.ring }, 'owner-1');
  if (o.ringDb) {
    const set: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o.ringDb)) set[`ring.${k}`] = v;
    await h.db.col('app_policies').updateOne({ _id: A.app._id as never }, { $set: set });
  }
  const trunkId = h.ids.trunk;
  const did = '+911140000002';
  await h.ctx.sip.createDid({ number: did, trunkId }, 'owner-1');
  await h.ctx.tenancy.allocateDid(A.app, { number: did, tenantId: t.id }, OWNER_ACTOR);
  await h.ctx.sip.updateDid(did, { routeEndpointId: callee.endpointId }, 'owner-1');
  return { h, A, tenantId: t.id, caller, callee, other, did, close: () => h.closeAll() };
}

let n = 0;
const hex8 = () => (0x10000000 + ++n).toString(16).padStart(8, '0');

/** An internal call from `caller` to `callee` enters Stasis; resolves when the ring row exists. */
export async function internalCall(e: RingEnv): Promise<{ a: string; sid: string }> {
  const a = e.h.stub.inbound({ context: 'bz-internal', exten: e.callee.extension, caller: e.caller.extension, args: ['ep', e.callee.username], name: `PJSIP/${e.caller.username}-${hex8()}`, id: `a-${randomUUID().slice(0, 8)}` });
  const doc = await until(() => e.h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
  await until(() => e.h.db.col<RingSessionDoc>('ring_sessions').findOne({ _id: doc._id }));
  await until(async () => (await e.h.session(doc._id))?.state === 'ringing');
  return { a, sid: doc._id };
}

/** A call from the telephone network to the allocated DID. */
export async function inboundCall(e: RingEnv): Promise<{ a: string; sid: string }> {
  const a = e.h.stub.inbound({ context: 'bz-in-jio-main', exten: e.did, caller: '+919812345678', args: ['ep', e.callee.username], name: `PJSIP/jio-main-${hex8()}`, id: `a-${randomUUID().slice(0, 8)}` });
  const doc = await until(() => e.h.db.col<CallSessionDoc>('call_sessions').findOne({ a_channel_id: a }));
  await until(() => e.h.db.col<RingSessionDoc>('ring_sessions').findOne({ _id: doc._id }));
  await until(async () => (await e.h.session(doc._id))?.state === 'ringing');
  return { a, sid: doc._id };
}

/** The device dials `bzjoin` with the token in the X-BZ-Join header. */
export function joinInvite(e: RingEnv, username: string, token: string | undefined, name?: string): string {
  return e.h.stub.inbound({
    context: `bz-ep-${username}`,
    exten: 'bzjoin',
    args: ['join'],
    caller: '2001',
    name: name ?? `PJSIP/${username}-${hex8()}`,
    id: `j-${randomUUID().slice(0, 8)}`,
    ...(token === undefined ? {} : { variables: { [JOIN_VAR]: token } }),
  });
}

export async function ringRow(e: RingEnv, sid: string): Promise<RingSessionDoc | null> {
  return e.h.db.col<RingSessionDoc>('ring_sessions').findOne({ _id: sid });
}

/** Public event types of the call in publication order. */
export async function eventTypes(e: RingEnv, sid: string): Promise<string[]> {
  const rows = await e.h.db.col('event_outbox').find({ session_id: sid }, { sort: { sequence: 1 } }).toArray();
  return rows.map((r) => (r as unknown as { type: string }).type);
}

export async function eventData(e: RingEnv, sid: string, type: string): Promise<Record<string, unknown>[]> {
  const rows = await e.h.db.col('event_outbox').find({ session_id: sid, type }, { sort: { sequence: 1 } }).toArray();
  return rows.map((r) => (JSON.parse((r as unknown as { body: string }).body) as { data: Record<string, unknown> }).data);
}

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
export { until };
