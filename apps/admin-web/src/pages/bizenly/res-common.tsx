import { useCallback, useEffect, useRef, useState } from 'react';
import type { BzPage, BzWorkstationStatus } from '../../api-bizenly';
import { Badge } from '../../ui';
import { useHash } from './common';

/** Shared helpers of the agencies / workstations / channels / usage / operations sections. */

export const bzLink = (appId: string, section: string, rest?: string) => `#/integrations/bizenly/${appId}/${section}${rest ? `/${encodeURIComponent(rest)}` : ''}`;

/** The path segment after the section (e.g. the workstation id of `#/integrations/bizenly/<app>/workstations/<id>`), or null. */
export function useHashRest(section: string): string | null {
  const hash = useHash();
  const parts = hash.replace(/^#\/?/, '').split('#')[0]!.split('/').slice(2);
  const i = parts.indexOf(section);
  const rest = i >= 0 ? parts[i + 1] : undefined;
  if (!rest) return null;
  try {
    return decodeURIComponent(rest);
  } catch {
    return rest;
  }
}

export const WS_TONE: Record<BzWorkstationStatus, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = {
  active: 'green',
  suspended: 'amber',
  archived: 'gray',
  decommissioning: 'blue',
  decommissioned: 'red',
};

export function WsStatusBadge({ status }: { status: BzWorkstationStatus | null }) {
  if (!status) return <Badge tone="gray">unknown</Badge>;
  return <Badge tone={WS_TONE[status] ?? 'gray'}>{status}</Badge>;
}

export const WS_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;
export const SERVICE_RE = /^[a-z][a-z0-9_]{0,40}$/;

/** Comma/space separated service names; returns the list or a validation message. */
export function parseServices(text: string): { value: string[]; error: string | null } {
  const value = text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (value.length > 20) return { value, error: 'At most 20 services.' };
  const bad = value.find((s) => !SERVICE_RE.test(s));
  return { value, error: bad ? `Service "${bad}" must start with a lowercase letter and use only a-z, 0-9 and _ (max 41 characters).` : null };
}

/** `key=value` per line; at most 20 keys, values up to 200 characters. */
export function parseMetadata(text: string): { value: Record<string, string>; error: string | null } {
  const value: Record<string, string> = {};
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 20) return { value, error: 'At most 20 metadata entries.' };
  for (const l of lines) {
    const i = l.indexOf('=');
    if (i < 1) return { value, error: `Line "${l.slice(0, 40)}" must look like key=value.` };
    const k = l.slice(0, i).trim();
    const v = l.slice(i + 1).trim();
    if (!k || k.length > 64) return { value, error: 'A metadata key must be 1 to 64 characters.' };
    if (v.length > 200) return { value, error: `The value of "${k}" is longer than 200 characters.` };
    value[k] = v;
  }
  return { value, error: null };
}

export const metadataText = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${k}=${v}`).join('\n');

/** Cursor-paged list: first page on load, "load more" appends. A failed page keeps what is already shown. */
export function useCursorList<T>(fetchPage: (cursor: string | null) => Promise<BzPage<T>>, deps: unknown[]) {
  const [items, setItems] = useState<T[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [moreBusy, setMoreBusy] = useState(false);
  const seq = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;

  const reload = useCallback(async (background = false) => {
    const mine = ++seq.current;
    if (!background) setLoading(true);
    try {
      const r = await fetchRef.current(null);
      if (mine !== seq.current) return;
      setItems(r.items);
      setNext(r.nextCursor);
      setError(null);
    } catch (e) {
      if (mine === seq.current) setError(e);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setItems(null);
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const loadMore = useCallback(async () => {
    if (!next || moreBusy) return;
    const mine = seq.current;
    setMoreBusy(true);
    try {
      const r = await fetchRef.current(next);
      if (mine !== seq.current) return;
      setItems((x) => [...(x ?? []), ...r.items]);
      setNext(r.nextCursor);
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setMoreBusy(false);
    }
  }, [next, moreBusy]);

  return { items, error, loading, reload, loadMore, hasMore: !!next, moreBusy };
}

/** Number with thousands separators; null shown as a dash. */
export const num = (n: number | null | undefined): string => (n === null || n === undefined ? '-' : n.toLocaleString());

export function fmtSeconds(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h} h ${m} min` : `${m} min ${s % 60} s`;
}

/** Micros (1_000_000 = 1.00) to a decimal string with 2 to 6 digits. */
export function fmtMicros(micros: number): string {
  const v = micros / 1_000_000;
  return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}

/** CSV with RFC 4180 quoting; a cell that starts with = + - @ is prefixed with a quote so spreadsheets never run it as a formula. */
export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  const cell = (v: string | number | null | undefined) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

export const todayUtc = (): string => new Date().toISOString().slice(0, 10);
export const daysAgoUtc = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
