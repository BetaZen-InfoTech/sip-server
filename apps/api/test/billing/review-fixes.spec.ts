import { randomUUID } from 'node:crypto';
import { LedgerService } from '../../src/billing/ledger.service';
import { reconcileStatus } from '../../src/billing/reconciliation.service';
import { RatingService } from '../../src/billing/rater.service';
import { AuditLog } from '../../src/security/audit-log';
import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { createTestStore, type TestStore } from '../support/mongo-db';

const NOW = new Date('2026-12-10T10:00:00Z');

const card = {
  _id: 'card1',
  version: 1,
  currency: 'INR',
  rounding: { increment_s: 1, minimum_s: 0 },
  rules: [{ id: 'r1', usage_kind: 'call_leg', direction: 'any', leg: 'any', prefix: '', unit: 'second', rate_micros: 10_000, connect_fee_micros: 0 }],
};

describe('billing review fixes', () => {
  let store: TestStore;
  let rater: RatingService;
  let priceCard: typeof card | null;
  beforeEach(async () => {
    store = await createTestStore();
    priceCard = null;
    const cards = { cardAt: async (kind: string) => (kind === 'cost' ? card : priceCard) };
    rater = new RatingService({ store, cards: cards as never, audit: new AuditLog(store, () => NOW), keyring: parseKeyring(generateKeyringJson()), now: () => NOW, log: () => undefined });
  });
  afterEach(async () => {
    await store.close();
  });

  const usage = (over: Record<string, unknown> = {}) => ({
    _id: `leg:${randomUUID()}:a`,
    kind: 'call_leg',
    source: 'runtime',
    occurred_at: new Date('2026-12-10T08:00:00Z'),
    ended_at: new Date('2026-12-10T08:03:00Z'),
    period: '2026-12',
    app_id: null,
    tenant_id: null,
    session_id: null,
    channel_id: null,
    trunk: 't1',
    endpoint: null,
    direction: 'outbound',
    leg_kind: 'trunk',
    number_prefix: null,
    number_hmac: null,
    quantity: 170,
    quantity_unit: 'second',
    runtime_seconds: 170,
    cdr_billsec: null,
    status: 'final',
    flags: [],
    rating: { cost: null, price: null },
    rating_rev: 0,
    rated_at: null,
    created_at: NOW,
    updated_at: NOW,
    ...over,
  });

  it('writes no ledger charge for an unrated record (an app without a price rule)', async () => {
    const rec = usage({ app_id: 'app1' });
    await store.col('usage_records').insertOne(rec as never);
    await rater.run();
    const after = await store.col('usage_records').findOne({ _id: rec._id } as never);
    expect(after).toMatchObject({ status: 'unrated', rating_rev: 1 });
    expect(await store.col('usage_ledger').countDocuments({ usage_id: rec._id } as never)).toBe(0);
    // once a price card exists the rerate charges both sides and nothing is reversed that was never charged
    priceCard = card;
    await rater.rerate({ from: '2026-12', to: '2026-12' }, 'o1');
    const entries = await store.col('usage_ledger').find({ usage_id: rec._id } as never).toArray();
    expect(entries.map((e) => (e as unknown as { entry_type: string }).entry_type).sort()).toEqual(['charge', 'charge']);
  });

  it('corrects a trunk leg when its CDR arrives after the grace period', async () => {
    const rec = usage({ channel_id: 'ch-late', flags: ['no_cdr'] });
    await store.col('usage_records').insertOne(rec as never);
    await store.col('cdr_records').insertOne({ _id: randomUUID().replace(/-/g, '').repeat(2), uniqueid: 'ch-late', linkedid: 'ch-late', sequence: 1, start: NOW, answer: NOW, end: NOW, duration: 190, billsec: 180, disposition: 'ANSWERED', src: 'a', dst: 'b', dcontext: 'x', clid: '', channel: 'PJSIP/t1-0001', dstchannel: '', lastapp: '', lastdata: '', accountcode: '', userfield: '', session_id: null, ingested_at: NOW } as never);
    await rater.run();
    const after = (await store.col('usage_records').findOne({ _id: rec._id } as never)) as unknown as { quantity: number; source: string; flags: string[]; cdr_billsec: number };
    expect(after).toMatchObject({ quantity: 180, source: 'runtime+cdr', cdr_billsec: 180 });
    expect(after.flags).toContain('billsec_mismatch');
    expect(after.flags).not.toContain('no_cdr');
    const cost = (await store.col('usage_ledger').findOne({ usage_id: rec._id, side: 'cost' } as never)) as unknown as { units: number };
    expect(cost.units).toBe(180);
  });

  it('keeps the session cursor moving past sessions that are not final', async () => {
    const id = randomUUID();
    await store.col('call_sessions').insertOne({ _id: id, state: 'ringing', direction: 'inbound', a_channel_id: 'x', legs: [], created_at: new Date('2026-12-10T07:00:00Z'), ended_at: new Date('2026-12-10T07:05:00Z'), version: 1 } as never);
    await rater.run();
    const cur = (await store.col('server_settings').findOne({ _id: 'billing.cursor' } as never)) as unknown as { value: { sessions: { id: string | null } } };
    expect(cur.value.sessions.id).toBe(id);
  });

  it('an owner adjustment with a reference is idempotent', async () => {
    const ledger = new LedgerService(store, new AuditLog(store, () => NOW), () => NOW, () => null);
    const appId = randomUUID();
    await store.col('applications').insertOne({ _id: appId, name: 'adj-app', kind: 'custom', status: 'active', scopes: [], mapping: {}, created_at: NOW } as never);
    const input = { appId, side: 'price', currency: 'INR', amount: '-50.00', reason: 'goodwill credit', reference: 'ref-12345678' };
    const a = await ledger.adjust(input, 'o1');
    const b = await ledger.adjust(input, 'o1');
    expect(b.id).toBe(a.id);
    expect(await store.col('usage_ledger').countDocuments({ entry_type: 'adjustment' } as never)).toBe(1);
  });

  it('reconciliation matches only within one minor unit', () => {
    expect(reconcileStatus(10_000, 'INR')).toBe('matched'); // 0.01
    expect(reconcileStatus(50_000_000, 'INR')).toBe('variance'); // 50.00 on a 10000.00 statement
  });
});
