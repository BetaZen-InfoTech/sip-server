import { inflateRawSync } from 'node:zlib';
import { renderMarkdown, plainText } from '../../src/bizenly/docs/md-html';
import { zipFiles, crc32 } from '../../src/bizenly/docs/zip';
import { toYaml } from '../../src/bizenly/docs/yaml';
import { toPostmanCollection, toPostmanEnvironment } from '../../src/bizenly/docs/postman';
import { buildOpenApi } from '../../src/public-api/openapi';

const html = (md: string): string => renderMarkdown(md).html;

describe('renderMarkdown', () => {
  it('renders headings with stable de-duplicated ids and returns the outline', () => {
    const r = renderMarkdown('# Title\n\n## Setup\n\ntext\n\n## Setup\n\n## Setup\n\n### `Code` **bold** heading\n\n## !!!\n');
    expect(r.headings.map((h) => h.id)).toEqual(['title', 'setup', 'setup-1', 'setup-2', 'code-bold-heading', 'section']);
    expect(r.headings[4]).toEqual({ level: 3, id: 'code-bold-heading', text: 'Code bold heading' });
    expect(r.html).toContain('<h2 id="setup-1">Setup</h2>');
    expect(renderMarkdown('# Title\n\n## Setup\n\n## Setup\n').headings).toEqual(renderMarkdown('# Title\n\n## Setup\n\n## Setup\n').headings);
  });

  it('renders inline formatting and paragraphs', () => {
    const h = html('Hello **bold** and *it* and _it2_ and `a<b` here.\nsecond line');
    expect(h).toBe('<p>Hello <strong>bold</strong> and <em>it</em> and <em>it2</em> and <code>a&lt;b</code> here.\nsecond line</p>');
    expect(html('snake_case_name and 2*3*4')).not.toContain('<em>');
  });

  it('renders fenced code with a language class and escapes the body', () => {
    const h = html('```json\n{"a": "<script>alert(1)</script>"}\n```\n\n~~~\nplain\n~~~');
    expect(h).toContain('<pre><code class="language-json">{&quot;a&quot;: &quot;&lt;script&gt;alert(1)&lt;/script&gt;&quot;}\n</code></pre>');
    expect(h).toContain('<pre><code>plain\n</code></pre>');
    expect(html('```"><img src=x onerror=alert(1)>\ncode\n```')).not.toContain('<img');
  });

  it('renders tables with alignment and escaped cells', () => {
    const h = html('| Name | Qty |\n|:-----|----:|\n| `a|b` | <b>1</b> |\n| x \\| y | 2 |\n');
    expect(h).toContain('<th>Name</th>'.replace('<th>', '<th style="text-align:left">'));
    expect(h).toContain('<th style="text-align:right">Qty</th>');
    expect(h).toContain('&lt;b&gt;1&lt;/b&gt;');
    expect(h).toContain('<td style="text-align:left">x | y</td>');
    expect(h).not.toContain('<b>');
  });

  it('renders unordered, ordered and nested lists', () => {
    const h = html('- one\n- two\n  - nested a\n  - nested b\n- three\n\n3. third\n4. fourth\n');
    expect(h).toContain('<ul><li>one</li><li>two\n<ul><li>nested a</li><li>nested b</li></ul></li><li>three</li></ul>');
    expect(h).toContain('<ol start="3"><li>third</li><li>fourth</li></ol>');
  });

  it('renders blockquotes and horizontal rules', () => {
    expect(html('> quoted **text**\n> more')).toBe('<blockquote><p>quoted <strong>text</strong>\nmore</p></blockquote>');
    expect(html('a\n\n---\n\nb')).toContain('<hr>');
    expect(html('***')).toBe('<hr>');
  });

  it('allows only https, mailto, anchor and relative links', () => {
    expect(html('[ok](https://example.com/x?a=1&b=2)')).toContain('<a href="https://example.com/x?a=1&amp;b=2" rel="noopener noreferrer" target="_blank">ok</a>');
    expect(html('[m](mailto:a@b.co)')).toContain('<a href="mailto:a@b.co">m</a>');
    expect(html('[a](#section)')).toContain('<a href="#section">a</a>');
    expect(html('[r](docs/guide.md)')).toContain('<a href="docs/guide.md">r</a>');
    expect(html('[r](/v1/me)')).toContain('<a href="/v1/me">r</a>');
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html;base64,AAAA', 'http://insecure.example', '//evil.example', 'vbscript:x', 'file:///etc/passwd', 'java%0ascript:x', 'foo:bar', '&#106;avascript:alert(1)']) {
      const out = html(`[click](${bad})`);
      expect(out).not.toContain('<a ');
      expect(out).not.toMatch(/href\s*=/);
    }
  });

  it('never passes raw HTML through', () => {
    const attacks = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '<iframe src="https://evil"></iframe>',
      '**<b onmouseover=alert(1)>x</b>**',
      '[<img src=x onerror=alert(1)>](https://a.example)',
      '# <script>x</script>',
      '> <svg onload=alert(1)>',
      '- <a href="javascript:alert(1)">x</a>',
      '| <img src=x> |\n|---|\n| <script> |',
      '`</code><script>alert(1)</script>`',
      '[x](https://a.example" onmouseover="alert(1))',
      '[x](https://a.example/"onclick="alert(1))',
      '<!-- comment --><style>*{}</style>',
      'a\u0000<script>b',
    ];
    for (const a of attacks) {
      const out = html(a);
      expect(out).not.toMatch(/<(script|img|iframe|svg|style|b)\b/i);
      expect(out).not.toMatch(/[^&;a-z]\son\w+="/i);
      expect(out).not.toContain('\u0000');
    }
    expect(html('[x](https://a.example" onmouseover="alert(1))')).not.toMatch(/<a [^>]*onmouseover/);
  });

  it('survives hostile and degenerate input', () => {
    expect(html('')).toBe('');
    expect(() => renderMarkdown('```\nunterminated')).not.toThrow();
    expect(() => renderMarkdown('['.repeat(5000) + '*'.repeat(5000))).not.toThrow();
    expect(() => renderMarkdown(null as unknown as string)).not.toThrow();
    expect(html('a\r\nb\r\n')).toBe('<p>a\nb</p>');
  });

  it('plainText strips markup for a search index', () => {
    const t = plainText('# Title\n\nSome **bold** [link](https://x.example) and `code`.\n\n```js\nconst a = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- item\n> quote\n---\n');
    expect(t).toContain('Title');
    expect(t).toContain('Some bold link and code.');
    expect(t).toContain('const a = 1;');
    expect(t).not.toMatch(/[*`#\]\[]|https:|---/);
    expect(t).toContain('item');
    expect(t).toContain('quote');
  });
});

/* ------------------------------------------------------------------ zip */

interface Parsed {
  name: string;
  data: Buffer;
  method: number;
  flags: number;
  crc: number;
  time: number;
  date: number;
}
function readZip(buf: Buffer): Parsed[] {
  const eocd = buf.length - 22;
  expect(buf.readUInt32LE(eocd)).toBe(0x06054b50);
  const count = buf.readUInt16LE(eocd + 10);
  expect(buf.readUInt16LE(eocd + 8)).toBe(count);
  const cdSize = buf.readUInt32LE(eocd + 12);
  let p = buf.readUInt32LE(eocd + 16);
  expect(p + cdSize).toBe(eocd);
  const out: Parsed[] = [];
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const time = buf.readUInt16LE(p + 12);
    const date = buf.readUInt16LE(p + 14);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28);
    const xlen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const lho = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8');
    // local header
    expect(buf.readUInt32LE(lho)).toBe(0x04034b50);
    expect(buf.readUInt16LE(lho + 8)).toBe(method);
    expect(buf.readUInt32LE(lho + 14)).toBe(crc);
    expect(buf.readUInt32LE(lho + 18)).toBe(csize);
    expect(buf.readUInt32LE(lho + 22)).toBe(usize);
    const lname = buf.readUInt16LE(lho + 26);
    const lextra = buf.readUInt16LE(lho + 28);
    expect(buf.subarray(lho + 30, lho + 30 + lname).toString('utf8')).toBe(name);
    const raw = buf.subarray(lho + 30 + lname + lextra, lho + 30 + lname + lextra + csize);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    expect(data.length).toBe(usize);
    out.push({ name, data, method, flags, crc, time, date });
    p += 46 + nlen + xlen + clen;
  }
  expect(p).toBe(eocd);
  return out;
}

function referenceCrc(b: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of b) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

describe('zipFiles', () => {
  const mtime = new Date(Date.UTC(2026, 4, 17, 13, 45, 30));

  it('produces a structurally valid archive that decodes back with correct CRCs', () => {
    const big = Buffer.from('lorem ipsum dolor sit amet '.repeat(500));
    const bin = Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 73 + 11) & 0xff));
    const zip = zipFiles([
      { name: 'README.md', data: '# Hello\n', mtime },
      { name: 'docs/big.txt', data: big, mtime },
      { name: 'docs/bin.dat', data: bin, mtime },
      { name: 'empty.txt', data: '', mtime },
      { name: 'docs/ünï-文档.md', data: 'utf8 ✓', mtime },
    ]);
    const entries = readZip(zip);
    expect(entries.map((e) => e.name)).toEqual(['README.md', 'docs/big.txt', 'docs/bin.dat', 'empty.txt', 'docs/ünï-文档.md']);
    expect(entries[0]!.data.toString()).toBe('# Hello\n');
    expect(entries[1]!.data.equals(big)).toBe(true);
    expect(entries[1]!.method).toBe(8);
    expect(entries[2]!.data.equals(bin)).toBe(true);
    expect(entries[3]!.data.length).toBe(0);
    expect(entries[3]!.method).toBe(0);
    expect(entries[4]!.data.toString()).toBe('utf8 ✓');
    for (const e of entries) {
      expect(referenceCrc(e.data)).toBe(e.crc);
      expect(crc32(e.data)).toBe(e.crc);
      expect(e.flags & 0x0800).toBe(0x0800);
    }
    // the stored DOS timestamp is the given UTC time
    const e = entries[0]!;
    expect(e.date).toBe(((2026 - 1980) << 9) | (5 << 5) | 17);
    expect(e.time).toBe((13 << 11) | (45 << 5) | 15);
  });

  it('is deterministic for a fixed mtime and independent of the wall clock', () => {
    const files = [{ name: 'a.txt', data: 'a'.repeat(1000), mtime }, { name: 'b/c.json', data: '{"x":1}', mtime }];
    expect(zipFiles(files).equals(zipFiles(files))).toBe(true);
    const noTime = [{ name: 'a.txt', data: 'a' }];
    expect(zipFiles(noTime).equals(zipFiles(noTime))).toBe(true);
  });

  it('crc32 matches the known check value', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });

  it('rejects absolute paths, traversal, duplicates and empty names', () => {
    const z = (name: string) => () => zipFiles([{ name, data: 'x' }]);
    expect(z('/etc/passwd')).toThrow(/relative/);
    expect(z('C:/x')).toThrow(/relative/);
    expect(z('C:\\x')).toThrow(/relative/);
    expect(z('../x')).toThrow(/\.\./);
    expect(z('a/../../x')).toThrow(/\.\./);
    expect(z('a\\..\\x')).toThrow(/\.\./);
    expect(z('a//b')).toThrow(/segment/);
    expect(z('./a')).toThrow(/segment/);
    expect(z('')).toThrow(/empty/);
    expect(z('a\u0000b')).toThrow(/control/);
    expect(() => zipFiles([{ name: 'a.txt', data: '1' }, { name: 'a.txt', data: '2' }])).toThrow(/duplicate/);
    expect(() => zipFiles([{ name: 'a/b.txt', data: '1' }, { name: 'a\\b.txt', data: '2' }])).toThrow(/duplicate/);
  });

  it('converts backslashes to forward slashes', () => {
    expect(readZip(zipFiles([{ name: 'dir\\file.txt', data: 'x' }]))[0]!.name).toBe('dir/file.txt');
  });

  it('handles an empty archive', () => {
    const z = zipFiles([]);
    expect(z.length).toBe(22);
    expect(z.readUInt32LE(0)).toBe(0x06054b50);
  });
});

/* ----------------------------------------------------------------- yaml */

describe('toYaml', () => {
  it('serialises scalars', () => {
    expect(toYaml(null)).toBe('null\n');
    expect(toYaml(true)).toBe('true\n');
    expect(toYaml(42)).toBe('42\n');
    expect(toYaml(-1.5)).toBe('-1.5\n');
    expect(toYaml(Number.NaN)).toBe('.nan\n');
    expect(toYaml('hello')).toBe('hello\n');
    expect(toYaml('')).toBe('""\n');
  });

  it('quotes strings that would otherwise be read as another type or break syntax', () => {
    const cases: Record<string, string> = {
      '123': '"123"',
      '1.5': '"1.5"',
      '1e3': '"1e3"',
      '0x1F': '"0x1F"',
      true: '"true"',
      False: '"False"',
      null: '"null"',
      '~': '"~"',
      yes: '"yes"',
      No: '"No"',
      on: '"on"',
      '.inf': '".inf"',
      '2026-01-01': '"2026-01-01"',
      'a: b': '"a: b"',
      'a #b': '"a #b"',
      '- x': '"- x"',
      '? x': '"? x"',
      '*ref': '"*ref"',
      '&anchor': '"&anchor"',
      '!tag': '"!tag"',
      '@at': '"@at"',
      '%dir': '"%dir"',
      '{a}': '"{a}"',
      '[a]': '"[a]"',
      'trailing ': '"trailing "',
      ' leading': '" leading"',
      'say "hi"': '"say \\"hi\\""',
      'back\\slash': '"back\\\\slash"',
      'tab\there': '"tab\\there"',
      'http://x.y/z': '"http://x.y/z"',
      'x\u0001y': '"x\\u0001y"',
    };
    for (const [input, out] of Object.entries(cases)) expect(toYaml({ v: input })).toBe(`v: ${out}\n`);
    expect(toYaml('/v1/me')).toBe('/v1/me\n');
    expect(toYaml({ '200': 'ok', $ref: 'x' })).toBe('"200": ok\n$ref: x\n');
  });

  it('writes multi-line strings as block scalars with the right chomping', () => {
    expect(toYaml({ a: 'l1\nl2' })).toBe('a: |-\n  l1\n  l2\n');
    expect(toYaml({ a: 'l1\nl2\n' })).toBe('a: |\n  l1\n  l2\n');
    expect(toYaml({ a: 'l1\n\n' })).toBe('a: |+\n  l1\n\n');
    expect(toYaml({ a: 'l1\n\nl3' })).toBe('a: |-\n  l1\n\n  l3\n');
    expect(toYaml({ a: '  indented\nnext' })).toBe('a: |2-\n    indented\n  next\n');
    expect(toYaml({ a: ['x\ny'] })).toBe('a:\n  - |-\n    x\n    y\n');
    // not representable as a block scalar: double-quoted instead
    expect(toYaml({ a: '\nx' })).toBe('a: "\\nx"\n');
    expect(toYaml({ a: 'x\r\ny' })).toBe('a: "x\\r\\ny"\n');
    expect(toYaml({ a: 'x\ny\u0007' })).toBe('a: "x\\ny\\u0007"\n');
  });

  it('serialises nested structures and empty containers', () => {
    const v = { a: { b: [1, 'two', { c: null, d: [] }, [3, [4]], {}], e: {} }, f: [] };
    expect(toYaml(v)).toBe(
      ['a:', '  b:', '    - 1', '    - two', '    - c: null', '      d: []', '    - - 3', '      - - 4', '    - {}', '  e: {}', 'f: []', ''].join('\n'),
    );
    expect(toYaml([])).toBe('[]\n');
    expect(toYaml({})).toBe('{}\n');
    expect(toYaml([{ a: 1, b: 2 }, { a: 3 }])).toBe('- a: 1\n  b: 2\n- a: 3\n');
  });

  it('skips undefined object values, nulls undefined array items, handles Date, bigint and cycles', () => {
    expect(toYaml({ a: undefined, b: 1 })).toBe('b: 1\n');
    expect(toYaml([undefined, 1])).toBe('- null\n- 1\n');
    expect(toYaml({ d: new Date('2026-01-02T03:04:05.000Z') })).toBe('d: "2026-01-02T03:04:05.000Z"\n');
    expect(toYaml({ big: 10n })).toBe('big: "10"\n');
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => toYaml(a)).toThrow(/circular/);
    const shared = { x: 1 };
    expect(() => toYaml({ a: shared, b: shared })).not.toThrow();
  });

  it('serialises a real OpenAPI document with the expected structure', () => {
    const doc = buildOpenApi() as Record<string, any>;
    const y = toYaml(doc);
    expect(y.startsWith('openapi: "3.1.0"\n')).toBe(true);
    expect(y).toContain('\npaths:\n');
    expect(y).toMatch(/\n\s+"200":\n/); // numeric-looking response keys are quoted
    expect(y).not.toMatch(/\t/);
    expect(y.endsWith('\n')).toBe(true);
    // every operationId from the document appears exactly once as a plain value
    const ids: string[] = [];
    for (const item of Object.values(doc.paths as Record<string, Record<string, any>>)) for (const op of Object.values(item)) ids.push(op.operationId);
    expect(ids.length).toBeGreaterThan(10);
    for (const id of ids) expect(y.split(`operationId: ${id}\n`).length - 1).toBe(1);
    // line-structure sanity: indentation is always even and never jumps by more than 2 into a child
    let prev = 0;
    let inBlock = false;
    let blockIndent = 0;
    for (const line of y.split('\n')) {
      if (!line.trim()) continue;
      const ind = line.length - line.trimStart().length;
      if (inBlock && ind >= blockIndent) continue;
      inBlock = false;
      expect(ind % 2).toBe(0);
      expect(ind - prev).toBeLessThanOrEqual(4); // a '- key:' item puts its children 4 deeper
      prev = ind;
      if (/: \|[0-9+-]*$/.test(line) || /- \|[0-9+-]*$/.test(line)) {
        inBlock = true;
        blockIndent = ind + 2;
      }
    }
  });
});

/* -------------------------------------------------------------- postman */

describe('postman', () => {
  const doc = buildOpenApi() as Record<string, any>;
  const col = toPostmanCollection(doc, { name: 'BetaZen API', baseUrlVar: 'baseUrl' }) as Record<string, any>;

  const requests = (items: any[]): any[] => items.flatMap((i) => (i.item ? requests(i.item) : [i]));

  it('has the v2.1 schema, bearer auth and a prebuilt Get token request', () => {
    expect(col.info.schema).toBe('https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
    expect(col.info.name).toBe('BetaZen API');
    expect(col.auth).toEqual({ type: 'bearer', bearer: [{ key: 'token', value: '{{accessToken}}', type: 'string' }] });
    const tok = col.item[0];
    expect(tok.name).toBe('Get token');
    expect(tok.request.method).toBe('POST');
    expect(tok.request.auth).toEqual({ type: 'noauth' });
    expect(tok.request.url.raw).toBe('{{baseUrl}}/v1/auth/token');
    expect(tok.request.body.urlencoded).toEqual([
      { key: 'grant_type', value: 'client_credentials', type: 'text' },
      { key: 'client_id', value: '{{clientId}}', type: 'text' },
      { key: 'client_secret', value: '{{clientSecret}}', type: 'text' },
    ]);
    const script = tok.event[0].script.exec.join('\n');
    expect(tok.event[0].listen).toBe('test');
    expect(script).toContain('accessToken');
    expect(() => new Function('pm', script)).not.toThrow();
  });

  it('has one request per operation (the token route is replaced) grouped in a folder per tag', () => {
    const ops: { path: string; method: string; op: any }[] = [];
    for (const [path, item] of Object.entries(doc.paths as Record<string, Record<string, any>>)) for (const [method, op] of Object.entries(item)) ops.push({ path, method, op });
    const folders = col.item.slice(1);
    expect(folders.every((f: any) => Array.isArray(f.item) && f.item.length > 0)).toBe(true);
    const reqs = requests(folders);
    expect(reqs.length).toBe(ops.filter((o) => o.path !== '/v1/auth/token').length);
    for (const f of folders) {
      expect((doc.tags as { name: string }[]).map((t) => t.name)).toContain(f.name);
    }
    const byTag = new Map<string, number>();
    for (const o of ops) if (o.path !== '/v1/auth/token') byTag.set(o.op.tags[0], (byTag.get(o.op.tags[0]) ?? 0) + 1);
    for (const f of folders) expect(f.item.length).toBe(byTag.get(f.name));
  });

  it('maps path params to :var, query params disabled, bearer header, idempotency header and JSON body', () => {
    const reqs = requests(col.item.slice(1));
    let sawPath = false, sawQuery = false, sawIdem = false, sawBody = false, sawNoIdem = false;
    for (const r of reqs) {
      const rq = r.request;
      expect(rq.header.find((h: any) => h.key === 'Authorization').value).toBe('Bearer {{accessToken}}');
      expect(rq.url.raw.startsWith('{{baseUrl}}/v1/')).toBe(true);
      expect(rq.url.raw).not.toMatch(/[{]{1}(?!{)[A-Za-z]+[}](?!})/);
      for (const v of rq.url.variable ?? []) {
        sawPath = true;
        expect(rq.url.path).toContain(`:${v.key}`);
      }
      for (const q of rq.url.query ?? []) {
        sawQuery = true;
        expect(q.disabled).toBe(true);
      }
      const idem = rq.header.find((h: any) => h.key === 'Idempotency-Key');
      if (idem) {
        sawIdem = true;
        expect(idem.value).toBe('{{$guid}}');
      } else sawNoIdem = true;
      if (rq.body) {
        sawBody = true;
        expect(rq.body.mode).toBe('raw');
        expect(rq.body.options.raw.language).toBe('json');
        expect(() => JSON.parse(rq.body.raw)).not.toThrow();
        expect(rq.header.find((h: any) => h.key === 'Content-Type').value).toBe('application/json');
      }
    }
    expect(sawPath && sawQuery && sawIdem && sawBody && sawNoIdem).toBe(true);
  });

  it('puts the Idempotency-Key header exactly on x-idempotent operations', () => {
    let idemCount = 0;
    for (const item of Object.values(doc.paths as Record<string, Record<string, any>>)) for (const op of Object.values(item)) if (op['x-idempotent']) idemCount++;
    const withHeader = requests(col.item.slice(1)).filter((r) => r.request.header.some((h: any) => h.key === 'Idempotency-Key'));
    expect(withHeader.length).toBe(idemCount);
    expect(idemCount).toBeGreaterThan(0);
  });

  it('generates example bodies from the request schema (refs resolved, cycles safe)', () => {
    const root = {
      components: { schemas: { Node: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, next: { $ref: '#/components/schemas/Node' }, tags: { type: 'array', items: { type: 'string' } } } } } },
      info: { title: 't', version: '1' },
      tags: [{ name: 'T' }],
      paths: {
        '/v1/things/{thingId}': {
          post: {
            operationId: 'makeThing',
            summary: 'Make thing',
            tags: ['T'],
            parameters: [{ name: 'thingId', in: 'path', required: true, schema: { type: 'string' } }, { name: 'q', in: 'query', schema: { type: 'string' } }],
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { n: { $ref: '#/components/schemas/Node' }, kind: { enum: ['a', 'b'] }, count: { type: 'integer', minimum: 5 }, flag: { type: 'boolean' }, when: { type: 'string', format: 'date-time' }, opt: { anyOf: [{ type: 'null' }, { type: 'string', format: 'email' }] } },
                  },
                },
              },
            },
            responses: {},
            'x-idempotent': true,
          },
        },
      },
    };
    const c = toPostmanCollection(root, { name: 'x' }) as any;
    const req = c.item[1].item[0].request;
    expect(req.url.raw).toBe('{{baseUrl}}/v1/things/:thingId?q=');
    expect(JSON.parse(req.body.raw)).toEqual({
      n: { id: '00000000-0000-4000-8000-000000000000', next: null, tags: ['string'] },
      kind: 'a',
      count: 5,
      flag: false,
      when: '2026-01-01T00:00:00Z',
      opt: 'user@example.com',
    });
  });

  it('environment has placeholders only and no secret values', () => {
    const env = toPostmanEnvironment({ baseUrl: 'https://sip-api.example.com' }) as any;
    const get = (k: string) => env.values.find((v: any) => v.key === k);
    expect(get('baseUrl').value).toBe('https://sip-api.example.com');
    expect(get('clientId').value).toBe('');
    expect(get('clientSecret').value).toBe('');
    expect(get('clientSecret').type).toBe('secret');
    expect(get('accessToken').value).toBe('');
    expect(JSON.stringify(col)).not.toMatch(/"clientSecret"\s*:\s*"[^{]/);
  });
});
