import { z } from 'zod';
import type { Scope } from '../apps/catalog';
import type { RouteSpec } from './contract';

/**
 * /v1 routes of the Bizenly and WAapi integration (Phase 11, ADR-56, ADR-57). `import type` only from
 * contract.ts (no import cycle); contract.ts spreads BIZENLY_ROUTES into ROUTES.
 */
const uuid = z.string().uuid();
const WorkstationParams = z.object({ workstationId: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/) });
export const StorefrontQuery = z.object({
  host: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'host must be a hostname such as shop.agency.example'),
});

export const BizenlyWorkstationModel = z
  .object({
    workstationId: z.string(),
    agencyId: z.string().nullable(),
    tenantId: uuid.nullable().describe('Null until the tenant of the workstation exists (the owner imports it, or provisionBizenlyWorkstation creates it).'),
    tenantStatus: z.enum(['active', 'disabled']).nullable(),
    voiceAccounts: z.number().int(),
    storefronts: z.array(z.string()),
  })
  .meta({ id: 'BizenlyWorkstation', description: 'A workstation of the application mapping with its tenant and storefront hostnames.' });

export const WaapiStatusModel = z
  .object({
    waapiAccountId: z.string(),
    connectionType: z.enum(['qr_session', 'official_cloud_api']),
    whatsappCalling: z.enum(['available', 'not_configured', 'not_supported_for_qr_sessions']),
    metaConnection: z.record(z.string(), z.unknown()).nullable().describe('The MetaAppConnection of this application (same shape as getMetaConnection), or null.'),
    notice: z.string(),
  })
  .meta({ id: 'WaapiStatus', description: 'Whether WhatsApp calling exists for this WAapi application. Only numbers on the official WhatsApp Business Platform (Cloud API) can call.' });

export const WAAPI_QR_NOTICE =
  'QR-linked WhatsApp sessions cannot place or receive WhatsApp calls through this server. WhatsApp calling needs a number on the official WhatsApp Business Platform (Cloud API).';

const COMMON = ['invalid_token', 'insufficient_scope', 'rate_limited'];
const e = (...extra: string[]) => [...COMMON, ...extra] as unknown as RouteSpec['errors'];
const scope = (s: string) => s as Scope;

export const BIZENLY_ROUTES: readonly RouteSpec[] = [
  {
    operationId: 'listBizenlyWorkstations',
    method: 'get',
    path: 'bizenly/workstations',
    scope: scope('tenants:read'),
    summary: 'The workstations of the Bizenly application mapping',
    description: 'A token bound to an agency or workstation sees its own workstations only.',
    tag: 'Bizenly',
    response: { status: 200, schema: z.object({ items: z.array(BizenlyWorkstationModel) }) },
    errors: e('app_not_eligible', 'binding_required', 'binding_mismatch'),
    idempotent: false,
  },
  {
    operationId: 'provisionBizenlyWorkstation',
    method: 'post',
    path: 'bizenly/workstations/:workstationId/provision',
    scope: scope('tenants:provision'),
    summary: 'Create the tenant of a workstation the owner has mapped',
    description:
      'Only when the owner allows tenant provisioning in the application profile. The workstation must be in the application mapping; the agency comes from the mapping. Repeating the request returns the existing tenant with `created: false`.',
    tag: 'Bizenly',
    params: WorkstationParams,
    response: { status: 200, schema: z.object({ tenant: z.object({ id: uuid, name: z.string(), externalRef: z.string(), agencyId: z.string().nullable(), status: z.enum(['active', 'disabled']), usable: z.boolean() }), created: z.boolean() }) },
    errors: e('app_not_eligible', 'workstation_not_mapped', 'provisioning_not_allowed', 'binding_mismatch', 'binding_not_allowed', 'binding_required', 'idempotency_key_reused', 'idempotency_in_progress'),
    idempotent: true,
  },
  {
    operationId: 'resolveBizenlyStorefront',
    method: 'get',
    path: 'bizenly/storefronts/resolve',
    scope: scope('tenants:read'),
    summary: 'Which agency and workstation a storefront hostname belongs to',
    description: 'Hostnames compare case-insensitively. A token bound to a workstation resolves its own storefronts only.',
    tag: 'Bizenly',
    query: StorefrontQuery,
    response: { status: 200, schema: z.object({ host: z.string(), agencyId: z.string().nullable(), workstationId: z.string(), tenantId: uuid.nullable() }) },
    errors: e('app_not_eligible', 'storefront_not_mapped', 'validation_failed', 'binding_mismatch', 'binding_required'),
    idempotent: false,
  },
  {
    operationId: 'waapiStatus',
    method: 'get',
    path: 'waapi/status',
    scope: scope('tenants:read'),
    summary: 'WhatsApp calling status of a WAapi application',
    description: 'QR-linked sessions answer `not_supported_for_qr_sessions`: WhatsApp calling exists only for official Cloud API numbers.',
    tag: 'WAapi',
    response: { status: 200, schema: WaapiStatusModel },
    errors: e('app_not_eligible'),
    idempotent: false,
  },
];
