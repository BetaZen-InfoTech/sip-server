import { z } from 'zod';
import { E164_RE } from './sip-model';

/**
 * Bulk DID import (SIP-03): parsing and normalisation only. The service checks every row against the
 * database and writes in one transaction.
 */

export const MAX_IMPORT_ROWS = 1000;
export const MAX_CSV_BYTES = 256 * 1024;

export interface ImportRowInput {
  number: string;
  label?: string;
  /** Username of an owner endpoint the number rings (optional). */
  endpoint?: string;
}

const LABEL_RE = /^[A-Za-z0-9 _.,@&'+-]*$/;

export const DidImportInput = z
  .object({
    trunkId: z.string().uuid(),
    rows: z
      .array(z.object({ number: z.string().max(40), label: z.string().max(60).optional(), endpoint: z.string().max(40).optional() }).strict())
      .min(1)
      .max(MAX_IMPORT_ROWS)
      .optional(),
    csv: z.string().min(1).max(MAX_CSV_BYTES).optional(),
    dryRun: z.boolean().default(false),
    /** false: any row with an error stops the whole import (nothing is written). true: valid rows are written, the rest reported. */
    skipInvalid: z.boolean().default(false),
  })
  .strict()
  .refine((v) => (v.rows === undefined) !== (v.csv === undefined), { message: 'send either rows or csv, not both and not neither', path: ['rows'] });
export type DidImportInput = z.infer<typeof DidImportInput>;

/**
 * Normalises an Indian-style number to E.164. Accepted: +CCNNN..., 00CC..., 91 + 10 digits, 0 + 10 digits, 10 digits.
 * Spaces, dashes, dots and parentheses are ignored. Returns null when the result is not a valid E.164 number.
 */
export function normaliseNumber(input: string): string | null {
  let v = input.trim().replace(/[\s().-]/g, '');
  if (!v) return null;
  if (v.startsWith('00')) v = `+${v.slice(2)}`;
  else if (!v.startsWith('+')) {
    if (!/^[0-9]+$/.test(v)) return null;
    if (v.length === 10) v = `+91${v}`;
    else if (v.length === 11 && v.startsWith('0')) v = `+91${v.slice(1)}`;
    else if (v.length === 12 && v.startsWith('91')) v = `+${v}`;
    else return null;
  }
  return E164_RE.test(v) ? v : null;
}

export function validLabel(l: string): boolean {
  return l.length <= 60 && LABEL_RE.test(l);
}

/** Minimal RFC 4180 reader (quotes, doubled quotes, CRLF/LF). Cells are trimmed. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else q = false;
      } else cell += c;
    } else if (c === '"' && cell === '') q = true;
    else if (c === ',') {
      row.push(cell.trim());
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell.trim());
      cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell.trim());
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

/** CSV with a header (number,label,endpoint in any order, extra columns ignored) or without one (number[,label[,endpoint]]). */
export function rowsFromCsv(csv: string): { rows: ImportRowInput[]; error: string | null } {
  const table = parseCsv(csv);
  if (!table.length) return { rows: [], error: 'the CSV is empty' };
  const head = table[0]!.map((h) => h.toLowerCase());
  const hasHeader = head.includes('number') || head.includes('did');
  let ix = { number: 0, label: 1, endpoint: 2 };
  let body = table;
  if (hasHeader) {
    const n = head.indexOf('number') >= 0 ? head.indexOf('number') : head.indexOf('did');
    ix = { number: n, label: head.indexOf('label'), endpoint: head.indexOf('endpoint') };
    body = table.slice(1);
  }
  if (body.length > MAX_IMPORT_ROWS) return { rows: [], error: `at most ${MAX_IMPORT_ROWS} rows per import` };
  const rows = body.map((r) => {
    const out: ImportRowInput = { number: r[ix.number] ?? '' };
    const label = ix.label >= 0 ? r[ix.label] : undefined;
    const endpoint = ix.endpoint >= 0 ? r[ix.endpoint] : undefined;
    if (label) out.label = label;
    if (endpoint) out.endpoint = endpoint;
    return out;
  });
  return { rows, error: rows.length ? null : 'the CSV has a header but no rows' };
}

/** A CSV cell that cannot be read as a formula by a spreadsheet (leading = + - @ are prefixed). */
export function csvCell(v: string): string {
  let s = v;
  if (/^[=+\-@\t\r]/.test(s) && !/^\+[0-9]+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
