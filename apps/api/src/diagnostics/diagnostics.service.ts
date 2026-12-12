import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { AppConfig } from '../config';
import type { Store } from '../database/mongo';
import { isDuplicateKey } from '../database/mongo';
import { ApiError } from '../http/http-support';
import type { RequestMeta } from '../auth/owner-auth.service';
import type { OwnerAuthService } from '../auth/owner-auth.service';
import type { AuditLog } from '../security/audit-log';
import { p15col } from '../security/p15-security';
import { diskUsage, serviceStates } from '../system/system-info';
import {
  ALL_TESTS,
  DIAG_CATEGORIES,
  emptySummary,
  type DiagCategory,
  type DiagContext,
  type DiagResult,
  type DiagStatus,
  type DiagnosticRunView,
  type DiagnosticsOptions,
  type DiscoveryLite,
} from './catalog';
import { runTests } from './runner';

const execFileP = promisify(execFile);

interface RunDoc {
  _id: string;
  state: 'running' | 'finished' | 'failed';
  requested_by: string;
  started_at: Date;
  finished_at?: Date | null;
  categories: DiagCategory[];
  results: DiagResult[];
  summary: Record<DiagStatus, number>;
  node_id: string;
  running_lock?: true;
  error?: string | null;
}

/** Everything the tests read, wired by phase15.ts from the real services (narrow so tests can fake it). */
export interface DiagnosticsDeps {
  appConfig: Pick<AppConfig, 'BETAZEN_NODE_ID' | 'BETAZEN_RUNTIME_ENV_FILE'>;
  store: Store;
  audit: AuditLog;
  auth: OwnerAuthService;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  domains: { overview(): Promise<{ publicIpv4: { effective: string | null }; hosts: { role: string; fqdn: string | null; enabled: boolean; dnsStatus: string; problems: string[] }[] }> };
  sip: { hasPendingChanges(): Promise<boolean>; liveStatus(): Promise<{ reachable: boolean; error?: string; endpoints: { resource: string; state: string }[] }> };
  calls: { status(): Promise<{ configured: boolean; connected: boolean; lastError: string | null; activeCalls: number }> };
  rtc: { status(): Promise<unknown>; probe(): Promise<unknown> };
  ops: { status: { firewall(): Promise<unknown | null> } };
  discovery: { snapshot(): Promise<{ at: string; data: unknown } | null> };
  ssh: { status(): Promise<{ at: string | null; effective: { passwordAuthentication: string; permitRootLogin: string } }> };
  classifyListeners: DiagContext['classify'];
  emailOtp: { summary(): Promise<{ active: boolean; smtpConfigured: boolean; smtpVerifiedAt: string | null }> };
  webauthn: { count(): Promise<number> };
  /** The Configuration Center (drift summary). */
  config: { driftSummary(): Promise<{ drifted: number; missing: number; scannedAt: string | null } | null> };
  options?: DiagnosticsOptions;
  /** Tests: replace system probes. */
  system?: Partial<Pick<DiagContext, 'exec' | 'disk' | 'serviceStates'>>;
}

const HOUR_RUNS = { count: 6, windowMs: 10 * 60_000 };

export class DiagnosticsService {
  private recovered = false;

  constructor(private readonly d: DiagnosticsDeps) {}

  private runs() {
    return p15col<RunDoc>(this.d.store, 'diagnostic_runs');
  }

  catalog() {
    return ALL_TESTS.map((t) => ({ id: t.id, category: t.category, title: t.title, critical: t.critical, explanation: t.explanation }));
  }

  private view(r: RunDoc, withResults = true): DiagnosticRunView {
    const crit = r.results.filter((x) => x.critical && x.status === 'fail').length;
    return {
      id: r._id,
      state: r.state,
      startedAt: new Date(r.started_at).toISOString(),
      finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
      categories: r.categories,
      summary: r.summary,
      criticalFailures: crit,
      results: withResults ? r.results : [],
      nodeId: r.node_id,
      error: r.error ?? null,
    };
  }

  private async recover(): Promise<void> {
    if (this.recovered) return;
    this.recovered = true;
    await this.runs().updateMany(
      { state: 'running' },
      { $set: { state: 'failed', finished_at: this.d.now(), error: 'interrupted: the API restarted while the run was in progress' }, $unset: { running_lock: '' } },
    );
  }

  private buildContext(): DiagContext {
    const d = this.d;
    const domainsActive = async () => (await d.store.col<{ _id: string; value: { adminHost?: string; apiHost?: string } }>('server_settings').findOne({ _id: 'domains.active' } as never))?.value ?? null;
    const rtcView = async () => d.rtc.status() as Promise<{ installed: boolean; enabled: boolean; probes: Record<'stun' | 'turnAllocate' | 'asteriskWs' | 'nginxWss', { ok: boolean | null; detail: string }>; turn: { tlsHost: string | null; ports: { tls: number | null } } }>;
    return {
      now: d.now,
      nodeId: d.appConfig.BETAZEN_NODE_ID,
      configNodeId: d.appConfig.BETAZEN_NODE_ID,
      store: d.store,
      opts: d.options ?? {},
      runtimeEnvFile: d.appConfig.BETAZEN_RUNTIME_ENV_FILE ?? '/etc/betazen-sip/runtime.env',
      adminHost: async () => (await domainsActive())?.adminHost ?? null,
      apiHost: async () => (await domainsActive())?.apiHost ?? null,
      hosts: async () => (await d.domains.overview()).hosts,
      publicIpv4: async () => (await d.domains.overview()).publicIpv4.effective,
      turnTlsHost: async () => (await rtcView()).turn.tlsHost,
      callRuntime: () => d.calls.status(),
      sipPending: () => d.sip.hasPendingChanges(),
      sipLive: () => d.sip.liveStatus(),
      rtc: async () => {
        const r = await rtcView();
        return { installed: r.installed, enabled: r.enabled, turnTls: r.turn.ports.tls !== null, probes: r.probes };
      },
      rtcProbe: async () => {
        await d.rtc.probe();
      },
      firewall: async () => (await d.ops.status.firewall()) as never,
      discovery: async () => {
        const s = await d.discovery.snapshot();
        return s ? { at: new Date(s.at).toISOString(), data: s.data as DiscoveryLite } : null;
      },
      ssh: async () => {
        const s = await d.ssh.status();
        return { passwordAuthentication: s.effective.passwordAuthentication, permitRootLogin: s.effective.permitRootLogin, at: s.at };
      },
      classify: d.classifyListeners,
      emailOtp: () => d.emailOtp.summary(),
      keysCount: () => d.webauthn.count(),
      totpEnrolled: async () => (await d.auth.ownerProfile())?.totpEnrolledAt != null,
      recoveryCodes: async () => {
        const o = await d.auth.ownerProfile();
        return o ? d.auth.remainingRecoveryCodes(o.id) : 0;
      },
      auditChain: () => d.audit.verifyChain(),
      drift: () => d.config.driftSummary(),
      serviceStates: d.system?.serviceStates ?? ((names) => serviceStates(names) as Promise<Record<string, string>>),
      exec: d.system?.exec ?? (async (cmd, args) => (await execFileP(cmd, args, { timeout: 3000, maxBuffer: 262_144 })).stdout),
      disk: d.system?.disk ?? ((p) => diskUsage(p)),
      counts: async () => ({
        trunks: await d.store.col('sip_trunks').countDocuments({ enabled: true } as never),
        endpoints: await d.store.col('sip_endpoints').countDocuments({ enabled: true } as never),
      }),
    };
  }

  async start(input: { categories?: DiagCategory[]; tests?: string[] }, actorId: string, meta: RequestMeta): Promise<DiagnosticRunView> {
    await this.recover();
    const known = new Set(ALL_TESTS.map((t) => t.id));
    for (const t of input.tests ?? []) if (!known.has(t)) throw new ApiError(422, 'validation_failed', `unknown test ${t}`);
    for (const c of input.categories ?? []) if (!DIAG_CATEGORIES.includes(c)) throw new ApiError(422, 'validation_failed', `unknown category ${c}`);
    const defs = ALL_TESTS.filter((t) => (!input.tests?.length || input.tests.includes(t.id)) && (!input.categories?.length || input.categories.includes(t.category)));
    if (defs.length === 0) throw new ApiError(422, 'validation_failed', 'no test matches the selection');
    const now = this.d.now();
    const recent = await this.runs().countDocuments({ started_at: { $gt: new Date(now.getTime() - HOUR_RUNS.windowMs) } });
    if (recent >= HOUR_RUNS.count) throw new ApiError(429, 'rate_limited', 'too many diagnostic runs; try again in a few minutes', { retryAfter: 60 });
    if (await this.runs().findOne({ running_lock: true })) throw new ApiError(409, 'diagnostics_running', 'a diagnostic run is already in progress');
    const doc: RunDoc = {
      _id: randomUUID(),
      state: 'running',
      requested_by: actorId,
      started_at: now,
      categories: [...new Set(defs.map((t) => t.category))],
      results: [],
      summary: emptySummary(),
      node_id: this.d.appConfig.BETAZEN_NODE_ID,
      running_lock: true,
    };
    try {
      await this.runs().insertOne(doc);
    } catch (e) {
      if (isDuplicateKey(e)) throw new ApiError(409, 'diagnostics_running', 'a diagnostic run is already in progress');
      throw e;
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'diagnostics.run.started', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'diagnostic_run', targetId: doc._id, details: { tests: defs.length } });
    void this.execute(doc._id, defs, actorId);
    return this.view(doc);
  }

  private async execute(id: string, defs: typeof ALL_TESTS, actorId: string): Promise<void> {
    const o = this.d.options ?? {};
    try {
      const results = await runTests(defs, this.buildContext(), { concurrency: 4, testTimeoutMs: o.testTimeoutMs ?? 10_000, runTimeoutMs: o.runTimeoutMs ?? 90_000 });
      const summary = emptySummary();
      for (const r of results) summary[r.status]++;
      await this.runs().updateOne({ _id: id }, { $set: { state: 'finished', finished_at: this.d.now(), results, summary }, $unset: { running_lock: '' } });
      await this.d.audit.append({ actorType: 'system', actorId, action: 'diagnostics.run.finished', result: 'success', targetType: 'diagnostic_run', targetId: id, details: { ...summary, criticalFailures: results.filter((r) => r.critical && r.status === 'fail').length } });
    } catch (e) {
      this.d.log('error', `diagnostic run failed: ${e instanceof Error ? e.message : String(e)}`);
      await this.runs().updateOne({ _id: id }, { $set: { state: 'failed', finished_at: this.d.now(), error: 'the run could not complete' }, $unset: { running_lock: '' } }).catch(() => undefined);
    }
  }

  async get(id: string): Promise<DiagnosticRunView> {
    await this.recover();
    const r = await this.runs().findOne({ _id: id });
    if (!r) throw new ApiError(404, 'not_found', 'diagnostic run not found');
    return this.view(r);
  }

  async list(cursor: string | undefined, limit: number): Promise<{ items: Omit<DiagnosticRunView, 'results'>[]; nextCursor: string | null }> {
    await this.recover();
    const n = Math.min(Math.max(1, Math.trunc(limit) || 20), 100);
    let filter: Record<string, unknown> = {};
    if (cursor) {
      const m = /^(\d{10,16})_([0-9a-f-]{36})$/.exec(cursor);
      if (!m) throw new ApiError(422, 'validation_failed', 'invalid cursor');
      const at = new Date(Number(m[1]));
      filter = { $or: [{ started_at: { $lt: at } }, { started_at: at, _id: { $lt: m[2]! } }] };
    }
    const rows = await this.runs().find(filter as never).sort({ started_at: -1, _id: -1 }).limit(n + 1).toArray();
    const page = rows.slice(0, n);
    const last = page[page.length - 1];
    const items = page.map((r) => {
      const { results: _results, ...rest } = this.view(r, false);
      void _results;
      return rest;
    });
    return { items, nextCursor: rows.length > n && last ? `${new Date(last.started_at).getTime()}_${last._id}` : null };
  }

  async report(id: string): Promise<{ filename: string; body: string }> {
    const v = await this.get(id);
    const stamp = new Date(v.startedAt).toISOString().replace(/[-:]/g, '').slice(0, 13).replace('T', '-');
    const body = JSON.stringify({ generatedAt: this.d.now().toISOString(), nodeId: v.nodeId, run: v }, null, 2);
    return { filename: `betazen-diagnostics-${stamp}-${id.slice(0, 8)}.json`, body };
  }

  async latestSummary(): Promise<{ id: string; finishedAt: string | null; summary: Record<DiagStatus, number>; criticalFailures: number } | null> {
    const r = await this.runs().find({ state: 'finished' }).sort({ started_at: -1 }).limit(1).toArray();
    if (!r[0]) return null;
    const v = this.view(r[0], false);
    return { id: v.id, finishedAt: v.finishedAt, summary: v.summary, criticalFailures: v.criticalFailures };
  }
}
