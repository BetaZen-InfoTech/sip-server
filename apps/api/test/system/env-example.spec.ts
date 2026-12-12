import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..', '..', '..');
const keysOf = (t: string) => [...t.matchAll(/^(?:#\s*)?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]!);

describe('.env.example', () => {
  const example = readFileSync(join(root, '.env.example'), 'utf8');
  const config = readFileSync(join(__dirname, '..', '..', 'src', 'config.ts'), 'utf8');
  const schemaKeys = [...config.matchAll(/^\s{2}([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]!);

  it('lists every key the config schema reads', () => {
    const have = new Set(keysOf(example));
    expect(schemaKeys.length).toBeGreaterThan(10);
    expect(schemaKeys.filter((k) => !have.has(k))).toEqual([]);
  });

  it('contains placeholders only, no real secrets', () => {
    expect(example).toContain('CHANGE_ME');
    expect(example).not.toMatch(/-----BEGIN/);
    expect(example).toMatch(/\/etc\/betazen-sip\/api\.env/);
  });

  it('CI workflow exists with read-only permissions', () => {
    const ci = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8');
    expect(ci).toMatch(/permissions:\s*\n\s+contents: read/);
  });
});
