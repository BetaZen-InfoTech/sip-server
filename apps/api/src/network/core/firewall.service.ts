import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { isDuplicateKey, type Store } from '../../database/mongo';
import type { JobService } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import {
  MANAGED_ELSEWHERE,
  NEVER_PUBLIC_PORTS,
  NetError,
  type AddressClassification,
  type FirewallApi,
  type FirewallRuleSpec,
  type FirewallSpec,
  type NetActor,
  type NetChangeApi,
  type NetChangeView,
  type NetPreview,
  type WgIfname,
  type WgStatus,
} from '../contracts';
import { containsIp, isPrivate, parseCidr } from './cidr';
import { requesterTunnelPeer } from './lockout';
import { FirewallRuleSpecSchema } from './net-specs';
import { readNetJson, runJob } from './net-status';
import { observedKey, parseUfwNumbered, ruleKey, type ObservedRule } from './ufw-parse';
import { requesterIpOf } from './changes.service';

export const MAX_OWNER_RULES = 64;

export interface OwnerRuleDoc {
  _id: string;
  key: string;
  action: 'allow' | 'deny';
  proto: 'tcp' | 'udp' | 'any';
  port: string | null;
  from: string;
  iface: WgIfname | null;
  note: string | null;
  enabled: boolean;
  created_at: Date;
  updated_at: Date;
  created_by: string;
}
export interface OwnerRuleView {
  id: string;
  action: 'allow' | 'deny';
  proto: 'tcp' | 'udp' | 'any';
  port: string | null;
  from: string;
  iface: WgIfname | null;
  note: string;
  enabled: boolean;
  createdAt: string;
}
const ruleView = (d: OwnerRuleDoc): OwnerRuleView => ({ id: d._id, action: d.action, proto: d.proto, port: d.port, from: d.from, iface: d.iface, note: d.note ?? '', enabled: d.enabled, createdAt: d.created_at.toISOString() });

export const OwnerRuleInput = z
  .object({
    action: z.enum(['allow', 'deny']),
    proto: z.enum(['tcp', 'udp', 'any']),
    port: z.union([z.string().trim().max(11), z.number().int()]).nullish(),
    from: z.string().trim().min(3).max(20),
    iface: z.enum(['wg-bzmgmt', 'wg-bzoffice']).nullish(),
    note: z.string().trim().max(120).nullish(),
    enabled: z.boolean().optional(),
  })
  .strict();
export const OwnerRulePatch = OwnerRuleInput.partial().strict();

const FirewallFile = z.object({
  at: z.string().max(40),
  active: z.boolean(),
  defaults: z.object({ incoming: z.string().nullable(), outgoing: z.string().nullable(), routed: z.string().nullable() }),
  ipv6: z.boolean(),
  numbered: z.array(z.string().max(400)).max(300),
});

interface Normalized {
  action: 'allow' | 'deny';
  proto: 'tcp' | 'udp' | 'any';
  port: string | null;
  from: string;
  iface: WgIfname | null;
}

/** Canonical form of an owner rule: host addresses become /32, ports are strings, "any" stays "any". */
export function normalizeRule(i: { action: 'allow' | 'deny'; proto: 'tcp' | 'udp' | 'any'; port?: string | number | null; from: string; iface?: WgIfname | null }): Normalized {
  const from = i.from.trim().toLowerCase() === 'any' ? 'any' : i.from.includes('/') ? i.from : `${i.from}/32`;
  const cidr = from === 'any' ? null : parseCidr(from);
  if (from !== 'any' && !cidr) throw new NetError('cidr_invalid', `"${i.from}" is not a valid IPv4 address or network (use a.b.c.d or a.b.c.d/nn with the host bits zero)`);
  if (cidr && cidr.prefix === 0) throw new NetError('cidr_invalid', 'use "any" instead of 0.0.0.0/0');
  const port = i.port === undefined || i.port === null || i.port === '' ? null : String(i.port);
  return { action: i.action, proto: i.proto, port, from: cidr ? cidr.cidr : 'any', iface: i.iface ?? null };
}

function portRange(p: string): [number, number] {
  const [a, b] = p.split(':');
  return [Number(a), Number(b ?? a)];
}
const intersects = (p: string, lo: number, hi: number) => {
  const [a, b] = portRange(p);
  return a <= hi && lo <= b;
};

/** Guards that never depend on live data (also enforced again by the helper). */
export function staticGuards(r: Normalized): string | null {
  if (r.port !== null) {
    const [a, b] = portRange(r.port);
    if (!(a >= 1 && b <= 65535 && a <= b)) return 'invalid port range';
    const fc = r.from === 'any' ? null : parseCidr(r.from);
    if (r.from === 'any' || (fc !== null && fc.prefix < 16 && !isPrivate(fc))) {
      for (const p of NEVER_PUBLIC_PORTS) if (intersects(r.port, p, p)) return `port ${p} must never be opened to the internet`;
    }
    for (const m of MANAGED_ELSEWHERE) {
      if ((m.proto === r.proto || r.proto === 'any') && intersects(r.port, ...portRange(m.port))) return `port ${m.port}/${m.proto} is managed by the ${m.page} page`;
    }
  }
  if (r.action === 'deny' && r.from === 'any') return 'a deny rule needs a specific source network';
  return null;
}

export interface FirewallDeps {
  store: Store;
  audit: AuditLog;
  jobs: JobService;
  changes: NetChangeApi;
  dir: string;
  now: () => Date;
  waitMs: number;
  discovery: () => Promise<AddressClassification | null>;
  /** Cached WireGuard status: lets the lock-out check protect the outer address of a requester who comes through a tunnel. */
  wgStatus?: () => Promise<WgStatus | null>;
}

export class FirewallService implements FirewallApi {
  constructor(private readonly d: FirewallDeps) {}

  private col() {
    return this.d.store.col<OwnerRuleDoc>('firewall_rules');
  }

  async inspect(actor: NetActor): Promise<{ jobId: string }> {
    const job = await this.d.jobs.start('firewall.inspect', {}, actor.id, actor.meta);
    return { jobId: job._id };
  }
  async inspectAndWait(actor: NetActor): Promise<void> {
    await runJob(this.d.jobs, () => this.d.jobs.start('firewall.inspect', {}, actor.id, actor.meta), this.d.waitMs);
  }

  private async file() {
    const p = FirewallFile.safeParse(await readNetJson(this.d.dir, 'firewall-full.json'));
    return p.success ? p.data : null;
  }

  async listRules(): Promise<OwnerRuleView[]> {
    return (await this.col().find({}).sort({ created_at: 1 }).toArray()).map(ruleView);
  }

  async createRule(input: unknown, actor: NetActor): Promise<OwnerRuleView> {
    const i = OwnerRuleInput.parse(input);
    const n = normalizeRule({ action: i.action, proto: i.proto, port: i.port ?? null, from: i.from, iface: i.iface ?? null });
    const spec = FirewallRuleSpecSchema.safeParse({ key: ruleKey(n), ...n });
    if (!spec.success) throw new NetError('validation_failed', spec.error.issues[0]?.message ?? 'invalid rule');
    const bad = staticGuards(n);
    if (bad) throw new NetError(/managed/.test(bad) ? 'managed_elsewhere' : 'protected_port', bad);
    if ((await this.col().countDocuments({})) >= MAX_OWNER_RULES) throw new NetError('limit_reached', `at most ${MAX_OWNER_RULES} owner rules`);
    const now = this.d.now();
    const doc: OwnerRuleDoc = { _id: randomUUID(), key: ruleKey(n), ...n, note: i.note || null, enabled: i.enabled ?? true, created_at: now, updated_at: now, created_by: actor.id };
    try {
      await this.col().insertOne(doc);
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('conflict', 'this rule already exists');
      throw err;
    }
    await this.d.audit.append({ actorType: 'owner', actorId: actor.id, action: 'firewall.rule.created', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'firewall_rule', targetId: doc._id, details: { key: doc.key } });
    return ruleView(doc);
  }

  async updateRule(id: string, input: unknown, actor: NetActor): Promise<OwnerRuleView> {
    const cur = await this.col().findOne({ _id: id });
    if (!cur) throw new NetError('not_found', 'rule not found');
    const i = OwnerRulePatch.parse(input);
    const n = normalizeRule({ action: i.action ?? cur.action, proto: i.proto ?? cur.proto, port: i.port === undefined ? cur.port : i.port, from: i.from ?? cur.from, iface: i.iface === undefined ? cur.iface : i.iface });
    const spec = FirewallRuleSpecSchema.safeParse({ key: ruleKey(n), ...n });
    if (!spec.success) throw new NetError('validation_failed', spec.error.issues[0]?.message ?? 'invalid rule');
    const bad = staticGuards(n);
    if (bad) throw new NetError(/managed/.test(bad) ? 'managed_elsewhere' : 'protected_port', bad);
    const set = { key: ruleKey(n), ...n, note: i.note === undefined ? cur.note : i.note || null, enabled: i.enabled ?? cur.enabled, updated_at: this.d.now() };
    try {
      await this.col().updateOne({ _id: id }, { $set: set });
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('conflict', 'another rule is already the same');
      throw err;
    }
    await this.d.audit.append({ actorType: 'owner', actorId: actor.id, action: 'firewall.rule.updated', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'firewall_rule', targetId: id, details: { key: set.key } });
    return ruleView({ ...cur, ...set });
  }

  async deleteRule(id: string, actor: NetActor): Promise<void> {
    const r = await this.col().findOneAndDelete({ _id: id });
    if (!r) throw new NetError('not_found', 'rule not found');
    await this.d.audit.append({ actorType: 'owner', actorId: actor.id, action: 'firewall.rule.deleted', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'firewall_rule', targetId: id, details: { key: r.key } });
  }

  async overview(pending: NetChangeView | null) {
    const f = await this.file();
    const rules = f ? parseUfwNumbered(f.numbered) : [];
    const counts = new Map<string, number>();
    for (const r of rules) counts.set(r.tag, (counts.get(r.tag) ?? 0) + 1);
    const pageOf: Record<string, string> = { 'betazen-owner': 'Firewall (owner rules)', 'betazen-wg': 'VPN', 'betazen-sip': 'SIP', 'betazen-turn': 'WebRTC', installer: 'Installer', other: 'Other' };
    const disc = await this.d.discovery().catch(() => null);
    return {
      inspectedAt: f ? f.at : null,
      active: f ? f.active : null,
      defaults: f ? f.defaults : null,
      ipv6: f ? f.ipv6 : null,
      rules,
      groups: [...counts.entries()].map(([tag, count]) => ({ tag, label: pageOf[tag] ?? tag, page: pageOf[tag] ?? tag, count })),
      ownerRules: await this.listRules(),
      pendingChange: pending,
      protected: { neverPublic: [...NEVER_PUBLIC_PORTS], managedElsewhere: MANAGED_ELSEWHERE, sshPorts: disc?.ssh.ports ?? [] },
    };
  }

  private async desired(): Promise<OwnerRuleDoc[]> {
    return this.col().find({ enabled: true }).sort({ created_at: 1 }).toArray();
  }

  async preview(actor: NetActor): Promise<{ preview: NetPreview; spec: FirewallSpec }> {
    const f = await this.file();
    if (!f) throw new NetError('discovery_missing', 'the firewall has not been inspected yet: click "Inspect firewall" first');
    const disc = await this.d.discovery().catch(() => null);
    const desired = await this.desired();
    const spec: FirewallSpec = { v: 1, rules: desired.map((r): FirewallRuleSpec => ({ key: r.key, action: r.action, proto: r.proto, port: r.port, from: r.from, iface: r.iface })) };
    const observed = parseUfwNumbered(f.numbered).filter((r) => r.tag === 'betazen-owner' && !r.v6);
    const have = new Map<string, ObservedRule>(observed.map((o) => [observedKey(o), o]));
    const want = new Set(desired.map((r) => `${r.action}|${r.proto}|${r.port ?? '-'}|${r.from.replace(/\/32$/, '')}|${r.iface ?? '-'}`));
    const lines: NetPreview['lines'] = [];
    for (const r of desired) {
      const k = `${r.action}|${r.proto}|${r.port ?? '-'}|${r.from.replace(/\/32$/, '')}|${r.iface ?? '-'}`;
      lines.push({ op: have.has(k) ? '=' : '+', text: `${r.action} ${r.proto}${r.port ? ` port ${r.port}` : ''} from ${r.from}${r.iface ? ` on ${r.iface}` : ''}${r.note ? `  # ${r.note}` : ''}` });
    }
    for (const [k, o] of have) if (!want.has(k)) lines.push({ op: '-', text: `${o.action} ${o.to} from ${o.from}` });
    const blocks: string[] = [];
    const warnings: string[] = [];
    if (!f.active) blocks.push('ufw is inactive: owner rules cannot be applied. Enable the firewall first (the installer does this on every run).');
    const reqIp = requesterIpOf(actor.ip);
    const clients = disc?.ssh.clients ?? [];
    const sshPorts = disc?.ssh.ports ?? [22];
    const gw = disc?.defaultRoute?.gateway ?? null;
    const protectedIps: { ip: string; why: string }[] = [
      ...(reqIp ? [{ ip: reqIp, why: 'your current address' }] : []),
      ...clients.map((c) => ({ ip: c, why: 'an SSH client address' })),
      ...(gw ? [{ ip: gw, why: 'the default gateway' }] : []),
    ];
    const tunnel = reqIp && this.d.wgStatus ? requesterTunnelPeer(reqIp, await this.d.wgStatus().catch(() => null)) : null;
    if (tunnel?.outerIp) protectedIps.push({ ip: tunnel.outerIp, why: 'the public address your VPN connection comes from' });
    if (!reqIp) warnings.push('Your current address could not be determined; the lock-out check cannot include it.');
    if (!disc) warnings.push('No network discovery yet: SSH clients and the gateway are unknown. Run discovery first for a complete lock-out check.');
    for (const r of desired) {
      const bad = staticGuards(r);
      if (bad) blocks.push(`${r.key}: ${bad}`);
      if (r.action === 'deny') {
        const c = parseCidr(r.from);
        if (c) for (const p of protectedIps) if (containsIp(c, p.ip)) blocks.push(`Denying ${r.from} would lock you out: it contains ${p.ip} (${p.why}).`);
        if (r.port) for (const p of sshPorts) if (intersects(r.port, p, p)) blocks.push(`Deny rules on the SSH port ${p} are refused.`);
      } else {
        if (r.from === 'any' && r.port && !['22', '80', '443'].includes(r.port)) warnings.push(`Allowing ${r.port}/${r.proto} from the whole internet: make sure a service really needs it.`);
        if (r.port && disc && r.proto !== 'any') {
          const [a, b] = portRange(r.port);
          const listening = disc.sockets.some((s) => s.proto === r.proto && s.port >= a && s.port <= b && s.exposure !== 'loopback');
          if (!listening) warnings.push(`No service listens on ${r.port}/${r.proto} (as of the last discovery): the rule opens nothing yet.`);
        }
      }
    }
    return { preview: { lines, warnings: [...new Set(warnings)], blocks: [...new Set(blocks)], affects: ['Existing connections keep working; new connections follow the new rules immediately.'] }, spec };
  }

  async apply(rollbackSeconds: number, actor: NetActor): Promise<NetChangeView> {
    const { preview, spec } = await this.preview(actor);
    return this.d.changes.stage({ kind: 'firewall', spec, specRedacted: spec, preview, rollbackSeconds, summary: `Firewall: ${spec.rules.length} owner rule(s)` }, actor);
  }
}

