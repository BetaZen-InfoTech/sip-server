import { Suspense, useEffect, useMemo } from 'react';
import { Badge, ErrorNote, Loading, LoadFailed, PageHeader } from '../../ui';
import { ALL_SECTIONS, SECTIONS, type SectionGroup } from './sections';
import { AppSelect, AppStatusBadge, NoApplication, SectionBoundary, UUID_RE, useAppDetail, useAppsOfKind, useHash } from './common';

const STORE_KEY = 'bz.integrations.bizenly.app';
const GROUPS: SectionGroup[] = ['Set up', 'Resources', 'Voice features', 'Operations', 'Help'];

/** `#/integrations/bizenly/<appId>?/<section>?` (the appId is a UUID, so a bare section name also works). */
export function parseBizenlyHash(hash: string): { appId: string | null; section: string | null } {
  const parts = hash.replace(/^#\/?/, '').split('#')[0]!.split('/').slice(2);
  let appId: string | null = null;
  let section: string | null = null;
  for (const p of parts) {
    if (!p) continue;
    if (!appId && UUID_RE.test(p)) appId = p;
    else if (!section) section = p;
  }
  return { appId, section };
}

const href = (appId: string, section?: string) => `#/integrations/bizenly/${appId}${section ? `/${section}` : ''}`;

/** The section shell of the Bizenly integration: application picker, sub-navigation with all 25 sections, lazily loaded sections. */
export function BizenlyIntegration() {
  const hash = useHash();
  const { appId: hashApp, section: hashSection } = parseBizenlyHash(hash);
  const apps = useAppsOfKind(['bizenly']);
  const list = apps.data ?? [];

  const appId = useMemo(() => {
    if (list.length === 0) return null;
    if (hashApp && list.some((a) => a.id === hashApp)) return hashApp;
    const stored = sessionStorage.getItem(STORE_KEY);
    if (stored && list.some((a) => a.id === stored)) return stored;
    return list[0]!.id;
  }, [list, hashApp]);

  useEffect(() => {
    if (appId) sessionStorage.setItem(STORE_KEY, appId);
  }, [appId]);

  const detail = useAppDetail(appId);
  const implemented = ALL_SECTIONS.filter((s) => SECTIONS[s.key]);
  const sectionKey = hashSection && SECTIONS[hashSection] ? hashSection : (implemented[0]?.key ?? null);
  const Section = sectionKey ? SECTIONS[sectionKey] : null;

  return (
    <>
      <PageHeader
        title="Bizenly integration"
        description="Everything the Bizenly application can use on this server, and everything you control about it. All data on these pages is read from, and written to, the live system."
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
        <NoApplication kind="bizenly" label="Bizenly" />
      ) : (
        <div className="space-y-4">
          <div className="card flex flex-wrap items-end justify-between gap-4 p-4" data-testid="bizenly-app-bar">
            {list.length > 1 ? (
              <AppSelect apps={list} value={appId ?? ''} onChange={(id) => (window.location.hash = href(id, sectionKey ?? undefined))} label="Bizenly application" />
            ) : (
              <div>
                <div className="label">Bizenly application</div>
                <div className="font-medium" data-testid="bizenly-app-name">
                  {list[0]!.name}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600">
              {detail.data && <AppStatusBadge app={detail.data} />}
              {detail.data?.lastTokenAt ? <span className="text-xs">last token request {new Date(detail.data.lastTokenAt).toLocaleString()}</span> : <span className="text-xs">no token requested yet</span>}
              {detail.data && detail.data.status !== 'active' && <Badge tone="amber">inactive: the application cannot call the API</Badge>}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
            <div>
              {/* small screens: one select (registered sections only) */}
              <label className="block lg:hidden">
                <span className="label">Section</span>
                <select
                  className="input"
                  value={sectionKey ?? ''}
                  onChange={(e) => appId && (window.location.hash = href(appId, e.target.value))}
                  aria-label="Section"
                  data-testid="bizenly-section-select"
                >
                  {implemented.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.title}
                    </option>
                  ))}
                </select>
              </label>
              <nav className="card hidden self-start p-3 lg:block" aria-label="Bizenly integration sections" data-testid="bizenly-subnav">
                {GROUPS.map((g) => {
                  const items = ALL_SECTIONS.filter((s) => s.group === g);
                  return (
                    <div key={g} className="mb-3 last:mb-0">
                      <div className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{g}</div>
                      {items.map((s) =>
                        SECTIONS[s.key] && appId ? (
                          <a
                            key={s.key}
                            href={href(appId, s.key)}
                            data-testid={`bizenly-nav-${s.key}`}
                            aria-current={sectionKey === s.key ? 'page' : undefined}
                            className={`block rounded-md px-2 py-1.5 text-sm ${sectionKey === s.key ? 'bg-slate-900 font-medium text-white' : 'text-slate-700 hover:bg-slate-100'}`}
                          >
                            {s.title}
                          </a>
                        ) : (
                          <span
                            key={s.key}
                            data-testid={`bizenly-nav-${s.key}-unavailable`}
                            aria-disabled="true"
                            title="This section is not available in this release"
                            className="flex cursor-not-allowed items-center justify-between gap-2 rounded-md px-2 py-1.5 text-sm text-slate-400"
                          >
                            {s.title}
                            <span className="text-[10px] uppercase">not yet</span>
                          </span>
                        ),
                      )}
                    </div>
                  );
                })}
              </nav>
            </div>

            <div className="min-w-0" data-testid="bizenly-section">
              <ErrorNote error={detail.data ? detail.error : null} />
              {detail.loading && !detail.data ? (
                <Loading />
              ) : detail.error && !detail.data ? (
                <LoadFailed error={detail.error} onRetry={() => void detail.reload()} />
              ) : detail.data && appId && Section ? (
                <SectionBoundary resetKey={`${appId}:${sectionKey}`}>
                  <Suspense fallback={<Loading />}>
                    <Section key={`${appId}:${sectionKey}`} appId={appId} app={detail.data} reloadApp={() => void detail.reload(true)} />
                  </Suspense>
                </SectionBoundary>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
