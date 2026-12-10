import { useState } from 'react';
import type { CallQualityView, MetricSeries, MetricValue, MonitoringSummary } from '../api';
import { LineChart, SERIES_COLORS, type ChartSeries } from '../charts';
import { Badge, CopyButton, EmptyState, Loading, PageHeader, TableWrap, Tabs, formatBytes, formatDuration } from '../ui';
import { Gate, Info, LoadMore, Section, Stat, fmtNum, fmtTime, useLoad, usePaged } from './ops-common';

type Tab = 'live' | 'charts' | 'quality';
type Range = MetricSeries['range'];

const LABELS: Record<string, string> = {
  'host.cpu_ratio': 'CPU usage',
  'host.load1': 'Load 1 min',
  'host.load5': 'Load 5 min',
  'host.load15': 'Load 15 min',
  'host.mem_total': 'Memory total',
  'host.mem_available': 'Memory available',
  'host.swap_used': 'Swap used',
  'host.uptime_s': 'Uptime',
  'asterisk.up': 'Asterisk reachable',
  'asterisk.channels': 'Asterisk channels',
  'asterisk.bridges': 'Asterisk bridges',
  'runtime.connected': 'Call runtime connected',
  'calls.started_5m': 'Calls started (5 min)',
  'calls.answered_5m': 'Calls answered (5 min)',
  'calls.failed_5m': 'Calls failed (5 min)',
  'calls.cps_max_1m': 'Peak calls per second (1 min)',
  'calls.setup_avg_s_5m': 'Average call setup (5 min)',
  'recording.failed_24h': 'Recording failures (24 h)',
  'webhook.pending': 'Webhooks pending',
  'webhook.retrying': 'Webhooks retrying',
  'webhook.in_flight': 'Webhooks in flight',
  'webhook.dead_24h': 'Webhooks dead (24 h)',
  'webhook.oldest_pending_s': 'Oldest pending webhook',
  'outbox.events_5m': 'Events published (5 min)',
  'cdr.lag_s': 'CDR ingest lag',
  'auth.failures_1h': 'Sign-in failures (1 h)',
  'backup.last_ok_age_s': 'Last successful backup',
  'backup.last_verify_age_s': 'Last verified backup',
  'backup.offsite_age_s': 'Last off-site upload',
  'billing.unrated': 'Unrated usage records',
  'billing.lag_s': 'Rating lag',
  'proc.rss': 'API process memory',
  'collector.duration_ms': 'Collector run time',
};

function groupOf(key: string): string {
  if (key.startsWith('host.') || key.startsWith('net.') || key.startsWith('proc.')) return 'Host';
  if (key.startsWith('disk.')) return 'Disks';
  if (key.startsWith('asterisk.') || key.startsWith('runtime.')) return 'Call engine';
  if (key.startsWith('calls.')) return 'Calls';
  if (key.startsWith('rtp.')) return 'Media quality (RTP)';
  if (key.startsWith('webhook.') || key.startsWith('outbox.') || key.startsWith('cdr.')) return 'Webhooks, events and CDR';
  if (key.startsWith('tls.')) return 'Certificates';
  if (key.startsWith('backup.') || key.startsWith('billing.')) return 'Backups and billing';
  return 'Other';
}
const GROUP_ORDER = ['Host', 'Disks', 'Call engine', 'Calls', 'Media quality (RTP)', 'Webhooks, events and CDR', 'Certificates', 'Backups and billing', 'Other'];

function labelOf(m: MetricValue): string {
  const base = LABELS[m.key] ?? m.key;
  const l = Object.entries(m.labels)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  return l ? `${base} (${l})` : base;
}

export function formatMetric(m: Pick<MetricValue, 'value' | 'unit'>): string {
  const v = m.value;
  if (v === null || !Number.isFinite(v)) return 'not measured';
  switch (m.unit) {
    case 'ratio':
      return `${fmtNum(v * 100, 1)}%`;
    case 'bytes':
      return formatBytes(v);
    case 'seconds':
      return v < 120 ? `${fmtNum(v, 1)} s` : formatDuration(v);
    case 'ms':
      return `${fmtNum(v, 1)} ms`;
    case 'pct':
      return `${fmtNum(v, 2)}%`;
    case 'bool':
      return v >= 1 ? 'yes' : 'no';
    default:
      return fmtNum(v, 2);
  }
}

const TONE: Record<string, 'green' | 'amber' | 'red' | 'gray'> = { ok: 'green', warning: 'amber', critical: 'red', unknown: 'gray' };

function UpBadge({ up }: { up: boolean | null }) {
  return up === null ? <Badge tone="gray">not measured</Badge> : up ? <Badge tone="green">up</Badge> : <Badge tone="red">down</Badge>;
}

function Live() {
  const s = useLoad<MonitoringSummary>('/monitoring/summary', 15_000);
  return (
    <Gate state={s}>
      {(d) => {
        const groups = new Map<string, MetricValue[]>();
        for (const m of d.metrics) {
          // Services, trunks and RTP quality have their own sections below.
          if (m.key.startsWith('service.') || m.key.startsWith('trunk.')) continue;
          const g = groupOf(m.key);
          groups.set(g, [...(groups.get(g) ?? []), m]);
        }
        return (
          <div data-testid="monitoring-live">
            {d.maintenance.active && <Info tone="warn">Maintenance mode is active ({d.maintenance.kind ?? 'unknown'} since {fmtTime(d.maintenance.since)}). Service alerts are suppressed meanwhile.</Info>}
            <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
              <Stat label="Last sample" value={d.at ? fmtTime(d.at) : 'none yet'} sub={d.collectedIn !== null ? `collected in ${fmtNum(d.collectedIn, 0)} ms` : undefined} />
              <Stat label="Firing alerts" value={<a className="underline" href="#/alerts">{d.firingAlerts}</a>} tone={d.firingAlerts > 0 ? 'warning' : 'ok'} />
              <Stat label="Metrics endpoint" value={d.metricsEndpoint.listening ? `127.0.0.1:${d.metricsEndpoint.port}` : 'not listening'} sub="loopback only" tone={d.metricsEndpoint.listening ? 'ok' : 'warning'} />
              <Stat label="Sources with errors" value={d.errors.length} tone={d.errors.length ? 'warning' : 'ok'} />
            </div>
            {d.metrics.length === 0 && <EmptyState testId="monitoring-empty">No samples yet. The collector samples every 15 seconds; a source that cannot be measured is shown as "not measured", never as zero.</EmptyState>}
            {GROUP_ORDER.filter((g) => groups.has(g)).map((g) => (
              <Section key={g} title={g}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {groups.get(g)!.map((m) => (
                    <Stat key={`${m.key}${JSON.stringify(m.labels)}`} label={labelOf(m)} value={formatMetric(m)} tone={m.status} sub={<Badge tone={TONE[m.status] ?? 'gray'}>{m.status}</Badge>} />
                  ))}
                </div>
              </Section>
            ))}
            {d.services.length > 0 && (
              <Section title="Services">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                  {d.services.map((x) => (
                    <Stat key={x.name} label={x.name} value={<UpBadge up={x.up} />} />
                  ))}
                </div>
              </Section>
            )}
            <Section title="Trunks" hint="Registration state comes from Asterisk; a trunk that Asterisk does not know is left out.">
              {d.trunks.length === 0 ? (
                <EmptyState>No trunk could be measured. Create a trunk under SIP, or the call engine is unreachable.</EmptyState>
              ) : (
                <TableWrap>
                  <table className="w-full text-left text-sm">
                    <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-4">Trunk</th><th className="pr-4">State</th><th className="pr-4">Active calls</th><th>Channel limit</th></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {d.trunks.map((t) => (
                        <tr key={t.name}><td className="py-2 pr-4 font-mono">{t.name}</td><td className="pr-4"><UpBadge up={t.up} /></td><td className="pr-4">{t.active}</td><td>{t.max}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              )}
            </Section>
            <Section title="Media quality" hint="Sampled from RTCP on live calls. Not measured while no call is up.">
              {d.quality === null ? (
                <EmptyState>Not measured. The call runtime is off or Asterisk is unreachable.</EmptyState>
              ) : (
                <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                  <Stat label="Sampled legs" value={d.quality.sampledLegs} />
                  <Stat label="Poor legs" value={d.quality.poorLegs} tone={d.quality.poorLegs > 0 ? 'warning' : 'ok'} />
                  <Stat label="Jitter (avg)" value={d.quality.jitterAvgMs === null ? 'not measured' : `${fmtNum(d.quality.jitterAvgMs, 1)} ms`} />
                  <Stat label="Packet loss (avg)" value={d.quality.lossAvgPct === null ? 'not measured' : `${fmtNum(d.quality.lossAvgPct, 2)}%`} />
                  <Stat label="Round trip (avg)" value={d.quality.rttAvgMs === null ? 'not measured' : `${fmtNum(d.quality.rttAvgMs, 0)} ms`} />
                </div>
              )}
            </Section>
            {d.errors.length > 0 && (
              <Section title="Collector errors" hint="These sources failed on the last run; their series are absent, not zero.">
                <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900" data-testid="collector-errors">
                  {d.errors.map((e, i) => <li key={i} className="break-words">{e}</li>)}
                </ul>
              </Section>
            )}
            <Info>
              Prometheus text metrics are served on the loopback interface only and are never proxied by Nginx. On the server run:
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <code className="break-all rounded bg-white px-2 py-1 text-xs">curl http://127.0.0.1:{d.metricsEndpoint.port ?? 9464}/metrics</code>
                <CopyButton text={`curl http://127.0.0.1:${d.metricsEndpoint.port ?? 9464}/metrics`} />
              </div>
            </Info>
          </div>
        );
      }}
    </Gate>
  );
}

const KEY_RE = /^[a-z0-9_.-]{1,80}$/;

function useSeries(keys: string[], range: Range) {
  const ok = keys.filter((k) => KEY_RE.test(k));
  return useLoad<MetricSeries>(ok.length ? `/monitoring/series?keys=${encodeURIComponent(ok.join(','))}&range=${range}` : null, 60_000);
}

function col(s: MetricSeries, key: string, f: (n: number) => number = (n) => n): (number | null)[] {
  return s.points.map((p) => {
    const v = p.values[key];
    return v === null || v === undefined ? null : f(v);
  });
}

function ChartCard({ title, keys, range, build, format, fixedMax, testId }: { title: string; keys: string[]; range: Range; build: (s: MetricSeries) => ChartSeries[]; format?: (n: number) => string; fixedMax?: number; testId: string }) {
  const s = useSeries(keys, range);
  if (keys.length === 0) return <EmptyState testId={testId}>{title}: nothing to chart (no matching series reported).</EmptyState>;
  return (
    <div className="card p-4">
      <Gate state={s}>{(d) => <LineChart testId={testId} title={title} times={d.points.map((p) => p.t)} series={build(d)} format={format} fixedMax={fixedMax} />}</Gate>
    </div>
  );
}

function Charts() {
  const [range, setRange] = useState<Range>('1h');
  const sum = useLoad<MonitoringSummary>('/monitoring/summary');
  // Disk series names come from the API (one pair per mount); only names the series endpoint accepts are charted.
  const diskFree = (sum.data?.metrics ?? []).filter((m) => /^disk\..+\.free$/.test(m.key) && KEY_RE.test(m.key)).slice(0, 3);
  const totalKey = (k: string) => k.replace(/\.free$/, '.total');
  const pct = (n: number) => `${Math.round(n)}%`;
  return (
    <div data-testid="monitoring-charts">
      <div className="mb-4 flex flex-wrap items-center gap-2" role="group" aria-label="Time range">
        {(['1h', '6h', '24h', '7d'] as Range[]).map((r) => (
          <button key={r} type="button" className={`btn ${range === r ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={range === r} onClick={() => setRange(r)}>
            {r}
          </button>
        ))}
        <span className="text-xs text-slate-500">Samples are kept 14 days. Gaps mean "not measured".</span>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard testId="chart-cpu" title="CPU usage" keys={['host.cpu_ratio']} range={range} build={(s) => [{ label: 'CPU %', color: SERIES_COLORS[0], values: col(s, 'host.cpu_ratio', (n) => n * 100) }]} format={pct} fixedMax={100} />
        <ChartCard
          testId="chart-memory"
          title="Memory used"
          keys={['host.mem_total', 'host.mem_available']}
          range={range}
          build={(s) => {
            const t = col(s, 'host.mem_total');
            const a = col(s, 'host.mem_available');
            return [{ label: 'Used %', color: SERIES_COLORS[1], values: t.map((x, i) => (x && a[i] !== null && a[i] !== undefined ? (1 - a[i]! / x) * 100 : null)) }];
          }}
          format={pct}
          fixedMax={100}
        />
        <ChartCard
          testId="chart-disk"
          title="Disk free"
          keys={diskFree.flatMap((m) => [m.key, totalKey(m.key)])}
          range={range}
          build={(s) =>
            diskFree.map((m, i) => {
              const t = col(s, totalKey(m.key));
              const f = col(s, m.key);
              return { label: m.labels.mount ?? m.key, color: SERIES_COLORS[i % SERIES_COLORS.length]!, values: t.map((x, j) => (x && f[j] !== null && f[j] !== undefined ? (f[j]! / x) * 100 : null)) };
            })
          }
          format={pct}
          fixedMax={100}
        />
        <ChartCard
          testId="chart-calls"
          title="Active calls"
          keys={['calls.active.inbound', 'calls.active.outbound', 'calls.active.internal']}
          range={range}
          build={(s) => ['inbound', 'outbound', 'internal'].map((d, i) => ({ label: d, color: SERIES_COLORS[i]!, values: col(s, `calls.active.${d}`) }))}
        />
        <ChartCard
          testId="chart-rtp"
          title="RTP jitter and loss"
          keys={['rtp.jitter_ms.avg', 'rtp.jitter_ms.max', 'rtp.loss_pct.avg']}
          range={range}
          build={(s) => [
            { label: 'jitter avg (ms)', color: SERIES_COLORS[0], values: col(s, 'rtp.jitter_ms.avg') },
            { label: 'jitter max (ms)', color: SERIES_COLORS[1], values: col(s, 'rtp.jitter_ms.max') },
            { label: 'loss avg (%)', color: SERIES_COLORS[2], values: col(s, 'rtp.loss_pct.avg') },
          ]}
        />
        <ChartCard
          testId="chart-webhooks"
          title="Oldest pending webhook (seconds)"
          keys={['webhook.oldest_pending_s']}
          range={range}
          build={(s) => [{ label: 'seconds', color: SERIES_COLORS[3], values: col(s, 'webhook.oldest_pending_s') }]}
        />
      </div>
    </div>
  );
}

function Quality() {
  const [poorOnly, setPoorOnly] = useState(false);
  const q = usePaged<CallQualityView>('/monitoring/quality', { limit: 50, poorOnly }, 30_000);
  return (
    <div data-testid="monitoring-quality">
      <label className="mb-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={poorOnly} onChange={(e) => setPoorOnly(e.target.checked)} /> Poor legs only (jitter above 30 ms, loss above 3% or round trip above 300 ms)
      </label>
      {q.items === null ? (
        q.error ? <Gate state={{ ...q, data: null }}>{() => null}</Gate> : <Loading />
      ) : q.items.length === 0 ? (
        <EmptyState testId="quality-empty">No call quality samples. They are recorded for live call legs while the call runtime is connected (kept 30 days).</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-slate-500">
              <tr><th className="py-1 pr-3">Updated</th><th className="pr-3">Session</th><th className="pr-3">Trunk / endpoint</th><th className="pr-3">Samples</th><th className="pr-3">Jitter now / worst</th><th className="pr-3">Loss now / worst</th><th className="pr-3">RTT now / worst</th><th>Verdict</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {q.items.map((r) => (
                <tr key={r.id}>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtTime(r.updatedAt)}</td>
                  <td className="pr-3 font-mono text-xs">{r.sessionId}</td>
                  <td className="pr-3">{r.trunk ?? r.endpoint ?? '—'}</td>
                  <td className="pr-3">{r.samples}</td>
                  <td className="pr-3 whitespace-nowrap">{fmtNum(r.last?.jitterMs, 1)} / {fmtNum(r.worst?.jitterMs, 1)} ms</td>
                  <td className="pr-3 whitespace-nowrap">{fmtNum(r.last?.lossPct, 2)} / {fmtNum(r.worst?.lossPct, 2)} %</td>
                  <td className="pr-3 whitespace-nowrap">{fmtNum(r.last?.rttMs, 0)} / {fmtNum(r.worst?.rttMs, 0)} ms</td>
                  <td>{r.poor ? <Badge tone="red">poor</Badge> : <Badge tone="green">good</Badge>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      <LoadMore hasMore={q.hasMore} onMore={() => void q.loadMore()} busy={q.more.busy} error={q.more.error} />
    </div>
  );
}

export function Monitoring() {
  const [tab, setTab] = useState<Tab>('live');
  return (
    <>
      <PageHeader title="Monitoring" description="Host, services, call engine, trunks and media quality, sampled by the controller itself. A source that cannot be read is shown as not measured." />
      <Tabs label="Monitoring" value={tab} onChange={setTab} tabs={[{ id: 'live', label: 'Live' }, { id: 'charts', label: 'Charts' }, { id: 'quality', label: 'Call quality' }]} />
      {tab === 'live' && <Live />}
      {tab === 'charts' && <Charts />}
      {tab === 'quality' && <Quality />}
    </>
  );
}
