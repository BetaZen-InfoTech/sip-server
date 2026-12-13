import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createAdminApp } from '../../src/http/admin-app';
import { assertIfMatch, isIdempotentRoute } from '../../src/http/admin-idempotency';
import { totpAt } from '../../src/security/totp';
import { makeV1Harness, type V1Harness } from '../support/app-harness';

const P = '/admin/v1';

describe('Command Center and admin API contract (UI-14, API-02, API-03)', () => {
  let h: V1Harness;
  let admin: INestApplication;
  let session = '';
  let csrf = '';
  const a = () => request(admin.getHttpServer());
  const auth = (r: request.Test) => r.set('Cookie', `__Host-bz_session=${session}; __Host-bz_csrf=${csrf}`).set('X-CSRF-Token', csrf);

  beforeEach(async () => {
    h = await makeV1Harness();
    admin = await createAdminApp(h.ctx, { logger: false, authRatePerMinute: 1000 });
    const { token } = await h.ctx.auth.issueConsoleToken('enrollment');
    const begun = await a().post(`${P}/enrollment/begin`).send({ token }).expect(200);
    const now = new Date(Date.now() + 31_000);
    const done = await a().post(`${P}/enrollment/complete`).send({ token, email: 'owner@example.com', password: 'Correct-Horse-Battery-Staple-42', totpCode: totpAt(begun.body.totpSecret, now) }).expect(200);
    for (const raw of done.headers['set-cookie'] as unknown as string[]) {
      const [pair] = raw.split(';');
      const [k, v] = [pair!.slice(0, pair!.indexOf('=')), decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1))];
      if (k === '__Host-bz_session') session = v;
      if (k === '__Host-bz_csrf') csrf = v;
    }
  });
  afterEach(async () => {
    await admin.close();
    await h.closeAll();
  });

  it('every new route needs an owner session', async () => {
    for (const p of ['/openapi.json', '/operations/catalog', '/operations/runs', '/operations/manual-commands', '/jobs', '/jobs/00000000-0000-4000-8000-000000000000/events', '/jobs/00000000-0000-4000-8000-000000000000/audit']) {
      await a().get(`${P}${p}`).expect(401);
    }
  });

  it('lists jobs with filters and a cursor, with labels from the registry', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await auth(a().post(`${P}/tls/inspect`)).send({}).expect(202);
      expect(r.body.job.label).toBe('Certificate inventory');
      await h.ctx.jobs.waitFor(r.body.job.id);
    }
    const p1 = await auth(a().get(`${P}/jobs?limit=2`)).expect(200);
    expect(p1.body.jobs.length).toBe(2);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await auth(a().get(`${P}/jobs?limit=2&cursor=${p1.body.nextCursor}`)).expect(200);
    expect(p2.body.jobs.length).toBe(1);
    expect(p2.body.nextCursor).toBeNull();
    expect(new Set([...p1.body.jobs, ...p2.body.jobs].map((j: { id: string }) => j.id)).size).toBe(3);
    expect((await auth(a().get(`${P}/jobs?op=tls.status&status=failed`)).expect(200)).body.jobs.length).toBe(3);
    expect((await auth(a().get(`${P}/jobs?op=backup.`)).expect(200)).body.jobs.length).toBe(0);
    expect((await auth(a().get(`${P}/jobs?status=succeeded`)).expect(200)).body.jobs.length).toBe(0);
    await auth(a().get(`${P}/jobs?status=bogus`)).expect(422);
    await auth(a().get(`${P}/jobs?cursor=zzzz`)).expect(422);
    // The old call without parameters still works.
    expect((await auth(a().get(`${P}/jobs`)).expect(200)).body.jobs.length).toBe(3);
  });

  it('links a job to its audit entries', async () => {
    const r = await auth(a().post(`${P}/tls/inspect`)).send({}).expect(202);
    await h.ctx.jobs.waitFor(r.body.job.id);
    const rows = await auth(a().get(`${P}/jobs/${r.body.job.id}/audit`)).expect(200);
    expect(rows.body.entries.map((e: { action: string }) => e.action)).toEqual(['job.requested', 'job.finished']);
    await auth(a().get(`${P}/jobs/not-a-uuid/audit`)).expect(404);
  });

  it('streams a finished job as server-sent events and ends', async () => {
    const r = await auth(a().post(`${P}/tls/inspect`)).send({}).expect(202);
    const job = await h.ctx.jobs.waitFor(r.body.job.id);
    const s = await auth(a().get(`${P}/jobs/${job._id}/events`)).buffer(true).parse((res, cb) => {
      let t = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (t += c));
      res.on('end', () => cb(null, t));
    }).expect(200);
    expect(s.headers['content-type']).toContain('text/event-stream');
    const text = String(s.body);
    expect(text).toContain('event: status');
    expect(text).toMatch(/event: end\ndata: \{"status":"failed"/);
    await auth(a().get(`${P}/jobs/00000000-0000-4000-8000-000000000000/events`)).expect(404);
    await auth(a().get(`${P}/jobs/not-a-uuid/events`)).expect(404);
  });

  it('serves the operation catalog, the combined runs and the manual commands (data only)', async () => {
    const cat = await auth(a().get(`${P}/operations/catalog`)).expect(200);
    expect(cat.body.operations.find((o: { op: string }) => o.op === 'backup.start')).toMatchObject({ label: 'Create a backup' });
    const runs = await auth(a().get(`${P}/operations/runs`)).expect(200);
    expect(runs.body.runs).toEqual([]);
    await auth(a().get(`${P}/operations/runs?kind=bogus`)).expect(422);
    const m = await auth(a().get(`${P}/operations/manual-commands`)).expect(200);
    expect(m.body.commands.length).toBeGreaterThan(15);
    for (const c of m.body.commands) {
      expect(c.command).toBeTruthy();
      expect(c.expected).toBeTruthy();
      expect(['read_only', 'changes_state', 'disruptive']).toContain(c.risk);
    }
    expect(JSON.stringify(m.body)).not.toMatch(/password=|secret=|BEGIN [A-Z ]*PRIVATE/i);
  });

  it('Idempotency-Key replays the first response and starts no second job', async () => {
    const key = 'abcd1234-efgh-5678';
    const first = await auth(a().post(`${P}/tls/inspect`)).set('Idempotency-Key', key).send({}).expect(202);
    const second = await auth(a().post(`${P}/tls/inspect`)).set('Idempotency-Key', key).send({}).expect(202);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.job.id).toBe(first.body.job.id);
    await h.ctx.jobs.waitFor(first.body.job.id);
    expect(await h.ctx.store.col('privileged_jobs').countDocuments()).toBe(1);
    // The same key for a different request is refused.
    const other = await auth(a().post(`${P}/tls/deactivate`)).set('Idempotency-Key', key).send({}).expect(422);
    expect(other.body.error.code).toBe('idempotency_key_reused');
    await auth(a().post(`${P}/tls/inspect`)).set('Idempotency-Key', 'short').send({}).expect(422);
    // Without a key every call runs, as before.
    const again = await auth(a().post(`${P}/tls/inspect`)).send({}).expect(202);
    expect(again.body.job.id).not.toBe(first.body.job.id);
  });

  it('a failed request does not burn its Idempotency-Key', async () => {
    const key = 'retry-key-0001';
    await auth(a().post(`${P}/tls/activate`)).set('Idempotency-Key', key).send({ staging: true }).expect(409); // no domain settings yet
    expect(await h.ctx.store.col('idempotency_keys').countDocuments()).toBe(0);
  });

  it('If-Match guards configuration apply with an ETag from the set', async () => {
    const got = await auth(a().get(`${P}/config/sets/asterisk.generated`)).expect(200);
    expect(got.headers.etag).toBe('"cfg-asterisk-0"');
    const stale = await auth(a().post(`${P}/config/sets/asterisk.generated/apply`)).set('If-Match', '"cfg-asterisk-41"').send({}).expect(412);
    expect(stale.body.error.code).toBe('precondition_failed');
    expect(stale.body.error.currentEtag).toBe('"cfg-asterisk-0"');
    expect(await h.ctx.store.col('privileged_jobs').countDocuments()).toBe(0);
  });

  it('assertIfMatch and the route list behave as documented', () => {
    expect(() => assertIfMatch(undefined, '"x"')).not.toThrow();
    expect(() => assertIfMatch('"x"', '"x"')).not.toThrow();
    expect(() => assertIfMatch('W/"x", "y"', '"x"')).not.toThrow();
    expect(() => assertIfMatch('*', '"x"')).not.toThrow();
    expect(() => assertIfMatch('"y"', '"x"')).toThrow(/changed since/);
    expect(() => assertIfMatch('"y"', null)).toThrow();
    expect(isIdempotentRoute('POST', '/admin/v1/tls/activate')).toBe(true);
    expect(isIdempotentRoute('POST', '/admin/v1/config/secrets/rotate')).toBe(true);
    expect(isIdempotentRoute('POST', '/admin/v1/config/vault/key')).toBe(true);
    expect(isIdempotentRoute('POST', '/admin/v1/backups/abc/restore')).toBe(true);
    expect(isIdempotentRoute('POST', '/admin/v1/auth/login')).toBe(false);
    expect(isIdempotentRoute('GET', '/admin/v1/tls/activate')).toBe(false);
  });

  it('serves the admin OpenAPI document, generated from the live routes and zod schemas', async () => {
    const r = await auth(a().get(`${P}/openapi.json`)).expect(200);
    expect(r.body.openapi).toBe('3.1.0');
    expect(Object.keys(r.body.paths).length).toBeGreaterThan(100);
    const activate = r.body.paths['/tls/activate'].post;
    expect(activate['x-step-up']).toBe(true);
    expect(activate['x-idempotent']).toBe(true);
    expect(activate.requestBody.content['application/json'].schema.properties.staging.type).toBe('boolean');
    expect(r.body.paths['/jobs'].get.parameters.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(['op', 'status', 'from', 'to', 'cursor', 'limit']));
    expect(r.body.paths['/jobs/{id}/events'].get).toBeDefined();
    expect(r.body.paths['/config/sets/{id}/apply'].post.parameters.map((p: { name: string }) => p.name)).toEqual(expect.arrayContaining(['If-Match', 'Idempotency-Key']));
    expect(r.body.paths['/health'].get.security).toEqual([]);
    expect(JSON.stringify(r.body)).not.toMatch(/Correct-Horse|totpSecret/);
  });
});
