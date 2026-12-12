import type { AppConfig } from '../config';
import type { Store } from '../database/mongo';
import type { EventsModule } from '../events';
import { createAlertMailer, type AlertMailer } from '../notify/mailer';
import { SmtpSettingsService, type SmtpSettingsOptions } from '../notify/smtp-settings.service';
import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import type { CallRuntime } from '../telephony/call-runtime';
import type { CdrIngestor } from '../telephony/cdr-ingest';
import { AlertService } from './alert.service';
import { MetricsCollector, type CollectorDeps } from './collector';
import { MetricsServer } from './metrics-server';
import { unitOfKey, type MetricUnit } from './model';
import { labelsOfKey, renderPrometheus } from './prometheus';
import { RtpQualitySampler, type RtpSamplerOptions } from './rtp-quality';

export interface MonitoringDeps {
  store: Store;
  audit: AuditLog;
  vault: SecretVault;
  config: AppConfig;
  calls: CallRuntime;
  cdr: CdrIngestor;
  events?: EventsModule;
  now: () => Date;
  log: (level: 'warn' | 'error', msg: string) => void;
  mailer?: AlertMailer;
  procRoot?: string;
  metricsPort?: number;
  /** Phase 13: gauges whose source lives in another module. The object is read on every collection pass, so it can be completed after construction. */
  hardening?: CollectorDeps['hardening'];
  /** Tests: collector, sampler and SMTP overrides. */
  test?: { collector?: Partial<CollectorDeps>; sampler?: RtpSamplerOptions; smtp?: SmtpSettingsOptions };
}

export interface MetricValue {
  key: string;
  value: number | null;
  unit: MetricUnit;
  status: 'ok' | 'warning' | 'critical' | 'unknown';
  labels: Record<string, string>;
}

export interface MonitoringSummary {
  at: string | null;
  collectedIn: number | null;
  errors: string[];
  metrics: MetricValue[];
  services: { name: string; up: boolean | null }[];
  trunks: { name: string; up: boolean | null; active: number; max: number }[];
  quality: { sampledLegs: number; poorLegs: number; jitterAvgMs: number | null; lossAvgPct: number | null; rttAvgMs: number | null } | null;
  firingAlerts: number;
  maintenance: { active: boolean; kind: string | null; since: string | null };
  metricsEndpoint: { port: number | null; listening: boolean };
}

export interface MonitoringModule {
  collector: MetricsCollector;
  alerts: AlertService;
  quality: RtpQualitySampler;
  smtp: SmtpSettingsService;
  metricsServer: MetricsServer;
  summary(): Promise<MonitoringSummary>;
  start(): void;
  stop(): Promise<void>;
}

export function createMonitoringModule(d: MonitoringDeps): MonitoringModule {
  const collector = new MetricsCollector({ store: d.store, config: d.config, calls: d.calls, cdr: d.cdr, now: d.now, log: d.log, procRoot: d.procRoot, hardening: d.hardening, ...d.test?.collector });
  const smtp = new SmtpSettingsService(d.store, d.vault, d.audit, d.now, d.test?.smtp);
  const mailer = d.mailer ?? createAlertMailer(smtp, d.now);
  const alerts = new AlertService({ store: d.store, audit: d.audit, collector, mailer: () => mailer, now: d.now, log: d.log, smtpConfigured: async () => (await smtp.get()).configured });
  const quality = new RtpQualitySampler(d.store, d.calls, d.now, d.log, d.test?.sampler);
  const metricsServer = new MetricsServer(() => renderPrometheus(collector.latest() ?? { g: {} }), d.log);
  const port = d.metricsPort ?? d.config.BETAZEN_METRICS_PORT;

  async function summary(): Promise<MonitoringSummary> {
    const snap = collector.latest();
    const g = snap?.g ?? {};
    const [status, firing, maint] = await Promise.all([
      alerts.statusByKey(g),
      alerts.firingCount(),
      d.store.col<{ value: { active?: boolean; kind?: string | null; since?: string | null } }>('server_settings').findOne({ _id: 'ops.maintenance' as never }),
    ]);
    const metrics: MetricValue[] = Object.keys(g)
      .sort()
      .map((key) => ({ key, value: g[key]!, unit: unitOfKey(key), status: status.get(key) ?? 'unknown', labels: labelsOfKey(key) }));
    const services = Object.keys(g)
      .filter((k) => k.startsWith('service.'))
      .map((k) => ({ name: k.slice('service.'.length), up: g[k] === 1 }));
    const trunkNames = new Set<string>();
    for (const k of Object.keys(g)) {
      const m = /^trunk\.([a-z0-9_-]+)\.(up|active|max)$/.exec(k);
      if (m) trunkNames.add(m[1]!);
    }
    const trunks = [...trunkNames].sort().map((name) => ({ name, up: typeof g[`trunk.${name}.up`] === 'number' ? g[`trunk.${name}.up`] === 1 : null, active: g[`trunk.${name}.active`] ?? 0, max: g[`trunk.${name}.max`] ?? 0 }));
    const m = maint?.value;
    return {
      at: snap ? snap.at.toISOString() : null,
      collectedIn: typeof g['collector.duration_ms'] === 'number' ? g['collector.duration_ms'] : null,
      errors: snap?.errors ?? [],
      metrics,
      services,
      trunks,
      quality:
        typeof g['rtp.sampled_legs'] === 'number'
          ? { sampledLegs: g['rtp.sampled_legs'], poorLegs: g['rtp.poor_legs'] ?? 0, jitterAvgMs: g['rtp.jitter_ms.avg'] ?? null, lossAvgPct: g['rtp.loss_pct.avg'] ?? null, rttAvgMs: g['rtp.rtt_ms.avg'] ?? null }
          : null,
      firingAlerts: firing,
      maintenance: { active: !!m?.active, kind: m?.kind ?? null, since: m?.since ?? null },
      metricsEndpoint: { port: metricsServer.status().port ?? (port > 0 ? port : null), listening: metricsServer.status().listening },
    };
  }

  return {
    collector,
    alerts,
    quality,
    smtp,
    metricsServer,
    summary,
    start() {
      void collector.start().catch((e) => d.log('warn', `metrics collector: ${e instanceof Error ? e.message : String(e)}`));
      alerts.start();
      quality.start();
      void metricsServer.start(port).catch((e) => d.log('warn', `metrics listener: ${e instanceof Error ? e.message : String(e)}`));
    },
    async stop() {
      collector.stop();
      alerts.stop();
      quality.stop();
      await metricsServer.stop();
    },
  };
}
