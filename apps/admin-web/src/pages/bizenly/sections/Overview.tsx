import { useEffect, useState, type ReactNode } from 'react';
import { bzAdmin, type BzOverview } from '../../../api-bizenly';
import { Badge, CopyButton, ErrorNote, formatTime } from '../../../ui';
import { Section, Stat } from '../../ops-common';
import { useResource } from '../../applications/hooks';
import { EntitlementsEditor } from '../EntitlementsEditor';
import { LoadGate, SectionHeader } from '../common';
import type { SectionProps } from '../types';

const HEALTH_TONE = { healthy: 'green', degraded: 'amber', down: 'red' } as const;
const link = (appId: string, section: string) => `#/integrations/bizenly/${appId}/${section}`;

function UrlRow({ label, value, testId }: { label: string; value: string | null; testId: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2 py-1.5" data-testid={testId}>
      <span className="w-40 shrink-0 text-xs text-slate-500">{label}</span>
      {value ? (
        <>
          <code className="min-w-0 flex-1 break-all rounded bg-slate-50 px-2 py-1 font-mono text-xs">{value}</code>
          <CopyButton text={value} />
        </>
      ) : (
        <span className="text-sm text-amber-800">Not available: activate the API host first (Domains and SSL).</span>
      )}
    </div>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-2 py-1 text-sm">
      <span className="w-48 shrink-0 text-slate-500">{k}</span>
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}

/** Integration dashboard: state, setup progress, health with reasons, counts, versions, URLs and the integration settings. */
export default function Overview({ appId }: SectionProps) {
  const ov = useResource(() => bzAdmin.overview(appId), [appId]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 15000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (tick > 0) void ov.reload(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  return (
    <div className="space-y-2" data-testid="bizenly-overview">
      <SectionHeader
        title="Overview"
        actions={
          <button type="button" className="btn btn-secondary" onClick={() => void ov.reload()} disabled={ov.loading} data-testid="overview-refresh">
            Refresh
          </button>
        }
        help={
          <>
            <p>
              This page reads the live state of the Bizenly integration: the application, how far the setup is, the health of webhooks and synchronisation, and what Bizenly currently holds on this server. It refreshes every 15 seconds.
            </p>
            <p>
              <strong>Automatic:</strong> health, counts and the setup steps that are proven by evidence (first token, first capabilities call, acknowledged webhook, first snapshot). <strong>Yours:</strong> creating credentials, registering the
              webhook and activating. <strong>Done in Bizenly:</strong> entering the URLs and credentials, and calling the API. A step is never marked done by this panel; only evidence moves it.
            </p>
          </>
        }
      />
      <LoadGate state={ov}>
        {(o: BzOverview) => (
          <>
            {ov.error ? <ErrorNote error={ov.error} /> : null}
            <Section title="State" testId="overview-state">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Application" value={<Badge tone={o.application.status === 'active' ? 'green' : o.application.status === 'disabled' ? 'amber' : 'gray'}>{o.application.status}</Badge>} sub={o.application.name} />
                <Stat
                  label="Health"
                  value={o.health ? <Badge tone={HEALTH_TONE[o.health.status]}>{o.health.status}</Badge> : <Badge tone="gray">unknown</Badge>}
                  sub={o.health ? `checked ${formatTime(o.health.checkedAt)}` : (o.healthError?.message ?? 'not available')}
                  tone={o.health?.status === 'down' ? 'critical' : o.health?.status === 'degraded' ? 'warning' : undefined}
                />
                <Stat label="Setup progress" value={`${o.setup.completed} of ${o.setup.total} steps`} sub={o.setup.ready ? 'ready to activate' : 'not ready'} />
                <Stat label="Last API token" value={o.application.lastTokenAt ? formatTime(o.application.lastTokenAt) : 'never'} sub="proves Bizenly can authenticate" />
              </div>
              <div className="mt-3 h-2 w-full overflow-hidden rounded bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={o.setup.total} aria-valuenow={o.setup.completed} aria-label="Setup progress">
                <div className="h-full bg-emerald-500" style={{ width: `${o.setup.total ? Math.round((o.setup.completed / o.setup.total) * 100) : 0}%` }} />
              </div>
              <p className="mt-2 text-sm">
                <a className="underline" href={link(appId, 'wizard')} data-testid="overview-open-wizard">
                  Open the setup wizard
                </a>{' '}
                for the step-by-step instructions.
              </p>
              {o.health && o.health.issues.length > 0 && (
                <ul className="mt-3 space-y-1 text-sm" data-testid="overview-issues">
                  {o.health.issues.map((i) => (
                    <li key={i.code} className="rounded bg-amber-50 px-3 py-1.5 text-amber-900">
                      <span className="font-mono text-xs">{i.code}</span> {i.message}
                    </li>
                  ))}
                </ul>
              )}
              {o.health && o.health.issues.length === 0 && o.health.status === 'healthy' && <p className="mt-3 text-sm text-emerald-700">No health issues reported.</p>}
              {o.healthError && (
                <p className="mt-3 rounded bg-rose-50 px-3 py-1.5 text-sm text-rose-800" role="alert">
                  Health could not be computed: {o.healthError.message} <span className="font-mono text-xs">({o.healthError.code})</span>
                </p>
              )}
              {o.health && (
                <div className="mt-3 grid gap-x-8 sm:grid-cols-2">
                  <Row k="Webhooks">
                    {o.health.webhooks.enabled} of {o.health.webhooks.endpoints} enabled, {o.health.webhooks.failing} failing, {o.health.webhooks.deadLast24h} dead letters in 24 h
                  </Row>
                  <Row k="Synchronisation">
                    latest change #{o.health.sync.latestSeq}, lag {o.health.sync.lag ?? 'unknown'}
                    {o.health.sync.stale && <> <Badge tone="amber">stale</Badge></>}
                  </Row>
                  <Row k="Call runtime">
                    {o.health.runtime.reachable ? <Badge tone="green">reachable</Badge> : <Badge tone="red">unreachable</Badge>} {o.health.runtime.mode} mode
                  </Row>
                  <Row k="Last webhook delivery">{o.health.webhooks.lastDeliveryAt ? formatTime(o.health.webhooks.lastDeliveryAt) : 'none yet'}</Row>
                </div>
              )}
            </Section>

            <Section title="Connection values" hint="Enter these in Bizenly. Copy them here; the client secret is shown only when you create or rotate a credential." testId="overview-urls">
              <UrlRow label="API base URL" value={o.urls.apiBaseUrl} testId="url-api-base" />
              <UrlRow label="Token URL" value={o.urls.tokenUrl} testId="url-token" />
              <UrlRow label="Namespace URL" value={o.urls.namespaceUrl} testId="url-namespace" />
              <UrlRow label="Documentation URL" value={o.urls.docsUrl} testId="url-docs" />
              <UrlRow label="OpenAPI document" value={o.urls.openApiUrl} testId="url-openapi" />
            </Section>

            <Section title="Versions" testId="overview-versions">
              <Row k="API version">{o.versions.apiVersion}</Row>
              <Row k="Integration version">{o.versions.integrationVersion}</Row>
              <Row k="Supported integration versions">{o.versions.supportedIntegrationVersions.join(', ') || 'none'}</Row>
              <Row k="Granted scopes">
                <span className="font-mono text-xs">{o.application.scopes.join(', ') || 'none'}</span>
              </Row>
              <Row k="Allowed networks">{o.application.allowedCidrs.length ? o.application.allowedCidrs.join(', ') : 'any address (no restriction)'}</Row>
            </Section>

            <Section title="What Bizenly holds" testId="overview-counts">
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Stat label="Workstations" value={o.counts.workstations.total} sub={`${o.counts.workstations.active} active, ${o.counts.workstations.suspended} suspended, ${o.counts.workstations.archived} archived, ${o.counts.workstations.decommissioning + o.counts.workstations.decommissioned} decommissioned`} />
                <Stat label="Agencies" value={o.counts.agencies} />
                <Stat label="Voice accounts" value={o.counts.voiceAccounts} />
                <Stat label="DIDs assigned" value={o.counts.dids.assigned} tone={o.counts.dids.invalid > 0 ? 'warning' : undefined} sub={`${o.counts.dids.invalid} invalid, ${o.counts.dids.degraded} degraded, ${o.counts.dids.releasePending} releasing, ${o.counts.dids.releasedOrQuarantined} released or quarantined`} />
                <Stat label="Channels" value={`${o.counts.channels.committed} / ${o.counts.channels.total}`} sub="allocated / pool" />
                <Stat label="Credentials" value={o.counts.credentials.active} sub={`${o.counts.credentials.revoked} revoked`} />
                <Stat label="Webhooks" value={`${o.counts.webhooks.enabled} / ${o.counts.webhooks.endpoints}`} sub={`${o.counts.webhooks.failing} failing`} tone={o.counts.webhooks.failing > 0 ? 'warning' : undefined} />
                <Stat label="Open operations" value={o.counts.openOperations} sub="releases, replacements, decommissions, resyncs" />
              </div>
            </Section>

            {o.activationChecks && (
              <Section title="Activation checks" hint="These must pass before the application is activated." testId="overview-checks">
                <ul className="space-y-1 text-sm">
                  {o.activationChecks.map((c) => (
                    <li key={c.code} className="flex flex-wrap items-center gap-2">
                      <Badge tone={c.ok ? 'green' : 'red'}>{c.ok ? 'ok' : 'failing'}</Badge>
                      <span className="font-mono text-xs">{c.code}</span>
                      <span className="text-slate-600">{c.message}</span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}
            {o.activationChecksError && <p className="text-sm text-amber-800">Activation checks are unavailable: {o.activationChecksError.message}</p>}

            <Section title="Integration settings" hint="What Bizenly may manage by itself and the limits that apply to it." testId="overview-entitlements">
              <EntitlementsEditor appId={appId} onSaved={() => void ov.reload(true)} />
            </Section>
          </>
        )}
      </LoadGate>
    </div>
  );
}
