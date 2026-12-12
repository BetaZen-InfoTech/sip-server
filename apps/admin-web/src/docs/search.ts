import { DOCS, type DocEntry } from './bundle';

export interface SearchHit {
  doc: DocEntry;
  score: number;
  /** Snippet as segments so the page can highlight without any HTML. */
  snippet: { text: string; hit: boolean }[];
}

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

interface Indexed { doc: DocEntry; title: string; headings: string[]; body: string; raw: string }
let index: Indexed[] | null = null;

function build(): Indexed[] {
  return DOCS.map((doc) => ({
    doc,
    title: fold(doc.title),
    headings: [...doc.text.matchAll(/^#{2,4}\s+(.+)$/gm)].map((m) => fold(m[1] ?? '')),
    body: fold(doc.text),
    raw: doc.text,
  }));
}

export function tokens(q: string): string[] {
  return fold(q).split(/[^a-z0-9_]+/).filter((t) => t.length > 1).slice(0, 8);
}

/** Token search ranked title > heading > body; at most 50 results. */
export function searchDocs(q: string): SearchHit[] {
  const toks = tokens(q);
  if (toks.length === 0) return [];
  index ??= build();
  const hits: SearchHit[] = [];
  for (const d of index) {
    let score = 0;
    let all = true;
    for (const t of toks) {
      let s = 0;
      if (d.title.includes(t)) s += 10;
      if (d.headings.some((h) => h.includes(t))) s += 5;
      const at = d.body.indexOf(t);
      if (at >= 0) s += 1 + Math.min(2, d.body.split(t).length - 2);
      if (s === 0) all = false;
      score += s;
    }
    if (!all) continue;
    hits.push({ doc: d.doc, score, snippet: snippet(d, toks) });
  }
  return hits.sort((a, b) => b.score - a.score || a.doc.title.localeCompare(b.doc.title)).slice(0, 50);
}

function snippet(d: Indexed, toks: string[]): SearchHit['snippet'] {
  // Folding keeps length for ASCII; positions in the folded body are used on the original text (close enough for a snippet).
  const at = Math.max(0, d.body.indexOf(toks[0] ?? ''));
  const start = Math.max(0, at - 60);
  const text = d.raw.slice(start, start + 180).replace(/\s+/g, ' ');
  const lower = fold(text);
  const marks: [number, number][] = [];
  for (const t of toks) {
    let i = lower.indexOf(t);
    while (i >= 0) {
      marks.push([i, i + t.length]);
      i = lower.indexOf(t, i + t.length);
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  const out: SearchHit['snippet'] = [];
  let pos = 0;
  for (const [a, b] of marks) {
    if (a < pos) continue;
    if (a > pos) out.push({ text: text.slice(pos, a), hit: false });
    out.push({ text: text.slice(a, b), hit: true });
    pos = b;
  }
  if (pos < text.length) out.push({ text: text.slice(pos), hit: false });
  return out;
}
