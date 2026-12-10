import { isPoor, parseRtcpFields, parseRtcpStats, RtpQualitySampler } from '../../src/monitoring/rtp-quality';
import { createTestStore, type TestStore } from '../support/mongo-db';
import type { CallSessionDoc } from '../../src/telephony/call-model';

describe('RTCP statistics parsing', () => {
  it('reads key=value pairs and ignores unknown keys', () => {
    const jitter = 'minrxjitter=0.001;maxrxjitter=0.030;avgrxjitter=0.012;stdevrxjitter=0.002;reported_avgjitter=0.020;somethingnew=7';
    expect(parseRtcpStats('jitter', jitter)).toBeCloseTo(20, 6);
    expect(parseRtcpFields('jitter', jitter).somethingnew).toBe(7);
  });

  it('reads the positional form documented for the all_* fields', () => {
    expect(parseRtcpStats('jitter', '0.001;0.03;0.012;0.002;0.0;0.0;0.025;0.0')).toBeCloseTo(25, 6);
    expect(parseRtcpStats('rtt', '0.010;0.080;0.045;0.01')).toBeCloseTo(45, 6);
  });

  it('treats values of 5 or more as milliseconds already', () => {
    expect(parseRtcpStats('jitter', 'avgrxjitter=12')).toBe(12);
  });

  it('computes loss percent only when the received packet count is known', () => {
    const loss = 'avgrxlost=2;reported_avglost=1';
    expect(parseRtcpStats('loss', loss)).toBeNull();
    expect(parseRtcpStats('loss', loss, 98)).toBeCloseTo(2, 6);
    expect(parseRtcpStats('loss', 'avgrxlost=0', 0)).toBe(0);
    expect(parseRtcpStats('loss', 'garbage', 10)).toBeNull();
  });

  it('flags poor legs by jitter, loss or round trip', () => {
    expect(isPoor({ jitter_ms: 31, loss_pct: 0, rtt_ms: 10 })).toBe(true);
    expect(isPoor({ jitter_ms: 5, loss_pct: 3.5, rtt_ms: null })).toBe(true);
    expect(isPoor({ jitter_ms: 5, loss_pct: 1, rtt_ms: 301 })).toBe(true);
    expect(isPoor({ jitter_ms: 30, loss_pct: 3, rtt_ms: 300 })).toBe(false);
    expect(isPoor({ jitter_ms: null, loss_pct: null, rtt_ms: null })).toBe(false);
  });
});

describe('RtpQualitySampler', () => {
  let store: TestStore;
  beforeEach(async () => {
    store = await createTestStore();
  });
  afterEach(async () => store.close());

  const session = (id: string, legState: 'up' | 'gone'): CallSessionDoc =>
    ({
      _id: id,
      state: 'active',
      controlled: true,
      direction: 'outbound',
      a_channel_id: `a-${id}`,
      from: '1001',
      to: '+911',
      did: null,
      trunk_name: 'jio-main',
      endpoint_usernames: [],
      caller_id_presented: null,
      sip_call_id: null,
      bridge_id: null,
      hold_bridge_id: null,
      merged_into: null,
      legs: [{ channel_id: `leg-${id}`, role: 'callee', kind: 'trunk', endpoint: null, trunk: 'jio-main', number: null, state: legState, muted: false, held: false, joined_at: new Date(), left_at: null, cause: null, cause_txt: null }],
      created_at: new Date(),
      ringing_at: null,
      answered_at: null,
      ended_at: null,
      talk_seconds: null,
      end_reason: null,
      hangup_cause: null,
      hangup_text: null,
      version: 1,
      node_id: 'n',
    }) as CallSessionDoc;

  const fakeAri = (values: Record<string, string>, gone: Set<string> = new Set()) => ({
    request: async (_m: string, path: string, query?: { variable?: string }) => {
      const ch = decodeURIComponent(/\/channels\/([^/]+)\/variable/.exec(path)![1]!);
      if (gone.has(ch)) throw Object.assign(new Error('gone'), { name: 'AriError', status: 404 });
      return { value: values[query!.variable!] };
    },
  });

  it('records last and worst values, flags poor legs and skips legs that left', async () => {
    const s1 = '11111111-1111-4111-8111-111111111111';
    const s2 = '22222222-2222-4222-8222-222222222222';
    await store.col('call_sessions').insertMany([session(s1, 'up'), session(s2, 'gone')] as never);
    const values: Record<string, string> = {
      'CHANNEL(rtcp,all_jitter,audio)': 'avgrxjitter=0.040;reported_avgjitter=0.010',
      'CHANNEL(rtcp,all_loss,audio)': 'avgrxlost=1',
      'CHANNEL(rtcp,all_rtt,audio)': 'avgrtt=0.050',
      'CHANNEL(rtcp,rxcount)': '99',
    };
    let ari: unknown = fakeAri(values);
    const sampler = new RtpQualitySampler(store, { ari: () => ari as never }, () => new Date(), () => undefined);
    expect(await sampler.sample()).toBe(1);
    let doc = await store.col('call_quality').findOne({ _id: `${s1}:leg-${s1}` as never });
    expect(doc).toMatchObject({ samples: 1, poor: true, trunk: 'jio-main' });
    expect((doc as never as { last: { jitter_ms: number; loss_pct: number; rtt_ms: number } }).last).toMatchObject({ jitter_ms: 40, loss_pct: 1, rtt_ms: 50 });
    // A better second sample keeps the worst values and counts the sample.
    values['CHANNEL(rtcp,all_jitter,audio)'] = 'avgrxjitter=0.005';
    ari = fakeAri(values);
    await sampler.sample();
    doc = await store.col('call_quality').findOne({ _id: `${s1}:leg-${s1}` as never });
    expect(doc).toMatchObject({ samples: 2, poor: false });
    expect((doc as never as { worst: { jitter_ms: number } }).worst.jitter_ms).toBe(40);
    expect(await store.col('call_quality').countDocuments()).toBe(1);
  });

  it('a leg that disappears (404) is skipped and ARI down means idle', async () => {
    const s1 = '33333333-3333-4333-8333-333333333333';
    await store.col('call_sessions').insertOne(session(s1, 'up') as never);
    const sampler = new RtpQualitySampler(store, { ari: () => fakeAri({}, new Set([`leg-${s1}`])) as never }, () => new Date(), () => undefined);
    expect(await sampler.sample()).toBe(0);
    const idle = new RtpQualitySampler(store, { ari: () => null }, () => new Date(), () => undefined);
    expect(await idle.sample()).toBe(0);
    expect(await store.col('call_quality').countDocuments()).toBe(0);
  });
});
