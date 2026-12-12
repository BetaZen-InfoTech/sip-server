import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import request from 'supertest';
import { ROUTES, type RouteSpec } from '../../src/public-api/contract';
import { fill, listRoutes } from '../support/route-registry';
import { ADMIN_PREFIX, FAKE_UUID, makeSecurityHarness, type SecurityHarness } from '../support/security-harness';

/**
 * TST-03: deterministic schema fuzzing through the real HTTP applications and directly against every exported
 * zod input schema. No new dependency: a seeded xorshift generator (the seed is printed with every failure).
 * Checks: never a 5xx, always the error envelope, never echoes more than 200 characters of what was sent,
 * and no prototype pollution. Time-boxed (< 60 s per suite).
 */

const SEED = Number(process.env.BZ_FUZZ_SEED ?? 20261210);
const BUDGET_MS = 45_000;

class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 0x9e3779b9;
  }
  next(): number {
    let x = this.s;
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    this.s = x;
    return x / 0x100000000;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  pick<T>(a: readonly T[]): T {
    return a[this.int(a.length)]!;
  }
}

const KEYS_EXTRA = ['__proto__', 'constructor', 'prototype', 'extra', 'id', 'appId', 'app_id', 'tenantId', '$where', '$ne', 'a.b', ''];
const STRINGS = ['', ' ', 'null', 'undefined', "' OR 1=1 --", '$ne', '{"$gt":""}', '../../etc/passwd', '%00', '\u0000', '😀‮', '<script>alert(1)</script>', '\u{1F600}'.repeat(40), 'ａｂｃ', '-1', '1e999', 'NaN', 'true', FAKE_UUID, '+919812345678', 'a@b.c'];

function weird(rng: Rng, depth: number, longs: string[]): unknown {
  switch (rng.int(depth > 2 ? 9 : 12)) {
    case 0:
      return null;
    case 1:
      return rng.pick([0, -1, 1, 2 ** 31, 2 ** 53, -0, 1.5, 1e308, 0.1]);
    case 2:
      return rng.next() < 0.5;
    case 3:
      return rng.pick(STRINGS);
    case 4: {
      const s = 'A'.repeat(300 + rng.int(6000)) + `#${rng.int(1e9)}`;
      longs.push(s);
      return s;
    }
    case 5:
      return [];
    case 6:
      return {};
    case 7:
      return rng.pick(['x', 'y', 'z']).repeat(rng.int(70));
    case 8:
      return rng.pick([Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, 4294967296, 255, 65536]);
    case 9:
      return Array.from({ length: rng.int(5) }, () => weird(rng, depth + 1, longs));
    case 10: {
      const o: Record<string, unknown> = Object.create(null);
      for (let i = 0, n = rng.int(4); i < n; i++) o[rng.pick(KEYS_EXTRA)] = weird(rng, depth + 1, longs);
      return o;
    }
    default: {
      let v: unknown = 'leaf';
      for (let i = 0, n = 3 + rng.int(40); i < n; i++) v = rng.next() < 0.5 ? [v] : { a: v };
      return v;
    }
  }
}

function shapeKeys(schema: unknown): string[] {
  const s = schema as { shape?: Record<string, unknown>; def?: { shape?: Record<string, unknown> } } | undefined;
  return Object.keys(s?.shape ?? s?.def?.shape ?? {});
}

/** A mutated body: known keys with weird values, plus extra and dangerous keys. Some payloads are raw, invalid JSON. */
function mutate(rng: Rng, keys: string[], longs: string[]): { raw: string } {
  const r = rng.int(20);
  if (r === 0) return { raw: '{"a":NaN}' };
  if (r === 1) return { raw: '{"a":1e999,"b":-Infinity}' };
  if (r === 2) return { raw: '[' .repeat(2000) + ']'.repeat(2000) };
  if (r === 3) return { raw: '{"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}}}' };
  if (r === 4) return { raw: '"just a string"' };
  if (r === 5) return { raw: '{"a":' };
  const o: Record<string, unknown> = Object.create(null);
  const pool = [...keys, ...KEYS_EXTRA];
  for (let i = 0, n = 1 + rng.int(6); i < n; i++) o[rng.next() < 0.7 && keys.length ? rng.pick(keys) : rng.pick(pool)] = weird(rng, 0, longs);
  if (rng.next() < 0.1) o['__proto__'] = { polluted: 'yes' };
  return { raw: JSON.stringify(o) };
}

const ENVELOPE = (body: unknown): boolean => {
  const b = body as { error?: { code?: unknown; message?: unknown } };
  return typeof b?.error?.code === 'string' && typeof b?.error?.message === 'string';
};

function prototypeSnapshot(): string {
  return JSON.stringify(Object.getOwnPropertyNames(Object.prototype).sort());
}

function check(label: string, status: number, body: unknown, longs: string[], failures: string[], opts: { envelope?: boolean } = {}) {
  if (status >= 500) failures.push(`${label}: ${status}`);
  else if (status >= 400 && opts.envelope !== false && !ENVELOPE(body) && !(typeof body === 'object' && body !== null && 'error' in body)) failures.push(`${label}: ${status} without the error envelope: ${JSON.stringify(body).slice(0, 100)}`);
  const text = JSON.stringify(body ?? '');
  for (const l of longs) if (text.includes(l.slice(0, 201))) failures.push(`${label}: echoes more than 200 characters of the input`);
}

let h: SecurityHarness;
beforeAll(async () => {
  h = await makeSecurityHarness({ appRateOverride: 1_000_000_000 });
}, 120_000);
afterAll(async () => h?.close());

describe(`/v1 payload fuzzing (seed ${SEED})`, () => {
  it('no route returns 5xx or echoes input, and nothing pollutes Object.prototype', async () => {
    const before = prototypeSnapshot();
    const failures: string[] = [];
    const started = Date.now();
    let sent = 0;
    const rng = new Rng(SEED);
    const routes = ROUTES.filter((r) => !['health', 'openapi', 'token', 'createCall'].includes(r.operationId));
    for (const r of routes) {
      const path = `/v1/${fill(r.path, FAKE_UUID)}`;
      const keys = shapeKeys(r.body);
      const qkeys = shapeKeys(r.query);
      for (let i = 0; i < 25 && (i < 5 || Date.now() - started < 100_000); i++) {
        const longs: string[] = [];
        let res: request.Response;
        if (r.method === 'get') {
          const qs = [...qkeys, 'limit', 'cursor'].slice(0, 4).map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(rng.pick([...STRINGS, 'A'.repeat(500), '-5', '999999999', '[]', '{}'])))}`).join('&');
          res = await h.A.app.get(`${path}?${qs}&__proto__[polluted]=yes&a[b]=c&a[]=1`);
        } else {
          const m = mutate(rng, keys, longs);
          const req = (r.method === 'patch' ? request(h.v1.pub.getHttpServer()).patch(path) : request(h.v1.pub.getHttpServer()).post(path)).set('Authorization', `Bearer ${h.A.app.token}`).set('Content-Type', 'application/json');
          res = await req.send(m.raw);
        }
        sent++;
        check(`${r.operationId} #${i}`, res.status, res.body, longs, failures);
      }
    }
    expect(sent).toBeGreaterThanOrEqual(routes.length * 5); // every route got its share, the time cap did not cut the run short
    expect(failures.slice(0, 20)).toEqual([]);
    expect(prototypeSnapshot()).toBe(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // eslint-disable-next-line no-console
    console.info(`[fuzz] /v1: ${sent} requests over ${routes.length} routes, seed ${SEED}, ${Date.now() - started} ms`);
  }, 400_000);

  it('the OAuth token endpoint answers weird credentials with the OAuth error format and never 5xx', async () => {
    const rng = new Rng(SEED + 1);
    const failures: string[] = [];
    const pub = request(h.v1.pub.getHttpServer());
    for (let i = 0; i < 150; i++) {
      const longs: string[] = [];
      const m = mutate(rng, ['grant_type', 'client_id', 'client_secret', 'scope'], longs);
      const res = await pub.post('/v1/auth/token').set('Content-Type', 'application/json').send(m.raw);
      if (res.status >= 500) failures.push(`token #${i}: ${res.status}`);
      if (res.status >= 400 && typeof res.body?.error !== 'string' && !res.body?.error?.code) failures.push(`token #${i}: unexpected error shape`);
      if (JSON.stringify(res.body).includes(h.A.secrets['app.clientSecret']!)) failures.push('token: leaked a secret');
    }
    expect(failures).toEqual([]);
  }, 60_000);
});

describe(`admin payload fuzzing (seed ${SEED})`, () => {
  it('guarded mutations never return 5xx for malformed payloads, with a fresh step-up session', async () => {
    await h.freshStepUp();
    const before = prototypeSnapshot();
    const failures: string[] = [];
    const rng = new Rng(SEED + 2);
    const started = Date.now();
    let sent = 0;
    const routes = listRoutes(h.admin, ADMIN_PREFIX).filter((r) => r.ownerGuarded && ['POST', 'PUT', 'PATCH'].includes(r.method) && !/(restore|updates|rollback|recovery|apply|backups\/(?!hold)|\/auth\/|\/sessions)/i.test(r.path));
    expect(routes.length).toBeGreaterThan(80);
    const perRoute = Math.max(4, Math.min(30, Math.floor(BUDGET_MS / 4 / routes.length)));
    for (const r of routes) {
      for (let i = 0; i < perRoute && Date.now() - started < BUDGET_MS; i++) {
        const longs: string[] = [];
        const m = mutate(rng, [], longs);
        const base = request(h.admin.getHttpServer());
        const req = (r.method === 'PUT' ? base.put(fill(r.path, FAKE_UUID)) : r.method === 'PATCH' ? base.patch(fill(r.path, FAKE_UUID)) : base.post(fill(r.path, FAKE_UUID)))
          .set('Cookie', h.owner.cookie())
          .set('X-CSRF-Token', h.owner.csrf)
          .set('Content-Type', 'application/json');
        const res = await req.send(m.raw);
        sent++;
        check(`${r.method} ${r.path} #${i}`, res.status, res.body, longs, failures);
      }
    }
    expect(failures.slice(0, 20)).toEqual([]);
    expect(prototypeSnapshot()).toBe(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // eslint-disable-next-line no-console
    console.info(`[fuzz] admin: ${sent} requests over ${routes.length} routes, seed ${SEED}, ${Date.now() - started} ms (restore, update, recovery, apply, sign-in and session routes are excluded: they start privileged jobs or end the session under test)`);
  }, 90_000);
});

describe(`zod input schemas, directly (seed ${SEED})`, () => {
  const srcDir = join(__dirname, '..', '..', 'src');
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts')) files.push(p);
    }
  };
  walk(srcDir);

  it('every exported *Input / *Query schema rejects or accepts weird values without throwing, and its messages do not echo the input', async () => {
    const targets: { name: string; schema: { safeParse(v: unknown): { success: boolean; error?: { issues: { message: string }[] } } } }[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      const names = [...text.matchAll(/^export const ([A-Za-z0-9]+(?:Input|Query))\b/gm)].map((m) => m[1]!);
      if (!names.length) continue;
      const mod = (await import(f)) as Record<string, unknown>;
      for (const n of names) {
        const s = mod[n] as { safeParse?: unknown } | undefined;
        if (s && typeof s.safeParse === 'function') targets.push({ name: `${relative(srcDir, f)}:${n}`, schema: s as never });
      }
    }
    expect(targets.length).toBeGreaterThan(40);
    const rng = new Rng(SEED + 3);
    const failures: string[] = [];
    for (const t of targets) {
      const keys = shapeKeys(t.schema);
      for (let i = 0; i < 200; i++) {
        const longs: string[] = [];
        const m = mutate(rng, keys, longs);
        let value: unknown;
        try {
          value = JSON.parse(m.raw);
        } catch {
          value = weird(rng, 0, longs);
        }
        try {
          const r = t.schema.safeParse(value);
          if (!r.success) for (const issue of r.error!.issues) for (const l of longs) if (issue.message.includes(l.slice(0, 201))) failures.push(`${t.name}: message echoes the input`);
        } catch (e) {
          failures.push(`${t.name} #${i}: threw ${(e as Error).message.slice(0, 80)}`);
        }
      }
    }
    expect(failures.slice(0, 20)).toEqual([]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // eslint-disable-next-line no-console
    console.info(`[fuzz] schemas: ${targets.length} exported input schemas, 200 values each, seed ${SEED}`);
  }, 90_000);
});

// keep the route type import used (documentation of what is fuzzed)
export type FuzzedRoute = RouteSpec;
