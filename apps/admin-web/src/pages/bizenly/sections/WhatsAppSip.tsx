import { useCallback, useMemo, useState } from 'react';
import { metaApi } from '../../../api-meta';
import { Badge, Loading, LoadFailed } from '../../../ui';
import { useResource } from '../../applications/hooks';
import { ConnectionDetail } from '../../whatsapp/ConnectionDetail';
import { ConnectionList } from '../../whatsapp/ConnectionList';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

/** The application's official WhatsApp Business Calling (Meta) connections: state, verification, blockers and the connection actions. */
export default function WhatsAppSip({ appId, app }: SectionProps) {
  const overview = useResource(() => metaApi.overview(), [appId]);
  const [selected, setSelected] = useState<string | null>(null);
  const refresh = useCallback(() => void overview.reload(true), [overview]);

  const items = useMemo(() => (overview.data?.connections ?? []).filter((c) => c.appId === appId), [overview.data, appId]);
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
        {overview.loading && !overview.data ? (
          <Loading />
        ) : overview.error && !overview.data ? (
          <LoadFailed error={overview.error} onRetry={() => void overview.reload()} />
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
          </>
        )}
      </section>
      {current && (
        <ConnectionDetail
          key={current.id}
          initial={current}
          overview={overview.data}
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
