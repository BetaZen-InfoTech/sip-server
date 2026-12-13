import { randomUUID } from 'node:crypto';
import type { Collection } from 'mongodb';
import { isDuplicateKey, type Store, type Tx } from '../../database/mongo';
import type { AuditLog } from '../../security/audit-log';
import {
  NetError,
  type AllocationPurpose,
  type AllocationSource,
  type AllocationView,
  type ConflictGroup,
  type NetActor,
  type NetworkPlannerApi,
  type OverlapFinding,
  type OwnerRef,
  type PlannedPurpose,
} from '../contracts';
import { isPrivate, nextFreeSubnet, parseCidr, relation, specialRange, type ParsedCidr } from './cidr';

/**
 * The CIDR planner (ADR-69). Planned ranges are allocated in a MongoDB transaction serialized by a
 * counter document and are always disjoint from every other active range; facts (observed networks,
 * carrier-supplied networks) are recorded as they are and overlaps become conflicts.
 */

export interface AllocDoc {
  _id: string;
  cidr: string;
  start: number;
  end: number;
  prefix: number;
  purpose: AllocationPurpose;
  source: AllocationSource;
  label: string;
  owner_kind: OwnerRef['kind'] | null;
  owner_id: string | null;
  state: 'active' | 'released';
  created_at: Date;
  updated_at: Date;
  created_by: string;
}

export const MAX_ACTIVE_ALLOCATIONS = 512;
export const DEFAULT_POOL = '10.240.0.0/16';
const PLANNED: readonly PlannedPurpose[] = ['mgmt_vpn', 'office_vpn', 'vps_private', 'office_lan', 'mgmt_lan', 'reserved'];
const PREFERRED: Partial<Record<PlannedPurpose, { cidr: string; prefix: number }>> = {
  mgmt_vpn: { cidr: '10.240.10.0/24', prefix: 24 },
  office_vpn: { cidr: '10.240.20.0/30', prefix: 30 },
};
const DEFAULT_PREFIX: Partial<Record<PlannedPurpose, number>> = { mgmt_vpn: 24, office_vpn: 30, vps_private: 24 };

export function viewOf(d: AllocDoc): AllocationView {
  const p = parseCidr(d.cidr)!;
  return {
    id: d._id,
    cidr: d.cidr,
    purpose: d.purpose,
    source: d.source,
    label: d.label,
    ownerRef: d.owner_kind && d.owner_id ? { kind: d.owner_kind, id: d.owner_id } : null,
    state: d.state,
    createdAt: d.created_at.toISOString(),
    network: p.network,
    mask: p.mask,
    firstHost: p.firstHost,
    lastHost: p.lastHost,
    usable: p.usable,
  };
}

const ownerKey = (o: { owner_kind: string | null; owner_id: string | null }) => (o.owner_kind && o.owner_id ? `${o.owner_kind}:${o.owner_id}` : null);

interface Candidate {
  parsed: ParsedCidr;
  purpose: AllocationPurpose | 'planned';
  source: AllocationSource;
  owner: string | null;
}

function severity(a: { source: AllocationSource; purpose: string; owner: string | null }, b: { source: AllocationSource; purpose: string; owner: string | null }): 'block' | 'warn' {
  if (a.source === 'planned' || b.source === 'planned') return 'block';
  if (a.purpose === 'carrier' && b.purpose === 'carrier' && a.owner !== b.owner) return 'block';
  const lan = (p: string) => p === 'observed' || p === 'office_lan' || p === 'mgmt_lan' || p === 'vps_private';
  if ((a.purpose === 'carrier' && lan(b.purpose)) || (b.purpose === 'carrier' && lan(a.purpose))) return 'block';
  return 'warn';
}

function reasonOf(rel: string, sev: 'block' | 'warn', a: string, b: { cidr: string; label: string }): string {
  const what = rel === 'equal' ? 'is the same network as' : rel === 'contains' ? 'contains' : rel === 'inside' ? 'is inside' : 'overlaps';
  return `${a} ${what} ${b.cidr} (${b.label})${sev === 'block' ? '' : ' - recorded as a conflict, not refused'}`;
}

export class NetworkPlanner implements NetworkPlannerApi {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
  ) {}

  private col(): Collection<AllocDoc> {
    return this.store.col<AllocDoc>('ip_allocations');
  }

  async poolCidr(): Promise<string> {
    const row = await this.store.col<{ _id: string; value: { poolCidr?: string } }>('server_settings').findOne({ _id: 'network.settings' });
    return row?.value?.poolCidr ?? DEFAULT_POOL;
  }

  private parseOrThrow(c: string): ParsedCidr {
    const p = parseCidr(c);
    if (!p) throw new NetError('cidr_invalid', `"${c}" is not a valid IPv4 network (use a.b.c.d/nn with the host bits zero)`);
    const sp = specialRange(p);
    if (sp) throw new NetError('cidr_invalid', `${c} is a ${sp} range and cannot be planned`);
    return p;
  }

  async check(cidrs: string[], opts: { ignoreOwner?: OwnerRef; asPlanned?: boolean } = {}): Promise<OverlapFinding[]> {
    return this.checkIn(cidrs, opts);
  }

  private async checkIn(cidrs: string[], opts: { ignoreOwner?: OwnerRef; asPlanned?: boolean }, tx?: Tx): Promise<OverlapFinding[]> {
    const parsed = cidrs.map((c) => this.parseOrThrow(c));
    if (!parsed.length) return [];
    const lo = Math.min(...parsed.map((p) => p.start));
    const hi = Math.max(...parsed.map((p) => p.end));
    const docs = await this.col()
      .find({ state: 'active', start: { $lte: hi }, end: { $gte: lo } }, tx ? { session: tx } : {})
      .toArray();
    const ignore = opts.ignoreOwner ? `${opts.ignoreOwner.kind}:${opts.ignoreOwner.id}` : null;
    const cand: Candidate = { parsed: parsed[0]!, purpose: opts.asPlanned ? 'planned' : 'carrier', source: opts.asPlanned ? 'planned' : 'carrier_supplied', owner: ignore };
    const out: OverlapFinding[] = [];
    for (const p of parsed) {
      for (const d of docs) {
        if (ignore && ownerKey(d) === ignore) continue;
        const other = parseCidr(d.cidr)!;
        const rel = relation(p, other);
        if (rel === 'disjoint') continue;
        const sev = severity({ source: cand.source, purpose: cand.purpose, owner: ignore ? '__candidate__' : null }, { source: d.source, purpose: d.purpose, owner: ownerKey(d) });
        out.push({ cidr: p.cidr, other: viewOf(d), relation: rel, severity: sev, reason: reasonOf(rel, sev, p.cidr, { cidr: d.cidr, label: d.label }) });
      }
    }
    return out;
  }

  async allocate(input: { purpose: PlannedPurpose; cidr?: string; prefixLength?: number; label: string; ownerRef: OwnerRef | null }, actor: NetActor): Promise<AllocationView> {
    if (!PLANNED.includes(input.purpose)) throw new NetError('validation_failed', 'unknown purpose');
    const label = input.label.trim();
    if (label.length < 1 || label.length > 80) throw new NetError('validation_failed', 'the label must be 1-80 characters');
    const manual = input.purpose === 'office_lan' || input.purpose === 'mgmt_lan';
    const source: AllocationSource = manual ? 'owner_declared' : 'planned';
    if (input.cidr === undefined && input.prefixLength === undefined && DEFAULT_PREFIX[input.purpose] === undefined) {
      throw new NetError('validation_failed', `a ${input.purpose} range must be entered as a CIDR`);
    }
    const pool = parseCidr(await this.poolCidr());
    if (!pool) throw new NetError('validation_failed', 'the planning pool is not a valid network');
    let created: AllocDoc;
    try {
      created = await this.store.transaction(async (tx) => {
        await this.store.col<{ _id: string; seq: number }>('counters').updateOne({ _id: 'network.alloc' }, { $inc: { seq: 1 } }, { upsert: true, session: tx });
        const active = await this.col().find({ state: 'active' }, { session: tx }).toArray();
        if (active.length >= MAX_ACTIVE_ALLOCATIONS) throw new NetError('limit_reached', `at most ${MAX_ACTIVE_ALLOCATIONS} active networks can be recorded`);
        let chosen: ParsedCidr | null = null;
        if (input.cidr !== undefined) {
          chosen = this.parseOrThrow(input.cidr);
          if (input.purpose !== 'reserved' && !isPrivate(chosen)) throw new NetError('cidr_invalid', `${chosen.cidr} is not a private (RFC 1918 / CGNAT) range`);
          const findings = await this.checkIn([chosen.cidr], { asPlanned: true }, tx);
          // A declared office/management LAN may overlap observed or carrier networks: that becomes a recorded conflict.
          const blocking = findings.filter((f) => !(manual && (f.other.source === 'observed' || f.other.source === 'carrier_supplied')));
          if (blocking.length) throw new NetError('cidr_overlap', `${chosen.cidr} overlaps ${blocking.map((f) => f.other.cidr).join(', ')}`, { findings: blocking });
        } else {
          const prefix = input.prefixLength ?? DEFAULT_PREFIX[input.purpose]!;
          if (!Number.isInteger(prefix) || prefix < 8 || prefix > 30) throw new NetError('validation_failed', 'the prefix length must be between 8 and 30');
          const taken = active.map((a) => parseCidr(a.cidr)!);
          const pref = PREFERRED[input.purpose];
          if (pref && pref.prefix === prefix) {
            const p = parseCidr(pref.cidr)!;
            if (p.start >= pool.start && p.end <= pool.end && !taken.some((t) => relation(p, t) !== 'disjoint')) chosen = p;
          }
          chosen = chosen ?? nextFreeSubnet(pool, prefix, taken);
          if (!chosen) throw new NetError('pool_exhausted', `no free /${prefix} left in the planning pool ${pool.cidr}`);
        }
        const now = this.now();
        const doc: AllocDoc = {
          _id: randomUUID(),
          cidr: chosen.cidr,
          start: chosen.start,
          end: chosen.end,
          prefix: chosen.prefix,
          purpose: input.purpose,
          source,
          label,
          owner_kind: input.ownerRef?.kind ?? null,
          owner_id: input.ownerRef?.id ?? null,
          state: 'active',
          created_at: now,
          updated_at: now,
          created_by: actor.id,
        };
        await this.col().insertOne(doc, { session: tx });
        return doc;
      });
    } catch (err) {
      if (isDuplicateKey(err)) throw new NetError('cidr_overlap', 'that network was just planned by another request');
      throw err;
    }
    await this.audit.append({ actorType: 'owner', actorId: actor.id, action: 'network.allocation.created', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'ip_allocation', targetId: created._id, details: { cidr: created.cidr, purpose: created.purpose, label } });
    return viewOf(created);
  }

  async release(id: string, actor: NetActor): Promise<void> {
    const doc = await this.col().findOne({ _id: id });
    if (!doc || doc.state !== 'active') throw new NetError('not_found', 'allocation not found');
    if (doc.owner_kind === 'vpn_interface' || doc.purpose === 'mgmt_vpn' || doc.purpose === 'office_vpn') {
      const used = await this.store.col<{ _id: string; enabled: boolean; allocation_id: string | null }>('vpn_interfaces').findOne({ allocation_id: id, enabled: true });
      if (used) throw new NetError('allocation_in_use', `${doc.cidr} is used by the enabled VPN interface ${used._id}; disable and apply the VPN first`);
    }
    if (doc.owner_kind === 'carrier_handoff' || doc.purpose === 'carrier') throw new NetError('allocation_in_use', 'carrier networks follow their handoff: edit or remove the handoff instead');
    const now = this.now();
    await this.col().updateOne({ _id: id, state: 'active' }, { $set: { state: 'released', updated_at: now } });
    await this.audit.append({ actorType: 'owner', actorId: actor.id, action: 'network.allocation.released', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'ip_allocation', targetId: id, details: { cidr: doc.cidr, purpose: doc.purpose } });
  }

  /** Replaces every active fact of one owner. Overlaps are recorded as conflicts, never refused. */
  async setFacts(ownerRef: OwnerRef, entries: { cidr: string; label: string; purpose: 'carrier' | 'office_lan' }[], actor: NetActor): Promise<AllocationView[]> {
    return this.replaceFacts(ownerRef, entries.map((e) => ({ ...e, source: e.purpose === 'carrier' ? ('carrier_supplied' as const) : ('owner_declared' as const) })), actor.id);
  }

  /** Discovery: the networks seen on this server. */
  async setObserved(entries: { cidr: string; label: string }[], actorId: string): Promise<AllocationView[]> {
    return this.replaceFacts({ kind: 'discovery', id: 'discovery' }, entries.map((e) => ({ ...e, purpose: 'observed' as const, source: 'observed' as const })), actorId);
  }

  private async replaceFacts(ownerRef: OwnerRef, entries: { cidr: string; label: string; purpose: AllocationPurpose; source: AllocationSource }[], actorId: string): Promise<AllocationView[]> {
    const seen = new Set<string>();
    const parsed = entries
      .map((e) => ({ e, p: this.parseOrThrow(e.cidr) }))
      .filter(({ p }) => (seen.has(p.cidr) ? false : (seen.add(p.cidr), true)));
    return this.store.transaction(async (tx) => {
      await this.store.col<{ _id: string; seq: number }>('counters').updateOne({ _id: 'network.alloc' }, { $inc: { seq: 1 } }, { upsert: true, session: tx });
      await this.col().deleteMany({ owner_kind: ownerRef.kind, owner_id: ownerRef.id, source: { $ne: 'planned' } }, { session: tx });
      const count = await this.col().countDocuments({ state: 'active' }, { session: tx });
      if (count + parsed.length > MAX_ACTIVE_ALLOCATIONS) throw new NetError('limit_reached', `at most ${MAX_ACTIVE_ALLOCATIONS} active networks can be recorded`);
      const now = this.now();
      const docs: AllocDoc[] = parsed.map(({ e, p }) => ({
        _id: randomUUID(),
        cidr: p.cidr,
        start: p.start,
        end: p.end,
        prefix: p.prefix,
        purpose: e.purpose,
        source: e.source,
        label: e.label.slice(0, 80) || 'network',
        owner_kind: ownerRef.kind,
        owner_id: ownerRef.id,
        state: 'active',
        created_at: now,
        updated_at: now,
        created_by: actorId,
      }));
      if (docs.length) await this.col().insertMany(docs, { session: tx });
      return docs.map(viewOf);
    });
  }

  /** Pairs of active ranges that overlap (the same owner never conflicts with itself). */
  private async pairs(): Promise<{ a: AllocDoc; b: AllocDoc; rel: 'equal' | 'contains' | 'inside' | 'overlaps'; sev: 'block' | 'warn' }[]> {
    const docs = await this.col().find({ state: 'active' }).sort({ start: 1, end: -1 }).toArray();
    const out: { a: AllocDoc; b: AllocDoc; rel: 'equal' | 'contains' | 'inside' | 'overlaps'; sev: 'block' | 'warn' }[] = [];
    for (let i = 0; i < docs.length; i++) {
      for (let j = i + 1; j < docs.length; j++) {
        if (docs[j]!.start > docs[i]!.end) break;
        const a = docs[i]!;
        const b = docs[j]!;
        const ka = ownerKey(a);
        if (ka && ka === ownerKey(b)) continue;
        const rel = relation(parseCidr(a.cidr)!, parseCidr(b.cidr)!);
        if (rel === 'disjoint') continue;
        out.push({ a, b, rel, sev: severity({ source: a.source, purpose: a.purpose, owner: ka }, { source: b.source, purpose: b.purpose, owner: ownerKey(b) }) });
      }
    }
    return out;
  }

  async conflictCount(): Promise<number> {
    return (await this.pairs()).length;
  }

  async conflicts(): Promise<ConflictGroup[]> {
    const groups = new Map<string, ConflictGroup>();
    const add = (d: AllocDoc, other: AllocDoc, rel: 'equal' | 'contains' | 'inside' | 'overlaps', sev: 'block' | 'warn') => {
      const key = ownerKey(d) ?? `alloc:${d._id}`;
      const g = groups.get(key) ?? { ownerRef: d.owner_kind && d.owner_id ? { kind: d.owner_kind, id: d.owner_id } : null, label: d.owner_kind ? `${d.owner_kind} ${d.label}` : d.label, findings: [] };
      g.findings.push({ cidr: d.cidr, other: viewOf(other), relation: rel, severity: sev, reason: reasonOf(rel, sev, `${d.cidr} (${d.label})`, { cidr: other.cidr, label: other.label }) });
      groups.set(key, g);
    };
    const flip = (r: 'equal' | 'contains' | 'inside' | 'overlaps') => (r === 'contains' ? 'inside' : r === 'inside' ? 'contains' : r);
    for (const { a, b, rel, sev } of await this.pairs()) {
      add(a, b, rel, sev);
      add(b, a, flip(rel), sev);
    }
    return [...groups.values()];
  }

  async list(filter: { purpose?: AllocationPurpose; state?: 'active' | 'released'; ownerRef?: OwnerRef } = {}): Promise<AllocationView[]> {
    const q: Record<string, unknown> = {};
    if (filter.purpose) q.purpose = filter.purpose;
    q.state = filter.state ?? 'active';
    if (filter.ownerRef) {
      q.owner_kind = filter.ownerRef.kind;
      q.owner_id = filter.ownerRef.id;
    }
    const docs = await this.col().find(q).sort({ start: 1, end: -1 }).limit(MAX_ACTIVE_ALLOCATIONS + 100).toArray();
    return docs.map(viewOf);
  }

  async get(id: string): Promise<AllocationView | null> {
    const d = await this.col().findOne({ _id: id });
    return d ? viewOf(d) : null;
  }
}
