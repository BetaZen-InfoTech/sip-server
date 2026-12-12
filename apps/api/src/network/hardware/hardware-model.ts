import { z } from 'zod';

/** Port record embedded in hardware_devices.ports (design section 4.4). */
export interface HwPort {
  name: string;
  kind: 'ethernet' | 'sfp' | 'sfp28' | 'qsfp' | 'combo' | 'mgmt' | 'virtual';
  role: 'carrier_access' | 'carrier_tagged' | 'trunk' | 'uplink_internet' | 'mgmt' | 'lan' | 'unused';
  vlan: { mode: 'access' | 'trunk' | 'none'; pvid: number | null; tagged: number[] };
  handoffId: string | null;
  note: string | null;
}

export const PORT_KINDS = ['ethernet', 'sfp', 'sfp28', 'qsfp', 'combo', 'mgmt', 'virtual'] as const;
export const PORT_ROLES = ['carrier_access', 'carrier_tagged', 'trunk', 'uplink_internet', 'mgmt', 'lan', 'unused'] as const;
export const DEVICE_KINDS = ['switch', 'router', 'ont', 'server', 'workstation', 'other'] as const;
export const DEVICE_OS = ['routeros', 'swos', 'unknown', 'none'] as const;
export const OPERATORS = ['jio', 'airtel', 'vi', 'bsnl', 'other'] as const;
export type OperatorKey = (typeof OPERATORS)[number];
export const CABLE_TYPES = ['cat6', 'cat5e', 'cat6a', 'fiber_sm', 'fiber_mm', 'dac', 'sfp_rj45', 'other'] as const;
export const CABLE_SPEEDS = ['100M', '1G', '2.5G', '10G', '25G', 'auto'] as const;

export const MAX_DEVICES = 64;
export const MAX_PORTS = 64;
export const MAX_CABLES = 512;

const vlanId = z.number().int().min(1).max(4094);
export const PortName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$/, 'port names use letters, digits and . _ / -');
export const DeviceLabel = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/, 'label: letters, digits, space . _ - (max 40)');

export const HwPortSchema = z
  .object({
    name: PortName,
    kind: z.enum(PORT_KINDS),
    role: z.enum(PORT_ROLES),
    vlan: z
      .object({ mode: z.enum(['access', 'trunk', 'none']), pvid: vlanId.nullable(), tagged: z.array(vlanId).max(64) })
      .strict(),
    handoffId: z.string().uuid().nullable(),
    note: z.string().max(120).nullable(),
  })
  .strict();

export const PortsInput = z
  .object({ ports: z.array(HwPortSchema).max(MAX_PORTS) })
  .strict()
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.ports.forEach((p, i) => {
      if (seen.has(p.name)) ctx.addIssue({ code: 'custom', path: ['ports', i, 'name'], message: `duplicate port ${p.name}` });
      seen.add(p.name);
      if (p.vlan.mode === 'access' && p.vlan.pvid === null) ctx.addIssue({ code: 'custom', path: ['ports', i, 'vlan', 'pvid'], message: 'access ports need a VLAN id' });
      if (p.vlan.mode !== 'trunk' && p.vlan.tagged.length) ctx.addIssue({ code: 'custom', path: ['ports', i, 'vlan', 'tagged'], message: 'only trunk ports carry tagged VLANs' });
    });
  });

const Ipv4Re = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const CidrRe = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\/(?:3[0-2]|[12]?\d)$/;
export const Ipv4Str = z.string().regex(Ipv4Re, 'IPv4 address');
export const CidrStr = z.string().regex(CidrRe, 'IPv4 CIDR a.b.c.d/nn');

export const MgmtInput = z
  .object({ vlanId: vlanId, port: PortName.nullable().default(null), address: CidrStr, gateway: Ipv4Str.nullable().default(null) })
  .strict();

export const BridgeName = z.string().regex(/^[A-Za-z0-9._-]{1,32}$/);

export const DeviceCreateInput = z
  .object({
    kind: z.enum(DEVICE_KINDS),
    model: z.string().regex(/^[a-z0-9][a-z0-9+._-]{0,39}$/),
    label: DeviceLabel,
    vendor: z.string().max(40).optional(),
    os: z.enum(DEVICE_OS).optional(),
    rosVersion: z
      .string()
      .regex(/^[0-9]{1,2}\.[0-9]{1,2}(\.[0-9]{1,2})?$/)
      .nullable()
      .optional(),
    serial: z.string().max(64).nullable().optional(),
    operator: z.enum(OPERATORS).nullable().optional(),
    mgmt: MgmtInput.nullable().optional(),
    bridgeName: BridgeName.nullable().optional(),
  })
  .strict();
export const DeviceUpdateInput = DeviceCreateInput.omit({ kind: true, model: true }).partial().strict();

export const CableEnd = z.object({ deviceId: z.string().uuid(), port: PortName }).strict();
export const CableCreateInput = z
  .object({
    a: CableEnd,
    b: CableEnd,
    cable: z.enum(CABLE_TYPES),
    speed: z.enum(CABLE_SPEEDS).nullable().optional(),
    color: z.string().max(20).nullable().optional(),
    note: z.string().max(120).nullable().optional(),
  })
  .strict();
export const CableUpdateInput = z
  .object({ cable: z.enum(CABLE_TYPES).optional(), speed: z.enum(CABLE_SPEEDS).nullable().optional(), color: z.string().max(20).nullable().optional(), note: z.string().max(120).nullable().optional() })
  .strict();

export const PasteInput = z.object({ text: z.string().min(1).max(64 * 1024) }).strict();

// ---------------------------------------------------------------- documents

export interface ProfileStatusDoc {
  artifact_id: string;
  generated_at: Date;
  state: 'generated' | 'downloaded' | 'owner_reported' | 'verified' | 'mismatch' | 'failed';
  reported_at: Date | null;
  verified_at: Date | null;
  source_hash: string;
  note: string | null;
}

export interface DeviceApiDoc {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  /** Vault name of the password (never the password). */
  secret_name: string;
  cert_sha256: string | null;
  state: 'blocked' | 'pin_pending' | 'ready' | 'failed';
  last_check: Date | null;
}

export interface DeviceDoc {
  _id: string;
  kind: (typeof DEVICE_KINDS)[number];
  model: string;
  label: string;
  vendor: string;
  os: (typeof DEVICE_OS)[number];
  ros_version: string | null;
  serial: string | null;
  operator: OperatorKey | null;
  mgmt: { vlan_id: number; port: string | null; address: string; gateway: string | null } | null;
  bridge_name: string | null;
  ports: HwPort[];
  verification: { at: Date; status: 'verified' | 'mismatch'; failing: string[] } | null;
  api: DeviceApiDoc | null;
  config: { profiles?: Record<string, ProfileStatusDoc> };
  created_at: Date;
  updated_at: Date;
}

export interface CableDoc {
  _id: string;
  code: string;
  ends: string[];
  a: { device_id: string; port: string };
  b: { device_id: string; port: string };
  cable: (typeof CABLE_TYPES)[number];
  speed: (typeof CABLE_SPEEDS)[number] | null;
  color: string | null;
  note: string | null;
  created_at: Date;
  updated_at: Date;
}

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

export function deviceView(d: DeviceDoc) {
  return {
    id: d._id,
    kind: d.kind,
    model: d.model,
    label: d.label,
    vendor: d.vendor,
    os: d.os,
    rosVersion: d.ros_version,
    serial: d.serial,
    operator: d.operator,
    mgmt: d.mgmt ? { vlanId: d.mgmt.vlan_id, port: d.mgmt.port, address: d.mgmt.address, gateway: d.mgmt.gateway } : null,
    bridgeName: d.bridge_name,
    ports: d.ports,
    verification: d.verification ? { at: d.verification.at.toISOString(), status: d.verification.status, failing: d.verification.failing } : null,
    createdAt: d.created_at.toISOString(),
    updatedAt: d.updated_at.toISOString(),
  };
}
export type DeviceView = ReturnType<typeof deviceView>;

export function cableView(c: CableDoc) {
  return {
    id: c._id,
    code: c.code,
    a: { deviceId: c.a.device_id, port: c.a.port },
    b: { deviceId: c.b.device_id, port: c.b.port },
    cable: c.cable,
    speed: c.speed,
    color: c.color,
    note: c.note,
    createdAt: c.created_at.toISOString(),
  };
}
export type CableView = ReturnType<typeof cableView>;
