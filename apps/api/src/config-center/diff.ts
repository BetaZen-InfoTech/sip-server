/** Line diff for the Configuration Center: Myers on the changed middle, 3 lines of context, hard caps. */

export interface DiffLine {
  op: ' ' | '+' | '-';
  text: string;
}
export interface Hunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: DiffLine[];
}
export interface FileDiff {
  name: string;
  hunks: Hunk[];
  truncated: boolean;
}

export const DIFF_LIMITS = { maxLinesPerSide: 4000, maxHunkLines: 400, context: 3, maxEditDistance: 1500 } as const;

/** Edit script between two line arrays (Myers 1986). Returns null when the edit distance exceeds the cap. */
function myers(a: string[], b: string[]): DiffLine[] | null {
  const n = a.length;
  const m = b.length;
  const max = Math.min(n + m, DIFF_LIMITS.maxEditDistance);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) x = v[offset + k + 1]!;
      else x = v[offset + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
    v = v.slice();
  }
  if (found < 0) return null;
  const out: DiffLine[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const tv = trace[d]!;
    const k = x - y;
    const prevK = k === -d || (k !== d && tv[offset + k - 1]! < tv[offset + k + 1]!) ? k + 1 : k - 1;
    // `trace[d]` was captured before round d ran, i.e. it holds the state after round d-1.
    const prevX = tv[offset + prevK]!;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      out.push({ op: ' ', text: a[x - 1]! });
      x--;
      y--;
    }
    if (x === prevX) {
      out.push({ op: '+', text: b[y - 1]! });
      y--;
    } else {
      out.push({ op: '-', text: a[x - 1]! });
      x--;
    }
  }
  while (x > 0 && y > 0) {
    out.push({ op: ' ', text: a[x - 1]! });
    x--;
    y--;
  }
  return out.reverse();
}

function splitLines(s: string): string[] {
  if (s === '') return [];
  const lines = s.replace(/\r\n/g, '\n').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Full edit script (equal lines included) for two texts, with the caps applied. */
export function editScript(a: string, b: string): { script: DiffLine[]; truncated: boolean } {
  let left = splitLines(a);
  let right = splitLines(b);
  let truncated = false;
  if (left.length > DIFF_LIMITS.maxLinesPerSide) {
    left = left.slice(0, DIFF_LIMITS.maxLinesPerSide);
    truncated = true;
  }
  if (right.length > DIFF_LIMITS.maxLinesPerSide) {
    right = right.slice(0, DIFF_LIMITS.maxLinesPerSide);
    truncated = true;
  }
  let pre = 0;
  while (pre < left.length && pre < right.length && left[pre] === right[pre]) pre++;
  let suf = 0;
  while (suf < left.length - pre && suf < right.length - pre && left[left.length - 1 - suf] === right[right.length - 1 - suf]) suf++;
  const midA = left.slice(pre, left.length - suf);
  const midB = right.slice(pre, right.length - suf);
  let mid = midA.length || midB.length ? myers(midA, midB) : [];
  if (mid === null) {
    mid = [...midA.map((text) => ({ op: '-' as const, text })), ...midB.map((text) => ({ op: '+' as const, text }))];
    truncated = true;
  }
  const script: DiffLine[] = [
    ...left.slice(0, pre).map((text) => ({ op: ' ' as const, text })),
    ...mid,
    ...left.slice(left.length - suf).map((text) => ({ op: ' ' as const, text })),
  ];
  return { script, truncated };
}

export function diffText(name: string, a: string, b: string): FileDiff {
  const { script, truncated } = editScript(a, b);
  const hunks: Hunk[] = [];
  const ctx = DIFF_LIMITS.context;
  let oldNo = 1;
  let newNo = 1;
  let i = 0;
  let budget = DIFF_LIMITS.maxHunkLines;
  let cut = truncated;
  const pos: { o: number; n: number }[] = [];
  for (const l of script) {
    pos.push({ o: oldNo, n: newNo });
    if (l.op !== '+') oldNo++;
    if (l.op !== '-') newNo++;
  }
  while (i < script.length) {
    if (script[i]!.op === ' ') {
      i++;
      continue;
    }
    // Start of a change: pull in leading context, extend while changes are within 2*ctx of each other.
    const start = Math.max(0, i - ctx);
    let end = i;
    let lastChange = i;
    while (end < script.length) {
      if (script[end]!.op !== ' ') lastChange = end;
      else if (end - lastChange > 2 * ctx) break;
      end++;
    }
    const stop = Math.min(script.length, lastChange + ctx + 1);
    let lines = script.slice(start, stop);
    if (lines.length > budget) {
      lines = lines.slice(0, Math.max(0, budget));
      cut = true;
    }
    budget -= lines.length;
    if (lines.length > 0) {
      hunks.push({
        oldStart: pos[start]!.o,
        oldLines: lines.filter((l) => l.op !== '+').length,
        newStart: pos[start]!.n,
        newLines: lines.filter((l) => l.op !== '-').length,
        lines,
      });
    }
    i = stop;
    if (budget <= 0) {
      cut = cut || i < script.length;
      break;
    }
  }
  return { name, hunks, truncated: cut };
}

/** Parses a unified diff preview ("@@ -a,b +c,d @@" headers) into hunks (used for helper-made previews). */
export function parseUnified(name: string, lines: string[], truncated: boolean): FileDiff {
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  for (const raw of lines) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (h) {
      cur = { oldStart: Number(h[1]), oldLines: Number(h[2] ?? 1), newStart: Number(h[3]), newLines: Number(h[4] ?? 1), lines: [] };
      hunks.push(cur);
      continue;
    }
    if (/^(---|\+\+\+) /.test(raw)) continue;
    if (!cur) {
      cur = { oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines: [] };
      hunks.push(cur);
    }
    const op = raw[0] === '+' || raw[0] === '-' ? (raw[0] as '+' | '-') : ' ';
    cur.lines.push({ op, text: raw[0] === '+' || raw[0] === '-' || raw[0] === ' ' ? raw.slice(1) : raw });
  }
  return { name, hunks, truncated };
}
