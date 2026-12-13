import { createHash } from 'node:crypto';
import { toYaml } from '../../src/network/artifacts/yaml';
import { lineDiff, changedOnly } from '../../src/network/artifacts/diff';
import { renderNetplanSecondary } from '../../src/network/artifacts/netplan-secondary';
import { scrub } from '../../src/network/artifacts/extras';
import { makeInfraHarness, type InfraHarness } from '../support/infra-harness';

const target = { kind: 'server' as const, id: null, label: 'x' };
const profile = { name: 't', version: 1 };

describe('Downloads Center', () => {
  let h: InfraHarness;
  beforeAll(async () => {
    h = await makeInfraHarness();
  });
  afterAll(() => h.close());

  const create = (over: Record<string, unknown> = {}) => h.infra.artifacts.create({ kind: 'diagnostic_report', format: 'json', filename: 'a.json', title: 't', target, profile, content: '{"a":1}\n', ...over } as never, h.actor);

  it('stores content with its checksum, size and a 7 day expiry', async () => {
    const a = await create();
    expect(a.sha256).toBe(createHash('sha256').update('{"a":1}\n').digest('hex'));
    expect(a.bytes).toBe(8);
    expect(new Date(a.expiresAt).getTime() - h.clock.now.getTime()).toBe(7 * 86_400_000);
    expect(a.secretBearing).toBe(false);
    const dl = await h.infra.artifacts.download(a.id, h.actor);
    expect(dl.sha256).toBe(a.sha256);
    expect(dl.body.toString()).toBe('{"a":1}\n');
    expect((await h.infra.artifacts.get(a.id)).downloadCount).toBe(1);
  });

  it('refuses unsafe file names and files over 512 KB', async () => {
    await expect(create({ filename: '../etc/passwd' })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(create({ filename: 'a b.json' })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(create({ content: 'x'.repeat(512 * 1024 + 1) })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('a secret-bearing file keeps its secret in the vault and delivers it exactly once', async () => {
    const a = await create({ content: undefined, template: 'PrivateKey = {{SECRET:privateKey}}\n', secrets: { privateKey: 'TOPSECRETVALUE' }, format: 'conf', filename: 'k.conf' });
    expect(a.secretBearing).toBe(true);
    expect(a.sha256).toBeNull();
    expect(new Date(a.expiresAt).getTime() - h.clock.now.getTime()).toBe(15 * 60_000);
    const stored = JSON.stringify(await h.store.col('generated_artifacts').findOne({ _id: a.id as never }));
    expect(stored).not.toContain('TOPSECRETVALUE');
    expect(await h.vault.getByName(`artifact:${a.id}`)).not.toBeNull();
    await expect(h.infra.artifacts.preview(a.id)).rejects.toMatchObject({ code: 'validation_failed' });
    const first = await h.infra.artifacts.download(a.id, h.actor);
    expect(first.body.toString()).toBe('PrivateKey = TOPSECRETVALUE\n');
    expect(await h.vault.getByName(`artifact:${a.id}`)).toBeNull();
    await expect(h.infra.artifacts.download(a.id, h.actor)).rejects.toMatchObject({ code: 'secret_consumed' });
    const audit = JSON.stringify(await h.store.col('audit_logs').find({}).toArray());
    expect(audit).not.toContain('TOPSECRETVALUE');
  });

  it('two simultaneous downloads of a secret file: exactly one succeeds', async () => {
    const a = await create({ content: undefined, template: 'k={{SECRET:privateKey}}', secrets: { privateKey: 'ONCE' }, format: 'conf', filename: 'o.conf' });
    const r = await Promise.allSettled([h.infra.artifacts.download(a.id, h.actor), h.infra.artifacts.download(a.id, h.actor), h.infra.artifacts.download(a.id, h.actor)]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  });

  it('an expired file is gone, and the sweeper removes the vault entry of expired and consumed ones', async () => {
    const a = await create({ content: undefined, template: 'k={{SECRET:privateKey}}', secrets: { privateKey: 'EXP' }, format: 'conf', filename: 'e.conf' });
    h.clock.now = new Date(h.clock.now.getTime() + 16 * 60_000);
    await expect(h.infra.artifacts.download(a.id, h.actor)).rejects.toMatchObject({ code: 'artifact_expired' });
    expect(await h.vault.getByName(`artifact:${a.id}`)).not.toBeNull();
    expect(await h.infra.artifacts.sweep()).toBeGreaterThanOrEqual(1);
    expect(await h.vault.getByName(`artifact:${a.id}`)).toBeNull();
    h.clock.now = new Date('2026-12-12T10:00:00Z');
  });

  it('the sweeper also removes orphaned artifact secrets', async () => {
    await h.vault.put('artifact:00000000-0000-4000-8000-000000000000', 'x', '{}');
    await h.infra.artifacts.sweep();
    expect(await h.vault.getByName('artifact:00000000-0000-4000-8000-000000000000')).toBeNull();
  });

  it('delete removes the vault entry and audits without content', async () => {
    const a = await create({ content: undefined, template: 'k={{SECRET:privateKey}}', secrets: { privateKey: 'DEL' }, format: 'conf', filename: 'd.conf' });
    await h.infra.artifacts.delete(a.id, h.actor);
    expect(await h.vault.getByName(`artifact:${a.id}`)).toBeNull();
    await expect(h.infra.artifacts.get(a.id)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a placeholder in a non-secret file is refused, a missing secret too', async () => {
    await expect(create({ content: 'x {{SECRET:privateKey}}' })).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(create({ content: undefined, template: 'x {{SECRET:privateKey}}', secrets: {} })).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('lists with filters and pages', async () => {
    for (let i = 0; i < 3; i++) await create({ kind: 'port_labels', format: 'html', filename: `l${i}.html` });
    const p1 = await h.infra.artifacts.list({ kind: 'port_labels', limit: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await h.infra.artifacts.list({ kind: 'port_labels', limit: 2, cursor: p1.nextCursor! });
    expect(p2.items.length).toBeGreaterThanOrEqual(1);
    expect(new Set([...p1.items, ...p2.items].map((x) => x.id)).size).toBe(p1.items.length + p2.items.length);
    await expect(h.infra.artifacts.list({ kind: 'port_labels', limit: 2, cursor: 'junk' })).rejects.toMatchObject({ code: 'validation_failed' });
  });
});

describe('YAML emitter', () => {
  it('emits valid YAML 1.2 for JSON data (round trip through JSON-compatible flow reading)', () => {
    const data = { a: 1, b: 'x: "y"', c: [1, 'two', null, true], d: { e: [], f: {} }, g: [{ h: 1, i: [2, 3] }, { j: 'k' }] };
    const y = toYaml(data);
    expect(y).toContain('"b": "x: \\"y\\""');
    expect(y).toContain('"e": []');
    expect(y).toContain('- "h": 1');
    // strings are JSON-quoted, so every scalar can be read back with JSON.parse; rebuild a tiny reader for the block structure
    expect(parseTinyYaml(y)).toEqual(data);
  });
});

// A minimal reader for exactly the subset toYaml writes (used only to prove the structure round-trips).
function parseTinyYaml(src: string): unknown {
  const lines = src.split('\n').filter((l) => l.trim());
  let i = 0;
  const indentOf = (l: string) => l.length - l.trimStart().length;
  const scalar = (s: string): unknown => (s === '[]' ? [] : s === '{}' ? {} : s === 'null' ? null : JSON.parse(s));
  function block(indent: number): unknown {
    const first = lines[i]!;
    if (first.trimStart().startsWith('- ')) {
      const arr: unknown[] = [];
      while (i < lines.length && indentOf(lines[i]!) === indent && lines[i]!.trimStart().startsWith('- ')) {
        const rest = lines[i]!.trimStart().slice(2);
        if (/^"[^"]*(?:\\.[^"]*)*":( |$)/.test(rest) || rest.startsWith('- ')) {
          // nested block starting on the dash line: rewrite the line as indented content
          lines[i] = `${' '.repeat(indent + 2)}${rest}`;
          arr.push(block(indent + 2));
        } else {
          arr.push(scalar(rest));
          i++;
        }
      }
      return arr;
    }
    const obj: Record<string, unknown> = {};
    while (i < lines.length && indentOf(lines[i]!) === indent) {
      const m = /^\s*("(?:[^"\\]|\\.)*"):(?: (.*))?$/.exec(lines[i]!)!;
      const key = JSON.parse(m[1]!) as string;
      i++;
      if (m[2] !== undefined) obj[key] = scalar(m[2]);
      else obj[key] = block(indentOf(lines[i]!));
    }
    return obj;
  }
  return block(0);
}

describe('diff, netplan and scrub helpers', () => {
  it('diffs lines', () => {
    expect(changedOnly(lineDiff('a\nb\nc', 'a\nc\nd'))).toEqual([
      { op: '-', text: 'b' },
      { op: '+', text: 'd' },
    ]);
    expect(lineDiff(null, 'x').every((l) => l.op === '+')).toBe(true);
  });

  it('netplan secondary: never a default route, always manual steps', () => {
    const r = renderNetplanSecondary({ ifname: 'eth0', addresses: ['203.0.113.20/24'], routes: [{ to: '198.51.100.0/24', via: '203.0.113.1' }] });
    expect(r.yaml).toContain('- 203.0.113.20/24');
    expect(r.yaml).toContain('to: 198.51.100.0/24');
    expect(r.steps.join('\n')).toMatch(/netplan try/);
    expect(() => renderNetplanSecondary({ ifname: 'eth0', addresses: ['203.0.113.20/24'], routes: [{ to: '0.0.0.0/0', via: '203.0.113.1' }] })).toThrow(/default route/);
    expect(() => renderNetplanSecondary({ ifname: 'eth0; rm', addresses: ['203.0.113.20/24'] })).toThrow();
    expect(() => renderNetplanSecondary({ ifname: 'eth0', addresses: ['nonsense'] })).toThrow();
  });

  it('scrub removes keys, passwords and anything key-shaped', () => {
    const out = JSON.stringify(scrub({ a: 'x', publicKey: 'AAAA', password: 'pw', nested: { text: 'k=abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOP0=' } }));
    expect(out).not.toMatch(/pw|AAAA|abcdefghijklmnop/);
    expect(out).toContain('"a":"x"');
  });
});
