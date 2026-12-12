import { z } from 'zod';
import { CidrStr, DeviceLabel, Ipv4Str, OPERATORS, PortName, type OperatorKey } from './hardware-model';

export const HANDOFF_TYPES = ['ethernet_untagged', 'ethernet_tagged', 'managed_cpe', 'direct_router', 'carrier_cloud_sip'] as const;
export type HandoffType = (typeof HANDOFF_TYPES)[number];
export const MAX_HANDOFFS = 9;
export const CODECS = ['alaw', 'ulaw', 'g729', 'g722', 'opus', 'other'] as const;

const n = <T extends z.ZodType>(t: T) => t.nullable().default(null);

/** Every carrier field is nullable: null = not supplied by the carrier. Nothing is ever prefilled. */
export const CarrierFieldsSchema = z
  .object({
    vlanTag: n(z.number().int().min(2).max(4094)),
    customerIp: n(Ipv4Str),
    prefix: n(z.number().int().min(8).max(30)),
    gateway: n(Ipv4Str),
    sipProxy: n(z.string().regex(/^(?:(?:\d{1,3}\.){3}\d{1,3}|[A-Za-z0-9.-]{1,253})(?::\d{1,5})?$/)),
    registrar: n(z.string().regex(/^(?:(?:\d{1,3}\.){3}\d{1,3}|[A-Za-z0-9.-]{1,253})(?::\d{1,5})?$/)),
    authType: n(z.enum(['ip', 'digest', 'ip_and_digest'])),
    signallingCidrs: z.array(CidrStr).max(16).default([]),
    mediaCidrs: z.array(CidrStr).max(16).default([]),
    dns: z.array(Ipv4Str).max(4).default([]),
    codecs: z.array(z.enum(CODECS)).max(6).default([]),
    dtmf: n(z.enum(['rfc4733', 'inband', 'info'])),
    didRange: n(z.string().max(200)),
    cliRules: n(z.string().max(500)),
    channels: n(z.number().int().min(1).max(10000)),
    cps: n(z.number().int().min(1).max(1000)),
    natPolicy: n(z.enum(['none', 'customer_nat_allowed', 'carrier_requires_public', 'unknown'])),
    vpnPermission: n(z.enum(['approved', 'forbidden', 'unknown'])),
    contact: n(z.string().max(200)),
    reference: n(z.string().max(200)),
  })
  .strict();
export type CarrierFields = z.infer<typeof CarrierFieldsSchema>;
export const EMPTY_CARRIER: CarrierFields = CarrierFieldsSchema.parse({});

const PortRef = z.object({ deviceId: z.string().uuid(), port: PortName }).strict();
export const HandoffCreateInput = z
  .object({
    operator: z.enum(OPERATORS),
    label: DeviceLabel,
    handoffType: z.enum(HANDOFF_TYPES),
    localVlan: z.number().int().min(2).max(4094).nullable().optional(),
    carrier: CarrierFieldsSchema.partial().optional(),
    carrierReference: z.object({ document: z.string().max(200), receivedAt: z.string().max(40).nullable().optional() }).strict().nullable().optional(),
    switch: PortRef.nullable().optional(),
    router: PortRef.nullable().optional(),
  })
  .strict();
export const HandoffPatchInput = HandoffCreateInput.partial().strict();
export const NoteInput = z.object({ note: z.string().max(200).optional() }).strict();

export interface HandoffDoc {
  _id: string;
  operator: OperatorKey;
  label: string;
  handoff_type: HandoffType;
  local_vlan: number | null;
  carrier: CarrierFields;
  carrier_reference: { document: string; received_at: string | null } | null;
  switch: { device_id: string; port: string } | null;
  router: { device_id: string; port: string } | null;
  transport_port: number | null;
  activated: boolean;
  activated_at: Date | null;
  verified_at: Date | null;
  last_diagnostic: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

export type HandoffStatus = 'not_configured' | 'awaiting_external' | 'blocked_overlap' | 'blocked_permission' | 'ready' | 'active' | 'degraded' | 'verified';

export interface MissingField {
  field: string;
  suppliedBy: 'carrier' | 'owner';
}

/** The effective tag/VLAN the carrier link uses on our side. */
export function handoffVlan(h: Pick<HandoffDoc, 'handoff_type' | 'local_vlan' | 'carrier'>): number | null {
  return h.handoff_type === 'ethernet_tagged' ? h.carrier.vlanTag : h.local_vlan;
}

export function missingFields(h: HandoffDoc): MissingField[] {
  const m: MissingField[] = [];
  const c = h.carrier;
  const need = (field: string, v: unknown, by: 'carrier' | 'owner' = 'carrier') => {
    if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) m.push({ field, suppliedBy: by });
  };
  need('customerIp', c.customerIp);
  need('prefix', c.prefix);
  need('gateway', c.gateway);
  need('signallingCidrs', c.signallingCidrs);
  need('mediaCidrs', c.mediaCidrs);
  need('authType', c.authType);
  if (h.handoff_type === 'ethernet_tagged') need('vlanTag', c.vlanTag);
  else if (h.handoff_type !== 'carrier_cloud_sip') need('localVlan', h.local_vlan, 'owner');
  if (h.handoff_type !== 'carrier_cloud_sip') need('router', h.router, 'owner');
  if (h.handoff_type === 'ethernet_tagged' || h.handoff_type === 'ethernet_untagged') need('switch', h.switch, 'owner');
  return m;
}

export function carrierCidrs(h: Pick<HandoffDoc, 'carrier'>): string[] {
  return [...new Set([...h.carrier.signallingCidrs, ...h.carrier.mediaCidrs])];
}

export function handoffView(h: HandoffDoc, status: HandoffStatus) {
  return {
    id: h._id,
    operator: h.operator,
    label: h.label,
    handoffType: h.handoff_type,
    localVlan: h.local_vlan,
    carrier: h.carrier,
    carrierReference: h.carrier_reference ? { document: h.carrier_reference.document, receivedAt: h.carrier_reference.received_at } : null,
    switch: h.switch ? { deviceId: h.switch.device_id, port: h.switch.port } : null,
    router: h.router ? { deviceId: h.router.device_id, port: h.router.port } : null,
    transportPort: h.transport_port,
    activated: h.activated,
    activatedAt: h.activated_at ? h.activated_at.toISOString() : null,
    verifiedAt: h.verified_at ? h.verified_at.toISOString() : null,
    status,
    lastDiagnostic: h.last_diagnostic,
  };
}
export type HandoffView = ReturnType<typeof handoffView>;
