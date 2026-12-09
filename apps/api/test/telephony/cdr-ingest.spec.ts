import { appendFileSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CdrIngestor, parseCdrLine, splitCsv } from '../../src/telephony/cdr-ingest';
import { createTestStore, type TestStore } from '../support/mongo-db';
import { readFileSync } from 'node:fs';

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
function line(o: Partial<Record<string, string>> = {}): string {
  const v = { uid: '1700000000.1', linked: '1700000000.1', seq: '0', start: '1700000000.123456', answer: '1700000002.000000', end: '1700000010.500000', dur: '10.5', bill: '8.5', disp: 'ANSWERED', src: '1001', dst: '1002', ctx: 'bz-internal', clid: '"Alice" <1001>', chan: 'PJSIP/alice-00000001', dchan: 'PJSIP/bob-00000002', app: 'Dial', data: 'PJSIP/bob,30', acct: '', ufield: '', ...o };
  return ['v1', q(v.uid), q(v.linked), v.seq, v.start, v.answer, v.end, v.dur, v.bill, q(v.disp), q(v.src), q(v.dst), q(v.ctx), q(v.clid), q(v.chan), q(v.dchan), q(v.app), q(v.data), q(v.acct), q(v.ufield)].join(',');
}

describe('CDR parsing', () => {
  it('handles quoted commas and quotes', () => {
    expect(splitCsv('a,"b,c","d""e",')).toEqual(['a', 'b,c', 'd"e', '']);
    expect(splitCsv('a,"b')).toBeNull();
    expect(splitCsv('a,b"c')).toBeNull();
    expect(splitCsv('"a"x,b')).toBeNull();
    const p = parseCdrLine(line({ clid: 'He said "hi", ok', data: 'a,b,c' }))!;
    expect(p.clid).toBe('He said "hi", ok');
    expect(p.lastdata).toBe('a,b,c');
    expect(p.start.getTime()).toBe(1700000000123);
    expect(p.billsec).toBe(8.5);
  });
  it('rejects malformed lines', () => {
    expect(parseCdrLine('')).toBeNull();
    expect(parseCdrLine('v2,a')).toBeNull();
    expect(parseCdrLine(line().replace('v1,', 'v1,x,'))).toBeNull();
    expect(parseCdrLine(line({ start: 'garbage' }))).toBeNull();
    expect(parseCdrLine('v1,' + 'x'.repeat(9000))).toBeNull();
  });
  it('accepts an empty answer time', () => expect(parseCdrLine(line({ answer: '' }))!.answer).toBeNull());
  it('accepts the 0.000000 that CDR(answer,u) prints for an unanswered call', () => {
    const p = parseCdrLine(line({ answer: '0.000000', disp: 'NO ANSWER', bill: '0' }))!;
    expect(p).not.toBeNull();
    expect(p.answer).toBeNull();
    expect(p.disposition).toBe('NO ANSWER');
  });

  it('matches the install.sh cdr_custom mapping (field order and quoting)', () => {
    let sh = '';
    try {
      sh = readFileSync(join(__dirname, '..', '..', '..', '..', 'install.sh'), 'utf8');
    } catch {
      return; // installer not present in this checkout
    }
    const m = /betazen\.csv => (v1,[^\n]+)/.exec(sh);
    if (!m) return; // stage s117 not written yet
    const fields = m[1]!.split(/,(?=\$\{CSV_QUOTE|\$\{CDR|v1)/).map((f) => f.replace(/^\$\{CSV_QUOTE\(|\)\}$/g, ''));
    const names = fields.map((f) => /CDR\((\w+)/.exec(f)?.[1] ?? f);
    expect(names).toEqual(['v1', 'uniqueid', 'linkedid', 'sequence', 'start', 'answer', 'end', 'duration', 'billsec', 'disposition', 'src', 'dst', 'dcontext', 'clid', 'channel', 'dstchannel', 'lastapp', 'lastdata', 'accountcode', 'userfield']);
  });
});

describe('CdrIngestor', () => {
  let db: TestStore;
  let dir: string;
  let file: string;
  let ing: CdrIngestor;
  beforeEach(async () => {
    db = await createTestStore();
    dir = mkdtempSync(join(tmpdir(), 'bz-cdr-'));
    file = join(dir, 'betazen.csv');
    ing = new CdrIngestor(db, file, () => new Date());
  });
  afterEach(async () => db.close());

  it('no file: nothing, not configured', async () => {
    expect(await ing.tick()).toBe(0);
    expect((await ing.status()).configured).toBe(false);
  });

  it('ingests, is idempotent, waits for partial lines, counts rejects', async () => {
    writeFileSync(file, `${line()}\n${line({ uid: '1700000001.2', linked: '1700000001.2' })}\nnot,a,cdr\n${line({ uid: 'x' }).slice(0, 40)}`);
    expect(await ing.tick()).toBe(2);
    let st = await ing.status();
    expect(st.total).toBe(2);
    expect(st.rejectedLines).toBe(1);
    expect(st.pendingBytes).toBeGreaterThan(0); // the partial line stays pending
    expect(await ing.tick()).toBe(0);
    // reset the cursor: re-reading stores nothing twice
    await db.col('server_settings').updateOne({ _id: 'cdr.cursor' as never }, { $set: { 'value.offset': 0 } });
    expect(await ing.tick()).toBe(0);
    expect((await ing.status()).total).toBe(2);
    appendFileSync(file, `${line({ uid: 'x' }).slice(40)}\n`);
    await db.col('server_settings').updateOne({ _id: 'cdr.cursor' as never }, { $set: { 'value.offset': 0 } });
    expect(await ing.tick()).toBe(1);
    st = await ing.status();
    expect(st.total).toBe(3);
  });

  it('links rows to sessions by leg id and by a_channel_id', async () => {
    const sid = '22222222-2222-4222-8222-222222222222';
    await db.col('call_sessions').insertOne({ _id: '33333333-3333-4333-8333-333333333333', state: 'completed', direction: 'internal', a_channel_id: '1700000000.1', legs: [], created_at: new Date(), version: 1 } as never);
    writeFileSync(file, `${line()}\n${line({ uid: `bz-${sid}-b1`, linked: '1700000000.1' })}\n`);
    await ing.tick();
    const rows = await db.col('cdr_records').find().toArray();
    expect(rows.find((r) => r.uniqueid === '1700000000.1')!.session_id).toBe('33333333-3333-4333-8333-333333333333');
    expect(rows.find((r) => r.uniqueid.startsWith('bz-'))!.session_id).toBe(sid);
  });

  it('follows rotation: finishes the old file, then reads the new one', async () => {
    writeFileSync(file, `${line()}\n`);
    await ing.tick();
    appendFileSync(file, `${line({ uid: 'a.2', linked: 'a.2' })}\n`);
    renameSync(file, `${file}.1`);
    writeFileSync(file, `${line({ uid: 'a.3', linked: 'a.3' })}\n`);
    expect(await ing.tick()).toBe(2);
    expect((await ing.status()).total).toBe(3);
  });

  it('keeps working after the cursor could not be loaded once', async () => {
    const loader = ing as unknown as { loadCursor: () => Promise<unknown> };
    const real = loader.loadCursor.bind(ing);
    let calls = 0;
    loader.loadCursor = async () => {
      if (calls++ === 0) throw new Error('database unavailable');
      return real();
    };
    writeFileSync(file, `${line()}\n`);
    await expect(ing.tick()).rejects.toThrow('database unavailable');
    expect(await ing.tick()).toBe(1);
  });

  it('does not skip the tail of a rotated file when reading it fails', async () => {
    writeFileSync(file, `${line()}\n`);
    await ing.tick();
    appendFileSync(file, `${line({ uid: 'a.2', linked: 'a.2' })}\n`);
    renameSync(file, `${file}.1`);
    writeFileSync(file, `${line({ uid: 'a.3', linked: 'a.3' })}\n`);
    const reader = ing as unknown as { readFile: (p: string, c: unknown, closed: boolean) => Promise<number> };
    const real = reader.readFile.bind(ing);
    let failed = false;
    reader.readFile = async (p, c, closed) => {
      if (!failed && p.endsWith('.1')) {
        failed = true;
        throw new Error('store failed');
      }
      return real(p, c, closed);
    };
    await expect(ing.tick()).rejects.toThrow('store failed');
    expect(await ing.tick()).toBe(2); // the old tail and the new file, nothing lost
    expect((await ing.status()).total).toBe(3);
  });

  it('finds the old file again when two rotations happened while it was not running', async () => {
    writeFileSync(file, `${line()}\n`);
    await ing.tick();
    appendFileSync(file, `${line({ uid: 'a.2', linked: 'a.2' })}\n`);
    renameSync(file, `${file}.1`);
    writeFileSync(file, `${line({ uid: 'a.3', linked: 'a.3' })}\n`);
    renameSync(`${file}.1`, `${file}.2`);
    renameSync(file, `${file}.1`);
    writeFileSync(file, `${line({ uid: 'a.4', linked: 'a.4' })}\n`);
    expect(await ing.tick()).toBeGreaterThanOrEqual(2); // a.2 (from .2) and a.4 at least
    const ids = (await db.col('cdr_records').find().toArray()).map((r) => r.uniqueid);
    expect(ids).toEqual(expect.arrayContaining(['1700000000.1', 'a.2', 'a.4']));
  });

  it('lists with filters and pagination', async () => {
    writeFileSync(file, [1, 2, 3].map((n) => line({ uid: `u.${n}`, linked: `u.${n}`, start: `${1700000000 + n}.0`, src: n === 2 ? '2000' : '1001', disp: n === 3 ? 'BUSY' : 'ANSWERED' })).join('\n') + '\n');
    await ing.tick();
    const p1 = await ing.list({ limit: 2 });
    expect(p1.records.map((r) => r.uniqueId)).toEqual(['u.3', 'u.2']);
    const p2 = await ing.list({ limit: 2, cursor: p1.nextCursor! });
    expect(p2.records.map((r) => r.uniqueId)).toEqual(['u.1']);
    expect(p2.nextCursor).toBeNull();
    expect((await ing.list({ limit: 10, disposition: 'BUSY' })).records).toHaveLength(1);
    expect((await ing.list({ limit: 10, q: '2000' })).records).toHaveLength(1);
  });
});
