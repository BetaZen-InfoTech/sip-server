import { z } from 'zod';
import type { Store } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import { NetError, type AdminAccessSpec, type AddressClassification, type NetActor, type NetChangeApi, type NetChangeView, type NetPreview, type NetStatusApi } from '../contracts';
import { containsIp, overlaps, parseCidr } from './cidr';
import { requesterIpOf, type NetChangeDoc } from './changes.service';
import { AdminAccessSpecSchema } from './net-specs';

/**
 * Admin access restriction (ADR-74): an nginx allow-list snippet for the admin panel and its API
 * (never /v1, /rtc/ws or the ACME location). Default mode is open; the owner decides when to restrict.
 */

export interface AdminAccessView {
  mode: 'open' | 'restricted';
  allow: string[];
  requesterIp: string | null;
  requesterAllowed: boolean;
  suggested: string[];
  pending: NetChangeView | null;
}

export const AdminAccessInput = z.object({ mode: z.enum(['open', 'restricted']), allow: z.array(z.string().trim().min(7).max(20)).max(32) }).strict();
export const AdminAccessApplyInput = AdminAccessInput.extend({ rollbackSeconds: z.number().int().min(60).max(1800) }).strict();

const SETTING = 'network.admin_access';
const HANDSHAKE_FRESH_S = 180;

export interface AdminAccessDeps {
  store: Store;
  audit: AuditLog;
  changes: NetChangeApi;
  status: NetStatusApi;
  discovery: () => Promise<AddressClassification | null>;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
}

export class AdminAccessService {
  constructor(private readonly d: AdminAccessDeps) {}

  private async current(): Promise<{ mode: 'open' | 'restricted'; allow: string[] }> {
    const row = await this.d.store.col<{ _id: string; value: { mode?: string; allow?: string[] } }>('server_settings').findOne({ _id: SETTING });
    return { mode: row?.value?.mode === 'restricted' ? 'restricted' : 'open', allow: Array.isArray(row?.value?.allow) ? row!.value.allow! : [] };
  }

  private inside(allow: string[], ip: string | null): boolean {
    if (!ip) return false;
    return allow.some((c) => {
      const p = parseCidr(c);
      return p !== null && containsIp(p, ip);
    });
  }

  private async mgmtCidr(): Promise<string | null> {
    const row = await this.d.store.col<{ _id: string; address: string | null; enabled: boolean }>('vpn_interfaces').findOne({ _id: 'mgmt' });
    if (!row?.address) return null;
    const p = parseCidr(row.address, { strict: false });
    return p ? p.cidr : null;
  }

  async view(actor: NetActor, pending: NetChangeView | null): Promise<AdminAccessView> {
    const cur = await this.current();
    const ip = requesterIpOf(actor.ip);
    const mgmt = await this.mgmtCidr();
    const suggested = [...(mgmt ? [mgmt] : []), ...(ip ? [`${ip}/32`] : [])];
    return { mode: cur.mode, allow: cur.allow, requesterIp: ip, requesterAllowed: cur.mode === 'open' || this.inside(cur.allow, ip), suggested, pending };
  }

  private normalize(input: z.infer<typeof AdminAccessInput>): AdminAccessSpec {
    const allow = input.allow.map((a) => {
      const c = a.includes('/') ? a : `${a}/32`;
      const p = parseCidr(c);
      if (!p) throw new NetError('cidr_invalid', `"${a}" is not a valid IPv4 address or network (a.b.c.d or a.b.c.d/nn with the host bits zero)`);
      if (p.prefix === 0) throw new NetError('cidr_invalid', '0.0.0.0/0 would allow everyone: use the open mode instead');
      return p.cidr;
    });
    return { v: 1, mode: input.mode, allow };
  }

  async preview(input: unknown, actor: NetActor): Promise<{ preview: NetPreview; spec: AdminAccessSpec }> {
    const spec = this.normalize(AdminAccessInput.parse(input));
    const blocks: string[] = [];
    const warnings: string[] = [];
    const parsed = AdminAccessSpecSchema.safeParse(spec);
    if (!parsed.success) blocks.push(parsed.error.issues[0]?.message ?? 'invalid access list');
    const ip = requesterIpOf(actor.ip);
    if (spec.mode === 'restricted') {
      if (!ip) blocks.push('Your current address could not be determined (IPv6?), so a lock-out check is impossible. Restricting is refused.');
      else if (!this.inside(spec.allow, ip)) blocks.push(`Your current address ${ip} is not in the list: applying this would lock you out of the panel.`);
      const disc = await this.d.discovery().catch(() => null);
      if (disc && disc.ipv6Global.length) warnings.push(`This server has a global IPv6 address (${disc.ipv6Global[0]}). The allow-list is IPv4-only: IPv6 clients are blocked by nginx here, but the IPv6 address itself is not covered by the owner firewall rules.`);
      const mgmt = await this.mgmtCidr();
      if (!mgmt || !spec.allow.some((c) => overlaps(parseCidr(c)!, parseCidr(mgmt)!))) warnings.push('The management VPN network is not in the list. Without a way in through the VPN, only the listed addresses can reach the panel.');
      else if (ip && !containsIp(parseCidr(mgmt)!, ip)) warnings.push('This request did not come through the management VPN (wg-bzmgmt). Test the VPN path before you rely on it.');
      const wg = await this.d.status.wireguard().catch(() => null);
      const nowS = this.d.now().getTime() / 1000;
      const fresh = wg?.interfaces.find((i) => i.name === 'wg-bzmgmt')?.peers.some((p) => p.latestHandshake > 0 && nowS - p.latestHandshake < HANDSHAKE_FRESH_S);
      if (!fresh) warnings.push('No management VPN peer has completed a handshake in the last 3 minutes.');
    }
    const lines: NetPreview['lines'] = spec.mode === 'restricted' ? [{ op: '~', text: 'allow 127.0.0.1; allow ::1;' }, ...spec.allow.map((c) => ({ op: '+' as const, text: `allow ${c};` })), { op: '+', text: 'deny all;' }] : [{ op: '-', text: 'remove every allow/deny rule: the panel is open to every address (protected by sign-in and MFA)' }];
    return { preview: { lines, warnings, blocks, affects: ['The panel (/) and the admin API (/admin/v1/) answer 403 to every address outside the list. /v1 (applications), /rtc/ws and the certificate challenge are not affected.'] }, spec };
  }

  async apply(input: unknown, actor: NetActor): Promise<NetChangeView> {
    const body = AdminAccessApplyInput.parse(input);
    const { preview, spec } = await this.preview({ mode: body.mode, allow: body.allow }, actor);
    return this.d.changes.stage({ kind: 'admin_access', spec, specRedacted: spec, preview, rollbackSeconds: body.rollbackSeconds, summary: spec.mode === 'restricted' ? `Admin access restricted to ${spec.allow.length} network(s)` : 'Admin access opened to every address' }, actor);
  }

  /** Runs when the helper reports the change as settled: only a committed change changes the recorded mode. */
  async onSettled(c: NetChangeView): Promise<void> {
    if (c.state !== 'committed') return;
    const doc = await this.d.store.col<NetChangeDoc>('net_changes').findOne({ _id: c.id });
    const spec = doc?.spec_redacted as { mode?: string; allow?: string[] } | undefined;
    if (!spec || (spec.mode !== 'open' && spec.mode !== 'restricted')) return;
    await this.d.store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings').updateOne(
      { _id: SETTING },
      { $set: { value: { mode: spec.mode, allow: spec.allow ?? [] }, updated_at: this.d.now(), updated_by: c.createdBy } },
      { upsert: true },
    );
    await this.d.audit.append({ actorType: 'system', actorId: 'network', action: 'network.admin_access.committed', result: 'success', targetType: 'net_change', targetId: c.id, details: { mode: spec.mode, allow: spec.allow ?? [] } }).catch(() => undefined);
  }
}
