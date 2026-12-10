/** Opaque keyset cursors for the /v1 list endpoints: base64url of {t: ISO time, id}. */
export interface Cursor {
  t: Date;
  id: string;
}

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;

export function encodeCursor(t: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: t.toISOString(), id }), 'utf8').toString('base64url');
}

/** Returns null for anything that is not a cursor we issued. */
export function decodeCursor(raw: string | undefined | null): Cursor | null {
  if (!raw) return null;
  if (!/^[A-Za-z0-9_-]{8,400}$/.test(raw)) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { t?: unknown; id?: unknown };
    if (typeof v.t !== 'string' || typeof v.id !== 'string' || v.id.length > 128) return null;
    const t = new Date(v.t);
    if (Number.isNaN(t.getTime())) return null;
    return { t, id: v.id };
  } catch {
    return null;
  }
}

/** Mongo filter for "after this cursor" in (created, _id) order; `dir` 1 = oldest first, -1 = newest first. */
export function afterCursor(field: string, c: Cursor | null, dir: 1 | -1): Record<string, unknown> {
  if (!c) return {};
  const op = dir === 1 ? '$gt' : '$lt';
  return { $or: [{ [field]: { [op]: c.t } }, { [field]: c.t, _id: { [op]: c.id } }] };
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

/** Cuts a `limit + 1` fetch down to a page and builds the cursor from the last returned row. */
export function toPage<D extends { _id: string }, V>(rows: D[], limit: number, timeOf: (d: D) => Date, view: (d: D) => V): Page<V> {
  const more = rows.length > limit;
  const slice = more ? rows.slice(0, limit) : rows;
  const last = slice[slice.length - 1];
  return { items: slice.map(view), nextCursor: more && last ? encodeCursor(timeOf(last), last._id) : null };
}
