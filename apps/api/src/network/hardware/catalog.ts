import { PORT_ROLES, type HwPort, type OperatorKey } from './hardware-model';

/**
 * Hardware catalogue. Port names are the factory RouterOS names and MUST be confirmed on the device
 * (interface paste or API-SSL): the panel shows them as "to be confirmed".
 */

export interface CatalogModel {
  id: string;
  vendor: string;
  name: string;
  kind: 'switch' | 'router' | 'ont' | 'other';
  os: ('routeros' | 'swos' | 'none')[];
  ports: HwPort[];
  notes: string;
}

const port = (name: string, kind: HwPort['kind'] = 'ethernet'): HwPort => ({
  name,
  kind,
  role: 'unused',
  vlan: { mode: 'none', pvid: null, tagged: [] },
  handoffId: null,
  note: null,
});
const range = (prefix: string, from: number, to: number, kind: HwPort['kind'] = 'ethernet') => Array.from({ length: to - from + 1 }, (_, i) => port(`${prefix}${from + i}`, kind));

export const CATALOG: CatalogModel[] = [
  {
    id: 'crs326-24g-2s+rm',
    vendor: 'MikroTik',
    name: 'CRS326-24G-2S+RM',
    kind: 'switch',
    os: ['routeros', 'swos'],
    ports: [...range('ether', 1, 24), ...range('sfp-sfpplus', 1, 2, 'sfp')],
    notes: 'Switch with 24 gigabit ports and 2 SFP+ ports. Runs RouterOS (this panel generates scripts) or SwOS (manual steps only).',
  },
  {
    id: 'crs326-24g-2s+in',
    vendor: 'MikroTik',
    name: 'CRS326-24G-2S+IN',
    kind: 'switch',
    os: ['routeros', 'swos'],
    ports: [...range('ether', 1, 24), ...range('sfp-sfpplus', 1, 2, 'sfp')],
    notes: 'Desktop variant of the CRS326-24G-2S+.',
  },
  {
    id: 'crs326-24s+2q+rm',
    vendor: 'MikroTik',
    name: 'CRS326-24S+2Q+RM',
    kind: 'switch',
    os: ['routeros', 'swos'],
    ports: [port('ether1', 'mgmt'), ...range('sfp-sfpplus', 1, 24, 'sfp'), ...range('qsfpplus1-', 1, 4, 'qsfp'), ...range('qsfpplus2-', 1, 4, 'qsfp')],
    notes: '24 SFP+ ports, 2 QSFP+ ports and one management Ethernet port.',
  },
  {
    id: 'ccr2004-16g-2s+',
    vendor: 'MikroTik',
    name: 'CCR2004-16G-2S+',
    kind: 'router',
    os: ['routeros'],
    ports: [...range('ether', 1, 16), ...range('sfp-sfpplus', 1, 2, 'sfp')],
    notes: 'Router with 16 gigabit ports and 2 SFP+ ports. RouterOS 7 only.',
  },
  {
    id: 'ccr2004-16g-2s+pc',
    vendor: 'MikroTik',
    name: 'CCR2004-16G-2S+PC',
    kind: 'router',
    os: ['routeros'],
    ports: [...range('ether', 1, 16), ...range('sfp-sfpplus', 1, 2, 'sfp')],
    notes: 'Passive-cooled variant of the CCR2004-16G-2S+.',
  },
  {
    id: 'ccr2004-1g-12s+2xs',
    vendor: 'MikroTik',
    name: 'CCR2004-1G-12S+2XS',
    kind: 'router',
    os: ['routeros'],
    ports: [port('ether1'), ...range('sfp-sfpplus', 1, 12, 'sfp'), ...range('sfp28-', 1, 2, 'sfp28')],
    notes: 'One gigabit port, 12 SFP+ ports and 2 SFP28 ports.',
  },
  {
    id: 'ont-generic',
    vendor: 'Operator',
    name: 'Operator ONT / CPE (generic)',
    kind: 'ont',
    os: ['none'],
    ports: [port('PON', 'virtual'), ...range('LAN', 1, 4)],
    notes: 'Device supplied by the operator. Port names are the labels printed on the device.',
  },
  { id: 'other', vendor: 'Other', name: 'Other device (enter ports yourself)', kind: 'other', os: ['none'], ports: [], notes: 'Enter the ports as they are labelled on the device.' },
];

export function catalogModel(id: string): CatalogModel | undefined {
  return CATALOG.find((m) => m.id === id);
}

export interface OperatorPreset {
  id: OperatorKey;
  name: string;
  hint: string;
}

/** Display names and hints only; the panel never fills a carrier value from here. */
export const OPERATORS_CATALOG: OperatorPreset[] = [
  { id: 'jio', name: 'Reliance Jio', hint: 'Ask the Jio enterprise desk for the SIP trunk handoff sheet (customer IP, gateway, signalling and media networks, VLAN, codecs).' },
  { id: 'airtel', name: 'Bharti Airtel', hint: 'Ask your Airtel account manager for the SIP trunk provisioning sheet and whether the handoff is tagged or untagged.' },
  { id: 'vi', name: 'Vodafone Idea', hint: 'Ask Vi enterprise support for the handoff parameters and the SBC addresses.' },
  { id: 'bsnl', name: 'BSNL', hint: 'Ask the BSNL exchange for the SIP trunk parameters; many BSNL handoffs are plain Ethernet with a fixed address.' },
  { id: 'other', name: 'Other operator', hint: 'Ask the operator for the same handoff sheet.' },
];

export interface FieldMeta {
  field: string;
  label: string;
  hint: string;
  suppliedBy: 'carrier' | 'owner';
  required: boolean;
}

export const CARRIER_FIELDS: FieldMeta[] = [
  { field: 'vlanTag', label: 'VLAN tag', hint: 'Only for tagged handoffs. As written in the carrier sheet.', suppliedBy: 'carrier', required: false },
  { field: 'customerIp', label: 'Customer IP (assigned by the carrier)', hint: 'The address the carrier gave to your side of the link.', suppliedBy: 'carrier', required: true },
  { field: 'prefix', label: 'Prefix length', hint: 'Network size of the handoff subnet (for example 30).', suppliedBy: 'carrier', required: true },
  { field: 'gateway', label: 'Carrier gateway', hint: 'The carrier-side address of the handoff subnet.', suppliedBy: 'carrier', required: true },
  { field: 'sipProxy', label: 'SIP proxy / SBC', hint: 'ip[:port] or hostname of the carrier SIP server.', suppliedBy: 'carrier', required: false },
  { field: 'registrar', label: 'Registrar', hint: 'Only for registration-based trunks.', suppliedBy: 'carrier', required: false },
  { field: 'authType', label: 'Authentication', hint: 'ip, digest or ip_and_digest.', suppliedBy: 'carrier', required: true },
  { field: 'signallingCidrs', label: 'Signalling networks', hint: 'Carrier networks that send and receive SIP.', suppliedBy: 'carrier', required: true },
  { field: 'mediaCidrs', label: 'Media networks', hint: 'Carrier networks that send and receive RTP.', suppliedBy: 'carrier', required: true },
  { field: 'dns', label: 'DNS servers', hint: 'Optional.', suppliedBy: 'carrier', required: false },
  { field: 'codecs', label: 'Codecs', hint: 'As listed by the carrier.', suppliedBy: 'carrier', required: false },
  { field: 'dtmf', label: 'DTMF mode', hint: 'rfc4733, inband or info.', suppliedBy: 'carrier', required: false },
  { field: 'didRange', label: 'DID range', hint: 'Numbers allotted to you.', suppliedBy: 'carrier', required: false },
  { field: 'cliRules', label: 'Caller ID rules', hint: 'What caller ID the carrier accepts.', suppliedBy: 'carrier', required: false },
  { field: 'channels', label: 'Channels', hint: 'Concurrent calls purchased.', suppliedBy: 'carrier', required: false },
  { field: 'cps', label: 'Calls per second', hint: 'Call setup rate limit.', suppliedBy: 'carrier', required: false },
  { field: 'natPolicy', label: 'NAT policy', hint: 'Whether the carrier accepts traffic behind NAT.', suppliedBy: 'carrier', required: false },
  { field: 'vpnPermission', label: 'Written permission to carry the trunk over a VPN', hint: 'approved, forbidden or unknown. Activation needs approved.', suppliedBy: 'carrier', required: true },
  { field: 'contact', label: 'Carrier contact', hint: 'Optional.', suppliedBy: 'carrier', required: false },
  { field: 'reference', label: 'Ticket / contract reference', hint: 'Optional.', suppliedBy: 'carrier', required: false },
  { field: 'localVlan', label: 'Local VLAN (untagged handoff)', hint: 'The VLAN you give to the access port on your switch.', suppliedBy: 'owner', required: false },
  { field: 'switch', label: 'Switch port', hint: 'Where the carrier cable ends on your switch.', suppliedBy: 'owner', required: false },
  { field: 'router', label: 'Router port', hint: 'The router port or VLAN carrying the handoff.', suppliedBy: 'owner', required: false },
];
void PORT_ROLES;
