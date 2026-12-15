import { useEffect, useMemo } from 'react';
import { metaApi, STATE_LABEL, STATE_TONE } from '../../api-meta';
import { Badge, EmptyState, Loading, LoadFailed, PageHeader, formatTime } from '../../ui';
import { WaapiTab } from '../applications/WaapiTab';
import { useResource } from '../applications/hooks';
import { AppSelect, AppStatusBadge, NoApplication, UUID_RE, useAppDetail, useAppsOfKind, useHash } from '../bizenly/common';

const STORE_KEY = 'bz.integrations.waapi.app';

/** `#/integrations/waapi/<appId>?` */
function appFromHash(hash: string): string | null {
  const p = hash.replace(/^#\/?/, '').split('#')[0]!.split('/')[2];
  return p && UUID_RE.test(p) ? p : null;
}

/** WAapi integration: one page per WAapi application (official Cloud API versus QR-linked session, WhatsApp calling status). */
export function WaapiIntegration() {
  const hash = useHash();
  const hashApp = appFromHash(hash);
  const apps = useAppsOfKind(['waapi']);
  const list = apps.data ?? [];
  const appId = useMemo(() => {
    if (list.length === 0) return null;
    if (hashApp && list.some((a) => a.id === hashApp)) return hashApp;
    const stored = sessionStorage.getItem(STORE_KEY);
    return stored && list.some((a) => a.id === stored) ? stored : list[0]!.id;
  }, [list, hashApp]);
  useEffect(() => {
    if (appId) sessionStorage.setItem(STORE_KEY, appId);
  }, [appId]);

  const detail = useAppDetail(appId);
  const meta = useResource(() => metaApi.overview(), [appId]);
  const connections = (meta.data?.connections ?? []).filter((c) => c.appId === appId);
  const app = detail.data;

  return (
    <>
      <PageHeader
        title="WAapi integration"
        description="WAapi connects WhatsApp numbers to messaging. Only numbers on the official WhatsApp Cloud API can use WhatsApp calling; QR-linked sessions cannot, and no unofficial protocol is used."
        actions={
          <a className="btn btn-secondary" href="#/applications">
            Connected applications
          </a>
        }
      />
      {apps.loading && !apps.data ? (
        <Loading />
      ) : apps.error && !apps.data ? (
        <LoadFailed error={apps.error} onRetry={() => void apps.reload()} />
      ) : list.length === 0 ? (
        <NoApplication kind="waapi" label="WAapi" />
      ) : (
        <div className="space-y-6" data-testid="waapi-integration">
          <div className="card flex flex-wrap items-end justify-between gap-4 p-4">
            {list.length > 1 ? (
              <AppSelect apps={list} value={appId ?? ''} onChange={(id) => (window.location.hash = `#/integrations/waapi/${id}`)} label="WAapi application" />
            ) : (
              <div>
                <div className="label">WAapi application</div>
                <div className="font-medium">{list[0]!.name}</div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
              {app && <AppStatusBadge app={app} />}
              {app?.lastTokenAt ? <span className="text-xs">last token {formatTime(app.lastTokenAt)}</span> : <span className="text-xs">no token requested yet</span>}
              {app && (
                <span className="text-xs">
                  {app.credentials.filter((c) => !c.revokedAt).length} active credential(s), {app.webhooks.length} webhook(s)
                </span>
              )}
            </div>
          </div>

          {detail.loading && !app ? (
            <Loading />
          ) : detail.error && !app ? (
            <LoadFailed error={detail.error} onRetry={() => void detail.reload()} />
          ) : app ? (
            <>
              <WaapiTab app={app} />
              <section className="card p-5" data-testid="waapi-connections">
                <h3 className="font-medium">WhatsApp calling numbers of this application</h3>
                <p className="mt-1 text-sm text-slate-600">Official Cloud API numbers connected for calling. Set up, check and route them under WhatsApp calling.</p>
                {meta.loading && !meta.data ? (
                  <Loading />
                ) : meta.error && !meta.data ? (
                  <LoadFailed error={meta.error} onRetry={() => void meta.reload()} />
                ) : connections.length === 0 ? (
                  <div className="mt-3">
                    <EmptyState testId="waapi-no-connections">No number of this application is connected for WhatsApp calling.</EmptyState>
                  </div>
                ) : (
                  <ul className="mt-3 divide-y divide-slate-100 text-sm" data-testid="waapi-connection-list">
                    {connections.map((c) => (
                      <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span>
                          <span className="font-medium">{c.label}</span> <span className="font-mono text-xs">{c.businessNumber}</span>
                        </span>
                        <span className="flex items-center gap-2">
                          <Badge tone={STATE_TONE[c.state]}>{STATE_LABEL[c.state]}</Badge>
                          {c.blockers.length > 0 && <Badge tone="amber">{c.blockers.length} blocker(s)</Badge>}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-3 text-sm">
                  <a className="underline" href="#/whatsapp">
                    Open WhatsApp calling
                  </a>{' '}
                  · <a className="underline" href="#/docs/WAAPI_INTEGRATION">WAapi integration guide</a> · <a className="underline" href="#/docs/runbooks/waapi">WAapi runbook</a>
                </p>
              </section>
              <section className="card p-5 text-sm text-slate-600">
                <h3 className="font-medium text-slate-900">Credentials, webhooks and numbers</h3>
                <p className="mt-1">
                  WAapi calls the public API with its own OAuth client credentials and receives signed webhooks, exactly like any other application. Manage them, its numbers, quotas and usage under{' '}
                  <a className="underline" href="#/applications">
                    Connected applications
                  </a>
                  . It never receives server access or trunk credentials.
                </p>
              </section>
            </>
          ) : null}
        </div>
      )}
    </>
  );
}
