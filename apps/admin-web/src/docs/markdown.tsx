import { Fragment, useState, type ReactNode } from 'react';
import { DOC_IDS } from './bundle';

/**
 * A small CommonMark/GFM subset renderer producing React elements. It never uses dangerouslySetInnerHTML:
 * raw HTML in a document is shown as text, images are shown as their alt text, and only https links are
 * clickable (relative .md links open the bundled document).
 */

export function slug(text: string): string {
  return text.toLowerCase().replace(/<[^>]*>/g, '').replace(/[`*_~]/g, '').replace(/[^a-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-');
}

export interface Heading { level: number; text: string; slug: string }

export function headingsOf(md: string): Heading[] {
  const out: Heading[] = [];
  // De-duplicate slugs exactly as renderMarkdown() does when it sets heading element ids, so the
  // table of contents and #anchor links resolve to the right occurrence of a repeated heading (for
  // example the many "### Fixed" headings in the changelog). Count all heading levels renderMarkdown
  // counts (h1-h6) to keep the running suffix aligned; only h1-h4 are listed in the contents.
  const seen = new Map<string, number>();
  let fence = false;
  for (const line of md.split('\n')) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) continue;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    let s = slug(m[2]!);
    const c = seen.get(s) ?? 0;
    seen.set(s, c + 1);
    if (c > 0) s = `${s}-${c}`;
    const level = m[1]!.length;
    if (level <= 4) out.push({ level, text: m[2]!.replace(/[`*_]/g, ''), slug: s });
  }
  return out;
}

/** Resolves a relative link of the document at `from` ("runbooks/tls") to a document id, or null. */
export function resolveDocLink(from: string, href: string): { id: string; anchor: string | null } | null {
  const [pathPart = '', anchor] = href.split('#');
  if (!/\.md$/i.test(pathPart)) return null;
  const dir = from.includes('/') ? from.split('/').slice(0, -1) : [];
  const parts = pathPart.startsWith('/') ? [] : [...dir];
  for (const seg of pathPart.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  const id = parts.join('/').replace(/^docs\//, '').replace(/\.md$/i, '');
  return DOC_IDS.has(id) ? { id, anchor: anchor ?? null } : null;
}

function CodeFence({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative my-3">
      <button
        type="button"
        className="absolute right-2 top-2 rounded bg-slate-700 px-2 py-0.5 text-xs text-slate-100 hover:bg-slate-600"
        onClick={() => {
          void navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => undefined);
        }}
        aria-label="Copy code"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
      <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3 pr-16 text-xs leading-relaxed text-slate-100" data-lang={lang || undefined}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

// ---------------------------------------------------------------- inline

function inline(text: string, from: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let i = 0;
  let buf = '';
  let n = 0;
  const flush = () => {
    if (buf) out.push(<Fragment key={`${key}-t${n++}`}>{buf}</Fragment>);
    buf = '';
  };
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\\' && i + 1 < text.length) { buf += text[i + 1]; i += 2; continue; }
    if (c === '`') {
      const end = text.indexOf('`', i + 1);
      if (end > i) { flush(); out.push(<code key={`${key}-c${n++}`} className="rounded bg-slate-100 px-1 font-mono text-[0.85em]">{text.slice(i + 1, end)}</code>); i = end + 1; continue; }
    }
    if (c === '!' && text[i + 1] === '[') {
      const m = /^!\[([^\]]*)\]\(([^)]*)\)/.exec(text.slice(i));
      if (m) { flush(); out.push(<em key={`${key}-m${n++}`} className="text-slate-500">[image: {m[1] || 'no description'}]</em>); i += m[0].length; continue; }
    }
    if (c === '[') {
      const m = /^\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(text.slice(i));
      if (m) {
        flush();
        const label = inline(m[1]!, from, `${key}-l${n}`);
        const href = m[2]!;
        const rel = resolveDocLink(from, href);
        if (rel) out.push(<a key={`${key}-a${n++}`} className="text-sky-700 underline" href={`#/docs/${rel.id}${rel.anchor ? `#${rel.anchor}` : ''}`}>{label}</a>);
        else if (href.startsWith('#')) out.push(<a key={`${key}-a${n++}`} className="text-sky-700 underline" href={`#/docs/${from}${href}`}>{label}</a>);
        else if (/^https:\/\//i.test(href)) out.push(<a key={`${key}-a${n++}`} className="text-sky-700 underline" href={href} target="_blank" rel="noopener noreferrer">{label}</a>);
        else out.push(<span key={`${key}-a${n++}`}>{label}</span>);
        i += m[0].length;
        continue;
      }
    }
    if ((c === '*' || c === '_') && text[i + 1] === c) {
      const end = text.indexOf(c + c, i + 2);
      if (end > i + 2) { flush(); out.push(<strong key={`${key}-b${n++}`}>{inline(text.slice(i + 2, end), from, `${key}-b${n}`)}</strong>); i = end + 2; continue; }
    }
    if (c === '*' || (c === '_' && (i === 0 || /\W/.test(text[i - 1]!)))) {
      const end = text.indexOf(c, i + 1);
      if (end > i + 1 && text[i + 1] !== ' ') { flush(); out.push(<em key={`${key}-e${n++}`}>{inline(text.slice(i + 1, end), from, `${key}-e${n}`)}</em>); i = end + 1; continue; }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

// ---------------------------------------------------------------- blocks

const isTableSep = (l: string) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-');
const cells = (l: string) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

interface ListItem { text: string; children: ListItem[]; ordered: boolean }

function renderList(items: ListItem[], ordered: boolean, from: string, key: string): ReactNode {
  const Tag = ordered ? 'ol' : 'ul';
  return (
    <Tag key={key} className={`my-2 space-y-1 pl-6 text-sm ${ordered ? 'list-decimal' : 'list-disc'}`}>
      {items.map((it, i) => (
        <li key={i}>
          {inline(it.text, from, `${key}-${i}`)}
          {it.children.length > 0 && renderList(it.children, it.children[0]!.ordered, from, `${key}-${i}-n`)}
        </li>
      ))}
    </Tag>
  );
}

export function renderMarkdown(md: string, from: string): ReactNode[] {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: ReactNode[] = [];
  let i = 0;
  let k = 0;
  const seen = new Map<string, number>();
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^\s*$/.test(line)) { i++; continue; }
    const fence = /^(\s*)(```+|~~~+)\s*([\w-]*)/.exec(line);
    if (fence) {
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^\s*(```+|~~~+)\s*$/.test(lines[i]!)) buf.push(lines[i++]!.replace(new RegExp(`^ {0,${fence[1]!.length}}`), ''));
      i++;
      out.push(<CodeFence key={k++} code={buf.join('\n')} lang={fence[3] ?? ''} />);
      continue;
    }
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      const level = h[1]!.length;
      let s = slug(h[2]!);
      const c = seen.get(s) ?? 0;
      seen.set(s, c + 1);
      if (c > 0) s = `${s}-${c}`;
      const cls = ['', 'mt-6 mb-3 text-2xl font-semibold', 'mt-6 mb-2 text-xl font-semibold', 'mt-5 mb-2 text-lg font-semibold', 'mt-4 mb-1 font-semibold', 'mt-3 font-semibold', 'mt-3 font-medium'][level]!;
      const Tag = `h${level}` as 'h1';
      out.push(<Tag key={k++} id={`doc-${s}`} className={`${cls} scroll-mt-4`}>{inline(h[2]!, from, `h${k}`)}</Tag>);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(<hr key={k++} className="my-4 border-slate-200" />); i++; continue; }
    if (line.startsWith('>')) {
      const buf: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('>')) buf.push(lines[i++]!.replace(/^>\s?/, ''));
      out.push(<blockquote key={k++} className="my-3 border-l-4 border-slate-300 pl-3 text-sm text-slate-600">{renderMarkdown(buf.join('\n'), from)}</blockquote>);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.includes('|') && !/^\s*$/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      out.push(
        <div key={k++} className="my-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left"><tr>{head.map((c, j) => <th key={j} className="border border-slate-200 px-2 py-1 font-medium">{inline(c, from, `th${k}-${j}`)}</th>)}</tr></thead>
            <tbody>{rows.map((r, a) => <tr key={a}>{head.map((_, j) => <td key={j} className="border border-slate-200 px-2 py-1 align-top">{inline(r[j] ?? '', from, `td${k}-${a}-${j}`)}</td>)}</tr>)}</tbody>
          </table>
        </div>,
      );
      continue;
    }
    const li = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (li) {
      const root: ListItem[] = [];
      const stack: { indent: number; items: ListItem[] }[] = [{ indent: li[1]!.length, items: root }];
      while (i < lines.length) {
        const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]!);
        if (!m) {
          // continuation line of the previous item
          if (/^\s{2,}\S/.test(lines[i]!) && !/^\s*$/.test(lines[i]!) && stack[stack.length - 1]!.items.length) {
            const items = stack[stack.length - 1]!.items;
            items[items.length - 1]!.text += ` ${lines[i]!.trim()}`;
            i++;
            continue;
          }
          break;
        }
        const indent = m[1]!.length;
        while (stack.length > 1 && indent < stack[stack.length - 1]!.indent) stack.pop();
        const top = stack[stack.length - 1]!;
        if (indent > top.indent) {
          const parent = top.items[top.items.length - 1];
          if (parent) {
            const sub: { indent: number; items: ListItem[] } = { indent, items: parent.children };
            stack.push(sub);
          }
        }
        stack[stack.length - 1]!.items.push({ text: m[3]!, children: [], ordered: /\d/.test(m[2]!) });
        i++;
      }
      out.push(renderList(root, root[0]?.ordered ?? false, from, `l${k++}`));
      continue;
    }
    // paragraph
    const buf: string[] = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]!) && !/^(#{1,6}\s|\s*(```|~~~)|>|\s*([-*+]|\d+[.)])\s)/.test(lines[i]!) && !(lines[i]!.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!))) buf.push(lines[i++]!.trim());
    if (buf.length === 0) { buf.push(lines[i++]!); }
    out.push(<p key={k++} className="my-2 break-words text-sm leading-relaxed">{inline(buf.join(' '), from, `p${k}`)}</p>);
  }
  return out;
}

export function Markdown({ text, from }: { text: string; from: string }) {
  return <div data-testid="doc-body">{renderMarkdown(text, from)}</div>;
}
