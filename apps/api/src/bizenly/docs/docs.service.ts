import type { BizenlyDeps } from '../deps';
import { INTEGRATION_VERSION, SUPPORTED_INTEGRATION_VERSIONS } from '../model';
import type { BizenlyDocsService, DocsPackageFile, DocsPage, DocsSearchEntry } from '../ports';
import { apiVersion, buildOpenApi } from '../../public-api/openapi';
import { escapeHtml, plainText, renderMarkdown } from './md-html';
import { DOC_BASE_URL, Gen } from './pages/gen';
import { buildPackage } from './pages/package';
import { buildPrompt } from './pages/prompt';
import { PAGE_DEFS } from './pages/registry';
import { zipFiles } from './zip';

const FENCE = /^ {0,3}(```|~~~)/;
const HEADING = /^ {0,3}#{1,6}\s/;
const PAGE_NAME = /^[a-z][a-z-]{1,40}$/;

const CSS = `:root{color-scheme:light dark;--bg:#fff;--fg:#1b1f24;--mut:#59636e;--line:#d0d7de;--acc:#0b5fff;--code:#f4f6f8}
@media(prefers-color-scheme:dark){:root{--bg:#0f1318;--fg:#e6e9ee;--mut:#9aa4b2;--line:#2a313b;--acc:#6ea0ff;--code:#171d25}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
header{position:sticky;top:0;z-index:5;display:flex;gap:16px;align-items:center;padding:10px 20px;background:var(--bg);border-bottom:1px solid var(--line)}
header b{white-space:nowrap}header .ver{color:var(--mut);font-size:12px;white-space:nowrap}
#q{flex:1;max-width:420px;padding:7px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
#res{position:absolute;top:50px;left:200px;right:20px;max-width:640px;max-height:70vh;overflow:auto;background:var(--bg);border:1px solid var(--line);border-radius:8px;display:none;box-shadow:0 8px 24px rgba(0,0,0,.2)}
#res a{display:block;padding:8px 12px;border-bottom:1px solid var(--line);color:var(--fg);text-decoration:none}#res a:hover{background:var(--code)}#res small{color:var(--mut);display:block}
.wrap{display:flex;max-width:1280px;margin:0 auto}nav{width:240px;flex:none;padding:16px;position:sticky;top:50px;align-self:flex-start;max-height:calc(100vh - 50px);overflow:auto}
nav h4{margin:14px 0 4px;font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:var(--mut)}nav a{display:block;padding:3px 8px;border-radius:5px;color:var(--fg);text-decoration:none}nav a:hover{background:var(--code)}nav a.cur{background:var(--code);font-weight:600}
main{flex:1;min-width:0;padding:20px 28px 80px}main h1{margin-top:0}main h2{margin-top:2em;border-bottom:1px solid var(--line);padding-bottom:4px}main a{color:var(--acc)}
table{border-collapse:collapse;display:block;overflow:auto;max-width:100%;margin:12px 0}th,td{border:1px solid var(--line);padding:6px 10px;text-align:left;vertical-align:top}th{background:var(--code)}
code{background:var(--code);padding:1px 5px;border-radius:4px;font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre{position:relative;background:var(--code);padding:12px 14px;border-radius:8px;overflow:auto;border:1px solid var(--line)}pre code{background:none;padding:0}
pre button{position:absolute;top:6px;right:6px;font-size:12px;padding:2px 8px;border:1px solid var(--line);border-radius:5px;background:var(--bg);color:var(--fg);cursor:pointer}
@media(max-width:800px){nav{display:none}#res{left:10px}main{padding:16px}}`;

const JS = `(function(){
var idx=null,box=document.getElementById('res'),q=document.getElementById('q');
function load(){if(idx)return Promise.resolve(idx);return fetch('/docs/bizenly/search-index.json',{credentials:'same-origin'}).then(function(r){return r.json()}).then(function(j){idx=j;return j})}
function show(items){box.textContent='';if(!items.length){var d=document.createElement('div');d.style.padding='10px 12px';d.textContent='No results';box.appendChild(d)}
items.forEach(function(e){var a=document.createElement('a');a.href='/docs/bizenly/'+(e.page==='index'?'':e.page)+(e.anchor?'#'+e.anchor:'');var t=document.createElement('span');t.textContent=e.title+(e.heading&&e.heading!==e.title?' / '+e.heading:'');var s=document.createElement('small');s.textContent=e.text.slice(0,140);a.appendChild(t);a.appendChild(s);box.appendChild(a)});box.style.display='block'}
q.addEventListener('input',function(){var v=q.value.trim().toLowerCase();if(v.length<2){box.style.display='none';return}
load().then(function(all){var terms=v.split(/\\s+/);var out=[];for(var i=0;i<all.length&&out.length<30;i++){var e=all[i];var h=(e.title+' '+e.heading+' '+e.text).toLowerCase();if(terms.every(function(t){return h.indexOf(t)>=0}))out.push(e)}show(out)}).catch(function(){box.textContent='Search is not available';box.style.display='block'})});
document.addEventListener('click',function(ev){if(!box.contains(ev.target)&&ev.target!==q)box.style.display='none'});
document.querySelectorAll('main pre').forEach(function(pre){var b=document.createElement('button');b.type='button';b.textContent='Copy';b.addEventListener('click',function(){var c=pre.querySelector('code');var text=(c||pre).textContent;(navigator.clipboard?navigator.clipboard.writeText(text):Promise.reject()).then(function(){b.textContent='Copied'},function(){b.textContent='Select and copy'});setTimeout(function(){b.textContent='Copy'},1500)});pre.appendChild(b)});
})();`;

/** Bizenly documentation portal, package and prompt (D15): everything is generated from the live contract, then cached. */
export class BizenlyDocs implements BizenlyDocsService {
  constructor(private readonly d: BizenlyDeps) {}

  private gens: { portal?: Gen; package?: Gen } = {};
  private pagesCache: DocsPage[] | null = null;
  private indexCache: DocsSearchEntry[] | null = null;
  // Package, zip and prompt carry the controller's real public API host, so they are cached per base URL.
  private pkgGens = new Map<string, Gen>();
  private filesCache = new Map<string, DocsPackageFile[]>();
  private zipCache = new Map<string, Buffer>();
  private promptCache = new Map<string, string>();
  private htmlBody = new Map<string, { html: string }>();

  private gen(mode: 'portal' | 'package'): Gen {
    return (this.gens[mode] ??= new Gen(buildOpenApi(), mode, { api: apiVersion(), integration: INTEGRATION_VERSION, supported: SUPPORTED_INTEGRATION_VERSIONS }));
  }

  /** Package Gen for a base URL (only a plain https origin is accepted, anything else falls back to the default). */
  private pkgGen(baseUrl?: string): { g: Gen; key: string } {
    const key = baseUrl && /^https:\/\/[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/.test(baseUrl) ? baseUrl : DOC_BASE_URL;
    let g = this.pkgGens.get(key);
    if (!g) {
      g = this.gen('package');
      g = new Gen(g.openapi, 'package', g.version, undefined, key);
      if (this.pkgGens.size >= 8) this.pkgGens.clear();
      this.pkgGens.set(key, g);
    }
    return { g, key };
  }

  pages(): DocsPage[] {
    if (!this.pagesCache) {
      const g = this.gen('portal');
      this.pagesCache = PAGE_DEFS.map((p) => ({ name: p.name, title: p.title, markdown: p.build(g) }));
    }
    return this.pagesCache;
  }

  page(name: string): DocsPage | null {
    if (!PAGE_NAME.test(name)) return null;
    return this.pages().find((p) => p.name === name) ?? null;
  }

  private body(page: DocsPage): string {
    let c = this.htmlBody.get(page.name);
    if (!c) {
      c = { html: renderMarkdown(page.markdown).html };
      this.htmlBody.set(page.name, c);
    }
    return c.html;
  }

  /** Complete HTML document. Only the nonce differs between renders; style and script carry it, nothing is loaded from elsewhere. */
  renderPage(name: string, nonce: string): string | null {
    const page = this.page(name);
    if (!page) return null;
    if (!/^[A-Za-z0-9+/_=-]{8,64}$/.test(nonce)) throw new Error('docs: invalid nonce');
    const groups = new Map<string, string[]>();
    for (const p of PAGE_DEFS) {
      const href = p.name === 'index' ? '/docs/bizenly' : `/docs/bizenly/${p.name}`;
      const link = `<a href="${href}"${p.name === page.name ? ' class="cur" aria-current="page"' : ''}>${escapeHtml(p.title)}</a>`;
      groups.set(p.group, [...(groups.get(p.group) ?? []), link]);
    }
    const nav = [...groups].map(([group, links]) => `<h4>${escapeHtml(group)}</h4>${links.join('')}`).join('');
    const g = this.gen('portal');
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<title>${escapeHtml(page.title)} - Bizenly integration</title>
<style nonce="${nonce}">${CSS}</style></head><body>
<header><b>Bizenly integration</b><span class="ver">API ${escapeHtml(g.version.api)} / integration ${escapeHtml(g.version.integration)}</span><input id="q" type="search" placeholder="Search the documentation" autocomplete="off" aria-label="Search"><div id="res" role="listbox"></div></header>
<div class="wrap"><nav aria-label="Documentation">${nav}</nav><main>${this.body(page)}</main></div>
<script nonce="${nonce}">${JS}</script>
</body></html>`;
  }

  searchIndex(): DocsSearchEntry[] {
    if (this.indexCache) return this.indexCache;
    const out: DocsSearchEntry[] = [];
    for (const p of this.pages()) {
      const { headings } = renderMarkdown(p.markdown);
      const lines = p.markdown.split('\n');
      let inFence = false;
      let hi = -1;
      let buf: string[] = [];
      let current = { heading: p.title, anchor: '' };
      const flush = () => {
        const text = plainText(buf.join('\n')).replace(/\s+/g, ' ').trim();
        if (text || hi >= 0) out.push({ page: p.name, title: p.title, heading: current.heading, anchor: current.anchor, text: text.slice(0, 1500) });
        buf = [];
      };
      for (const line of lines) {
        if (FENCE.test(line)) inFence = !inFence;
        if (!inFence && HEADING.test(line)) {
          flush();
          hi++;
          const h = headings[hi];
          current = { heading: h?.text ?? line.replace(/^#+\s*/, ''), anchor: h?.id ?? '' };
          continue;
        }
        buf.push(line);
      }
      flush();
    }
    this.indexCache = out.filter((e) => e.text !== '' || e.heading !== '');
    return this.indexCache;
  }

  packageFiles(baseUrl?: string): DocsPackageFile[] {
    const { g, key } = this.pkgGen(baseUrl);
    let f = this.filesCache.get(key);
    if (!f) this.filesCache.set(key, (f = buildPackage(g, buildOpenApi() as Record<string, unknown>)));
    return f;
  }

  zip(baseUrl?: string): Buffer {
    const { key } = this.pkgGen(baseUrl);
    let z = this.zipCache.get(key);
    if (!z) this.zipCache.set(key, (z = zipFiles(this.packageFiles(baseUrl).map((f) => ({ name: f.name, data: f.content })))));
    return z;
  }

  prompt(baseUrl?: string): string {
    const { g, key } = this.pkgGen(baseUrl);
    let p = this.promptCache.get(key);
    if (p === undefined) this.promptCache.set(key, (p = buildPrompt(g)));
    return p;
  }
}
