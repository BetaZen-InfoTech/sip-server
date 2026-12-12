import { randomUUID } from 'node:crypto';
import { AuditLog } from '../../src/security/audit-log';
import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { NetError, type AllocationView, type ConflictGroup, type NetActor, type NetChangeKind, type NetChangeView, type NetworkCore, type OverlapFinding, type OwnerRef, type WgStatus } from '../../src/network/contracts';
import { formatIpv4, nextFreeSubnet, parseCidr, relation } from '../../src/network/core/cidr';
import { generateWgKeyPair } from '../../src/network/vpn/wg-keys';
import { createInfraModule, type InfraModule, type InfraOptions } from '../../src/network/infra';
import { createTestStore, type TestStore } from './mongo-db';

/** In-memory NetworkCore (design 4.1) so that the infra module can be tested without the helper or a host. */
export interface FakeCore extends NetworkCore {
  allocs: (AllocationView & { owner: OwnerRef | null })[];
  staged: { id: string; kind: NetChangeKind; spec: unknown; specRedacted: unknown; view: NetChangeView }[];
  settled: Map<NetChangeKind, (c: NetChangeView) => Promise<void>>;
  wg: WgStatus | null;
  routes: Map<string, { dev: string | null; viaWireguard: boolean }>;
  pings: Map<string, number>;
  carrierInfo: (() => Promise<unknown[]>) | null;
  settle(id: string, state: 'committed' | 'rolled_back' | 'failed'): Promise<NetChangeView>;
}

export function makeFakeCore(now: () => Date): FakeCore {
  const allocs: FakeCore['allocs'] = [];
  const staged: FakeCore['staged'] = [];
  const settled: FakeCore['settled'] = new Map();
  const core: FakeCore = {
    allocs,
    staged,
    settled,
    wg: null,
    routes: new Map(),
    pings: new Map(),
    carrierInfo: null,
    planner: {
      async allocate(input) {
        const pool = parseCidr('10.240.0.0/16')!;
        const active = allocs.filter((a) => a.state === 'active');
        let cidr = input.cidr;
        if (cidr) {
          const f = await core.planner.check([cidr], { asPlanned: true });
          if (f.some((x) => x.severity === 'block')) throw new NetError('cidr_overlap', `overlaps ${f[0]!.other.cidr}`, { findings: f });
        } else {
          const taken = active.map((a) => parseCidr(a.cidr)!);
          const preferred = input.purpose === 'mgmt_vpn' ? '10.240.10.0/24' : input.purpose === 'office_vpn' ? '10.240.20.0/30' : null;
          const pref = preferred ? parseCidr(preferred)! : null;
          const block = pref && (input.prefixLength ?? pref.prefix) === pref.prefix && !taken.some((t) => relation(t, pref) !== 'disjoint') ? pref : nextFreeSubnet(pool, input.prefixLength ?? 24, taken);
          if (!block) throw new NetError('pool_exhausted', 'no free block');
          cidr = block.cidr;
        }
        const p = parseCidr(cidr)!;
        const view: AllocationView & { owner: OwnerRef | null } = {
          id: randomUUID(),
          cidr,
          purpose: input.purpose,
          source: input.purpose === 'office_lan' || input.purpose === 'mgmt_lan' ? 'owner_declared' : 'planned',
          label: input.label,
          ownerRef: input.ownerRef,
          state: 'active',
          createdAt: now().toISOString(),
          network: p.network,
          mask: p.mask,
          firstHost: p.firstHost,
          lastHost: p.lastHost,
          usable: p.usable,
          owner: input.ownerRef,
        };
        allocs.push(view);
        return view;
      },
      async release(id) {
        const a = allocs.find((x) => x.id === id);
        if (a) a.state = 'released';
      },
      async setFacts(owner, entries) {
        for (const a of allocs) if (a.state === 'active' && a.owner?.kind === owner.kind && a.owner.id === owner.id) a.state = 'released';
        return entries.map((e) => {
          const p = parseCidr(e.cidr)!;
          const v: AllocationView & { owner: OwnerRef | null } = {
            id: randomUUID(),
            cidr: e.cidr,
            purpose: e.purpose,
            source: 'carrier_supplied',
            label: e.label,
            ownerRef: owner,
            state: 'active',
            createdAt: now().toISOString(),
            network: p.network,
            mask: p.mask,
            firstHost: p.firstHost,
            lastHost: p.lastHost,
            usable: p.usable,
            owner,
          };
          allocs.push(v);
          return v;
        });
      },
      async check(cidrs, opts) {
        const out: OverlapFinding[] = [];
        for (const c of cidrs) {
          const p = parseCidr(c);
          if (!p) throw new NetError('cidr_invalid', c);
          for (const a of allocs) {
            if (a.state !== 'active') continue;
            if (opts?.ignoreOwner && a.owner?.kind === opts.ignoreOwner.kind && a.owner.id === opts.ignoreOwner.id) continue;
            const rel = relation(p, parseCidr(a.cidr)!);
            if (rel === 'disjoint') continue;
            out.push({ cidr: c, other: a, relation: rel, severity: a.source === 'observed' ? 'warn' : 'block', reason: `overlaps ${a.label}` });
          }
        }
        return out;
      },
      async conflicts(): Promise<ConflictGroup[]> {
        return [];
      },
      async list(filter) {
        return allocs.filter((a) => (!filter?.state || a.state === filter.state) && (!filter?.purpose || a.purpose === filter.purpose));
      },
      async get(id) {
        return allocs.find((a) => a.id === id) ?? null;
      },
    },
    changes: {
      async stage(input, actor) {
        if (staged.some((s) => ['staging', 'awaiting_confirmation'].includes(s.view.state))) throw new NetError('change_pending', 'a change is pending');
        if (input.preview.blocks.length) throw new NetError('validation_failed', input.preview.blocks[0]!);
        const view: NetChangeView = {
          id: randomUUID(),
          kind: input.kind,
          state: 'awaiting_confirmation',
          summary: input.summary,
          preview: input.preview,
          rollbackSeconds: input.rollbackSeconds,
          deadline: null,
          requesterIp: actor.ip,
          jobIds: { stage: null, confirm: null, rollback: null },
          ref: input.ref ?? null,
          rolledBackBy: null,
          error: null,
          checks: [],
          createdBy: actor.id,
          createdAt: now().toISOString(),
          finishedAt: null,
        };
        staged.push({ id: view.id, kind: input.kind, spec: input.spec, specRedacted: input.specRedacted, view });
        return view;
      },
      async confirm(id) {
        return core.settle(id, 'committed');
      },
      async rollback(id) {
        return core.settle(id, 'rolled_back');
      },
      async get(id) {
        return staged.find((s) => s.id === id)?.view ?? null;
      },
      async list() {
        return staged.map((s) => s.view);
      },
      async pending() {
        return staged.find((s) => ['staging', 'awaiting_confirmation'].includes(s.view.state))?.view ?? null;
      },
      onSettled(kind, fn) {
        settled.set(kind, fn);
      },
    },
    discovery: {
      async start() {
        return { jobId: randomUUID() };
      },
      async latest() {
        return null;
      },
      async classify() {
        return null;
      },
      async routeLookup(ip) {
        const r = core.routes.get(ip) ?? { dev: 'eth0', viaWireguard: false };
        return { ip, dev: r.dev, gateway: null, src: null, table: 'main', viaWireguard: r.viaWireguard, raw: '' };
      },
      async ping(ip, count) {
        const received = core.pings.get(ip) ?? 0;
        return { ip, sent: count, received, rttAvgMs: received ? 12 : null };
      },
      useCarrierInfo(fn) {
        core.carrierInfo = fn;
      },
    },
    status: {
      async wireguard() {
        return core.wg;
      },
      async refreshWireguard() {
        return core.wg;
      },
    },
    firewall: {
      async preview() {
        return { preview: { lines: [{ op: '+', text: 'allow udp 9 from 192.0.2.0/24' }], warnings: [], blocks: [], affects: [] }, spec: { v: 1, rules: [] } };
      },
    },
    async settle(id, state) {
      const s = staged.find((x) => x.id === id);
      if (!s) throw new NetError('not_found', 'no such change');
      s.view = { ...s.view, state, finishedAt: now().toISOString() };
      await settled.get(s.kind)?.(s.view);
      return s.view;
    },
  };
  return core;
}

export interface InfraHarness {
  store: TestStore;
  vault: SecretVault;
  audit: AuditLog;
  core: FakeCore;
  infra: InfraModule;
  actor: NetActor;
  clock: { now: Date };
  carrierTransportsFn: (() => Promise<unknown[]>) | null;
  close(): Promise<void>;
}

/** Idempotent creation of the migration-0012 indexes the module relies on (the real migration is Builder A's). */
async function ensureIndexes(store: TestStore): Promise<void> {
  const idx = async (c: string, key: Record<string, 1 | -1>, o: Record<string, unknown>) => {
    try {
      await store.db.collection(c).createIndex(key, o);
    } catch {
      /* identical index from the real migration, or equivalent */
    }
  };
  await idx('vpn_peers', { interface_id: 1, address: 1 }, { unique: true, partialFilterExpression: { live: true }, name: 'uniq_peer_address_live' });
  await idx('vpn_peers', { public_key: 1 }, { unique: true, partialFilterExpression: { live: true }, name: 'uniq_peer_key_live' });
  await idx('vpn_interfaces', { listen_port: 1 }, { unique: true, name: 'uniq_listen_port' });
  await idx('hardware_devices', { label: 1 }, { unique: true, name: 'uniq_device_label' });
  await idx('cable_links', { ends: 1 }, { unique: true, name: 'uniq_cable_ends' });
  await idx('cable_links', { code: 1 }, { unique: true, name: 'uniq_cable_code' });
  await idx('carrier_handoffs', { label: 1 }, { unique: true, name: 'uniq_handoff_label' });
  await idx('carrier_handoffs', { transport_port: 1 }, { unique: true, partialFilterExpression: { transport_port: { $type: 'int' } }, name: 'uniq_transport_port' });
  await idx('carrier_handoffs', { local_vlan: 1 }, { unique: true, partialFilterExpression: { local_vlan: { $type: 'int' } }, name: 'uniq_local_vlan' });
}

export async function makeInfraHarness(options: InfraOptions = {}): Promise<InfraHarness> {
  const store = await createTestStore();
  await ensureIndexes(store);
  const keyring = parseKeyring(generateKeyringJson());
  const clock = { now: new Date('2026-12-12T10:00:00Z') };
  const now = () => clock.now;
  const audit = new AuditLog(store, now);
  const vault = new SecretVault(store, keyring);
  const core = makeFakeCore(now);
  const h: { carrierTransportsFn: (() => Promise<unknown[]>) | null } = { carrierTransportsFn: null };
  const sip = {
    useCarrierTransports(fn: () => Promise<unknown[]>) {
      h.carrierTransportsFn = fn;
    },
  };
  const domains = { publicIpv4: async () => ({ effective: '203.0.113.10', detected: ['203.0.113.10'], override: null }) };
  const infra = createInfraModule({
    store,
    vault,
    audit,
    jobs: {} as never,
    config: {} as never,
    domains: domains as never,
    sip: sip as never,
    now,
    log: () => undefined,
    core,
    options: { sweepMs: 3_600_000, ...options },
  });
  const harness: InfraHarness = {
    store,
    vault,
    audit,
    core,
    infra,
    actor: { id: 'owner-1', meta: { ip: '198.51.100.7', requestId: 'r1' }, ip: '198.51.100.7' },
    clock,
    get carrierTransportsFn() {
      return h.carrierTransportsFn;
    },
    async close() {
      await infra.stop();
      await store.close();
    },
  };
  return harness;
}

/** Seed: a configured, applied office interface and a live office router peer (what the handoff tests need). */
export async function seedActiveOffice(h: InfraHarness, publicKey = generateWgKeyPair().publicKey) {
  const { vpn } = h.infra;
  await vpn.configureInterface('office', { enabled: true, listenPort: 51821, endpointHost: '203.0.113.10' }, h.actor);
  const iface = await vpn.interfaceDoc('office');
  h.core.wg = { at: h.clock.now.toISOString(), interfaces: [{ name: 'wg-bzoffice', up: true, publicKey: generateWgKeyPair().publicKey, listenPort: 51821, peers: [] }] };
  await vpn.createPeer({ interface: 'office', name: 'CCR2004', kind: 'office_router', keyMode: 'peer_generated', publicKey, extraAllowedIps: [] }, h.actor);
  const change = await vpn.apply({ rollbackSeconds: 300 }, h.actor);
  await h.core.settle(change.id, 'committed');
  return { iface, serverIp: iface!.address!.split('/')[0]!, formatIpv4 };
}
