import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { AppContext } from '../../src/app-context';
import { createAdminApp } from '../../src/http/admin-app';
import type { CallSessionDoc } from '../../src/telephony/call-model';
import { OWNER_ACTOR, makeV1Harness, type TestApp, type V1Harness } from './app-harness';
import { freshTotp } from './totp-clock';

/**
 * Phase 13 security harness: the real admin app and the real public app on one context (ARI stub, in-process Mongo),
 * an enrolled owner (deterministic TOTP) and two fully seeded applications A and B plus an application without scopes.
 * Every secret the scenario creates is collected in `secrets` so the leak scan can look for it.
 */

export const OWNER_EMAIL = 'owner@example.com';
export const OWNER_PASSWORD = 'Correct-Horse-Battery-Staple-42';
export const ADMIN_PREFIX = '/admin/v1';
export const FAKE_UUID = '11111111-1111-4111-8111-111111111111';

export interface SeededApp {
  app: TestApp;
  tenantId: string;
  voiceAccountId: string;
  voiceAccountSip: { username: string; password: string };
  callId: string;
  deviceId: string;
  ivrFlowId: string;
  aiAgentId: string | null;
  optOutNumber: string;
  webhookId: string;
  /** Names of the secrets handed out once (client secret, token, SIP password, webhook secret, device token). */
  secrets: Record<string, string>;
}

export interface SecurityHarness {
  v1: V1Harness;
  ctx: AppContext;
  admin: INestApplication;
  a(): ReturnType<typeof request>;
  owner: {
    session: string;
    csrf: string;
    totpSecret: string;
    recoveryCodes: string[];
    /** The raw Set-Cookie headers of the enrollment response. */
    setCookie: string[];
    /** Headers of the enrollment-complete response (it carries the recovery codes). */
    enrollmentHeaders: Record<string, string>;
    cookie(): string;
    /** Adds cookie + CSRF header. */
    auth(r: request.Test): request.Test;
  };
  A: SeededApp;
  B: SeededApp;
  /** An application whose token carries no scope at all. */
  none: TestApp;
  /** Every one-time secret value created by the scenario, by label. */
  secrets: Record<string, string>;
  staleStepUp(): Promise<void>;
  freshStepUp(): Promise<void>;
  close(): Promise<void>;
}

export interface SecurityHarnessOptions {
  adminAuthRate?: number;
  adminGeneralRate?: number;
  /** Requests per minute per application; the fuzz suite raises it so the limiter does not hide validation behaviour. */
  appRateOverride?: number;
}

const PUSH_TOKEN = 'f'.repeat(24) + 'SecretPushToken' + '0'.repeat(8);

export async function makeSecurityHarness(o: SecurityHarnessOptions = {}): Promise<SecurityHarness> {
  const h = await makeV1Harness({ appRateOverride: o.appRateOverride });
  const ctx = h.ctx;
  // WebRTC/TURN facts for devices and sessions (same lines the ring harness writes).
  appendFileSync(h.envFile, `RTC_PUBLIC_IPV4=203.0.113.7\nTURN_SECRET=${'ab'.repeat(32)}\nTURN_ENABLED=1\nTURN_RELAY_MIN=49152\nTURN_RELAY_MAX=49999\n`);
  const admin = await createAdminApp(ctx, { logger: false, authRatePerMinute: o.adminAuthRate ?? 100_000, generalRatePerMinute: o.adminGeneralRate ?? 100_000 });
  const a = () => request(admin.getHttpServer());

  // ----------------------------------------------------------------------------------- owner enrollment
  const used = new Set<number>();
  const { token } = await ctx.auth.issueConsoleToken('enrollment');
  const begun = await a().post(`${ADMIN_PREFIX}/enrollment/begin`).send({ token }).expect(200);
  const totpSecret = begun.body.totpSecret as string;
  const done = await a()
    .post(`${ADMIN_PREFIX}/enrollment/complete`)
    .send({ token, email: OWNER_EMAIL, password: OWNER_PASSWORD, totpCode: freshTotp(totpSecret, () => new Date(), used) })
    .expect(200);
  const owner = { session: '', csrf: '', totpSecret, recoveryCodes: done.body.recoveryCodes as string[], setCookie: done.headers['set-cookie'] as unknown as string[], enrollmentHeaders: done.headers as Record<string, string>, cookie: () => '', auth: (r: request.Test) => r };
  for (const raw of done.headers['set-cookie'] as unknown as string[]) {
    const [pair] = raw.split(';');
    const k = pair!.slice(0, pair!.indexOf('='));
    const v = decodeURIComponent(pair!.slice(pair!.indexOf('=') + 1));
    if (k === '__Host-bz_session') owner.session = v;
    if (k === '__Host-bz_csrf') owner.csrf = v;
  }
  owner.cookie = () => `__Host-bz_session=${owner.session}; __Host-bz_csrf=${owner.csrf}`;
  owner.auth = (r) => r.set('Cookie', owner.cookie()).set('X-CSRF-Token', owner.csrf);

  const secrets: Record<string, string> = {
    'owner.password': OWNER_PASSWORD,
    'owner.totpSecret': totpSecret,
    'owner.sessionToken': owner.session,
    'owner.csrfToken': owner.csrf,
    ...Object.fromEntries(owner.recoveryCodes.map((c, i) => [`owner.recoveryCode${i}`, c])),
  };

  // ----------------------------------------------------------------------------------- applications
  let seq = 0;
  async function seed(name: string, ref: string): Promise<SeededApp> {
    const app = await h.mkApp(name);
    const s: Record<string, string> = { 'app.token': app.token };
    const cred = await ctx.apps.createCredential(app.app._id, `${ref}-extra`, 'owner-1');
    s['app.clientSecret'] = cred.clientSecret;
    const tenant = await ctx.tenancy.createTenant(app.app, { name: `${name} workstation`, externalRef: `${ref}-ws` }, OWNER_ACTOR);
    const va = await app.post('/v1/voice-accounts', { tenantId: tenant.id, displayName: `${name} agent`, incomingMode: 'claim', webrtc: true }).expect(201);
    s['sip.password'] = va.body.sip.password as string;
    await h.markApplied();

    // a finished call that belongs to the application (state completed: no runtime interplay)
    const callId = randomUUID();
    const now = new Date();
    const doc: Partial<CallSessionDoc> & Record<string, unknown> = {
      _id: callId,
      state: 'completed',
      controlled: true,
      direction: 'outbound',
      a_channel_id: `a-${callId.slice(0, 8)}`,
      from: '2001',
      to: '+919812345678',
      did: null,
      trunk_name: 'jio-main',
      endpoint_usernames: [va.body.sip.username],
      caller_id_presented: null,
      sip_call_id: null,
      bridge_id: null,
      hold_bridge_id: null,
      merged_into: null,
      legs: [],
      created_at: now,
      ringing_at: null,
      answered_at: null,
      ended_at: now,
      talk_seconds: 0,
      end_reason: 'normal',
      hangup_cause: 16,
      hangup_text: 'Normal Clearing',
      version: 1,
      node_id: 'test',
      app_id: app.app._id,
      tenant_id: tenant.id,
      voice_account_id: va.body.voiceAccount.id,
    };
    await h.db.col('call_sessions').insertOne(doc as never);

    const dev = await app
      .post('/v1/devices/register', { voiceAccountId: va.body.voiceAccount.id, installationId: `install-${ref}-0001`, platform: 'android', push: { kind: 'fcm', token: PUSH_TOKEN + ref } })
      .expect(200);
    s['device.pushToken'] = PUSH_TOKEN + ref;

    const flow = await app.post('/v1/ivr/flows', { name: `${name} IVR`, languages: ['en'], defaultLanguage: 'en', prompts: [{ key: 'welcome', lang: 'en', text: 'Welcome' }] }, `flow-${ref}-${++seq}-00000`).expect(200);

    let aiAgentId: string | null = null;
    await ctx.ai.policies.put(app.app._id, { enabled: true, allowedProviderIds: [], allowedAgentIds: [], outboundAiAllowed: false, maxConcurrent: 1, transcriptsAccess: false }, 'owner-1');
    const agent = await app.post('/v1/ai/agents', { kind: 'voice_agent', name: `${name} agent` }, `agent-${ref}-${++seq}-0000`);
    if (agent.status === 200 || agent.status === 201) aiAgentId = agent.body.id as string;

    const optOutNumber = '+919800000001';
    expect([200, 201]).toContain((await app.post('/v1/compliance/opt-outs', { number: optOutNumber, scope: 'automated' })).status);

    const hook = await ctx.webhooks.create(app.app._id, { url: `https://hooks.example.com/${ref}`, events: ['call.incoming'] }, 'owner-1');
    s['webhook.signingSecret'] = hook.signingSecret;

    for (const [k, v] of Object.entries(s)) secrets[`${ref}.${k}`] = v;
    return {
      app,
      tenantId: tenant.id,
      voiceAccountId: va.body.voiceAccount.id,
      voiceAccountSip: { username: va.body.sip.username, password: va.body.sip.password },
      callId,
      deviceId: dev.body.device.id,
      ivrFlowId: flow.body.id,
      aiAgentId,
      optOutNumber,
      webhookId: hook.endpoint._id,
      secrets: s,
    };
  }

  const A = await seed('App A', 'a');
  const B = await seed('App B', 'b');
  const none = await h.mkApp('No scopes', { scopes: [] });

  return {
    v1: h,
    ctx,
    admin,
    a,
    owner,
    A,
    B,
    none,
    secrets,
    staleStepUp: async () => {
      await h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date(Date.now() - 3_600_000) } });
    },
    freshStepUp: async () => {
      await h.db.col('admin_sessions').updateMany({}, { $set: { mfa_verified_at: new Date() } });
    },
    close: async () => {
      await admin.close();
      await h.closeAll();
    },
  };
}
