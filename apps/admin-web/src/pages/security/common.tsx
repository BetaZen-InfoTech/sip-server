import type { ReactNode } from 'react';
import { api } from '../../api';
import type { FraudPolicy } from '../../api-security';
import { useResource } from '../applications/hooks';

/** The fraud policy is one document: every tab edits a part and saves the whole thing (the server validates it). */
export function usePolicy() {
  return useResource(() => api<FraudPolicy>('GET', '/security/fraud-policy'), []);
}

export const savePolicy = (p: FraudPolicy) => api<FraudPolicy>('PUT', '/security/fraud-policy', p);

/** Money is stored in millionths of the billing currency. */
export function microsToText(m: number | null): string {
  if (m === null) return '';
  return (m / 1_000_000).toFixed(6).replace(/\.?0+$/, '');
}
export function textToMicros(t: string): number | null | undefined {
  const s = t.trim();
  if (s === '') return null;
  if (!/^[0-9]{1,6}(\.[0-9]{1,6})?$/.test(s)) return undefined;
  return Math.round(Number(s) * 1_000_000);
}

export function Help({ children }: { children: ReactNode }) {
  return <p className="mt-1 text-sm text-slate-600">{children}</p>;
}

/** A blocked state the panel cannot fix by itself (needs an external action). */
export function Blocked({ children }: { children: ReactNode }) {
  return (
    <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" role="status">
      <strong>Blocked: </strong>
      {children}
    </div>
  );
}

export const PREFIX_RE = /^\+[1-9][0-9]{0,6}$/;

export function parsePrefixes(text: string): { list: string[]; bad: string[] } {
  const list = [...new Set(text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
  return { list, bad: list.filter((p) => !PREFIX_RE.test(p)) };
}
