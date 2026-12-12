import { z } from 'zod';
import type { CollectionName, Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { ApplicationDoc, RequestMeta } from './application.service';
import { bizenlyStorefrontsOf, bizenlyWorkstations } from './bizenly';
import { WAAPI_QR_NOTICE } from '../public-api/bizenly-contract';
import { appConnectionView } from '../integrations/meta/model'; // Phase 11 (A): the app-facing view of a connection
import type { MetaConnectionDoc } from '../integrations/meta/model';

/**
 * Phase 11 (ADR-56): behaviour of a Bizenly or WAapi application that is not part of its identity
 * mapping. A missing document means the 0.7 behaviour, so existing applications are unaffected until the
 * owner saves a profile.
 */

export interface BizenlyProfile {
  requireBinding: 'none' | 'workstation';
  allowTenantProvisioning: boolean;
  defaultIncomingMode: 'sip' | 'claim';
  maxVoiceAccountsPerWorkstation: number | null;
}

export const BIZENLY_COMPAT_DEFAULTS: BizenlyProfile = { requireBinding: 'none', allowTenantProvisioning: false, defaultIncomingMode: 'sip', maxVoiceAccountsPerWorkstation: null };
/** Written for a new Bizenly application (one without tenants) when the owner first saves its profile. */
export const BIZENLY_NEW_APP_DEFAULTS: BizenlyProfile = { ...BIZENLY_COMPAT_DEFAULTS, requireBinding: 'workstation' };

export interface AppProfileDoc {
  _id: string;
  kind: 'bizenly' | 'waapi';
  bizenly: { require_binding: 'none' | 'workstation'; allow_tenant_provisioning: boolean; default_incoming_mode: 'sip' | 'claim'; max_voice_accounts_per_workstation: number | null } | null;
  waapi: { notes: string | null } | null;
  updated_at: Date;
  updated_by: string;
}

export type ProfileView = { kind: 'bizenly'; bizenly: BizenlyProfile } | { kind: 'waapi'; waapi: { notes: string | null } };

export const SaveProfileInput = z
  .object({
    bizenly: z
      .object({
        requireBinding: z.enum(['none', 'workstation']),
        allowTenantProvisioning: z.boolean(),
        defaultIncomingMode: z.enum(['sip', 'claim']),
        maxVoiceAccountsPerWorkstation: z.number().int().min(1).max(1000).nullable(),
      })
      .partial()
      .strict()
      .optional(),
    waapi: z.object({ notes: z.string().trim().max(1000).nullable() }).partial().strict().optional(),
  })
  .strict();
export type SaveProfileInput = z.infer<typeof SaveProfileInput>;

export class ProfileError extends Error {
  override readonly name = 'ProfileError';
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const CACHE_MS = 10_000;

export class AppProfileService {
  private readonly cache = new Map<string, { at: number; value: BizenlyProfile }>();
  private readonly store: Store;
  private readonly audit: AuditLog;
  private readonly now: () => Date;

  constructor(d: { store: Store; audit: AuditLog; now: () => Date }) {
    this.store = d.store;
    this.audit = d.audit;
    this.now = d.now;
  }

  private col() {
    return this.store.col<AppProfileDoc>('app_profiles' as CollectionName);
  }

  private static fromDoc(d: AppProfileDoc['bizenly']): BizenlyProfile {
    if (!d) return { ...BIZENLY_COMPAT_DEFAULTS };
    return {
      requireBinding: d.require_binding,
      allowTenantProvisioning: d.allow_tenant_provisioning,
      defaultIncomingMode: d.default_incoming_mode,
      maxVoiceAccountsPerWorkstation: d.max_voice_accounts_per_workstation,
    };
  }

  /** The Bizenly profile of an application: stored values, or the 0.7 behaviour when none is saved. Cached for 10 s. */
  async bizenly(appId: string): Promise<BizenlyProfile> {
    const hit = this.cache.get(appId);
    const t = this.now().getTime();
    if (hit && t - hit.at < CACHE_MS) return hit.value;
    const doc = await this.col().findOne({ _id: appId, kind: 'bizenly' });
    const value = AppProfileService.fromDoc(doc?.bizenly ?? null);
    this.cache.set(appId, { at: t, value });
    return value;
  }

  invalidate(appId: string): void {
    this.cache.delete(appId);
  }

  async get(app: ApplicationDoc): Promise<ProfileView | null> {
    if (app.kind === 'bizenly') return { kind: 'bizenly', bizenly: await this.bizenly(app._id) };
    if (app.kind === 'waapi') {
      const doc = await this.col().findOne({ _id: app._id, kind: 'waapi' });
      return { kind: 'waapi', waapi: { notes: doc?.waapi?.notes ?? null } };
    }
    return null;
  }

  /** Whether the profile document exists (the owner has saved it at least once). */
  async exists(appId: string): Promise<boolean> {
    return (await this.col().countDocuments({ _id: appId })) > 0;
  }

  /**
   * Merges the given fields into the stored profile. For a Bizenly application that has no profile and no
   * tenants yet (a new application) the base is `requireBinding: 'workstation'` (ensureDefaults); an
   * application that already runs keeps the 0.7 behaviour until the owner changes it explicitly.
   */
  async save(app: ApplicationDoc, raw: unknown, actor: { id: string }, meta: RequestMeta = {}): Promise<ProfileView> {
    const input = SaveProfileInput.parse(raw ?? {});
    if (app.kind !== 'bizenly' && app.kind !== 'waapi') throw new ProfileError(422, 'app_not_eligible', 'only Bizenly and WAapi applications have a profile');
    if (app.kind === 'bizenly' && input.waapi) throw new ProfileError(422, 'validation_failed', 'a Bizenly application has no WAapi profile');
    if (app.kind === 'waapi' && input.bizenly) throw new ProfileError(422, 'validation_failed', 'a WAapi application has no Bizenly profile');
    const now = this.now();
    const existing = await this.col().findOne({ _id: app._id });
    let doc: AppProfileDoc;
    if (app.kind === 'bizenly') {
      const base = existing?.bizenly ? AppProfileService.fromDoc(existing.bizenly) : await this.ensureDefaults(app);
      const next: BizenlyProfile = { ...base, ...(input.bizenly ?? {}) } as BizenlyProfile;
      doc = {
        _id: app._id,
        kind: 'bizenly',
        bizenly: {
          require_binding: next.requireBinding,
          allow_tenant_provisioning: next.allowTenantProvisioning,
          default_incoming_mode: next.defaultIncomingMode,
          max_voice_accounts_per_workstation: next.maxVoiceAccountsPerWorkstation,
        },
        waapi: null,
        updated_at: now,
        updated_by: actor.id,
      };
    } else {
      doc = { _id: app._id, kind: 'waapi', bizenly: null, waapi: { notes: input.waapi?.notes !== undefined ? input.waapi.notes : (existing?.waapi?.notes ?? null) }, updated_at: now, updated_by: actor.id };
    }
    await this.store.transaction(async (tx) => {
      await this.col().replaceOne({ _id: app._id }, doc, { upsert: true, session: tx });
      await this.audit.append(
        {
          actorType: 'owner',
          actorId: actor.id,
          action: 'application.profile_saved',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'application',
          targetId: app._id,
          details: { kind: app.kind, fields: Object.keys(input.bizenly ?? input.waapi ?? {}), ...(doc.bizenly ? { requireBinding: doc.bizenly.require_binding } : {}) },
        },
        tx,
      );
    });
    this.invalidate(app._id);
    return (await this.get(app))!;
  }

  /** The base of a profile that was never saved: strict for a new application, the 0.7 behaviour otherwise. */
  async ensureDefaults(app: ApplicationDoc): Promise<BizenlyProfile> {
    const hasTenants = (await this.store.col('tenants').countDocuments({ app_id: app._id })) > 0;
    return hasTenants ? { ...BIZENLY_COMPAT_DEFAULTS } : { ...BIZENLY_NEW_APP_DEFAULTS };
  }

  /** Every workstation of a Bizenly mapping with its tenant, voice account count and storefronts. */
  async workstations(app: ApplicationDoc): Promise<WorkstationRow[]> {
    if (app.kind !== 'bizenly') return [];
    const mapping = app.mapping as Record<string, unknown>;
    const ws = bizenlyWorkstations(mapping);
    const tenants = await this.store.col<{ _id: string; name: string; external_ref: string; status: 'active' | 'disabled' }>('tenants').find({ app_id: app._id }, { limit: 6000 }).toArray();
    const byRef = new Map(tenants.map((t) => [t.external_ref, t]));
    const counts = await this.store
      .col('voice_accounts')
      .aggregate<{ _id: string; n: number }>([{ $match: { app_id: app._id } }, { $group: { _id: '$tenant_id', n: { $sum: 1 } } }])
      .toArray();
    const nByTenant = new Map(counts.map((c) => [c._id, c.n]));
    return [...ws.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([workstationId, agencyId]) => {
        const t = byRef.get(workstationId);
        return {
          workstationId,
          agencyId,
          tenantId: t?._id ?? null,
          tenantName: t?.name ?? null,
          tenantStatus: t?.status ?? null,
          voiceAccounts: t ? (nByTenant.get(t._id) ?? 0) : 0,
          storefronts: bizenlyStorefrontsOf(mapping, workstationId),
        };
      });
  }

  /**
   * WhatsApp calling status of a WAapi application (ADR-57): QR sessions never call; an official Cloud API
   * number calls through its Meta connection once that is tested or active.
   */
  async waapiState(app: ApplicationDoc, allowedTenantIds?: string[] | null) {
    const m = app.mapping as Record<string, unknown>;
    const connectionType = m.connectionType === 'official_cloud_api' ? ('official_cloud_api' as const) : ('qr_session' as const);
    let metaConnection: MetaConnectionDoc | null = null;
    if (connectionType === 'official_cloud_api') {
      const c = await this.store.col<MetaConnectionDoc>('meta_connections' as CollectionName).findOne({ app_id: app._id } as never, { sort: { created_at: 1 } });
      if (c && (!allowedTenantIds || (c.tenant_id !== null && allowedTenantIds.includes(c.tenant_id)))) metaConnection = c;
    }
    const whatsappCalling: WaapiCalling =
      connectionType === 'qr_session' ? 'not_supported_for_qr_sessions' : metaConnection && (metaConnection.state === 'tested' || metaConnection.state === 'active') ? 'available' : 'not_configured';
    const notice =
      connectionType === 'qr_session'
        ? WAAPI_QR_NOTICE
        : 'This application uses an official WhatsApp Business Platform (Cloud API) number. WhatsApp calling runs through the Meta connection the owner configures under WhatsApp calling.';
    return {
      waapiAccountId: String(m.waapiAccountId ?? ''),
      connectionType,
      whatsappCalling,
      metaConnection: metaConnection ? (appConnectionView(metaConnection, null) as unknown as Record<string, unknown>) : null,
      metaConnectionId: metaConnection?._id ?? null,
      notice,
    };
  }

  async remove(appId: string, tx: import('../database/mongo').Tx): Promise<void> {
    await this.col().deleteOne({ _id: appId }, { session: tx });
    this.invalidate(appId);
  }
}

// ---------------------------------------------------------------------------- directories used by the /v1 and admin controllers

export interface WorkstationRow {
  workstationId: string;
  agencyId: string | null;
  tenantId: string | null;
  tenantName: string | null;
  tenantStatus: 'active' | 'disabled' | null;
  voiceAccounts: number;
  storefronts: string[];
}

export type WaapiCalling = 'available' | 'not_configured' | 'not_supported_for_qr_sessions';
