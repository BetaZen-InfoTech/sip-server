import { routeSpec } from '../../src/public-api/contract';
import type { DidEnv } from './did-support';
import { BZ, boot, code, party, type Party } from './api-bz-support';

/** 0.9.0 public controller: DIDs (dids/*) and channels. Real HTTP over the real public app and database. */

const schemaOf = (id: string) => routeSpec(id).response.schema;
const SELF = { didSelfService: true, didPool: 'all_available', maxDids: 20, channelSelfService: true, channelsTotal: 10 } as const;

let e: DidEnv;
let A: Party;
let B: Party;
beforeEach(async () => {
  e = await boot();
  A = await party(e, 'DidA', ['w1', 'w2'], SELF);
  B = await party(e, 'DidB', ['b1'], SELF);
}, 120_000);
afterEach(async () => e.close());

const col = (n: string) => e.h.db.col(n as never) as any;

/** Assigns `number` to workstation `ws` of party P through the HTTP API; returns the DID id. */
async function assigned(P: Party, ws: string, number: string): Promise<string> {
  const id = await e.did(number);
  const r = await P.t.post(`${BZ}/dids/assign`, { didId: id, workstationId: ws }, `idem-assign-${number.slice(-6)}-${ws}`);
  expect([number, r.status, code(r)]).toEqual([number, 200, undefined]);
  return id;
}

describe('authentication, scopes, application kind', () => {
  it('requires a bearer token and refuses applications that are not of kind bizenly', async () => {
    expect((await e.h.v1().get(`${BZ}/dids`)).status).toBe(401);
    expect((await e.h.v1().post(`${BZ}/dids/assign`).send({})).status).toBe(401);
    const other = await e.h.mkApp('Generic custom');
    for (const [m, p] of [['get', 'dids'], ['get', 'dids/available'], ['get', 'channels/usage']] as const) {
      const r = await other[m](`${BZ}/${p}`);
      expect([p, r.status, code(r)]).toEqual([p, 422, 'app_not_eligible']);
    }
    const w = await other.post(`${BZ}/dids/assign`, {});
    expect([w.status, code(w)]).toEqual([422, 'app_not_eligible']);
  });

  it('each route needs its scope (403 insufficient_scope)', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const mk = (n: string) => e.h.mkApp(`NoScope ${n}`, { kind: 'bizenly', mapping: { bizenlyApplicationId: `b-${n}`, agencies: [{ agencyId: 'ag-X', workstationIds: ['wsX'] }] }, scopes: ['calls:read'] });
    const noScope = await mk('dids');
    const reads = ['dids', 'dids/available', 'dids/invalid', `dids/${id}`, `dids/${id}/history`, `dids/${id}/usage`, `dids/${id}/replacement-candidates`];
    for (const p of reads) expect([p, (await noScope.get(`${BZ}/${p}`)).status]).toEqual([p, 403]);
    const writes = ['dids/reserve', 'dids/assign', 'dids/bulk-assign', `dids/${id}/release`, `dids/${id}/transfer`, `dids/${id}/replace`, `dids/${id}/verify`, `dids/reservations/${id}/cancel`];
    for (const p of writes) {
      const r = await noScope.post(`${BZ}/${p}`, {});
      expect([p, r.status, code(r)]).toEqual([p, 403, 'insufficient_scope']);
    }
    const ch = [['post', 'channels/allocate'], ['post', 'channels/release'], ['get', 'channels/usage']] as const;
    for (const [m, p] of ch) {
      const r = await noScope[m](`${BZ}/${p}`, ...(m === 'post' ? [{}] : []) as []);
      expect([p, r.status, code(r)]).toEqual([p, 403, 'insufficient_scope']);
    }
    // numbers:read alone may read but not write
    const reader = await e.h.mkApp('Reader', { kind: 'bizenly', mapping: { bizenlyApplicationId: 'b-reader', agencies: [{ agencyId: 'ag-R', workstationIds: ['wsR'] }] }, scopes: ['numbers:read'] });
    expect((await reader.get(`${BZ}/dids`)).status).toBe(200);
    const w = await reader.post(`${BZ}/dids/assign`, {});
    expect([w.status, code(w)]).toEqual([403, 'insufficient_scope']);
  });
});

describe('reserve, assign, read, verify, release over HTTP', () => {
  it('answers the contract schemas end to end and never shows the trunk', async () => {
    const id = await e.did('+911140001001');
    const avail = await A.t.get(`${BZ}/dids/available`).expect(200);
    schemaOf('bzListAvailableDids').parse(avail.body);
    expect(avail.body.items.map((x: any) => x.id)).toContain(id);

    const rsv = await A.t.post(`${BZ}/dids/reserve`, { didId: id, workstationId: 'w1' }, 'idem-reserve-0001').expect(201);
    schemaOf('bzReserveDid').parse(rsv.body);
    expect(rsv.body).toMatchObject({ didId: id, state: 'active', workstationId: 'w1' });

    const asg = await A.t.post(`${BZ}/dids/assign`, { didId: id, reservationId: rsv.body.id, workstationId: 'w1', note: 'desk' }, 'idem-assign-0001').expect(200);
    schemaOf('bzAssignDid').parse(asg.body);
    expect(asg.body.did).toMatchObject({ id, allocationStatus: 'assigned', assignment: { workstationId: 'w1', tenantId: A.tenant.w1 } });

    const list = await A.t.get(`${BZ}/dids`).expect(200);
    schemaOf('bzListDids').parse(list.body);
    expect(list.body.items.map((x: any) => x.id)).toEqual([id]);
    const one = await A.t.get(`${BZ}/dids/${id}`).expect(200);
    schemaOf('bzGetDid').parse(one.body);
    expect(JSON.stringify(one.body)).not.toContain(e.jio);
    schemaOf('bzGetDidHistory').parse((await A.t.get(`${BZ}/dids/${id}/history`).expect(200)).body);
    const usage = await A.t.get(`${BZ}/dids/${id}/usage`).expect(200);
    schemaOf('bzGetDidUsage').parse(usage.body);
    expect(usage.body).toMatchObject({ didId: id, calls: { inbound: 0, outbound: 0 } });
    schemaOf('bzListInvalidDids').parse((await A.t.get(`${BZ}/dids/invalid`).expect(200)).body);
    const ws = await A.t.get(`${BZ}/workstations/w1/dids`).expect(200);
    expect(ws.body.items.map((x: any) => x.id)).toEqual([id]);
    const cand = await A.t.get(`${BZ}/dids/${id}/replacement-candidates`).expect(200);
    schemaOf('bzGetDidReplacementCandidates').parse(cand.body);

    const ver = await A.t.post(`${BZ}/dids/${id}/verify`, {}, 'idem-verify-0001').expect(200);
    schemaOf('bzVerifyDid').parse(ver.body);

    const rel = await A.t.post(`${BZ}/dids/${id}/release`, { activeCalls: 'terminate' }, 'idem-release-0001');
    expect(rel.status).toBe(202);
    schemaOf('bzReleaseDid').parse(rel.body);
    const op = await A.t.get(`${BZ}/operations/${rel.body.operation.id}`).expect(200);
    expect(op.body.kind).toBe('did_release');
  });

  it('bulk assign: each item answers on its own; the same Idempotency-Key replays', async () => {
    const ids = [await e.did('+911140001011'), await e.did('+911140001012')];
    const body = { workstationId: 'w1', items: [{ didId: ids[0] }, { didId: ids[1] }, { didId: '99999999-9999-4999-8999-999999999999' }] };
    const r = await A.t.post(`${BZ}/dids/bulk-assign`, body, 'idem-bulk-0001').expect(200);
    schemaOf('bzBulkAssignDids').parse(r.body);
    expect(JSON.stringify(r.body)).toContain('not_found');
    const again = await A.t.post(`${BZ}/dids/bulk-assign`, body, 'idem-bulk-0001').expect(200);
    expect(again.body).toEqual(r.body);
    expect(await col('did_allocations').countDocuments({ app_id: A.app._id })).toBe(2);
  });

  it('validation: unknown fields, both/neither of didId and number, bad ids, over 100 bulk items', async () => {
    const bad = async (p: string, b: object) => {
      const r = await A.t.post(`${BZ}/${p}`, b);
      return [r.status, code(r)];
    };
    expect(await bad('dids/reserve', {})).toEqual([422, 'validation_failed']);
    expect(await bad('dids/reserve', { didId: '11111111-1111-4111-8111-111111111111', number: '+911140009999' })).toEqual([422, 'validation_failed']);
    expect(await bad('dids/reserve', { number: 'not-a-number' })).toEqual([422, 'validation_failed']);
    expect(await bad('dids/assign', { number: '+911140009999' })).toEqual([422, 'validation_failed']); // workstationId missing
    expect(await bad('dids/assign', { number: '+911140009999', workstationId: 'w1', trunkId: 'x' })).toEqual([422, 'validation_failed']);
    const many = Array.from({ length: 101 }, (_, i) => ({ number: `+9111400${String(20000 + i)}` }));
    expect(await bad('dids/bulk-assign', { workstationId: 'w1', items: many })).toEqual([422, 'validation_failed']);
    expect(await bad('dids/bulk-assign', { workstationId: 'w1', items: [] })).toEqual([422, 'validation_failed']);
    expect((await A.t.get(`${BZ}/dids/not-a-uuid`)).status).toBe(404);
    expect((await A.t.post(`${BZ}/dids/not-a-uuid/release`, {})).status).toBe(404);
    const mine = await assigned(A, 'w1', '+911140001041');
    expect(await bad(`dids/${mine}/verify`, { x: 1 })).toEqual([422, 'validation_failed']);
    expect((await A.t.post(`${BZ}/dids/11111111-1111-4111-8111-111111111111/verify`, {})).status).toBe(404);
    const lim = await A.t.get(`${BZ}/dids?limit=9999`);
    expect([lim.status, code(lim)]).toEqual([422, 'validation_failed']);
  });

  it('self-service switched off by the owner answers 403 self_service_disabled', async () => {
    const off = await party(e, 'NoSelf', ['n1'], {});
    const r = await off.t.get(`${BZ}/dids/available`);
    expect([r.status, code(r)]).toEqual([403, 'self_service_disabled']);
    const id = await e.did('+911140001021');
    const a = await off.t.post(`${BZ}/dids/assign`, { didId: id, workstationId: 'n1' }, 'idem-noself-0001');
    expect([a.status, code(a)]).toEqual([403, 'self_service_disabled']);
  });

  it('transfer moves a DID between workstations of the application only', async () => {
    const id = await assigned(A, 'w1', '+911140001031');
    const t = await A.t.post(`${BZ}/dids/${id}/transfer`, { toWorkstationId: 'w2' }, 'idem-transfer-0001').expect(200);
    schemaOf('bzTransferDid').parse(t.body);
    expect(t.body.did.assignment.workstationId).toBe('w2');
    const foreign = await A.t.post(`${BZ}/dids/${id}/transfer`, { toWorkstationId: 'b1' }, 'idem-transfer-0002');
    expect([foreign.status, code(foreign)]).toEqual([404, 'not_found']);
  });
});

describe('isolation between applications', () => {
  it('another application gets 404 for every DID route on a DID it does not hold, and never sees it in its lists', async () => {
    const id = await assigned(A, 'w1', '+911140002001');
    await assigned(B, 'b1', '+911140002002');
    for (const p of [`dids/${id}`, `dids/${id}/history`, `dids/${id}/usage`, `dids/${id}/replacement-candidates`]) {
      const r = await B.t.get(`${BZ}/${p}`);
      expect([p, r.status, code(r)]).toEqual([p, 404, 'not_found']);
    }
    for (const [p, b] of [[`dids/${id}/release`, {}], [`dids/${id}/transfer`, { toWorkstationId: 'b1' }], [`dids/${id}/replace`, {}], [`dids/${id}/verify`, {}]] as const) {
      const r = await B.t.post(`${BZ}/${p}`, b);
      expect([p, r.status, code(r)]).toEqual([p, 404, 'not_found']);
    }
    // A's DID is neither in B's list nor in B's available pool; B's own is not in A's
    const lb = await B.t.get(`${BZ}/dids`).expect(200);
    expect(lb.body.items.map((x: any) => x.number)).toEqual(['+911140002002']);
    const av = await B.t.get(`${BZ}/dids/available`).expect(200);
    expect(av.body.items.map((x: any) => x.id)).not.toContain(id);
    // naming another application's workstation in a body is a 404, not a hint
    const spare = await e.did('+911140002003');
    for (const [p, b] of [['dids/assign', { didId: spare, workstationId: 'w1' }], ['dids/reserve', { didId: spare, workstationId: 'w1' }], ['dids/bulk-assign', { workstationId: 'w1', items: [{ didId: spare }] }]] as const) {
      const r = await B.t.post(`${BZ}/${p}`, b);
      expect([p, r.status, code(r)]).toEqual([p, 404, 'not_found']);
    }
    // the DID is still A's and untouched
    expect(await col('did_allocations').findOne({ _id: '+911140002001' })).toMatchObject({ app_id: A.app._id });
    // B cannot take A's number by number either
    const take = await B.t.post(`${BZ}/dids/assign`, { number: '+911140002001', workstationId: 'b1' }, 'idem-take-0001');
    expect([take.status]).not.toContain(200);
    expect(await col('did_allocations').findOne({ _id: '+911140002001' })).toMatchObject({ app_id: A.app._id });
    // reservations of A cannot be cancelled by B
    const rid = await e.did('+911140002004');
    const rsv = await A.t.post(`${BZ}/dids/reserve`, { didId: rid }, 'idem-reserve-0002').expect(201);
    const c = await B.t.post(`${BZ}/dids/reservations/${rsv.body.id}/cancel`, {});
    expect([c.status, code(c)]).toEqual([404, 'not_found']);
  });
});

describe('isolation between workstations (token binding)', () => {
  it('a workstation-bound token lists and reads only its own DIDs; every write is refused', async () => {
    const d1 = await assigned(A, 'w1', '+911140003001');
    const d2 = await assigned(A, 'w2', '+911140003002');
    const b1 = await A.bound({ workstation_id: 'w1' });
    expect(b1.status).toBe(200);
    const list = await b1.get(`${BZ}/dids`).expect(200);
    expect(list.body.items.map((x: any) => x.id)).toEqual([d1]);
    expect((await b1.get(`${BZ}/dids/${d1}`)).status).toBe(200);
    const other = await b1.get(`${BZ}/dids/${d2}`);
    expect([other.status, code(other)]).toEqual([403, 'binding_mismatch']);
    expect((await b1.get(`${BZ}/dids/${d2}/history`)).status).toBe(403);
    const ownWs = await b1.get(`${BZ}/workstations/w1/dids`);
    expect(ownWs.status).toBe(200);
    expect((await b1.get(`${BZ}/workstations/w2/dids`)).status).toBe(403);
    for (const [p, b] of [[`dids/${d1}/release`, {}], ['dids/assign', { number: '+911140003099', workstationId: 'w1' }], [`dids/${d1}/transfer`, { toWorkstationId: 'w2' }], ['dids/reserve', { number: '+911140003099' }], ['dids/available', undefined]] as const) {
      const r = b === undefined ? await b1.get(`${BZ}/${p}`) : await b1.post(`${BZ}/${p}`, b);
      expect([p, r.status]).toEqual([p, 403]);
    }
    expect(await col('did_allocations').countDocuments({ app_id: A.app._id })).toBe(2);
  });
});

describe('channels', () => {
  it('allocate, read usage, release; the bound token cannot allocate; foreign workstations are 404', async () => {
    const r = await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 3, burst: 1 }, 'idem-chan-0001');
    expect([r.status, code(r)]).toEqual([200, undefined]);
    schemaOf('bzAllocateChannels').parse(r.body);
    const usage = await A.t.get(`${BZ}/channels/usage`).expect(200);
    schemaOf('bzChannelsUsage').parse(usage.body);
    expect(usage.body.channelsCommitted).toBe(3);
    const ws = await A.t.get(`${BZ}/workstations/w1/channels`).expect(200);
    schemaOf('bzGetWorkstationChannels').parse(ws.body);
    const foreign = await B.t.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 1 }, 'idem-chan-0002');
    expect([foreign.status, code(foreign)]).toEqual([404, 'not_found']);
    const rel = await B.t.post(`${BZ}/channels/release`, { workstationId: 'w1' }, 'idem-chan-0003');
    expect([rel.status, code(rel)]).toEqual([404, 'not_found']);
    const b1 = await A.bound({ workstation_id: 'w1' });
    expect((await b1.post(`${BZ}/channels/allocate`, { workstationId: 'w1', channels: 1 })).status).toBe(403);
    const bu = await b1.get(`${BZ}/channels/usage`).expect(200);
    expect(bu.body.workstations.map((x: any) => x.workstationId)).toEqual(['w1']);
    const over = await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w2', channels: 50 }, 'idem-chan-0004');
    expect([over.status, code(over)]).toEqual([409, 'capacity_exceeded']);
    const bad = await A.t.post(`${BZ}/channels/allocate`, { workstationId: 'w2', channels: -1 }, 'idem-chan-0005');
    expect([bad.status, code(bad)]).toEqual([422, 'validation_failed']);
    const done = await A.t.post(`${BZ}/channels/release`, { workstationId: 'w1' }, 'idem-chan-0006').expect(200);
    schemaOf('bzReleaseChannels').parse(done.body);
    expect((await A.t.get(`${BZ}/channels/usage`)).body.channelsCommitted).toBe(0);
  });
});
