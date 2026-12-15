import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { ERROR_CODES, ROUTES } from '../../src/public-api/contract';
import { CALL_CONTROL_ROUTES } from '../../src/public-api/routes-call-control';
import { buildOpenApi } from '../../src/public-api/openapi';
import { WEBHOOK_EVENTS } from '../../src/apps/catalog';
import { BizenlyDocs } from '../../src/bizenly/docs/docs.service';
import { renderMarkdown } from '../../src/bizenly/docs/md-html';
import { PAGE_DEFS } from '../../src/bizenly/docs/pages/registry';
import { PACKAGE_FILE_NAMES } from '../../src/bizenly/docs/pages/prompt';
import { INTEGRATION_VERSION } from '../../src/bizenly/model';
import { apiVersion } from '../../src/public-api/openapi';

/** Documentation generated from the live contract: consistency with ROUTES, safety of the content, package and prompt. */

const svc = new BizenlyDocs({} as never);
const pages = svc.pages();
const files = svc.packageFiles();
const prompt = svc.prompt();
const text = (f: string) => files.find((x) => x.name === f)!.content;
const mdFiles = files.filter((f) => f.name.endsWith('.md'));
const allProse = [...pages.map((p) => ({ name: `page:${p.name}`, content: p.markdown })), ...mdFiles.map((f) => ({ name: `file:${f.name}`, content: f.content })), { name: 'prompt', content: prompt }];

const ids = new Set(ROUTES.map((r) => r.operationId));
const norm = (p: string) => p.replace(/\{[A-Za-z]+\}|:[A-Za-z]+/g, '{}');
const routePaths = new Set(ROUTES.map((r) => `/v1/${norm(r.path)}`));
routePaths.add('/v1/events'); // WebSocket stream (x-websocket)

function pathsIn(content: string): string[] {
  const cleaned = content.replace(/ws-1001/g, '{}').replace(/<[A-Za-z]+>|\$\{[A-Za-z]+\}|\{[A-Za-z]+\}/g, '{}');
  const found = cleaned.match(/\/v1\/[A-Za-z0-9_\-/{}.]*/g) ?? [];
  return found.map((p) => p.replace(/[.,]+$/, '')).filter((p) => p !== '/v1/' && !p.endsWith('/') && !p.includes('/*'));
}

describe('Bizenly docs: consistency with the route registry', () => {
  it('builds every page of design D15', () => {
    expect(pages.map((p) => p.name)).toEqual(PAGE_DEFS.map((p) => p.name));
    for (const n of ['index', 'quick-start', 'authentication', 'app-settings', 'workstations', 'did-management', 'channels', 'sip-endpoints', 'ivr', 'ai-calling', 'translation', 'whatsapp-sip', 'incoming-calls', 'mobile-calling', 'call-control', 'webhooks', 'sync', 'internal-app-communication', 'billing-usage', 'security', 'errors', 'troubleshooting', 'changelog', 'migration']) {
      expect(svc.page(n)?.markdown.length ?? 0).toBeGreaterThan(300);
    }
    expect(svc.page('nope')).toBeNull();
    expect(svc.page('../etc/passwd')).toBeNull();
  });

  it('every /v1 path mentioned in a page, package file or the prompt exists in ROUTES', () => {
    for (const p of allProse) {
      for (const path of pathsIn(p.content)) expect({ where: p.name, path, ok: routePaths.has(norm(path)) }).toEqual({ where: p.name, path, ok: true });
    }
  });

  it('every bz operationId mentioned exists, and every backticked operationId of a reference heading exists', () => {
    for (const p of allProse) {
      for (const m of p.content.match(/\bbz[A-Z][A-Za-z]+\b/g) ?? []) expect({ where: p.name, id: m, ok: ids.has(m) }).toEqual({ where: p.name, id: m, ok: true });
      for (const m of p.content.matchAll(/^#{3,4} `([A-Za-z]+)`$/gm)) expect(ids.has(m[1]!)).toBe(true);
    }
  });

  it('documents every Bizenly integration route and every call-control route', () => {
    const joined = pages.map((p) => p.markdown).join('\n');
    for (const r of ROUTES.filter((x) => x.tag === 'Bizenly integration')) expect({ id: r.operationId, doc: joined.includes(`### \`${r.operationId}\``) }).toEqual({ id: r.operationId, doc: true });
    for (const r of CALL_CONTROL_ROUTES) expect({ id: r.operationId, doc: joined.includes(`### \`${r.operationId}\``) }).toEqual({ id: r.operationId, doc: true });
    expect(ROUTES.filter((x) => x.tag === 'Bizenly integration').length).toBeGreaterThan(50);
  });

  it('the prompt names only existing operations and covers every item of spec 29', () => {
    expect(prompt).toContain(apiVersion());
    expect(prompt).toContain(INTEGRATION_VERSION);
    for (const f of PACKAGE_FILE_NAMES) expect(prompt).toContain(f.endsWith('PROMPT.md') ? 'BIZENLY_MASTER_INTEGRATION.md' : f);
    for (const n of Array.from({ length: 15 }, (_v, i) => i)) expect(prompt).toContain(`## Step ${n}:`);
    for (const must of ['Preserve', 'existing', 'App Settings', 'workstation', 'DID', 'channel', 'internal', 'IVR', 'AI', 'WhatsApp', 'webhook', 'mobile', 'call management', 'reconciliation', 'ownership', 'OpenAPI', 'test']) expect(prompt.toLowerCase()).toContain(must.toLowerCase());
    expect(prompt).toContain('Never invent an endpoint');
  });

  it('documents every error code and every webhook event, with the real signature headers', () => {
    const errors = svc.page('errors')!.markdown;
    for (const c of ERROR_CODES) expect(errors).toContain(`\`${c}\``);
    const hooks = svc.page('webhooks')!.markdown;
    for (const e of WEBHOOK_EVENTS) expect(hooks).toContain(`\`${e}\``);
    for (const h of ['X-BetaZen-Signature', 'X-BetaZen-Timestamp', 'X-BetaZen-Signature-Previous', 'X-BetaZen-Attempt']) expect(hooks).toContain(h);
    expect(hooks).toContain('HMAC-SHA256');
    expect(hooks).toContain('verifyWebhook');
  });

  it('states the real rate limits and idempotency rules', () => {
    const auth = svc.page('authentication')!.markdown;
    expect(auth).toContain('1200 requests per minute');
    expect(auth).toContain('30 requests per minute');
    expect(auth).toContain('600 requests per minute');
    expect(auth).toContain('Idempotency-Key');
    const install = readFileSync(join(__dirname, '..', '..', '..', '..', 'install.sh'), 'utf8');
    expect(install).toContain('rate=10r/s');
    expect(install).toContain('location ^~ /docs/bizenly');
    expect(auth).toContain('10 requests per second per address with a burst of 40');
  });

  it('every sample request body is valid for its route schema', () => {
    const gen = (svc as unknown as { gen(m: string): { sampleBodies: { id: string; body: unknown }[] } }).gen('portal');
    expect(gen.sampleBodies.length).toBeGreaterThan(15);
    for (const s of gen.sampleBodies) {
      const r = ROUTES.find((x) => x.operationId === s.id)!;
      const parsed = r.body!.safeParse(s.body);
      expect({ id: s.id, ok: parsed.success, issues: parsed.success ? [] : parsed.error.issues.map((i) => i.message) }).toEqual({ id: s.id, ok: true, issues: [] });
    }
  });
});

describe('Bizenly docs: no secrets, addresses or accounts', () => {
  const everything = [...allProse, ...files.filter((f) => !f.name.endsWith('.md')).map((f) => ({ name: f.name, content: f.content }))];

  it('contains no secret-looking strings', () => {
    for (const p of everything) {
      expect({ w: p.name, hex: /\b[0-9a-f]{32,}\b/i.test(p.content.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')) }).toEqual({ w: p.name, hex: false });
      expect({ w: p.name, b64: /\b(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{32,}\b/.test(p.content) }).toEqual({ w: p.name, b64: false });
      expect(p.content).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
      expect(p.content).not.toMatch(/\bsk[-_][A-Za-z0-9]{16,}/);
      expect(p.content).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./);
      expect(p.content).not.toMatch(/bz_[a-z]*_[A-Za-z0-9]{20,}/);
    }
  });

  it('contains no IP address, private host or real client id', () => {
    for (const p of everything) {
      expect({ w: p.name, ip: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(p.content) }).toEqual({ w: p.name, ip: false });
      // `calls.internal` is a field path of the usage report (internal calls), not a host name.
      expect({ w: p.name, host: /\b(localhost|\.local\b|\.internal\b|\.lan\b|192\.168\.|10\.\d+\.\d+)/i.test(p.content.replace(/\bcalls\.internal\b/g, 'calls_internal')) }).toEqual({ w: p.name, host: false });
      expect({ w: p.name, cid: /"?client_?id"?\s*[:=]\s*"(?!<|string")[^"]+"/i.test(p.content) }).toEqual({ w: p.name, cid: false });
    }
  });

  it('uses placeholders for credentials', () => {
    const cfg = JSON.parse(text('bizenly-integration-config.example.json')) as { credentials: { clientId: string; clientSecret: string }; webhook: { signingSecret: string } };
    expect(cfg.credentials.clientId).toBe('<CLIENT_ID>');
    expect(cfg.credentials.clientSecret).toBe('<CLIENT_SECRET>');
    expect(cfg.webhook.signingSecret).toBe('<WEBHOOK_SECRET>');
    const env = JSON.parse(text('bizenly-postman-environment.example.json')) as { values: { key: string; value: string }[] };
    for (const k of ['clientId', 'clientSecret', 'accessToken']) expect(env.values.find((v) => v.key === k)?.value).toBe('');
  });
});

describe('Bizenly docs: HTML rendering is safe', () => {
  it('escapes hostile markdown', () => {
    const { html } = renderMarkdown('# <script>alert(1)</script>\n\n[x](javascript:alert(1)) <img src=x onerror=alert(1)> `<b>`\n\n| a | b |\n| --- | --- |\n| <i>x</i> | "q" |\n');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<img/i);
    expect(html).not.toMatch(/href="javascript:/i);
    expect(html).not.toContain('<i>');
  });

  it('a rendered page has exactly one script and one style, both with the nonce, and no external assets or inline handlers', () => {
    const nonce = 'dGVzdC1ub25jZS0xMjM0';
    for (const p of pages) {
      const html = svc.renderPage(p.name, nonce)!;
      expect((html.match(/<script/g) ?? []).length).toBe(1);
      expect((html.match(/<style/g) ?? []).length).toBe(1);
      expect(html).toContain(`<script nonce="${nonce}">`);
      expect(html).toContain(`<style nonce="${nonce}">`);
      expect(html).not.toMatch(/\son[a-z]+\s*=/i);
      expect(html).not.toMatch(/(src|href)="(https?:)?\/\//i);
      expect(html).not.toMatch(/<(link|iframe|object|embed|img)\b/i);
    }
    expect(() => svc.renderPage('index', '"><script>')).toThrow();
    expect(svc.renderPage('missing', nonce)).toBeNull();
  });

  it('the search index points at real anchors', () => {
    const index = svc.searchIndex();
    expect(index.length).toBeGreaterThan(100);
    const htmlOf = new Map(pages.map((p) => [p.name, renderMarkdown(p.markdown).html]));
    for (const e of index) {
      expect(htmlOf.has(e.page)).toBe(true);
      if (e.anchor) expect(htmlOf.get(e.page)).toContain(`id="${e.anchor}"`);
    }
    expect(index.some((e) => /idempotency/i.test(e.text))).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------ package

function readZip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    const lnlen = buf.readUInt16LE(lho + 26);
    const lelen = buf.readUInt16LE(lho + 28);
    const data = buf.subarray(lho + 30 + lnlen + lelen, lho + 30 + lnlen + lelen + csize);
    out.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    p += 46 + nlen + elen + clen;
  }
  return out;
}

describe('Bizenly docs: downloadable package', () => {
  it('lists exactly the files of spec 28', () => {
    expect(files.map((f) => f.name).sort()).toEqual([...PACKAGE_FILE_NAMES].sort());
    expect(files.length).toBe(18);
    for (const f of mdFiles) expect(f.content.length).toBeGreaterThan(1500);
  });

  it('the zip holds exactly those files with the same bytes', () => {
    const z = readZip(svc.zip());
    expect([...z.keys()].sort()).toEqual([...PACKAGE_FILE_NAMES].sort());
    for (const f of files) expect(z.get(f.name)!.toString('utf8')).toBe(f.content);
  });

  it('openapi.json and openapi.yaml describe the same paths and operations', () => {
    const json = JSON.parse(text('openapi.json')) as { paths: Record<string, Record<string, { operationId: string }>>; info: { version: string } };
    expect(json.info.version).toBe(apiVersion());
    expect(Object.keys(json.paths).sort()).toEqual(Object.keys((buildOpenApi() as { paths: object }).paths).sort());
    const yaml = text('openapi.yaml');
    const yamlPaths = yaml.split('\n').filter((l) => /^ {2}\S.*:$/.test(l) && /^ {2}['"]?\/v1\//.test(l)).map((l) => l.trim().replace(/:$/, '').replace(/^['"]|['"]$/g, ''));
    expect(yamlPaths.sort()).toEqual(Object.keys(json.paths).sort());
    for (const ops of Object.values(json.paths)) for (const op of Object.values(ops)) expect(yaml).toContain(op.operationId);
    expect(yaml).toMatch(/^openapi: .?3\.1\.0/m);
  });

  it('the Postman collection covers every route and the environment has no secrets', () => {
    const col = JSON.parse(text('bizenly-postman-collection.json')) as { item: { name: string; item?: unknown[] }[] };
    expect(col.item.some((f) => f.name === 'Bizenly integration')).toBe(true);
    const count = col.item.reduce((n, f) => n + (f.item?.length ?? 0), 0);
    expect(count).toBe(ROUTES.length - 1); // the token route is the prebuilt "Get token" request
  });

  it('guide files reference each other by package file name and every page is somewhere', () => {
    const every = mdFiles.map((f) => f.content).join('\n');
    for (const p of PAGE_DEFS) expect(every).toContain(`# ${svc.page(p.name)!.markdown.split('\n')[0]!.replace(/^# /, '')}`);
    expect(text('BIZENLY_MASTER_INTEGRATION.md')).toContain('(BIZENLY_');
  });
});

describe('Bizenly docs: review fixes', () => {
  it('declared but never emitted events say so; integration health events are described as health transitions', () => {
    const wh = pages.find((p) => p.name === 'webhooks')!.markdown;
    const row = (ev: string) => wh.split('\n').find((l) => l.startsWith(`| \`${ev}\``)) ?? '';
    expect(row('trunk.status.changed')).toContain('NOT emitted');
    // registration events are emitted since the review fixes (polled from Asterisk, transitions only)
    for (const ev of ['sip.endpoint.registered', 'sip.endpoint.unregistered']) expect(row(ev)).not.toContain('NOT emitted');
    expect(row('sip.endpoint.registered')).toContain('transitions only');
    expect(row('integration.connected')).toContain('HEALTH');
    expect(row('integration.disconnected')).toContain('HEALTH');
    expect(row('call.completed')).toContain('talkSeconds'); // call view fields are listed, not just "plus event specific keys"
  });

  it('the prompt only names events and error codes that exist (and the check throws on a rename)', () => {
    const { checkPromptLiterals } = jest.requireActual('../../src/bizenly/docs/pages/prompt') as typeof import('../../src/bizenly/docs/pages/prompt');
    expect(() => checkPromptLiterals(prompt)).not.toThrow();
    expect(() => checkPromptLiterals('handle `call.renamed_event` now')).toThrow(/unknown webhook event/);
    expect(() => checkPromptLiterals('handle `no_such_code` now')).toThrow(/unknown error code/);
  });

  it('package, zip and prompt use the controller API host when given, never the default one', () => {
    const base = 'https://voice.example.org';
    const own = new BizenlyDocs({} as never);
    const f = own.packageFiles(base);
    const all = f.map((x) => x.content).join('\n');
    expect(all).toContain(base);
    const cfg = JSON.parse(f.find((x) => x.name === 'bizenly-integration-config.example.json')!.content) as { apiBaseUrl: string };
    expect(cfg.apiBaseUrl).toBe(base);
    expect(f.find((x) => x.name === 'bizenly-postman-environment.example.json')!.content).toContain(base);
    expect(own.prompt(base)).toContain(base);
    expect(own.prompt(base)).not.toContain('sip-api.betazeninfotech.com');
    expect(readZip(own.zip(base)).get('bizenly-integration-config.example.json')!.toString('utf8')).toContain(base);
    // invalid input falls back to the documented default; the default package is unchanged
    expect(own.packageFiles('javascript:alert(1)').map((x) => x.content).join('\n')).toContain('sip-api.betazeninfotech.com');
    expect(own.packageFiles().map((x) => x.content).join('\n')).not.toContain(base);
  });
});
