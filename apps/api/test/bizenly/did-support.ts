import { randomUUID } from 'node:crypto';
import type { ApplicationDoc } from '../../src/apps/application.service';
import type { ExternalWorkstationDoc, EntitlementsInput } from '../../src/bizenly/model';
import type { BzScope } from '../../src/bizenly/ports';
import { OWNER_ACTOR, makeV1Harness, type V1Harness } from '../support/app-harness';

/** Shared setup of the DID inventory/lifecycle specs (0.9.0): Bizenly applications, workstations, entitlements, DIDs. */
export interface DidEnv {
  h: V1Harness;
  jio: string;
  airtel: string;
  close(): Promise<void>;
  /** A Bizenly application whose mapping lists `ws` (agency ag-1). Optional owner entitlements. */
  app(name: string, ws: string[], ent?: EntitlementsInput): Promise<ApplicationDoc>;
  /** Creates the tenant and the external_workstations row of a mapped workstation; returns both ids. */
  workstation(app: ApplicationDoc, wsId: string): Promise<{ wsId: string; tenantId: string; doc: ExternalWorkstationDoc }>;
  /** A DID in the inventory on a trunk; returns its internal id. */
  did(number: string, o?: { trunkId?: string; enabled?: boolean }): Promise<string>;
  scope(app: ApplicationDoc, o?: { tenantIds?: string[] | null }): BzScope;
  ownerScope(app: ApplicationDoc): BzScope;
  numberOf(didId: string): Promise<string>;
}

export async function makeDidEnv(): Promise<DidEnv> {
  const h = await makeV1Harness();
  const trunkB = (await h.ctx.sip.createTrunk({ name: 'airtel-main', operator: 'airtel', authMode: 'ip', host: '203.0.113.20', matchCidrs: ['203.0.113.16/28'], maxChannels: 5 }, 'owner-1')).trunk;
  let n = 0;
  const env: DidEnv = {
    h,
    jio: h.ids.trunk,
    airtel: trunkB.id,
    close: () => h.closeAll(),
    async app(name, ws, ent) {
      const a = await h.mkApp(`${name} ${++n}`, { kind: 'bizenly', mapping: { bizenlyApplicationId: `bz-${n}`, agencies: [{ agencyId: 'ag-1', workstationIds: ws }] } });
      if (ent) await h.ctx.bz.entitlements.put(a.app._id, ent, OWNER_ACTOR, {});
      return a.app;
    },
    async workstation(app, wsId) {
      const t = await h.ctx.tenancy.createTenant(app, { name: `T ${wsId}`, externalRef: wsId }, OWNER_ACTOR);
      const now = new Date();
      const doc: ExternalWorkstationDoc = {
        _id: randomUUID(),
        app_id: app._id,
        workstation_id: wsId,
        agency_id: 'ag-1',
        tenant_id: t.id,
        status: 'active',
        source: 'owner_mapping',
        display_name: null,
        external_tenant_id: null,
        subscription_id: null,
        services: [],
        metadata: {},
        default_incoming_did_id: null,
        default_outgoing_did_id: null,
        voice_account_id: null,
        status_reason: null,
        suspended_at: null,
        archived_at: null,
        decommissioned_at: null,
        decommission_operation_id: null,
        version: 1,
        created_at: now,
        updated_at: now,
        created_by: { type: 'system', id: 'test' },
        updated_by: { type: 'system', id: 'test' },
      };
      await h.db.col<ExternalWorkstationDoc>('external_workstations').insertOne(doc);
      return { wsId, tenantId: t.id, doc };
    },
    async did(number, o = {}) {
      await h.ctx.sip.createDid({ number, trunkId: o.trunkId ?? h.ids.trunk, ...(o.enabled === false ? { enabled: false } : {}) }, 'owner-1');
      const row = await h.db.col<{ _id: string; did_id: string }>('did_numbers').findOne({ _id: number });
      return row!.did_id;
    },
    scope(app, o = {}) {
      return { appId: app._id, actor: { type: 'application', id: app._id }, meta: {}, tenantIds: o.tenantIds ?? null, tokenId: o.tenantIds ? `tok-${app._id}` : null };
    },
    ownerScope(app) {
      return { appId: app._id, actor: { type: 'owner', id: 'owner-1' }, meta: {}, tenantIds: null, tokenId: null };
    },
    async numberOf(didId) {
      return (await h.db.col<{ _id: string }>('did_numbers').findOne({ did_id: didId } as never))!._id;
    },
  };
  return env;
}

export const SELF: EntitlementsInput = { didSelfService: true, didPool: 'all_available', maxDids: 10 };
