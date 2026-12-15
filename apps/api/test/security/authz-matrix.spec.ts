import request from 'supertest';
import { ROUTES, type RouteSpec } from '../../src/public-api/contract';
import { listRoutes, fill, type RegisteredRoute } from '../support/route-registry';
import { ADMIN_PREFIX, FAKE_UUID, makeSecurityHarness, type SecurityHarness, type SeededApp } from '../support/security-harness';

/**
 * TST-01: the authorisation matrix, generated from the routes the applications really register.
 *  - admin: every route is owner-guarded (cookie, CSRF on mutations, fresh MFA for @RequireStepUp) or on the public allow-list;
 *  - /v1: every route needs a token, the scope of its route spec, and an application only reaches its own data.
 * A route that is neither allow-listed nor guarded fails the suite, so Phase 11 and later routes are covered automatically.
 */

/** Admin routes that are reachable without a session by design (login steps, enrollment, health). */
const PUBLIC_ADMIN: ReadonlySet<string> = new Set([
  'GET /admin/v1/health',
  'GET /admin/v1/auth/state',
  'POST /admin/v1/enrollment/begin',
  'POST /admin/v1/enrollment/complete',
  'POST /admin/v1/auth/login',
  'POST /admin/v1/auth/possession',
  'POST /admin/v1/auth/second-factor',
  'POST /admin/v1/auth/resend',
  // Phase 15: assertion options for a pending login challenge (challenge-token bound, rate limited, like the other challenge steps).
  'POST /admin/v1/auth/webauthn/options',
]);

/** /v1 operations that do not need a bearer token. */
const PUBLIC_V1: ReadonlySet<string> = new Set(['health', 'token', 'openapi']);

/**
 * /v1 operations opened with a plain GET and a short-lived access token in the query (`?t=`), not with a bearer token: a media
 * player cannot send an Authorization header. They must still refuse a request without the token and one with a wrong token.
 */
const TOKEN_IN_QUERY: ReadonlySet<string> = new Set(['getRecordingAudio']);

/** Operations whose isolation check cannot be run here, with the written reason (the suite prints them). */
const KNOWN_EXCEPTIONS: Record<string, string> = {
  getStatement: 'a usage statement exists only for a closed billing month with rated usage; the lookup is filtered by application id in billing/invoice.service.ts (code review), not exercised here',
};

/** Runs fn for every item, a few at a time: the matrices send several hundred requests. */
async function inBatches<T>(items: T[], fn: (item: T) => Promise<void>, size = 8): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

let h: SecurityHarness;
beforeAll(async () => {
  h = await makeSecurityHarness();
}, 120_000);
afterAll(async () => h?.close());

describe('admin API: every route is guarded', () => {
  let routes: RegisteredRoute[];
  beforeAll(() => {
    routes = listRoutes(h.admin, ADMIN_PREFIX);
  });

  it('registers a plausible number of routes and every unguarded one is on the allow-list', () => {
    expect(routes.length).toBeGreaterThan(150);
    const open = routes.filter((r) => !r.ownerGuarded).map((r) => `${r.method} ${r.path}`);
    expect(open.filter((k) => !PUBLIC_ADMIN.has(k))).toEqual([]); // a new route without OwnerSessionGuard fails here
    // the allow-list does not rot: every entry still exists
    for (const k of PUBLIC_ADMIN) expect(open).toContain(k);
  });

  it('no cookie -> 401, a forged cookie -> 401', async () => {
    const failures: string[] = [];
    await inBatches(routes.filter((x) => x.ownerGuarded), async (r) => {
      const path = fill(r.path, FAKE_UUID);
      const none = await send(h.a(), r.method, path);
      if (none.status !== 401) failures.push(`${r.method} ${r.path}: no cookie -> ${none.status}`);
      const forged = await send(h.a(), r.method, path).set('Cookie', '__Host-bz_session=forged-session-token; __Host-bz_csrf=forged');
      if (forged.status !== 401) failures.push(`${r.method} ${r.path}: forged cookie -> ${forged.status}`);
    });
    expect(failures).toEqual([]);
  }, 180_000);

  it('a valid session without the CSRF header is refused on every mutation, and reads need no CSRF header', async () => {
    const failures: string[] = [];
    await inBatches(routes.filter((x) => x.ownerGuarded && x.method !== 'GET'), async (r) => {
      const res = await send(h.a(), r.method, fill(r.path, FAKE_UUID)).set('Cookie', h.owner.cookie());
      if (res.status !== 403 || res.body?.error?.code !== 'csrf_failed') failures.push(`${r.method} ${r.path}: ${res.status} ${res.body?.error?.code}`);
      const wrong = await send(h.a(), r.method, fill(r.path, FAKE_UUID)).set('Cookie', h.owner.cookie()).set('X-CSRF-Token', 'x'.repeat(43));
      if (wrong.status !== 403) failures.push(`${r.method} ${r.path}: wrong CSRF -> ${wrong.status}`);
    });
    expect(failures).toEqual([]);
  }, 180_000);

  it('critical routes need a fresh step-up (older than 5 minutes -> 403 step_up_required) and mutations carry it', async () => {
    const critical = routes.filter((x) => x.ownerGuarded && x.stepUp);
    expect(critical.length).toBeGreaterThan(40);
    await h.staleStepUp();
    const failures: string[] = [];
    for (const r of critical) {
      const res = await h.owner.auth(send(h.a(), r.method, fill(r.path, FAKE_UUID)));
      if (res.status !== 403 || res.body?.error?.code !== 'step_up_required') failures.push(`${r.method} ${r.path}: ${res.status} ${res.body?.error?.code}`);
    }
    expect(failures).toEqual([]);
    await h.freshStepUp();
    // fresh MFA: the same call passes the guard (it may fail later with a validation or not-found error, never 401/403)
    const sample = critical[0]!;
    const ok = await h.owner.auth(send(h.a(), sample.method, fill(sample.path, FAKE_UUID)));
    expect([401, 403]).not.toContain(ok.status);
  }, 180_000);

  it('state-changing routes without @RequireStepUp are the documented non-critical ones (printed for review)', () => {
    const plain = routes.filter((r) => r.ownerGuarded && r.method !== 'GET' && !r.stepUp).map((r) => `${r.method} ${r.path.replace('/admin/v1', '')}`);
    // Informational: the owner reviews this list in docs/TESTING.md; it must not silently grow to cover secret-bearing actions.
    // eslint-disable-next-line no-console
    console.info(`[authz] ${plain.length} guarded mutations without step-up; ${critical(routes)} with step-up`);
    const secretBearing = plain.filter((p) => /(rotate|credential|secret|passphrase|restore|delete|disable)/i.test(p));
    // Everything that rotates, deletes or restores must demand fresh MFA unless it is on this reviewed list.
    const REVIEWED = new Set<string>([
      // Containment actions (revoke, disable, cancel): they only reduce access, so waiting for a fresh second factor would slow an emergency.
      'POST /applications/:id/credentials/:cid/revoke',
      'POST /applications/:id/voice-accounts/:vid/disable',
      'POST /restore-runs/:id/cancel',
      'DELETE /calls/:id/participants/:legId',
      // Removal of configuration the owner re-creates freely (no data or secret is exposed); session + CSRF + audit.
      'DELETE /applications/:id/dids/:number',
      'DELETE /applications/:id/webhooks/:wid',
      'DELETE /billing/rate-cards/:id',
      'DELETE /did-routes/:did',
      'DELETE /sip/endpoints/:id',
      'DELETE /voice-prompts/:id',
      // Phase 5 drafts and inventory: they change only stored records; applying a firewall or network change is a separate step-up route.
      'DELETE /firewall/rules/:id',
      'DELETE /hardware/cables/:id',
      'DELETE /hardware/devices/:id',
      'DELETE /hardware/handoffs/:id',
      'DELETE /network/allocations/:id',
      'DELETE /artifacts/:id',
    ]);
    const unexplained = secretBearing.filter((p) => !REVIEWED.has(p));
    expect(unexplained).toEqual([]);
  });

  it('the admin routes do not exist on the public listener and /v1 routes do not exist on the admin listener', async () => {
    const pub = request(h.v1.pub.getHttpServer());
    for (const r of listRoutes(h.admin, ADMIN_PREFIX).filter((x) => x.method === 'GET').slice(0, 40)) {
      const res = await pub.get(fill(r.path, FAKE_UUID)).set('Cookie', h.owner.cookie());
      expect([r.path, res.status]).toEqual([r.path, 404]);
    }
    for (const r of ROUTES.filter((x) => x.method === 'get' && !x.path.includes(':')).slice(0, 20)) {
      const res = await h.a().get(`/v1/${r.path}`).set('Authorization', `Bearer ${h.A.app.token}`);
      expect([r.path, res.status]).toEqual([r.path, 404]);
    }
  });
});

function critical(routes: RegisteredRoute[]): number {
  return routes.filter((r) => r.stepUp).length;
}

function send(agent: ReturnType<typeof request>, method: RegisteredRoute['method'], path: string): request.Test {
  switch (method) {
    case 'POST':
      return agent.post(path).send({});
    case 'PUT':
      return agent.put(path).send({});
    case 'PATCH':
      return agent.patch(path).send({});
    case 'DELETE':
      return agent.delete(path).send({});
    default:
      return agent.get(path);
  }
}

// ======================================================================================================== /v1

type Kind = 'tenant' | 'voiceAccount' | 'call' | 'device' | 'ivrFlow' | 'aiAgent' | 'statement' | 'optOut';

function kindOf(path: string): Kind | null {
  if (!path.includes(':')) return null;
  if (path.startsWith('tenants/')) return 'tenant';
  if (path.startsWith('voice-accounts/')) return 'voiceAccount';
  if (path.startsWith('calls/')) return 'call';
  if (path.startsWith('devices/')) return 'device';
  if (path.startsWith('ivr/flows/')) return 'ivrFlow';
  if (path.startsWith('ai/agents/')) return 'aiAgent';
  if (path.startsWith('billing/statements/')) return 'statement';
  if (path.startsWith('compliance/opt-outs/')) return 'optOut';
  return null;
}

function idOf(s: SeededApp, kind: Kind): string {
  switch (kind) {
    case 'tenant':
      return s.tenantId;
    case 'voiceAccount':
      return s.voiceAccountId;
    case 'call':
      return s.callId;
    case 'device':
      return s.deviceId;
    case 'ivrFlow':
      return s.ivrFlowId;
    case 'aiAgent':
      return s.aiAgentId ?? FAKE_UUID;
    case 'optOut':
      return encodeURIComponent(s.optOutNumber);
    default:
      return FAKE_UUID;
  }
}

/** A body that passes the route's own validation, so the check reaches the ownership lookup. */
function bodyFor(r: RouteSpec, own: SeededApp): object {
  switch (r.operationId) {
    case 'updateVoiceAccount':
      return { displayName: 'changed' };
    case 'answerCall':
    case 'rejoinCall':
      return { voiceAccountId: own.voiceAccountId };
    case 'rejectCall':
      return { reason: 'declined' };
    case 'updateDeviceToken':
      return { push: { kind: 'fcm', token: 'g'.repeat(30) } };
    case 'updateIvrFlowDraft':
    case 'publishIvrFlow':
    case 'publishAiAgent':
      return { draftRev: 1 };
    case 'rollbackIvrFlow':
      return { version: 1 };
    case 'updateAiAgentDraft':
      return { config: {}, draftRev: 1 };
    case 'startCallAi':
      return { agentId: own.aiAgentId ?? FAKE_UUID };
    case 'startCallTranslation':
      return { translatorId: FAKE_UUID, agentLegId: 'leg-1' };
    // 0.9.0 call control: a body that is valid on its own, naming only things of the caller's OWN application
    case 'holdCall':
    case 'resumeCall':
    case 'muteCall':
    case 'unmuteCall':
      return { voiceAccountId: own.voiceAccountId };
    case 'sendCallDtmf':
      return { voiceAccountId: own.voiceAccountId, digits: '1' };
    case 'transferCall':
    case 'startAttendedTransfer':
      return { voiceAccountId: own.voiceAccountId, targetVoiceAccountId: own.voiceAccountId };
    case 'parkCall':
      return { voiceAccountId: own.voiceAccountId };
    case 'forwardCall':
    case 'retrieveCall':
    case 'addCallParticipant':
      return { targetVoiceAccountId: own.voiceAccountId };
    case 'mergeCalls':
      return { otherCallId: FAKE_UUID };
    case 'createCallConference':
      return { targetVoiceAccountIds: [own.voiceAccountId] };
    default:
      return {};
  }
}

function call(app: { get(p: string): request.Test; post(p: string, b?: object): request.Test; patch(p: string, b: object): request.Test }, r: RouteSpec, path: string, body: object): request.Test {
  return r.method === 'get' ? app.get(path) : r.method === 'patch' ? app.patch(path, body) : app.post(path, body);
}

describe('/v1: tokens, scopes and application isolation', () => {
  it('the route registry and the real controllers agree (nothing undocumented, nothing unimplemented)', () => {
    const real = listRoutes(h.v1.pub, 'v1').filter((r) => r.routeId !== null || r.ownerGuarded === false);
    const byId = new Map(ROUTES.map((r) => [r.operationId, r]));
    const implemented = new Set<string>();
    const stray: string[] = [];
    for (const r of real) {
      // The Meta webhook is called by Meta, not by applications, so it is deliberately not in the /v1 registry (ADR-52).
      if (!r.routeId && r.path.startsWith('/v1/integrations/meta/webhook/')) continue;
      if (!r.routeId) {
        stray.push(`${r.method} ${r.path} has no @Route(operationId)`);
        continue;
      }
      const spec = byId.get(r.routeId);
      if (!spec) stray.push(`${r.routeId} is not in ROUTES`);
      else if (r.method !== spec.method.toUpperCase() || r.path !== `/v1/${spec.path}`) stray.push(`${r.routeId}: ${r.method} ${r.path} differs from the spec ${spec.method} /v1/${spec.path}`);
      implemented.add(r.routeId);
    }
    const missing = ROUTES.filter((r) => !implemented.has(r.operationId)).map((r) => r.operationId);
    expect({ stray, missing }).toEqual({ stray: [], missing: [] });
  });

  it('no token -> 401 and a garbage token -> 401 on every route that needs one', async () => {
    const pub = request(h.v1.pub.getHttpServer());
    const failures: string[] = [];
    for (const r of ROUTES) {
      if (PUBLIC_V1.has(r.operationId)) continue;
      const path = `/v1/${fill(r.path, FAKE_UUID)}`;
      const m = r.method;
      if (TOKEN_IN_QUERY.has(r.operationId)) {
        const none = await pub.get(path);
        if (none.status !== 422) failures.push(`${r.operationId}: no access token -> ${none.status}`);
        const bad = await pub.get(`${path}?t=${'x'.repeat(43)}`);
        if (![401, 403, 404].includes(bad.status)) failures.push(`${r.operationId}: bad access token -> ${bad.status}`);
        const bearer = await pub.get(`${path}?t=${'x'.repeat(43)}`).set('Authorization', 'Bearer not-a-real-token');
        if (![401, 403, 404].includes(bearer.status)) failures.push(`${r.operationId}: bad access token with a bearer -> ${bearer.status}`);
        continue;
      }
      const none = await (m === 'get' ? pub.get(path) : m === 'post' ? pub.post(path).send({}) : pub.patch(path).send({}));
      if (none.status !== 401) failures.push(`${r.operationId}: no token -> ${none.status}`);
      const bad = await (m === 'get' ? pub.get(path) : m === 'post' ? pub.post(path).send({}) : pub.patch(path).send({})).set('Authorization', 'Bearer not-a-real-token');
      if (bad.status !== 401) failures.push(`${r.operationId}: bad token -> ${bad.status}`);
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('a token without the route\'s scope -> 403 insufficient_scope', async () => {
    const failures: string[] = [];
    for (const r of ROUTES) {
      if (!r.scope) continue;
      const res = await call(h.none, r, `/v1/${fill(r.path, FAKE_UUID)}`, {});
      if (res.status !== 403 || res.body.error?.code !== 'insufficient_scope') failures.push(`${r.operationId}: ${res.status} ${res.body.error?.code}`);
    }
    expect(failures).toEqual([]);
  }, 120_000);

  it('application B never reaches application A\'s data by id (404), and writes change nothing', async () => {
    const printed: string[] = [];
    const failures: string[] = [];
    const before = JSON.stringify(await h.v1.db.col('voice_accounts').find({ app_id: h.A.app.app._id as never }).toArray());
    for (const r of ROUTES) {
      const kind = kindOf(r.path);
      if (!kind) continue;
      if (KNOWN_EXCEPTIONS[r.operationId]) {
        printed.push(`${r.operationId}: ${KNOWN_EXCEPTIONS[r.operationId]}`);
        continue;
      }
      if (kind === 'aiAgent' && !h.A.aiAgentId) {
        printed.push(`${r.operationId}: no AI agent could be seeded in this harness`);
        continue;
      }
      const path = `/v1/${r.path.replace(/:[A-Za-z_]+/, idOf(h.A, kind))}`;
      const res = await call(h.B.app, r, path, bodyFor(r, h.B));
      if (kind === 'optOut') {
        // The opt-out list of an application is its own: B sees "not listed", never A's entry.
        if (res.status !== 200 || res.body.optedOut !== false) failures.push(`${r.operationId}: ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
        continue;
      }
      if (res.status !== 404) failures.push(`${r.operationId}: B -> ${res.status} ${res.body.error?.code ?? ''}`);
      const text = JSON.stringify(res.body);
      if (text.includes(h.A.tenantId) || text.includes(h.A.app.app.name)) failures.push(`${r.operationId}: the refusal mentions A's data`);
    }
    // eslint-disable-next-line no-console
    if (printed.length) console.info(`[authz] KNOWN_EXCEPTIONS:\n  ${printed.join('\n  ')}`);
    expect(failures).toEqual([]);
    expect(JSON.stringify(await h.v1.db.col('voice_accounts').find({ app_id: h.A.app.app._id as never }).toArray())).toBe(before);
  }, 120_000);

  it('ids in bodies and filters are selectors only: B cannot name A\'s tenant, voice account, device or number', async () => {
    const B = h.B.app;
    await B.post('/v1/voice-accounts', { tenantId: h.A.tenantId, displayName: 'in A' }).expect(404);
    await B.post('/v1/calls', { voiceAccountId: h.A.voiceAccountId, destination: '+919812345678' }).expect(404);
    await B.post('/v1/devices/register', { voiceAccountId: h.A.voiceAccountId, installationId: 'install-cross-0001', platform: 'android', push: { kind: 'fcm', token: 'h'.repeat(30) } }).expect(404);
    await B.post('/v1/webrtc/session', { voiceAccountId: h.A.voiceAccountId }).expect(404);
    expect((await B.get(`/v1/voice-accounts?tenantId=${h.A.tenantId}`).expect(200)).body.items).toEqual([]);
    expect((await B.get(`/v1/calls?tenantId=${h.A.tenantId}`).expect(200)).body.items).toEqual([]);
    expect((await B.get(`/v1/calls?voiceAccountId=${h.A.voiceAccountId}`).expect(200)).body.items).toEqual([]);
    expect((await B.get(`/v1/devices?voiceAccountId=${h.A.voiceAccountId}`).expect(200)).body.items).toEqual([]);
    // Lists contain only the caller's own rows.
    const mine = (await B.get('/v1/voice-accounts').expect(200)).body.items.map((v: { id: string }) => v.id);
    expect(mine).toEqual([h.B.voiceAccountId]);
    expect((await B.get('/v1/calls').expect(200)).body.items.map((c: { id: string }) => c.id)).toEqual([h.B.callId]);
  });

  it('the application list endpoints never return the other application\'s webhook or secrets', async () => {
    const list = JSON.stringify((await h.B.app.get('/v1/webhooks').expect(200)).body);
    expect(list).not.toContain(h.A.webhookId);
    expect(list).not.toContain(h.A.secrets['webhook.signingSecret']);
  });
});
