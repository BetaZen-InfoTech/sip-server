import type { HwPort } from '../hardware/hardware-model';

/** Parsers for output the owner pastes from the MikroTik terminal. Nothing here is stored; secrets are dropped first. */

export const MAX_PASTE = 64 * 1024;

export function stripSecrets(text: string): { text: string; dropped: number } {
  let dropped = 0;
  const out = text.replace(/\b(private-key|preshared-key|password|secret)=("[^"]*"|\S*)/gi, () => {
    dropped++;
    return '';
  });
  return { text: out, dropped };
}

const KV = /([A-Za-z][A-Za-z0-9.-]*)=("(?:[^"\\]|\\.)*"|[^\s]*)/g;

export function parseTerse(text: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  // A terse row may wrap on narrow terminals: lines that start with whitespace and no index continue the previous row.
  const logical: string[] = [];
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    if (!raw.trim() || /^\s*Flags:/i.test(raw) || /^\s*Columns:/i.test(raw)) continue;
    if (/^\s*\d+\s/.test(raw) || logical.length === 0) logical.push(raw);
    else logical[logical.length - 1] += ` ${raw.trim()}`;
  }
  for (const line of logical) {
    const row: Record<string, string> = {};
    for (const m of line.matchAll(KV)) {
      let v = m[2]!;
      if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
      row[m[1]!] = v;
    }
    if (Object.keys(row).length) {
      const flags = /^\s*\d+\s+([A-Za-z ]*?)\s+[A-Za-z][A-Za-z0-9.-]*=/.exec(line);
      row['.flags'] = flags?.[1]?.replace(/\s+/g, '') ?? '';
      rows.push(row);
    }
  }
  return rows;
}

export function parseResource(text: string): { version: string | null; board: string | null; architecture: string | null } {
  const get = (k: string) => new RegExp(`^\\s*${k}:\\s*(.+?)\\s*$`, 'mi').exec(text)?.[1] ?? null;
  const v = get('version');
  return { version: v ? (/^(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)/.exec(v)?.[1] ?? null) : null, board: get('board-name'), architecture: get('architecture-name') };
}

const DEVICE_TYPES = new Set(['ether', 'sfp', 'sfpplus', 'sfp-sfpplus', 'sfp28', 'qsfp', 'qsfpplus', 'wlan', 'vlan', 'bridge', 'bond', 'wg', 'loopback']);
export interface ParsedInterface {
  name: string;
  type: string;
  running: boolean;
  disabled: boolean;
}
export function parseInterfaces(text: string): ParsedInterface[] {
  return parseTerse(text)
    .filter((r) => r.name)
    .map((r) => ({ name: r.name!, type: r.type ?? 'ether', running: (r['.flags'] ?? '').includes('R'), disabled: (r['.flags'] ?? '').includes('X') }));
}

/** Proposed port list for a device from `/interface/print terse`: physical ports only. */
export function proposePorts(text: string): HwPort[] {
  return parseInterfaces(text)
    .filter((i) => DEVICE_TYPES.has(i.type) && !['vlan', 'bridge', 'bond', 'wg', 'loopback', 'wlan'].includes(i.type) && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,31}$/.test(i.name))
    .slice(0, 64)
    .map((i) => ({
      name: i.name,
      kind: i.type.includes('qsfp') ? 'qsfp' : i.type.includes('sfp28') ? 'sfp28' : i.type.includes('sfp') ? 'sfp' : 'ethernet',
      role: 'unused' as const,
      vlan: { mode: 'none' as const, pvid: null, tagged: [] },
      handoffId: null,
      note: null,
    }));
}

export interface ParsedBridgePort {
  bridge: string;
  interface: string;
  pvid: number;
  frameTypes: string;
}
export function parseBridgePorts(text: string): ParsedBridgePort[] {
  return parseTerse(text)
    .filter((r) => r.interface)
    .map((r) => ({ bridge: r.bridge ?? '', interface: r.interface!, pvid: Number(r.pvid ?? 1), frameTypes: r['frame-types'] ?? 'admit-all' }));
}

function expandIds(s: string): number[] {
  const out: number[] = [];
  for (const part of s.split(',')) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part.trim());
    if (!m) continue;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    for (let n = a; n <= b && out.length < 4094; n++) out.push(n);
  }
  return out;
}
export interface ParsedBridgeVlan {
  bridge: string;
  ids: number[];
  tagged: string[];
  untagged: string[];
}
export function parseBridgeVlans(text: string): ParsedBridgeVlan[] {
  return parseTerse(text)
    .filter((r) => r['vlan-ids'])
    .map((r) => ({ bridge: r.bridge ?? '', ids: expandIds(r['vlan-ids']!), tagged: (r.tagged ?? '').split(',').filter(Boolean), untagged: (r.untagged ?? '').split(',').filter(Boolean) }));
}

export function parseBridges(text: string): { name: string; vlanFiltering: boolean }[] {
  return parseTerse(text)
    .filter((r) => r.name)
    .map((r) => ({ name: r.name!, vlanFiltering: r['vlan-filtering'] === 'yes' }));
}

export interface ParsedWgPeer {
  interface: string;
  publicKey: string;
  allowedAddress: string[];
  endpoint: string | null;
  lastHandshake: string | null;
}
export function parseWgPeers(text: string): { peers: ParsedWgPeer[]; ignoredSecrets: number } {
  const s = stripSecrets(text);
  const peers = parseTerse(s.text)
    .filter((r) => r['public-key'])
    .map((r) => ({
      interface: r.interface ?? '',
      publicKey: r['public-key']!,
      allowedAddress: (r['allowed-address'] ?? '').split(',').filter(Boolean),
      endpoint: r['endpoint-address'] ? `${r['endpoint-address']}:${r['endpoint-port'] ?? ''}` : null,
      lastHandshake: r['last-handshake'] ?? null,
    }));
  return { peers, ignoredSecrets: s.dropped };
}

export function parseAddresses(text: string): { address: string; interface: string }[] {
  return parseTerse(text)
    .filter((r) => r.address && r.interface)
    .map((r) => ({ address: r.address!, interface: r.interface! }));
}

export function parseRoutes(text: string): { dst: string; gateway: string | null }[] {
  return parseTerse(text)
    .filter((r) => r['dst-address'])
    .map((r) => ({ dst: r['dst-address']!, gateway: r.gateway ?? null }));
}
