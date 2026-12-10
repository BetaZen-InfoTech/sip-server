/** Normalised text similarity (0..1) used by the echo guard: an STT final that matches recent TTS text is dropped. */
export function normalizeText(s: string): string {
  return s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function similarity(a: string, b: string): number {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const m = x.length;
  const n = y.length;
  if (Math.abs(m - n) / Math.max(m, n) > 0.6 && !(x.includes(y) || y.includes(x))) return 0;
  // Containment of a short transcript inside a longer spoken text counts as an echo.
  if (x.length >= 6 && y.includes(x)) return Math.max(0.9, x.length / y.length);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[n]! / Math.max(m, n);
}
