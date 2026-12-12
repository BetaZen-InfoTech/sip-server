import { createHash } from 'node:crypto';
import { connect } from 'node:net';
import type { Store } from '../../database/mongo';
import type { RequestMeta } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import { IpRangesInput, MetaError, SETTING_META_IP_PROPOSAL, SETTING_META_IP_RANGES, type MetaIpProposalSetting, type MetaIpRangesSetting } from './model';

/**
 * Meta's IPv4 prefixes (ADR-54). They are fetched from the routing registry exactly the way Meta
 * documents it (RADB, origin AS32934, M8), merged, limited to 64 and saved only after the owner
 * confirmed the exact list (sha256). Until then they are a proposal and nothing uses them.
 */

export const META_ORIGIN_AS = 'AS32934';
export const MAX_META_PREFIXES = 64;
export const WHOIS_HOST = 'whois.radb.net';
const WHOIS_MAX_BYTES = 2 * 1024 * 1024;
const WHOIS_TIMEOUT_MS = 15_000;

interface SettingDoc {
  _id: string;
  value: unknown;
  updated_at: Date;
  updated_by: string;
}

const toInt = (ip: string): number => ip.split('.').reduce((a, o) => ((a << 8) | Number(o)) >>> 0, 0);
const toIp = (n: number): string => `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
const maskOf = (bits: number): number => (bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);

interface Net {
  start: number;
  bits: number;
}
const endOf = (n: Net): number => (n.start + 2 ** (32 - n.bits) - 1) >>> 0;

function parseCidr(c: string): Net | null {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?:\/(\d{1,2}))?$/.exec(c);
  if (!m) return null;
  const octets = m[1]!.split('.').map(Number);
  if (octets.some((o) => o > 255)) return null;
  const bits = m[2] === undefined ? 32 : Number(m[2]);
  if (bits > 32) return null;
  return { start: (toInt(m[1]!) & maskOf(bits)) >>> 0, bits };
}

const fmt = (n: Net): string => (n.bits === 32 ? toIp(n.start) : `${toIp(n.start)}/${n.bits}`);

/** Sorts, drops prefixes contained in another and merges adjacent sibling prefixes repeatedly. Pure. */
export function merge(cidrs: string[]): string[] {
  let nets = cidrs.map(parseCidr).filter((n): n is Net => n !== null);
  for (;;) {
    nets.sort((a, b) => a.start - b.start || a.bits - b.bits);
    const kept: Net[] = [];
    for (const n of nets) {
      const last = kept[kept.length - 1];
      if (last && n.start >= last.start && endOf(n) <= endOf(last)) continue; // contained (or equal)
      kept.push(n);
    }
    let changed = kept.length !== nets.length;
    const out: Net[] = [];
    for (let i = 0; i < kept.length; i++) {
      const a = kept[i]!;
      const b = kept[i + 1];
      if (b && a.bits === b.bits && a.bits > 0 && b.start === ((a.start + 2 ** (32 - a.bits)) >>> 0) && (a.start & maskOf(a.bits - 1)) >>> 0 === a.start) {
        out.push({ start: a.start, bits: a.bits - 1 });
        i++;
        changed = true;
      } else out.push(a);
    }
    nets = out;
    if (!changed) break;
  }
  return nets.map(fmt);
}

export const sha256OfCidrs = (cidrs: string[]): string => createHash('sha256').update([...cidrs].sort().join('\n')).digest('hex');

/** Real RADB query over TCP 43; the response is size- and time-bounded. */
export function radbWhois(query: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const sock = connect({ host: WHOIS_HOST, port: 43, timeout: WHOIS_TIMEOUT_MS }, () => sock.write(`${query}\r\n`));
    const fail = (m: string) => {
      sock.destroy();
      reject(new MetaError(502, 'meta_api_error', m));
    };
    sock.on('data', (c: Buffer) => {
      size += c.length;
      if (size > WHOIS_MAX_BYTES) return fail('the registry answer is larger than allowed');
      chunks.push(c);
    });
    sock.on('timeout', () => fail('the registry did not answer in time'));
    sock.on('error', () => fail('the registry could not be reached'));
    sock.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

export interface IpProposalResult {
  cidrs: string[];
  sha256: string;
  rawRouteCount: number;
  added: string[];
  removed: string[];
}

export class MetaIpRangeService {
  constructor(
    private readonly d: { store: Store; audit: AuditLog; now: () => Date; whois?: (query: string) => Promise<string> },
  ) {}

  private settings() {
    return this.d.store.col<SettingDoc>('server_settings');
  }

  async confirmed(): Promise<MetaIpRangesSetting | null> {
    const row = await this.settings().findOne({ _id: SETTING_META_IP_RANGES });
    const v = row?.value as Partial<MetaIpRangesSetting> | undefined;
    return v && Array.isArray(v.cidrs) && v.cidrs.length ? (v as MetaIpRangesSetting) : null;
  }

  async proposal(): Promise<MetaIpProposalSetting | null> {
    const row = await this.settings().findOne({ _id: SETTING_META_IP_PROPOSAL });
    const v = row?.value as Partial<MetaIpProposalSetting> | undefined;
    return v && Array.isArray(v.cidrs) ? (v as MetaIpProposalSetting) : null;
  }

  async fetchProposal(actorId: string, _meta: RequestMeta = {}): Promise<IpProposalResult> {
    const text = await (this.d.whois ?? radbWhois)(`-i origin ${META_ORIGIN_AS}`);
    const routes: string[] = [];
    for (const line of text.split(/\r?\n/)) {
      const m = /^route:\s+(\d+\.\d+\.\d+\.\d+\/\d+)\s*$/.exec(line);
      if (m && parseCidr(m[1]!)) routes.push(m[1]!);
    }
    const cidrs = merge(routes);
    if (cidrs.length < 1) throw new MetaError(422, 'validation_failed', 'the registry answer contains no IPv4 routes');
    if (cidrs.length > MAX_META_PREFIXES) throw new MetaError(422, 'too_many_prefixes', `${cidrs.length} prefixes remain after merging (max ${MAX_META_PREFIXES}); nothing was saved`, { count: cidrs.length });
    const sha256 = sha256OfCidrs(cidrs);
    const now = this.d.now();
    const value: MetaIpProposalSetting = { cidrs, sha256, fetched_at: now.toISOString(), raw_route_count: routes.length };
    await this.settings().updateOne({ _id: SETTING_META_IP_PROPOSAL }, { $set: { value, updated_at: now, updated_by: actorId } }, { upsert: true });
    const cur = (await this.confirmed())?.cidrs ?? [];
    return { cidrs, sha256, rawRouteCount: routes.length, added: cidrs.filter((c) => !cur.includes(c)), removed: cur.filter((c) => !cidrs.includes(c)) };
  }

  /** Step-up is enforced by the caller. The list is saved only when the owner confirmed exactly what was shown. */
  async confirm(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<MetaIpRangesSetting> {
    const input = IpRangesInput.parse(raw);
    const cidrs = merge(input.cidrs);
    if (cidrs.length > MAX_META_PREFIXES) throw new MetaError(422, 'too_many_prefixes', `${cidrs.length} prefixes after merging (max ${MAX_META_PREFIXES})`, { count: cidrs.length });
    let fetchedAt: string | null = null;
    if (input.source === 'radb') {
      const p = await this.proposal();
      if (!p || !input.proposalSha256 || p.sha256 !== input.proposalSha256) throw new MetaError(409, 'conflict', 'the proposal changed or does not exist; fetch it again and review it');
      if (sha256OfCidrs(cidrs) !== p.sha256 || cidrs.length !== p.cidrs.length || !cidrs.every((c) => p.cidrs.includes(c))) throw new MetaError(422, 'validation_failed', 'the confirmed list differs from the proposal');
      fetchedAt = p.fetched_at;
    }
    const now = this.d.now();
    const value: MetaIpRangesSetting = { cidrs, source: input.source, fetched_at: fetchedAt, sha256: sha256OfCidrs(cidrs), confirmed_at: now.toISOString(), confirmed_by: actorId };
    await this.settings().updateOne({ _id: SETTING_META_IP_RANGES }, { $set: { value, updated_at: now, updated_by: actorId } }, { upsert: true });
    await this.d.audit.append({
      actorType: 'owner',
      actorId,
      action: 'meta.ip_ranges.confirmed',
      targetType: 'server_setting',
      targetId: SETTING_META_IP_RANGES,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { count: cidrs.length, sha256: value.sha256, source: input.source },
    });
    return value;
  }
}
