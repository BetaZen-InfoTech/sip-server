import type request from 'supertest';
import type { ApplicationDoc } from '../../src/apps/application.service';
import type { EntitlementsInput } from '../../src/bizenly/model';
import { OWNER_ACTOR, type TestApp } from '../support/app-harness';
import { makeDidEnv, type DidEnv } from './did-support';

/** Shared setup of the public-controller specs (DIDs, channels, SIP endpoints, WhatsApp SIP): real HTTP over the real public app. */
export const BZ = '/v1/integrations/bizenly';
export const code = (r: { body: any }) => r.body?.error?.code as string | undefined;

export interface BoundApi {
  status: number;
  token: string;
  get(path: string): request.Test;
  post(path: string, body?: object, key?: string): request.Test;
  patch(path: string, body: object): request.Test;
}

export interface Party {
  t: TestApp;
  app: ApplicationDoc;
  /** workstation id -> tenant id */
  tenant: Record<string, string>;
  /** Token with a binding, e.g. {workstation_id: 'w1'}. */
  bound(params: Record<string, unknown>): Promise<BoundApi>;
}

export async function boot(): Promise<DidEnv> {
  return makeDidEnv();
}

/** A Bizenly application (every scope) with the given workstations in one agency, owner entitlements and ready workstation rows. */
export async function party(e: DidEnv, name: string, ws: string[], ent: EntitlementsInput = {}): Promise<Party> {
  const t = await e.h.mkApp(name, { kind: 'bizenly', mapping: { bizenlyApplicationId: `bz-${name}`, agencies: [{ agencyId: 'ag-1', workstationIds: ws }] } });
  if (Object.keys(ent).length) await e.h.ctx.bz.entitlements.put(t.app._id, ent, OWNER_ACTOR, {});
  const tenant: Record<string, string> = {};
  for (const w of ws) tenant[w] = (await e.workstation(t.app, w)).tenantId;
  const cred = await e.h.ctx.apps.createCredential(t.app._id, 'bound', 'owner-1');
  return {
    t,
    app: t.app,
    tenant,
    async bound(params) {
      const res = await e.h.v1().post('/v1/auth/token').send({ grant_type: 'client_credentials', client_id: cred.clientId, client_secret: cred.clientSecret, ...params });
      const tok = String(res.body.access_token ?? '');
      const auth = (r: request.Test) => r.set('Authorization', `Bearer ${tok}`);
      return {
        status: res.status,
        token: tok,
        get: (p) => auth(e.h.v1().get(p)),
        post: (p, body, key) => {
          const r = auth(e.h.v1().post(p));
          if (key) r.set('Idempotency-Key', key);
          return body === undefined ? r : r.send(body);
        },
        patch: (p, body) => auth(e.h.v1().patch(p)).send(body),
      };
    },
  };
}
