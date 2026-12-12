export interface DiffLine {
  op: '+' | '-' | '=';
  text: string;
}

/** Line diff (LCS). Files are small (a few hundred lines); very large inputs fall back to a set comparison. */
export function lineDiff(before: string | null, after: string): DiffLine[] {
  const a = before === null ? [] : before.split('\n');
  const b = after.split('\n');
  if (a.length * b.length > 4_000_000) {
    const sa = new Set(a);
    const sb = new Set(b);
    return [...a.filter((l) => !sb.has(l)).map((text) => ({ op: '-' as const, text })), ...b.filter((l) => !sa.has(l)).map((text) => ({ op: '+' as const, text }))];
  }
  const dp: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ op: '=', text: a[i]! });
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ op: '-', text: a[i++]! });
    else out.push({ op: '+', text: b[j++]! });
  }
  while (i < a.length) out.push({ op: '-', text: a[i++]! });
  while (j < b.length) out.push({ op: '+', text: b[j++]! });
  return out;
}

/** Only the changed lines (the dry-run view). */
export const changedOnly = (d: DiffLine[]) => d.filter((l) => l.op !== '=');
