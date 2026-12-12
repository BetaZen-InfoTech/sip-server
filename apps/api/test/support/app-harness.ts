import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { ApplicationDoc } from '../../src/apps/application.service';
import { SCOPE_NAMES, type AppKind, type Scope } from '../../src/apps/catalog';
import type { JobDoc } from '../../src/jobs/job.service';
import { createPublicApp } from '../../src/public-api/public-app';
import type { Harness } from './call-harness';
import { makeHarness } from './call-harness';

export const OWNER_ACTOR = { type: 'owner' as const, id: 'owner-1' };
export const POLICY = {
  maxVoiceAccounts: 10,
  maxConcurrentCalls: 5,
  callsPerMinute: 60,
  requestsPerMinute: 6000,
  allowOutbound: true,
  allowedPrefixes: ['+91'],
  extensionRange: { from: 2000, to: 2099 },
};

export interface TestApp {
  app: ApplicationDoc;
  token: string;
  /** supertest request authorised as this application. */
  get(path: string): request.Test;
  post(path: string, body?: object, key?: string): request.Test;
  patch(path: string, body: object): request.Test;
}

export interface V1Harness extends Harness {
  pub: INestApplication;
  v1(): ReturnType<typeof request>;
  mkApp(name: string, o?: { kind?: AppKind; mapping?: Record<string, unknown>; scopes?: Scope[]; policy?: Partial<typeof POLICY> | null; active?: boolean }): Promise<TestApp>;
  /** Pretends an apply job succeeded: voice accounts changed so far become active (runs the real hook). */
  markApplied(): Promise<void>;
  closeAll(): Promise<void>;
}

let revision = 1000;

export async function makeV1Harness(opts: { appRateOverride?: number; appOpts?: Record<string, unknown> } = {}): Promise<V1Harness> {
  const h = await makeHarness(opts.appOpts ? { appOpts: opts.appOpts } : {});
  const pub = await createPublicApp(h.ctx, { logger: false, tokenRatePerMinute: 100_000, generalRatePerMinute: 100_000, appRateOverride: opts.appRateOverride });
  const v1 = () => request(pub.getHttpServer());
  let rangeStart = 2000;
  return {
    ...h,
    pub,
    v1,
    async mkApp(name, o = {}) {
      const kind = o.kind ?? 'custom';
      const app = await h.ctx.apps.create({ name, kind, mapping: o.mapping ?? {}, scopes: o.scopes ?? [...SCOPE_NAMES] }, 'owner-1');
      const cred = await h.ctx.apps.createCredential(app._id, 'test', 'owner-1');
      if (o.active !== false) await h.ctx.apps.setStatus(app._id, 'active', 'owner-1');
      if (o.policy !== null) {
        const range = { from: rangeStart, to: rangeStart + 99 };
        rangeStart += 100;
        await h.ctx.policies.put(app._id, { ...POLICY, extensionRange: range, ...o.policy }, 'owner-1');
      }
      const issued = await h.ctx.apps.issueToken(cred.clientId, cred.clientSecret, null);
      const token = issued.accessToken;
      const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`);
      return {
        app: await h.ctx.apps.get(app._id),
        token,
        get: (p) => auth(v1().get(p)),
        post: (p, body, key) => {
          const r = auth(v1().post(p));
          if (key) r.set('Idempotency-Key', key);
          return body === undefined ? r : r.send(body);
        },
        patch: (p, body) => auth(v1().patch(p)).send(body),
      };
    },
    async markApplied() {
      const rev = ++revision;
      await h.db.col('config_versions').insertOne({
        _id: randomUUID(),
        kind: 'asterisk',
        revision: rev,
        status: 'applied',
        sha256: { pjsip: 'x', dialplan: 'y' },
        content_sha256: 'z',
        files: { pjsip: '', dialplan: '' },
        job_id: null,
        created_at: new Date(),
        created_by: 'test',
        render_started_at: new Date(Date.now() + 60_000),
      } as never);
      await h.ctx.tenancy.onApplySucceeded({ params: { revision: rev } } as unknown as JobDoc);
    },
    async closeAll() {
      h.ctx.provisioning.stop();
      await pub.close();
      await h.close();
    },
  };
}
