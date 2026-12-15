import { useCallback, useEffect, useMemo, useState } from 'react';
import { bizenlyApi } from '../../../api-bizenly';
import { metaApi, type MetaConnectionView, type MetaOverviewView } from '../../../api-meta';
import { Badge, Loading, LoadFailed } from '../../../ui';
import { useResource } from '../../applications/hooks';
import { ConnectionDetail } from '../../whatsapp/ConnectionDetail';
import { ConnectionList } from '../../whatsapp/ConnectionList';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

interface ScopedWhatsApp {
  id: string;
  workstationId: string | null;
  workstationName: string | null;
  workstationStatus: string | null;
}

/** The application's official WhatsApp Business Calling (Meta) connections: state, verification, blockers and the connection actions. */
export default function WhatsAppSip({ appId, app }: SectionProps) {
  // The list comes from the application-scoped route; the full connection views are then fetched one by one by id.
  const scoped = useResource(async () => {
    const r = await bizenlyApi.get<{ items: ScopedWhatsApp[] }>(appId, '/whatsapp-sip');
    const full = await Promise.all(r.items.map((i) => metaApi.get(i.id)));
    return { meta: r.items, full: full.filter((c) => c.appId === appId) };
  }, [appId]);
  const [selected, setSelected] = useState<string | null>(null);
  const [server, setServer] = useState<MetaOverviewView | null>(null);
  const loadServer = useCallback(() => {
    // Server-wide facts only (TLS, IP ranges, runtime mode); the other applications' connections are dropped at once.
    void metaApi.overview(true).then((o) => setServer({ ...o, connections: [] })).catch(() => setServer(null));
  }, []);
  useEffect(() => {
    if (selected) loadServer();
  }, [selected, loadServer]);
  const refresh = useCallback(() => {
    void scoped.reload(true);
    if (selected) loadServer();
  }, [scoped, selected, loadServer]);

  const items: MetaConnectionView[] = useMemo(() => scoped.data?.full ?? [], [scoped.data]);
  const mapping = useMemo(() => new Map((scoped.data?.meta ?? []).map((m) => [m.id, m])), [scoped.data]);
  const current = items.find((c) => c.id === selected) ?? null;
  const openWizard = () => {
    window.location.hash = '#/whatsapp';
  };
  const blocked = items.filter((c) => c.blockers.length > 0);

  return (
    <div className="space-y-6" data-testid="bizenly-whatsapp-sip">
      <section className="card p-5">
        <SectionHeader
          title="WhatsApp SIP"
          help={
            <>
              <p>
                Official WhatsApp Business Calling over SIP: Meta delivers WhatsApp calls for a business number to this server over TLS, and this controller routes them to a voice account, an IVR flow or an AI agent. One connection exists per
                business number. Unofficial, QR-linked WhatsApp sessions cannot place or receive calls and are not part of this.
              </p>
              <p>
                Each connection shows its state, whether the Meta webhook is verified, and the <strong>blockers</strong> that keep it from going live (missing credentials, TLS, SIP apply pending, calling disabled at Meta...). Select a
                connection to run the checks and use its actions. Connecting a new number uses the setup wizard under <a className="underline" href="#/whatsapp">WhatsApp calling</a>.
              </p>
              {!app.scopes.includes('meta:provision') && (
                <p className="text-amber-800">
                  This application does not hold the <code>meta:provision</code> scope, so it cannot create WhatsApp connections itself over the API; you can still create them here for it.
                </p>
              )}
            </>
          }
          actions={
            <a className="btn btn-secondary" href="#/whatsapp">
              Open WhatsApp calling
            </a>
          }
        />
        {scoped.loading && !scoped.data ? (
          <Loading />
        ) : scoped.error && !scoped.data ? (
          <LoadFailed error={scoped.error} onRetry={() => void scoped.reload()} />
        ) : (
          <>
            {items.length > 0 && (
              <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-600" data-testid="meta-summary">
                {items.length} connection(s):
                <Badge tone="green">{items.filter((c) => c.state === 'active').length} active</Badge>
                <Badge tone={blocked.length ? 'amber' : 'gray'}>{blocked.length} with blockers</Badge>
                <Badge tone="blue">{items.filter((c) => c.webhook.verifiedAt).length} webhook verified</Badge>
              </p>
            )}
            <ConnectionList items={items} selectedId={selected} onSelect={setSelected} onNew={openWizard} />
            {items.length > 0 && (
              <ul className="mt-3 space-y-1 text-xs text-slate-600" data-testid="meta-workstation-map">
                {items.map((c) => {
                  const m = mapping.get(c.id);
                  return (
                    <li key={c.id}>
                      {c.businessNumber}: {m?.workstationId ? `workstation ${m.workstationName ?? m.workstationId} (${m.workstationStatus ?? 'unknown'})` : 'not mapped to a workstation'}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>
      {current && (
        <ConnectionDetail
          key={current.id}
          initial={current}
          overview={server}
          onChanged={refresh}
          onDeleted={() => {
            setSelected(null);
            refresh();
          }}
          onWizard={openWizard}
          reloadOverview={refresh}
        />
      )}
    </div>
  );
}
