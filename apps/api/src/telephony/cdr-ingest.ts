import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { isDuplicateKey, type Store } from '../database/mongo';
import { SETTING_CDR_CURSOR, cdrView, type CdrDoc, type CdrStatusView, type CdrView } from './call-model';
import { decodeCursor, encodeCursor } from './recording.service';
import { CallError } from './call-model';

/**
 * CDR ingestion (SIP-08). Asterisk's cdr_custom appends one CSV line per call leg to a file that
 * only the asterisk user writes; this tailer reads it, stores each line once (the id is the hash of
 * the line, so re-reading is harmless) and links it to the call session.
 *
 * Line format v1, 20 fields:
 *   v1,uniqueid,linkedid,sequence,start,answer,end,duration,billsec,disposition,src,dst,dcontext,
 *   clid,channel,dstchannel,lastapp,lastdata,accountcode,userfield
 * start/answer/end are epoch seconds with microseconds (CDR(...,u)); strings are CSV_QUOTE'd.
 */

export const CDR_FIELDS = 20;
const MAX_LINE = 8192;
const BATCH_LINES = 1000;
const READ_CHUNK = 1024 * 1024;

export interface ParsedCdr {
  uniqueid: string;
  linkedid: string;
  sequence: number;
  start: Date;
  answer: Date | null;
  end: Date;
  duration: number;
  billsec: number;
  disposition: string;
  src: string;
  dst: string;
  dcontext: string;
  clid: string;
  channel: string;
  dstchannel: string;
  lastapp: string;
  lastdata: string;
  accountcode: string;
  userfield: string;
}

/** Strict CSV split of one line (RFC 4180 quoting). Returns null for malformed quoting. */
export function splitCsv(line: string): string[] | null {
  const out: string[] = [];
  let i = 0;
  const n = line.length;
  for (;;) {
    let field = '';
    if (line[i] === '"') {
      i++;
      for (;;) {
        if (i >= n) return null; // unterminated quote
        const c = line[i]!;
        if (c === '"') {
          if (line[i + 1] === '"') {
            field += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        field += c;
        i++;
      }
      if (i < n && line[i] !== ',') return null; // junk after the closing quote
    } else {
      const next = line.indexOf(',', i);
      const end = next === -1 ? n : next;
      field = line.slice(i, end);
      if (field.includes('"')) return null; // a quote inside an unquoted field
      i = end;
    }
    out.push(field);
    if (i >= n) return out;
    i++; // the comma
    if (i === n) {
      out.push('');
      return out;
    }
  }
}

function epoch(v: string): Date | null {
  if (v === '') return null;
  if (/^0+(\.0+)?$/.test(v)) return null; // CDR(answer,u) of an unanswered call prints 0.000000
  if (/^[0-9]{9,11}(\.[0-9]{1,6})?$/.test(v)) return new Date(Math.round(Number(v) * 1000));
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)?$/.exec(v);
  if (m) return new Date(`${m[1]}T${m[2]}Z`);
  return null;
}
const num = (v: string): number | null => (/^[0-9]+(\.[0-9]+)?$/.test(v) ? Number(v) : null);

export function parseCdrLine(line: string): ParsedCdr | null {
  if (line.length > MAX_LINE) return null;
  const f = splitCsv(line);
  if (!f || f.length !== CDR_FIELDS || f[0] !== 'v1') return null;
  const start = epoch(f[4]!);
  const end = epoch(f[6]!);
  const answer = epoch(f[5]!);
  const seq = num(f[3]!);
  const duration = num(f[7]!);
  const billsec = num(f[8]!);
  if (!start || !end || seq === null || duration === null || billsec === null) return null;
  if (f[5] !== '' && !answer && !/^0+(\.0+)?$/.test(f[5]!)) return null; // 0.000000 is "never answered"
  if (!f[1]) return null;
  return {
    uniqueid: f[1]!.slice(0, 64),
    linkedid: f[2]!.slice(0, 64),
    sequence: seq,
    start,
    answer,
    end,
    duration,
    billsec,
    disposition: f[9]!.slice(0, 20),
    src: f[10]!.slice(0, 80),
    dst: f[11]!.slice(0, 80),
    dcontext: f[12]!.slice(0, 80),
    clid: f[13]!.slice(0, 120),
    channel: f[14]!.slice(0, 120),
    dstchannel: f[15]!.slice(0, 120),
    lastapp: f[16]!.slice(0, 40),
    lastdata: f[17]!.slice(0, 200),
    accountcode: f[18]!.slice(0, 40),
    userfield: f[19]!.slice(0, 200),
  };
}

interface Cursor {
  inode: number | null;
  offset: number;
  rejected: number;
  lastIngestAt: string | null;
  lastError: string | null;
}
interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

const SESSION_FROM_LEG = /^bz-([0-9a-f-]{36})-b\d+$/;

export class CdrIngestor {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly store: Store,
    private readonly file: string,
    private readonly now: () => Date,
    private readonly log: (level: 'info' | 'warn' | 'error', msg: string) => void = () => undefined,
  ) {}

  private cdr() {
    return this.store.col<CdrDoc>('cdr_records');
  }
  private settings() {
    return this.store.col<SettingDoc>('server_settings');
  }

  private async loadCursor(): Promise<Cursor> {
    const doc = await this.settings().findOne({ _id: SETTING_CDR_CURSOR });
    const v = (doc?.value ?? {}) as Partial<Cursor>;
    return {
      inode: typeof v.inode === 'number' ? v.inode : null,
      offset: typeof v.offset === 'number' && v.offset >= 0 ? v.offset : 0,
      rejected: typeof v.rejected === 'number' ? v.rejected : 0,
      lastIngestAt: v.lastIngestAt ?? null,
      lastError: v.lastError ?? null,
    };
  }
  private async saveCursor(c: Cursor): Promise<void> {
    await this.settings().updateOne({ _id: SETTING_CDR_CURSOR }, { $set: { value: c, updated_at: this.now(), updated_by: 'system' } }, { upsert: true });
  }

  start(everyMs = 15_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.log('warn', `cdr ingest: ${String(e)}`)), everyMs);
    this.timer.unref();
    void this.tick().catch(() => undefined);
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass: reads everything new. Returns the number of lines stored. */
  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let cursor: Cursor | null = null;
    try {
      cursor = await this.loadCursor();
      let stored = 0;
      let st;
      try {
        st = await stat(this.file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          cursor.lastError = null;
          await this.saveCursor(cursor);
          return 0;
        }
        throw err;
      }
      if (cursor.inode !== null && cursor.inode !== st.ino) {
        // Rotated: finish the old file (now .1) from where we stopped, then start the new one.
        // Only "no such file" means there is nothing to recover; any other error (including a failed
        // read or store) propagates, so the cursor stays on the old file and the tail is retried.
        for (let n = 1; n <= 3; n++) {
          const rotated = `${this.file}.${n}`;
          let rs;
          try {
            rs = await stat(rotated);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
            throw err;
          }
          if (rs.ino === cursor.inode) {
            stored += await this.readFile(rotated, cursor, true);
            break;
          }
        }
        cursor.inode = st.ino;
        cursor.offset = 0;
      } else if (cursor.inode === null) {
        cursor.inode = st.ino;
        cursor.offset = 0;
      } else if (st.size < cursor.offset) {
        cursor.offset = 0; // truncated in place
      }
      stored += await this.readFile(this.file, cursor, false);
      cursor.lastError = null;
      return stored;
    } catch (err) {
      if (cursor) cursor.lastError = err instanceof Error ? err.message.slice(0, 200) : 'error';
      throw err;
    } finally {
      if (cursor) await this.saveCursor(cursor).catch(() => undefined);
      this.running = false;
    }
  }

  /** Reads complete lines from cursor.offset. `closed` files may end without a newline. */
  private async readFile(path: string, cursor: Cursor, closed: boolean): Promise<number> {
    const fh = await open(path, 'r');
    let total = 0;
    try {
      for (;;) {
        const buf = Buffer.alloc(READ_CHUNK);
        const { bytesRead } = await fh.read(buf, 0, READ_CHUNK, cursor.offset);
        if (bytesRead === 0) break;
        const chunk = buf.subarray(0, bytesRead);
        let usable = chunk.lastIndexOf(0x0a) + 1;
        if (usable === 0) {
          if (closed) usable = bytesRead;
          else if (bytesRead >= MAX_LINE) {
            // A runaway line with no end in sight: drop it and resynchronise on the next newline.
            cursor.rejected++;
            cursor.offset += bytesRead;
            continue;
          } else break; // a partial last line: wait for the rest
        }
        const base = cursor.offset;
        const lines: string[] = [];
        const ends: number[] = [];
        let pos = 0;
        while (pos < usable) {
          const idx = chunk.indexOf(0x0a, pos);
          const end = idx === -1 || idx >= usable ? usable : idx;
          lines.push(chunk.toString('utf8', pos, end));
          pos = end + 1;
          ends.push(Math.min(pos, usable));
        }
        for (let i = 0; i < lines.length; i += BATCH_LINES) {
          total += await this.storeBatch(lines.slice(i, i + BATCH_LINES), cursor);
          cursor.offset = base + ends[Math.min(i + BATCH_LINES, lines.length) - 1]!;
          await this.saveCursor(cursor);
        }
      }
    } finally {
      await fh.close();
    }
    return total;
  }

  private async storeBatch(lines: string[], cursor: Cursor): Promise<number> {
    const rows: CdrDoc[] = [];
    const t = this.now();
    for (const raw of lines) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line === '') continue;
      const p = parseCdrLine(line);
      if (!p) {
        cursor.rejected++;
        continue;
      }
      rows.push({
        _id: createHash('sha256').update(line).digest('hex'),
        uniqueid: p.uniqueid,
        linkedid: p.linkedid,
        sequence: p.sequence,
        start: p.start,
        answer: p.answer,
        end: p.end,
        duration: p.duration,
        billsec: p.billsec,
        disposition: p.disposition,
        src: p.src,
        dst: p.dst,
        dcontext: p.dcontext,
        clid: p.clid,
        channel: p.channel,
        dstchannel: p.dstchannel,
        lastapp: p.lastapp,
        lastdata: p.lastdata,
        accountcode: p.accountcode,
        userfield: p.userfield,
        session_id: null,
        ingested_at: t,
      });
    }
    if (!rows.length) return 0;
    await this.link(rows);
    let inserted = 0;
    try {
      const r = await this.cdr().insertMany(rows, { ordered: false });
      inserted = r.insertedCount;
    } catch (err) {
      const e = err as { code?: number; writeErrors?: { code?: number }[]; result?: { insertedCount?: number }; insertedCount?: number };
      const dupOnly = isDuplicateKey(err) || (Array.isArray(e.writeErrors) && e.writeErrors.every((w) => w.code === 11000));
      if (!dupOnly) throw err;
      inserted = e.result?.insertedCount ?? e.insertedCount ?? 0;
    }
    cursor.lastIngestAt = t.toISOString();
    return inserted;
  }

  /** Links rows to call sessions: B legs carry the session id in their channel id, A legs match a_channel_id. */
  private async link(rows: CdrDoc[]): Promise<void> {
    const unresolved: CdrDoc[] = [];
    for (const r of rows) {
      const m = SESSION_FROM_LEG.exec(r.uniqueid);
      if (m) r.session_id = m[1]!;
      else unresolved.push(r);
    }
    if (!unresolved.length) return;
    const ids = [...new Set(unresolved.flatMap((r) => [r.uniqueid, r.linkedid]))];
    const sessions = await this.store
      .col<{ _id: string; a_channel_id: string; legs: { channel_id: string }[] }>('call_sessions')
      .find({ $or: [{ a_channel_id: { $in: ids } }, { 'legs.channel_id': { $in: ids } }] }, { projection: { a_channel_id: 1, 'legs.channel_id': 1 } })
      .toArray();
    const byChannel = new Map<string, string>();
    for (const s of sessions) {
      byChannel.set(s.a_channel_id, s._id);
      for (const l of s.legs) byChannel.set(l.channel_id, s._id);
    }
    for (const r of unresolved) r.session_id = byChannel.get(r.uniqueid) ?? byChannel.get(r.linkedid) ?? null;
  }

  // ------------------------------------------------------------------------ queries

  async status(): Promise<CdrStatusView> {
    const [c, total] = await Promise.all([this.loadCursor(), this.cdr().estimatedDocumentCount()]);
    let pending: number | null = null;
    let configured = false;
    try {
      const st = await stat(this.file);
      configured = true;
      pending = c.inode === st.ino ? Math.max(0, st.size - c.offset) : st.size;
    } catch {
      /* file not there: not configured (or no call yet) */
    }
    return { configured, file: this.file, lastIngestAt: c.lastIngestAt, lastError: c.lastError, pendingBytes: pending, total, rejectedLines: c.rejected };
  }

  async list(q: { cursor?: string; limit: number; from?: string; to?: string; disposition?: string; q?: string }): Promise<{ records: CdrView[]; nextCursor: string | null }> {
    const and: Record<string, unknown>[] = [];
    if (q.from) and.push({ start: { $gte: new Date(q.from) } });
    if (q.to) and.push({ start: { $lt: new Date(q.to) } });
    if (q.disposition) and.push({ disposition: q.disposition });
    if (q.q) {
      const re = new RegExp(`^${q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
      and.push({ $or: [{ src: re }, { dst: re }, { uniqueid: re }, { clid: re }] });
    }
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      if (!c) throw new CallError('validation_failed', 'invalid cursor');
      and.push({ $or: [{ start: { $lt: c.t } }, { start: c.t, _id: { $lt: c.id } }] });
    }
    const rows = await this.cdr()
      .find(and.length ? { $and: and } : {}, { sort: { start: -1, _id: -1 }, limit: q.limit + 1 })
      .toArray();
    const page = rows.slice(0, q.limit);
    const last = page[page.length - 1];
    return { records: page.map(cdrView), nextCursor: rows.length > q.limit && last ? encodeCursor(last.start, last._id) : null };
  }

  async forSession(sessionId: string): Promise<CdrView[]> {
    return (await this.cdr().find({ session_id: sessionId }, { sort: { start: 1 } }).toArray()).map(cdrView);
  }
}
