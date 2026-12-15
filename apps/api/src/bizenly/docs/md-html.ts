/**
 * Safe Markdown to HTML for the platform's own generated documentation.
 * Every character of input text is HTML-escaped; raw HTML is never passed through; links are limited to
 * https:, mailto:, anchors and relative paths.
 */

export interface MdHeading {
  level: number;
  id: string;
  text: string;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c] ?? c);
}

/** Returns the href when the target is allowed, otherwise null. `url` is the RAW (unescaped) target. */
function safeHref(url: string): string | null {
  const u = url.trim();
  if (!u || /[\s\u0000-\u001f\u007f]/.test(u) || u.includes('\\')) return null;
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(u);
  if (scheme) {
    const s = (scheme[1] ?? '').toLowerCase();
    if (s === 'https') return /^https:\/\/[^/?#]+/i.test(u) ? u : null;
    if (s === 'mailto') return /^mailto:[^\s<>]+$/i.test(u) ? u : null;
    return null;
  }
  if (u.startsWith('//')) return null;
  if (u.startsWith('#')) return u;
  // a colon before the first / ? # would be a scheme-like prefix we do not recognise
  const firstSep = u.search(/[/?]/);
  const colon = u.indexOf(':');
  if (colon !== -1 && (firstSep === -1 || colon < firstSep)) return null;
  return u;
}

function slugify(text: string): string {
  const s = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return s || 'section';
}

/** Plain text of one inline Markdown fragment (no markup, no escaping). */
function inlinePlain(s: string): string {
  return s
    .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w_])_(?!\s)([^_]+?)_(?![\w_])/g, '$1$2');
}

function emphasis(escaped: string): string {
  return escaped
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '<strong>$2</strong>')
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*]+?)(?<=[^\s*])\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w_])_(?=[^\s_])([^_]+?)(?<=[^\s_])_(?![\w_])/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, '<del>$1</del>');
}

function inline(raw: string): string {
  const tokens: string[] = [];
  const stash = (html: string): string => {
    tokens.push(html);
    return `\u0000${tokens.length - 1}\u0000`;
  };
  let s = raw.replace(/\u0000/g, '');
  // code spans first, so their content is never interpreted
  s = s.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, code: string) => stash(`<code>${escapeHtml(code.trim())}</code>`));
  // links (and images rendered as links to keep the output free of remote loads)
  s = s.replace(/\[([^\]\n]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g, (m, text: string, url: string) => {
    const href = safeHref(url);
    if (href === null) return stash(emphasis(escapeHtml(m)));
    const rel = /^https:/i.test(href) ? ' rel="noopener noreferrer" target="_blank"' : '';
    return stash(`<a href="${escapeHtml(href)}"${rel}>${emphasis(escapeHtml(text))}</a>`);
  });
  s = emphasis(escapeHtml(s));
  // restore (tokens may nest inside each other's text only through placeholders already resolved above)
  for (let i = 0; i < 3 && s.includes('\u0000'); i++) s = s.replace(/\u0000(\d+)\u0000/g, (_m, n: string) => tokens[Number(n)] ?? '');
  return s.replace(/\u0000/g, '');
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/;
const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === ' ') n++;
    else if (ch === '\t') n += 4;
    else break;
  }
  return n;
}

function splitRow(line: string): string[] {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '\\' && t[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '`') {
      inCode = !inCode;
      cur += c;
    } else if (c === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

function startsBlock(line: string, next: string | undefined): boolean {
  return (
    FENCE.test(line) ||
    HEADING.test(line) ||
    HR.test(line) ||
    /^ {0,3}>/.test(line) ||
    LIST_ITEM.test(line) ||
    (line.includes('|') && next !== undefined && next.includes('-') && TABLE_SEP.test(next) && next.includes('|'))
  );
}

class Renderer {
  readonly headings: MdHeading[] = [];
  private readonly used = new Map<string, number>();

  uniqueId(text: string): string {
    const base = slugify(text);
    const n = this.used.get(base);
    if (n === undefined) {
      this.used.set(base, 0);
      return base;
    }
    let k = n + 1;
    let id = `${base}-${k}`;
    while (this.used.has(id)) id = `${base}-${++k}`;
    this.used.set(base, k);
    this.used.set(id, 0);
    return id;
  }

  blocks(lines: string[], tight: boolean): string {
    const L = (k: number): string => lines[k] ?? '';
    const out: string[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = L(i);
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = FENCE.exec(line);
      if (fence) {
        const marker = fence[1] ?? '```';
        const lang = /^[A-Za-z0-9_+#.-]{1,32}$/.test(fence[2] ?? '') ? (fence[2] ?? '') : '';
        const body: string[] = [];
        i++;
        while (i < lines.length && !new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`).test(L(i))) body.push(L(i++));
        i++; // closing fence (or end of input)
        out.push(`<pre><code${lang ? ` class="language-${escapeHtml(lang)}"` : ''}>${escapeHtml(body.join('\n'))}\n</code></pre>`);
        continue;
      }
      const h = HEADING.exec(line);
      if (h) {
        const level = (h[1] ?? '').length;
        const text = inlinePlain((h[2] ?? '')).trim();
        const id = this.uniqueId(text);
        this.headings.push({ level, id, text });
        out.push(`<h${level} id="${escapeHtml(id)}">${inline(h[2] ?? '')}</h${level}>`);
        i++;
        continue;
      }
      if (HR.test(line)) {
        out.push('<hr>');
        i++;
        continue;
      }
      if (/^ {0,3}>/.test(line)) {
        const q: string[] = [];
        while (i < lines.length && /^ {0,3}>/.test(L(i))) q.push(L(i++).replace(/^ {0,3}> ?/, ''));
        out.push(`<blockquote>${this.blocks(q, false)}</blockquote>`);
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && L(i + 1).includes('|') && TABLE_SEP.test(L(i + 1))) {
        const head = splitRow(line);
        const aligns = splitRow(L(i + 1)).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length && L(i).trim() && L(i).includes('|') && !startsBlock(L(i), undefined)) rows.push(splitRow(L(i++)));
        const cell = (tag: string, c: string, idx: number): string => `<${tag}${aligns[idx] ? ` style="text-align:${aligns[idx]}"` : ''}>${inline(c)}</${tag}>`;
        out.push(
          `<table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${rows
            .map((r) => `<tr>${head.map((_c, k) => cell('td', r[k] ?? '', k)).join('')}</tr>`)
            .join('')}</tbody></table>`,
        );
        continue;
      }
      if (LIST_ITEM.test(line)) {
        const start = i;
        let j = i + 1;
        while (j < lines.length) {
          const l = L(j);
          if (!l.trim()) {
            // a blank line continues the list only when the next non-blank line is an item or indented
            let k = j;
            while (k < lines.length && !L(k).trim()) k++;
            if (k < lines.length && (LIST_ITEM.test(L(k)) || indentOf(L(k)) >= 2)) {
              j = k;
              continue;
            }
            break;
          }
          const lm = LIST_ITEM.exec(l);
          if (lm && indentOf(l) <= indentOf(line) + 1 && /\d/.test(lm[2] ?? '') !== /\d/.test(LIST_ITEM.exec(line)?.[2] ?? '')) break;
          if (indentOf(l) === 0 && !LIST_ITEM.test(l)) break;
          if (indentOf(l) === 0 && startsBlock(l, L(j + 1)) && !LIST_ITEM.test(l)) break;
          j++;
        }
        out.push(this.list(lines.slice(start, j)));
        i = j;
        continue;
      }
      // paragraph
      const para: string[] = [line];
      i++;
      while (i < lines.length && L(i).trim() && !startsBlock(L(i), L(i + 1))) para.push(L(i++));
      const html = para.map((l, k) => inline(k < para.length - 1 && / {2,}$/.test(l) ? `${l.trimEnd()}\u0001` : l.trim())).join('\n').replace(/\u0001/g, '<br>');
      out.push(tight ? html : `<p>${html}</p>`);
    }
    return out.join('\n');
  }

  private list(lines: string[]): string {
    const L = (k: number): string => lines[k] ?? '';
    const first = LIST_ITEM.exec(L(0))!;
    const base = indentOf(L(0));
    const ordered = /\d/.test((first[2] ?? ''));
    type Item = { content: string[] };
    const items: Item[] = [];
    for (const l of lines) {
      const m = LIST_ITEM.exec(l);
      if (m && indentOf(l) <= base + 1) {
        items.push({ content: [(m[3] ?? '')] });
      } else if (items.length) {
        items[items.length - 1]?.content.push(l.trim() ? l.slice(Math.min(indentOf(l), base + 2)) : '');
      }
    }
    const startNum = ordered ? parseInt(first[2] ?? '', 10) : 1;
    const tag = ordered ? 'ol' : 'ul';
    const lis = items.map((it) => {
      return `<li>${this.blocks(it.content, true)}</li>`;
    });
    return `<${tag}${ordered && startNum !== 1 ? ` start="${startNum}"` : ''}>${lis.join('')}</${tag}>`;
  }
}

export function renderMarkdown(md: string): { html: string; headings: MdHeading[] } {
  const r = new Renderer();
  const lines = String(md ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const html = r.blocks(lines, false);
  return { html, headings: r.headings };
}

/** Text for a search index: no markup, no fences, no URLs of links. */
export function plainText(md: string): string {
  return String(md ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((l) => !FENCE.test(l) || false)
    .map((l) => l.replace(HEADING, '$2').replace(/^ {0,3}>\s?/, '').replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+/, ''))
    .filter((l) => !HR.test(l) && !(l.includes('-') && TABLE_SEP.test(l) && l.includes('|')))
    .map((l) => inlinePlain(l).replace(/\|/g, ' '))
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
