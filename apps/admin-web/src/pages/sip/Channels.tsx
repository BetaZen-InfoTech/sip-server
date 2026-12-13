import { useCallback, useEffect, useState } from 'react';
import { api, type ChannelsView } from '../../api';
import { Badge, ErrorNote, Spinner } from '../../ui';

function Bar({ pct }: { pct: number }) {
  const tone = pct >= 90 ? 'bg-rose-500' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-500';
  return (
    <div className="h-2 w-24 rounded bg-slate-100" role="img" aria-label={`${pct} percent used`}>
      <div className={`h-2 rounded ${tone}`} style={{ width: `${Math.min(100, pct)}%` }} />
    </div>
  );
}

/** DB-05: channel pools. Read-only usage against the trunk, call-rate, application and global limits. */
export function ChannelsSection() {
  const [view, setView] = useState<ChannelsView | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (background = false) => {
    if (!background) setBusy(true);
    try {
      setView(await api<ChannelsView>('GET', '/sip/channels', undefined, { background }));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      if (!background) setBusy(false);
    }
  }, []);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(true), 10_000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <section className="card p-5" data-testid="sip-channels">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">5b. Channels in use</h2>
        <button className="btn btn-secondary" onClick={() => void load()} disabled={busy}>
          {busy && <Spinner />}Refresh
        </button>
      </div>
      <ErrorNote error={error} />
      {!view ? (
        !error && <Spinner className="mt-3 h-5 w-5 text-slate-400" />
      ) : (
        <div className="mt-3 space-y-4">
          <p className="text-sm">
            All calls: <strong>{view.global.inUse}</strong> of <strong>{view.global.max}</strong> allowed <Badge tone={view.runtimeMode === 'controlled' ? 'green' : 'amber'}>{view.runtimeMode} mode</Badge>
          </p>
          {view.trunks.length === 0 ? (
            <p className="text-sm text-slate-500">No trunks yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="channels-trunks">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1 pr-3">Trunk</th>
                    <th className="pr-3">In use / limit</th>
                    <th className="pr-3" />
                    <th className="pr-3">In / out / setting up</th>
                    <th>Calls per second (limit, last second)</th>
                  </tr>
                </thead>
                <tbody>
                  {view.trunks.map((t) => (
                    <tr key={t.id} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3 font-mono text-xs">
                        {t.name} {!t.enabled && <Badge tone="gray">disabled</Badge>}
                      </td>
                      <td className="pr-3">
                        {t.inUse} / {t.limit}
                      </td>
                      <td className="pr-3">
                        <Bar pct={t.utilisationPct} />
                      </td>
                      <td className="pr-3 text-xs">
                        {t.inbound} / {t.outbound} / {t.reserved}
                      </td>
                      <td className="text-xs">
                        {t.cps.limit} {t.cps.own ? '(this trunk)' : '(global default)'}, now {t.cps.lastSecond}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div>
            <h3 className="text-sm font-medium">Applications</h3>
            {view.apps.length === 0 ? (
              <p className="text-sm text-slate-500">No application has a call running.</p>
            ) : (
              <table className="mt-1 w-full text-sm" data-testid="channels-apps">
                <tbody>
                  {view.apps.map((a) => (
                    <tr key={a.appId} className="border-t border-slate-100">
                      <td className="py-1.5 pr-3">{a.name}</td>
                      <td className="pr-3">
                        {a.inUse} / {a.quota}
                      </td>
                      <td>{a.utilisationPct === null ? <Badge tone="gray">no API-started calls allowed</Badge> : <Bar pct={a.utilisationPct} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <ul className="list-disc space-y-1 pl-5 text-xs text-slate-500">
            {view.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
