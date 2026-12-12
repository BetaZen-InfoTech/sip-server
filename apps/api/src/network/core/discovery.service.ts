import { randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Store } from '../../database/mongo';
import type { JobDoc, JobService } from '../../jobs/job.service';
import type { AuditLog } from '../../security/audit-log';
import { NetError, type AddressClassification, type CarrierAddressInfo, type DiscoveryApi, type NetActor, type PingResult, type RouteLookup } from '../contracts';
import { classifyDiscovery, DiscoveryFile } from './classify';
import { parseCidr, parseIpv4, specialRange } from './cidr';
import { defaultNatProbe } from './nat-probe';
import { newRequestId, readNetJson, runJob } from './net-status';
import type { NetworkPlanner } from './planner.service';
import { z } from 'zod';

interface DiscoveryDoc {
  _id: string;
  at: Date;
  sha256: string;
  job_id: string;
  data: AddressClassification;
  raw_bytes: number;
}

const NAT_TTL_MS = 10 * 60_000;

export interface DiscoveryDeps {
  store: Store;
  audit: AuditLog;
  jobs: JobService;
  planner: NetworkPlanner;
  dir: string;
  runtimeEnvFile: string;
  now: () => Date;
  waitMs: number;
  ownerPublicIp: () => Promise<string | null>;
  natProbe: () => Promise<string | null>;
  log: (level: 'warn' | 'error', msg: string) => void;
}

const RouteFile = z.object({ reqId: z.string(), ip: z.string(), result: z.object({ dst: z.string().optional(), gateway: z.string().optional(), dev: z.string().optional(), prefsrc: z.string().optional(), table: z.string().optional() }).passthrough().nullable() });
const PingFile = z.object({ reqId: z.string(), ip: z.string(), sent: z.number().int().min(0), received: z.number().int().min(0), rttAvgMs: z.number().nullable() });

export function defaultNat(): () => Promise<string | null> {
  return defaultNatProbe;
}

export class DiscoveryService implements DiscoveryApi {
  private carrierFn: (() => Promise<CarrierAddressInfo[]>) | null = null;
  private nat: { at: number; value: string | null; error: string | null } | null = null;

  constructor(private readonly d: DiscoveryDeps) {}

  useCarrierInfo(fn: () => Promise<CarrierAddressInfo[]>): void {
    this.carrierFn = fn;
  }

  private col() {
    return this.d.store.col<DiscoveryDoc>('network_discoveries');
  }

  async start(actor: NetActor): Promise<{ jobId: string }> {
    const job = await this.d.jobs.start('net.discover', {}, actor.id, actor.meta);
    await this.d.audit.append({ actorType: 'owner', actorId: actor.id, action: 'network.discovery.requested', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'privileged_job', targetId: job._id });
    return { jobId: job._id };
  }

  /** Job hook (net.discover succeeded): store the classified snapshot and refresh the observed networks. */
  async commit(job: JobDoc): Promise<void> {
    const file = `${this.d.dir}/discovery.json`;
    const text = await readFile(file, 'utf8');
    if (text.length > 1_048_576) throw new Error('discovery.json is larger than 1 MB');
    const parsed = DiscoveryFile.parse(JSON.parse(text));
    const { base, observed } = classifyDiscovery(parsed);
    const at = new Date(parsed.at);
    const doc: DiscoveryDoc = { _id: randomUUID(), at: Number.isNaN(at.getTime()) ? this.d.now() : at, sha256: createHash('sha256').update(text).digest('hex'), job_id: job._id, data: base, raw_bytes: Buffer.byteLength(text) };
    await this.col().insertOne(doc);
    await this.d.planner.setObserved(observed, job.requested_by);
  }

  async latest(): Promise<{ id: string; at: string; data: AddressClassification } | null> {
    const d = await this.col().find({}).sort({ at: -1 }).limit(1).next();
    return d ? { id: d._id, at: d.at.toISOString(), data: d.data } : null;
  }

  private async rtcPublic(): Promise<string | null> {
    try {
      const text = await readFile(this.d.runtimeEnvFile, 'utf8');
      const m = /^RTC_PUBLIC_IPV4=(\S+)$/m.exec(text);
      return m && parseIpv4(m[1]!) !== null ? m[1]! : null;
    } catch {
      return null;
    }
  }

  private async natEgress(): Promise<{ value: string | null; error: string | null; at: Date | null }> {
    const t = this.d.now().getTime();
    if (!this.nat || t - this.nat.at > NAT_TTL_MS) {
      try {
        const value = await this.d.natProbe();
        this.nat = { at: t, value, error: value ? null : 'the external resolver returned no address' };
      } catch (err) {
        this.nat = { at: t, value: null, error: `the external address check failed (${err instanceof Error ? err.message : 'error'})` };
      }
    }
    return { value: this.nat.value, error: this.nat.error, at: new Date(this.nat.at) };
  }

  async classify(): Promise<AddressClassification | null> {
    const last = await this.latest();
    if (!last) return null;
    const data: AddressClassification = JSON.parse(JSON.stringify(last.data));
    const owner = await this.d.ownerPublicIp().catch(() => null);
    if (owner) data.providerPublicIp = { value: owner, source: 'owner_confirmed' };
    const nat = await this.natEgress();
    const ifPublic = data.interfaceAddresses.filter((a) => a.kind === 'public').map((a) => a.address);
    data.natEgressIp = { value: nat.value, checkedAt: nat.at ? nat.at.toISOString() : null, matchesInterface: nat.value ? ifPublic.includes(nat.value) : null, error: nat.error };
    if (nat.value && ifPublic.length && !ifPublic.includes(nat.value)) {
      data.warnings = [...data.warnings, `The address this server's traffic leaves with (${nat.value}) differs from the public address on its interface (${ifPublic[0]}). The provider NATs this server: use the provider-assigned public address for DNS and SIP.`];
    }
    const rtc = await this.rtcPublic();
    if (rtc) data.advertisedMedia = { value: rtc, source: 'rtc_public_ipv4', note: 'RTC_PUBLIC_IPV4 from the runtime configuration (WebRTC ICE candidates).' };
    data.carriers = this.carrierFn ? await this.carrierFn().catch(() => []) : [];
    data.operatorNetworks = (await this.d.planner.list({ purpose: 'carrier' })).map((a) => ({ cidr: a.cidr, label: a.label, ownerId: a.ownerRef?.id ?? null }));
    return data;
  }

  private checkProbeTarget(ip: string): void {
    const p = parseCidr(`${ip}/32`);
    if (!p) throw new NetError('validation_failed', 'enter an IPv4 address like 203.0.113.10');
    const sp = specialRange(p);
    if (sp) throw new NetError('validation_failed', `${ip} is a ${sp} address and cannot be probed`);
  }

  async routeLookup(ip: string, actor: NetActor): Promise<RouteLookup> {
    this.checkProbeTarget(ip);
    const reqId = newRequestId();
    await runJob(this.d.jobs, () => this.d.jobs.start('net.route_get', { reqId, ip }, actor.id, actor.meta), this.d.waitMs);
    const p = RouteFile.safeParse(await readNetJson(this.d.dir, 'route-get.json'));
    if (!p.success || p.data.reqId !== reqId || !p.data.result) throw new NetError('agent_failed', 'the route lookup result could not be read');
    const r = p.data.result;
    const dev = r.dev ?? null;
    return { ip, dev, gateway: r.gateway && parseIpv4(r.gateway) !== null ? r.gateway : null, src: r.prefsrc && parseIpv4(r.prefsrc) !== null ? r.prefsrc : null, table: r.table ?? 'main', viaWireguard: !!dev && /^wg-bz/.test(dev), raw: JSON.stringify(r).slice(0, 600) };
  }

  async ping(ip: string, count: number, actor: NetActor): Promise<PingResult> {
    this.checkProbeTarget(ip);
    const n = Math.min(5, Math.max(1, Math.trunc(count || 3)));
    const reqId = newRequestId();
    await runJob(this.d.jobs, () => this.d.jobs.start('net.ping', { reqId, ip, count: n }, actor.id, actor.meta), this.d.waitMs);
    const p = PingFile.safeParse(await readNetJson(this.d.dir, 'ping.json'));
    if (!p.success || p.data.reqId !== reqId) throw new NetError('agent_failed', 'the ping result could not be read');
    return { ip, sent: p.data.sent, received: p.data.received, rttAvgMs: p.data.rttAvgMs };
  }
}
