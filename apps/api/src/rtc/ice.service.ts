import { createHmac } from 'node:crypto';
import { RTC_WS_PATH, RtcError, type IceGrant, type IceServer, type IceSubject, type RtcProvider, type WssInfo } from './contracts';
import { DEFAULT_RTC_SETTINGS, NOT_RUN, RtcApplyInput, RtcSettingsInput, loadRtcEnv, type ProbeResult, type RtcEnv, type RtcSettings, type RtcStatusView } from './rtc-model';
import { stunBinding, turnAllocate, wsUpgrade } from './turn-probe';
import type { JobDoc, JobService, RequestMeta } from '../jobs/job.service';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { RtcQuotaService } from './rtc-quotas';

/**
 * ICE credential service (blueprint §12, ADR-30/31). TURN REST credentials for coturn `use-auth-secret`:
 *   username   = "<expiryUnix>:<tag>"
 *   credential = base64( HMAC-SHA1( TURN_SECRET, username ) )
 * coturn validates the timestamp on every authenticated request including Refresh, so the TTL bounds the longest
 * relayed call. The shared secret is read from runtime.env (root:betazen-api 0640) and never stored in the database.
 */
export interface IceServiceOptions {
  cacheMs?: number;
  probe?: { stunHost?: string; stunPort?: number; asteriskWsUrl?: string; nginxWssUrl?: string; timeoutMs?: number };
}

interface SettingRow<T> {
  _id: string;
  value: T;
  updated_at: Date;
  updated_by: string;
}
interface AppliedValue {
  enabled: boolean;
  relayMin: number;
  relayMax: number;
  at: string;
  jobId: string;
}
interface ProbeValue {
  at: string;
  stun: ProbeResult;
  turnAllocate: ProbeResult;
  asteriskWs: ProbeResult;
  nginxWss: ProbeResult;
}
interface ActiveDomains {
  adminHost: string;
  apiHost: string | null;
  staging: boolean;
}

const SETTINGS_ID = 'rtc.settings';
const APPLIED_ID = 'rtc.applied';
const PROBE_ID = 'rtc.last_probe';
const ACTIVE_DOMAINS_ID = 'domains.active';

export function turnCredential(secret: string, expiryUnix: number, tag: string): { username: string; credential: string } {
  const username = `${expiryUnix}:${tag}`;
  return { username, credential: createHmac('sha1', secret).update(username).digest('base64') };
}

export class IceService implements RtcProvider {
  private cache: { at: number; env: RtcEnv } | null = null;
  private readonly cacheMs: number;
  /** Phase 13: issuance quotas per application, voice account and owner (ADR-61). */
  readonly quotas: RtcQuotaService;

  constructor(
    private readonly deps: { store: Store; audit: AuditLog; jobs: JobService; now: () => Date; runtimeEnvFile: string },
    private readonly opts: IceServiceOptions = {},
  ) {
    this.cacheMs = opts.cacheMs ?? 2000;
    this.quotas = new RtcQuotaService({ store: deps.store, audit: deps.audit, now: deps.now });
  }

  private settingsCol() {
    return this.deps.store.col<SettingRow<unknown>>('server_settings');
  }

  private env(): RtcEnv {
    const t = Date.now();
    if (this.cache && t - this.cache.at < this.cacheMs) return this.cache.env;
    const env = loadRtcEnv(this.deps.runtimeEnvFile);
    this.cache = { at: t, env };
    return env;
  }

  /** Records what a successful rtc.apply job did (the installer's own apply is visible in runtime.env). */
  registerJobHooks(jobs: JobService): void {
    jobs.onSuccess('rtc.apply', async (job: JobDoc) => {
      const p = job.params as { enabled: boolean; relayMin: number; relayMax: number };
      const now = this.deps.now();
      const value: AppliedValue = { enabled: p.enabled, relayMin: p.relayMin, relayMax: p.relayMax, at: now.toISOString(), jobId: job._id };
      await this.settingsCol().updateOne({ _id: APPLIED_ID }, { $set: { value, updated_at: now, updated_by: job.requested_by } }, { upsert: true });
      this.cache = null;
    });
  }

  // ------------------------------------------------------------------------ settings

  async settings(): Promise<RtcSettings> {
    const row = (await this.settingsCol().findOne({ _id: SETTINGS_ID })) as SettingRow<Partial<RtcSettings>> | null;
    return { ...DEFAULT_RTC_SETTINGS, ...(row?.value ?? {}) };
  }

  async updateSettings(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<RtcSettings> {
    const input = RtcSettingsInput.parse(raw);
    const next = { ...(await this.settings()), ...input };
    const now = this.deps.now();
    await this.settingsCol().updateOne({ _id: SETTINGS_ID }, { $set: { value: next, updated_at: now, updated_by: actorId } }, { upsert: true });
    await this.deps.audit.append({
      actorType: 'owner',
      actorId,
      action: 'rtc.settings.updated',
      targetType: 'rtc_settings',
      targetId: SETTINGS_ID,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { changed: Object.keys(input), enabled: next.enabled, ttlSeconds: next.credentialTtlSeconds, forceRelay: next.forceRelay },
    });
    return next;
  }

  // ------------------------------------------------------------------------ provider

  async enabled(): Promise<boolean> {
    const env = this.env();
    if (!env.installed || !env.turnEnabled) return false;
    return (await this.settings()).enabled;
  }

  /** Where clients connect: the API hostname's trusted certificate when a domain is active, else the IP's self-signed one. */
  async wss(): Promise<WssInfo | null> {
    const active = (await this.settingsCol().findOne({ _id: ACTIVE_DOMAINS_ID })) as SettingRow<ActiveDomains> | null;
    const host = active?.value && !active.value.staging ? (active.value.apiHost ?? active.value.adminHost) : null;
    if (host) return { url: `wss://${host}${RTC_WS_PATH}`, domain: host, certificateTrusted: true };
    const ip = this.env().publicIpv4;
    return ip ? { url: `wss://${ip}${RTC_WS_PATH}`, domain: ip, certificateTrusted: false } : null;
  }

  async issue(subject: IceSubject, ctx: { appId: string | null } = { appId: null }): Promise<IceGrant> {
    const env = this.env();
    if (!(await this.enabled()) || !env.turnSecret || !env.publicIpv4) {
      throw new RtcError(503, 'webrtc_unavailable', 'WebRTC calling is not available: TURN is not installed, not supported on this server, or disabled by the owner');
    }
    const settings = await this.settings();
    const now = this.deps.now();
    const ttl = settings.credentialTtlSeconds;
    const expiry = Math.floor(now.getTime() / 1000) + ttl;
    const tag = `${subject.kind === 'voice_account' ? 'va' : 'ep'}-${subject.id}`;
    const { username, credential } = turnCredential(env.turnSecret, expiry, tag);
    await this.quotas.reserve(subject, ctx.appId, new Date(expiry * 1000)); // RtcError 429 when a quota is used up; atomic
    const host = env.tlsHost ?? env.publicIpv4;
    const iceServers: IceServer[] = [
      { urls: [`stun:${host}:${env.turnPort}`] },
      { urls: [`turn:${host}:${env.turnPort}?transport=udp`, `turn:${host}:${env.turnPort}?transport=tcp`], username, credential },
    ];
    if (env.tlsHost) iceServers.push({ urls: [`turns:${env.tlsHost}:${env.turnTlsPort}?transport=tcp`], username, credential });
    return { iceServers, iceTransportPolicy: settings.forceRelay ? 'relay' : 'all', expiresAt: new Date(expiry * 1000).toISOString(), ttlSeconds: ttl };
  }

  // ------------------------------------------------------------------------ owner status, probes, apply

  async status(): Promise<RtcStatusView> {
    const env = this.env();
    const [settings, applied, probe, wss, webrtcEndpoints] = await Promise.all([
      this.settings(),
      this.settingsCol().findOne({ _id: APPLIED_ID }) as Promise<SettingRow<AppliedValue> | null>,
      this.settingsCol().findOne({ _id: PROBE_ID }) as Promise<SettingRow<ProbeValue> | null>,
      this.wss(),
      this.deps.store.col<{ enabled: boolean; webrtc?: boolean }>('sip_endpoints').countDocuments({ enabled: true, webrtc: true }),
    ]);
    const host = env.installed ? (env.tlsHost ?? env.publicIpv4) : null;
    const p = probe?.value;
    return {
      installed: env.installed,
      enabled: env.installed && env.turnEnabled && settings.enabled,
      natUnsupported: env.natUnsupported,
      publicIpv4: env.publicIpv4,
      turn: {
        host,
        tlsHost: env.tlsHost,
        ports: { udp: env.turnPort, tcp: env.turnPort, tls: env.tlsHost ? env.turnTlsPort : null },
        relayRange: env.relayMin !== null && env.relayMax !== null ? { min: env.relayMin, max: env.relayMax } : null,
        applied: applied?.value ?? null,
      },
      wss: { url: wss?.url ?? null, certificateTrusted: wss?.certificateTrusted ?? false },
      probes: {
        at: p?.at ?? null,
        stun: p?.stun ?? NOT_RUN,
        turnAllocate: p?.turnAllocate ?? NOT_RUN,
        asteriskWs: p?.asteriskWs ?? NOT_RUN,
        nginxWss: p?.nginxWss ?? NOT_RUN,
      },
      // The ws transport is rendered exactly when an enabled endpoint has webrtc = yes.
      asterisk: { webrtcEndpoints, wsTransportRendered: webrtcEndpoints > 0 },
      settings,
    };
  }

  /** Runs the four checks for real and stores the results. */
  async probe(): Promise<RtcStatusView> {
    const env = this.env();
    const o = this.opts.probe ?? {};
    const timeoutMs = o.timeoutMs ?? 4000;
    const skipped = (why: string): ProbeResult => ({ ok: null, detail: why, ms: null });
    const stunHost = o.stunHost ?? env.publicIpv4;
    const stunPort = o.stunPort ?? env.turnPort;
    const active = (await this.settingsCol().findOne({ _id: ACTIVE_DOMAINS_ID })) as SettingRow<ActiveDomains> | null;
    const apiHost = active?.value ? (active.value.apiHost ?? active.value.adminHost) : undefined;

    let stun: ProbeResult;
    let alloc: ProbeResult;
    if (!stunHost || (!env.installed && !o.stunHost)) {
      stun = skipped('WebRTC is not installed on this server');
      alloc = skipped('WebRTC is not installed on this server');
    } else if (!env.turnEnabled && !o.stunHost) {
      stun = skipped('TURN is disabled');
      alloc = skipped('TURN is disabled');
    } else {
      stun = await stunBinding(stunHost, stunPort, timeoutMs);
      if (env.turnSecret) {
        // A fresh 60-second credential, exactly what a client would receive.
        const cred = turnCredential(env.turnSecret, Math.floor(this.deps.now().getTime() / 1000) + 60, 'probe');
        alloc = await turnAllocate(stunHost, stunPort, cred.username, cred.credential, timeoutMs);
      } else {
        alloc = skipped('no TURN secret in runtime.env');
      }
    }
    const wsOpts = { timeoutMs };
    const [asteriskWs, nginxWss] = await Promise.all([
      wsUpgrade(o.asteriskWsUrl ?? 'ws://127.0.0.1:8088/ws', wsOpts),
      // Tests routing through nginx; the certificate is reported separately (setup status), so it is not verified here.
      wsUpgrade(o.nginxWssUrl ?? `wss://127.0.0.1${RTC_WS_PATH}`, { ...wsOpts, rejectUnauthorized: false, ...(apiHost ? { servername: apiHost } : {}) }),
    ]);
    const now = this.deps.now();
    const value: ProbeValue = { at: now.toISOString(), stun, turnAllocate: alloc, asteriskWs, nginxWss };
    await this.settingsCol().updateOne({ _id: PROBE_ID }, { $set: { value, updated_at: now, updated_by: 'owner' } }, { upsert: true });
    return this.status();
  }

  /** Writes the coturn configuration through the privileged agent (job `rtc.apply`). */
  async apply(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<JobDoc> {
    const input = RtcApplyInput.parse(raw);
    const env = this.env();
    if (input.enabled && !env.installed) {
      throw new RtcError(503, 'webrtc_unavailable', env.natUnsupported ? 'WebRTC is not supported on this server (the public IPv4 address is not on a network interface)' : 'WebRTC is not installed: re-run the installer');
    }
    // The coturn limits always travel with the apply, so an owner apply never resets them to the helper defaults.
    const q = await this.quotas.get();
    const params = input.userQuota !== undefined ? input : { ...input, userQuota: q.allocationsPerCredential, maxKbps: q.perAllocationKbps, capacityMbps: q.serverBandwidthMbps };
    const job = await this.deps.jobs.start('rtc.apply', params, actorId, meta);
    this.cache = null;
    return job;
  }
}
