import { sipForQ850 as sipFor } from './model';

/**
 * Prometheus text exposition (version 0.0.4) for a metric snapshot (ADR-43). Only finite numbers
 * are written; a key that is absent from the snapshot produces no series. Output is sorted so a
 * given snapshot always renders the same bytes. Labels carry service, trunk, interface and mount
 * names only: never numbers, addresses of callers or tenant names.
 */

export const DISK_MOUNT_BY_SLUG: Record<string, string> = {
  root: '/',
  recording: '/var/spool/asterisk/recording',
  recording_encrypted: '/var/lib/betazen-recordings',
  backups: '/var/lib/betazen-backups',
  mongodb: '/var/lib/mongodb',
};

interface Family {
  re: RegExp;
  name: string;
  help: string;
  type: 'gauge' | 'counter';
  labels?: (m: RegExpExecArray) => Record<string, string>;
  scale?: number;
}

const FAMILIES: Family[] = [
  { re: /^host\.cpu_ratio$/, name: 'bz_host_cpu_usage_ratio', help: 'Host CPU busy share between two samples (0..1).', type: 'gauge' },
  { re: /^host\.load(1|5|15)$/, name: 'bz_host_load', help: 'Host load average.', type: 'gauge', labels: (m) => ({ period: `${m[1]}m` }) },
  { re: /^host\.mem_total$/, name: 'bz_host_memory_total_bytes', help: 'Host memory in bytes.', type: 'gauge' },
  { re: /^host\.mem_available$/, name: 'bz_host_memory_available_bytes', help: 'Host available memory in bytes.', type: 'gauge' },
  { re: /^host\.swap_used$/, name: 'bz_host_swap_used_bytes', help: 'Host swap in use in bytes.', type: 'gauge' },
  { re: /^host\.uptime_s$/, name: 'bz_host_uptime_seconds', help: 'Host uptime in seconds.', type: 'gauge' },
  { re: /^disk\.([a-z0-9_-]+)\.total$/, name: 'bz_host_disk_total_bytes', help: 'Filesystem size in bytes.', type: 'gauge', labels: (m) => ({ mount: DISK_MOUNT_BY_SLUG[m[1]!] ?? m[1]! }) },
  { re: /^disk\.([a-z0-9_-]+)\.free$/, name: 'bz_host_disk_free_bytes', help: 'Filesystem free bytes available to unprivileged users.', type: 'gauge', labels: (m) => ({ mount: DISK_MOUNT_BY_SLUG[m[1]!] ?? m[1]! }) },
  { re: /^net\.([a-z0-9_-]+)\.rx$/, name: 'bz_host_network_receive_bytes_total', help: 'Bytes received per interface.', type: 'counter', labels: (m) => ({ iface: m[1]! }) },
  { re: /^net\.([a-z0-9_-]+)\.tx$/, name: 'bz_host_network_transmit_bytes_total', help: 'Bytes transmitted per interface.', type: 'counter', labels: (m) => ({ iface: m[1]! }) },
  { re: /^service\.([a-z0-9_-]+)$/, name: 'bz_service_up', help: 'Managed system service is active (1) or not (0).', type: 'gauge', labels: (m) => ({ service: m[1]! }) },
  { re: /^asterisk\.up$/, name: 'bz_asterisk_up', help: 'Asterisk REST interface answers (1) or not (0).', type: 'gauge' },
  { re: /^asterisk\.channels$/, name: 'bz_asterisk_channels', help: 'Channels currently in Asterisk.', type: 'gauge' },
  { re: /^asterisk\.bridges$/, name: 'bz_asterisk_bridges', help: 'Bridges currently in Asterisk.', type: 'gauge' },
  { re: /^runtime\.connected$/, name: 'bz_call_runtime_connected', help: 'Call runtime is connected to Asterisk (1) or not (0).', type: 'gauge' },
  { re: /^calls\.active\.(inbound|outbound|internal)$/, name: 'bz_calls_active', help: 'Calls that are not finished, by direction.', type: 'gauge', labels: (m) => ({ direction: m[1]! }) },
  { re: /^calls\.started_5m$/, name: 'bz_calls_started_5m', help: 'Calls created in the last 5 minutes.', type: 'gauge' },
  { re: /^calls\.failed_5m$/, name: 'bz_calls_failed_5m', help: 'Calls that failed among those created in the last 5 minutes.', type: 'gauge' },
  { re: /^calls\.answered_5m$/, name: 'bz_calls_answered_5m', help: 'Calls that were answered among those created in the last 5 minutes.', type: 'gauge' },
  { re: /^calls\.cps_max_1m$/, name: 'bz_calls_per_second_max_1m', help: 'Highest number of calls created in one second during the last minute.', type: 'gauge' },
  { re: /^calls\.setup_avg_s_5m$/, name: 'bz_call_setup_seconds_avg_5m', help: 'Mean seconds from creation to ringing or answer for calls of the last 5 minutes.', type: 'gauge' },
  { re: /^calls\.end_cause_1h\.([0-9]{1,3})$/, name: 'bz_call_end_cause_1h', help: 'Calls ended in the last hour by Q.850 cause; `sip` is the RFC 3398 equivalent (derived, not an observed SIP response).', type: 'gauge', labels: (m) => ({ q850: m[1]!, sip: sipFor(Number(m[1])) }) },
  { re: /^trunk\.([a-z0-9_-]+)\.up$/, name: 'bz_trunk_up', help: 'Trunk endpoint is online (1) or not (0).', type: 'gauge', labels: (m) => ({ trunk: m[1]! }) },
  { re: /^trunk\.([a-z0-9_-]+)\.active$/, name: 'bz_trunk_active_calls', help: 'Active calls on the trunk.', type: 'gauge', labels: (m) => ({ trunk: m[1]! }) },
  { re: /^trunk\.([a-z0-9_-]+)\.max$/, name: 'bz_trunk_max_channels', help: 'Configured channel limit of the trunk.', type: 'gauge', labels: (m) => ({ trunk: m[1]! }) },
  { re: /^rtp\.jitter_ms\.(avg|max)$/, name: 'bz_rtp_jitter_ms', help: 'RTP jitter of live legs in milliseconds.', type: 'gauge', labels: (m) => ({ stat: m[1]! }) },
  { re: /^rtp\.loss_pct\.(avg|max)$/, name: 'bz_rtp_loss_ratio', help: 'RTP packet loss ratio (0..1) of live legs.', type: 'gauge', labels: (m) => ({ stat: m[1]! }), scale: 0.01 },
  { re: /^rtp\.rtt_ms\.(avg|max)$/, name: 'bz_rtp_rtt_ms', help: 'RTCP round-trip time of live legs in milliseconds.', type: 'gauge', labels: (m) => ({ stat: m[1]! }) },
  { re: /^rtp\.poor_legs$/, name: 'bz_rtp_poor_legs', help: 'Live legs over a jitter, loss or round-trip limit.', type: 'gauge' },
  { re: /^rtp\.sampled_legs$/, name: 'bz_rtp_sampled_legs', help: 'Live legs with a quality sample in the last minute.', type: 'gauge' },
  { re: /^recording\.failed_24h$/, name: 'bz_recording_failures_24h', help: 'Recordings that failed in the last 24 hours.', type: 'gauge' },
  { re: /^webhook\.(pending|retrying|in_flight|dead_24h)$/, name: 'bz_webhook_dispatches', help: 'Webhook deliveries by state (dead: last 24 hours).', type: 'gauge', labels: (m) => ({ state: m[1]! }) },
  { re: /^webhook\.oldest_pending_s$/, name: 'bz_webhook_oldest_pending_seconds', help: 'Age of the oldest webhook delivery still waiting.', type: 'gauge' },
  { re: /^outbox\.events_5m$/, name: 'bz_outbox_events_5m', help: 'Events published in the last 5 minutes.', type: 'gauge' },
  { re: /^cdr\.lag_s$/, name: 'bz_cdr_ingest_lag_seconds', help: 'Seconds since the last CDR was ingested.', type: 'gauge' },
  { re: /^auth\.failures_1h$/, name: 'bz_auth_failures_1h', help: 'Failed or denied authentication events in the last hour.', type: 'gauge' },
  { re: /^tls\.([a-z0-9.-]+)\.expiry_s$/, name: 'bz_tls_cert_expiry_seconds', help: 'Seconds until the served certificate expires.', type: 'gauge', labels: (m) => ({ host: m[1]! }) },
  { re: /^backup\.last_ok_age_s$/, name: 'bz_backup_last_success_age_seconds', help: 'Age of the newest successful local backup.', type: 'gauge' },
  { re: /^backup\.last_verify_age_s$/, name: 'bz_backup_last_verified_age_seconds', help: 'Age of the newest verified backup.', type: 'gauge' },
  { re: /^backup\.offsite_age_s$/, name: 'bz_backup_offsite_last_success_age_seconds', help: 'Age of the newest off-site upload.', type: 'gauge' },
  { re: /^billing\.unrated$/, name: 'bz_billing_unrated_records', help: 'Usage records no rate card rule matched.', type: 'gauge' },
  { re: /^billing\.lag_s$/, name: 'bz_billing_rating_lag_seconds', help: 'Seconds since the rating cursor last advanced.', type: 'gauge' },
  { re: /^proc\.rss$/, name: 'bz_api_process_resident_bytes', help: 'Resident memory of the API process.', type: 'gauge' },
  { re: /^collector\.duration_ms$/, name: 'bz_metrics_collect_duration_seconds', help: 'Duration of the last collection pass.', type: 'gauge', scale: 0.001 },
  { re: /^collector\.errors\.([a-z0-9_]+)$/, name: 'bz_metrics_collect_errors_total', help: 'Collection failures per source since the API started.', type: 'counter', labels: (m) => ({ source: m[1]! }) },
  { re: /^fraud\.refusals_1h$/, name: 'bz_fraud_refusals_1h', help: 'Calls refused by fraud protection in the last hour.', type: 'gauge' },
  { re: /^fraud\.cuts_24h$/, name: 'bz_fraud_spend_cuts_24h', help: 'Live calls ended by a spend cap in the last 24 hours.', type: 'gauge' },
  { re: /^sip\.bans_active$/, name: 'bz_sip_bans_active', help: 'Addresses currently banned for failed SIP authentication.', type: 'gauge' },
  { re: /^sip\.orphans$/, name: 'bz_sip_orphan_endpoints', help: 'Application SIP endpoints without an application or voice account.', type: 'gauge' },
  { re: /^backup\.offsite_pending_age$/, name: 'bz_backup_offsite_pending_age_seconds', help: 'Age of the oldest backup held until its off-site upload.', type: 'gauge' },
  { re: /^ai\.circuits_open$/, name: 'bz_ai_circuits_open', help: 'AI provider capabilities whose circuit breaker is open.', type: 'gauge' },
  { re: /^rtc\.ws_auth_denied_1h$/, name: 'bz_rtc_ws_auth_denied_1h', help: 'WebSocket connections refused in the last hour (missing, used or expired ticket).', type: 'gauge' },
  { re: /^maintenance\.active$/, name: 'bz_maintenance_active', help: 'The owner put the server in maintenance (restore or upgrade).', type: 'gauge' },
];

export function escapeLabel(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toPrecision(12)));
}

export interface PromSnapshot {
  g: Record<string, number>;
}

export function renderPrometheus(snap: PromSnapshot): string {
  const families = new Map<string, { fam: Family; lines: string[] }>();
  for (const key of Object.keys(snap.g).sort()) {
    const raw = snap.g[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
    for (const fam of FAMILIES) {
      const m = fam.re.exec(key);
      if (!m) continue;
      const labels = fam.labels ? fam.labels(m) : {};
      const l = Object.keys(labels)
        .sort()
        .map((k) => `${k}="${escapeLabel(labels[k]!)}"`)
        .join(',');
      const v = fmt(fam.scale ? raw * fam.scale : raw);
      const entry = families.get(fam.name) ?? { fam, lines: [] };
      entry.lines.push(`${fam.name}${l ? `{${l}}` : ''} ${v}`);
      families.set(fam.name, entry);
      break;
    }
  }
  const out: string[] = [];
  for (const name of [...families.keys()].sort()) {
    const { fam, lines } = families.get(name)!;
    out.push(`# HELP ${name} ${fam.help.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}`, `# TYPE ${name} ${fam.type}`, ...lines.sort());
  }
  return out.length ? `${out.join('\n')}\n` : '';
}

/** Labels a snapshot key carries in the Prometheus output (empty for plain series). */
export function labelsOfKey(key: string): Record<string, string> {
  for (const fam of FAMILIES) {
    const m = fam.re.exec(key);
    if (m) return fam.labels ? fam.labels(m) : {};
  }
  return {};
}
