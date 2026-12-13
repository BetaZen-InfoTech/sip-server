import { useEffect, useMemo, useState } from 'react';
import { DOCS, docById, type DocEntry } from '../docs/bundle';
import { headingsOf, Markdown } from '../docs/markdown';
import { searchDocs } from '../docs/search';
import { EmptyState, PageHeader } from '../ui';

const GROUPS: DocEntry['group'][] = ['Guides', 'Runbooks', 'Reference', 'Status'];

/** "#/docs/runbooks/tls#anchor" → { id: 'runbooks/tls', anchor: 'anchor' } */
function parseHash(): { id: string | null; anchor: string | null } {
  const h = window.location.hash.replace(/^#\/?/, '');
  const [path = '', anchor] = h.split('#');
  const id = path.split('/').slice(1).join('/');
  return { id: id || null, anchor: anchor ?? null };
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function Docs() {
  const [loc, setLoc] = useState(parseHash);
  const [query, setQuery] = useState('');
  useEffect(() => {
    const on = () => setLoc(parseHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const doc = loc.id ? docById(loc.id) : undefined;
  const hits = useMemo(() => (query.trim() ? searchDocs(query) : null), [query]);
  const toc = useMemo(() => (doc ? headingsOf(doc.text).filter((h) => h.level >= 2 && h.level <= 3) : []), [doc]);

  useEffect(() => {
    if (!doc) return;
    if (loc.anchor) document.getElementById(`doc-${loc.anchor}`)?.scrollIntoView({ block: 'start' });
    else document.querySelector('main')?.scrollTo({ top: 0 }); // the shell scrolls <main>, not the window
  }, [doc, loc.anchor]);

  return (
    <>
      <PageHeader
        title="Documentation"
        description="Guides, runbooks and reference for this release, bundled into the panel. They work offline."
        actions={
          <button type="button" className="btn btn-secondary" onClick={() => download('betazen-sip-docs.md', DOCS.map((d) => `<!-- ${d.path} -->\n\n${d.text}`).join('\n\n---\n\n'))}>
            Download all docs (Markdown)
          </button>
        }
      />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <aside className="min-w-0">
          <input type="search" className="input mb-3" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the documentation" aria-label="Search the documentation" data-testid="docs-search" />
          {hits ? (
            <div data-testid="docs-results">
              {hits.length === 0 ? <EmptyState testId="docs-no-results">Nothing found. Try fewer or different words.</EmptyState> : (
                <ul className="space-y-3">
                  {hits.map((h) => (
                    <li key={h.doc.id}>
                      <a className="font-medium text-sky-800 hover:underline" href={`#/docs/${h.doc.id}`} onClick={() => setQuery('')}>{h.doc.title}</a>
                      <div className="text-xs text-slate-500">{h.doc.path}</div>
                      <p className="text-xs text-slate-600">{h.snippet.map((s, i) => (s.hit ? <mark key={i} className="bg-amber-100">{s.text}</mark> : <span key={i}>{s.text}</span>))}</p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <nav aria-label="Documents" className="space-y-4" data-testid="docs-list">
              {GROUPS.map((g) => {
                const list = DOCS.filter((d) => d.group === g);
                if (!list.length) return null;
                return (
                  <div key={g}>
                    <h2 className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{g}</h2>
                    <ul className="space-y-0.5">
                      {list.map((d) => (
                        <li key={d.id}>
                          <a href={`#/docs/${d.id}`} className={`block rounded px-2 py-1 text-sm ${doc?.id === d.id ? 'bg-slate-800 text-white' : 'text-slate-700 hover:bg-slate-100'}`} aria-current={doc?.id === d.id ? 'page' : undefined}>{d.title}</a>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </nav>
          )}
        </aside>
        <article className="card min-w-0 p-5">
          {doc ? (
            <>
              <div className="mb-2 text-xs text-slate-400">{doc.path}</div>
              {toc.length > 0 && (
                <details className="mb-4 rounded-lg bg-slate-50 p-3 text-sm" data-testid="docs-toc">
                  <summary className="cursor-pointer font-medium">On this page</summary>
                  <ul className="mt-2 space-y-0.5">
                    {toc.map((h) => <li key={h.slug} className={h.level === 3 ? 'pl-4' : ''}><a className="text-sky-800 hover:underline" href={`#/docs/${doc.id}#${h.slug}`}>{h.text}</a></li>)}
                  </ul>
                </details>
              )}
              <Markdown text={doc.text} from={doc.id} />
            </>
          ) : loc.id ? (
            <EmptyState testId="doc-missing">There is no document "{loc.id}". Pick one from the list.</EmptyState>
          ) : (
            <div data-testid="docs-home">
              <h2 className="text-lg font-semibold">Start here</h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                <li><a className="text-sky-800 underline" href="#/docs/runbooks/setup-wizard">Setup wizard runbook</a></li>
                <li><a className="text-sky-800 underline" href="#/docs/INSTALLATION">Installation</a></li>
                <li><a className="text-sky-800 underline" href="#/docs/TROUBLESHOOTING">Troubleshooting</a></li>
                <li><a className="text-sky-800 underline" href="#/docs/SECURITY">Security</a></li>
              </ul>
              <p className="mt-3 text-sm text-slate-600">{DOCS.length} documents are bundled with this version.</p>
            </div>
          )}
        </article>
      </div>
    </>
  );
}
