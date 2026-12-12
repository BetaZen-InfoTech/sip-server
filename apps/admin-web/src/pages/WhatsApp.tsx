import { useCallback, useState } from 'react';
import { metaApi, type MetaConnectionView } from '../api-meta';
import { Badge, CodeBlock, ErrorNote, Loading, LoadFailed, PageHeader, Tabs } from '../ui';
import { useResource } from './applications/hooks';
import { ConnectionDetail } from './whatsapp/ConnectionDetail';
import { ConnectionList } from './whatsapp/ConnectionList';
import { ConnectionWizard } from './whatsapp/ConnectionWizard';
import { IpRanges } from './whatsapp/IpRanges';
import { TlsPanel } from './whatsapp/steps';

type Tab = 'connections' | 'ip' | 'tls' | 'guide';
const TABS: { id: Tab; label: string }[] = [
  { id: 'connections', label: 'Connections' },
  { id: 'ip', label: 'Meta IP ranges' },
  { id: 'tls', label: 'TLS' },
  { id: 'guide', label: 'Guide' },
];

/** Official WhatsApp Business Calling (Meta) over SIP: one connection per business number. */
export function WhatsApp() {
  const { data: overview, error, loading, reload } = useResource(() => metaApi.overview(), []);
  const [tab, setTab] = useState<Tab>('connections');
  const [selected, setSelected] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ open: boolean; conn: MetaConnectionView | null }>({ open: false, conn: null });
  const refresh = useCallback(() => void reload(true), [reload]);

  const current = overview?.connections.find((c) => c.id === selected) ?? null;

  return (
    <>
      <PageHeader
        title="WhatsApp calling (Meta)"
        description="Official WhatsApp Business Calling over SIP. Each business number is one connection with its own trunk, credentials, routing and call permissions. Unofficial QR-linked WhatsApp is not supported."
        actions={
          <button type="button" className="btn btn-primary" disabled={!overview} onClick={() => { setTab('connections'); setWizard({ open: true, conn: null }); }}>
            Connect a number
          </button>
        }
      />
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="WhatsApp calling sections" />
      {loading && !overview ? (
        <Loading />
      ) : error && !overview ? (
        <LoadFailed error={error} onRetry={() => void reload()} />
      ) : (
        <>
          <ErrorNote error={error} />
          {tab === 'connections' && overview && (
            <div className="space-y-6">
              {wizard.open && (
                <ConnectionWizard
                  key={wizard.conn?.id ?? 'new'}
                  overview={overview}
                  initial={wizard.conn}
                  onClose={() => setWizard({ open: false, conn: null })}
                  onChanged={refresh}
                  reloadOverview={refresh}
                />
              )}
              <section className="card p-5">
                <ConnectionList
                  items={overview.connections}
                  selectedId={selected}
                  onSelect={(id) => {
                    setSelected(id);
                    setWizard({ open: false, conn: null });
                  }}
                  onNew={() => setWizard({ open: true, conn: null })}
                />
              </section>
              {current && !wizard.open && (
                <ConnectionDetail
                  key={current.id}
                  initial={current}
                  overview={overview}
                  onChanged={refresh}
                  onDeleted={() => {
                    setSelected(null);
                    refresh();
                  }}
                  onWizard={() => setWizard({ open: true, conn: current })}
                  reloadOverview={refresh}
                />
              )}
            </div>
          )}
          {tab === 'ip' && (
            <section className="card p-5">
              <IpRanges onChanged={refresh} />
            </section>
          )}
          {tab === 'tls' && (
            <section className="card p-5">
              <TlsPanel overview={overview ?? null} reloadOverview={refresh} />
            </section>
          )}
          {tab === 'guide' && overview && <Guide sources={overview.docSources} />}
        </>
      )}
    </>
  );
}

function Guide({ sources }: { sources: { id: string; url: string; readOn: string; topic: string }[] }) {
  return (
    <section className="card space-y-4 p-5 text-sm text-slate-700" data-testid="meta-guide">
      <h2 className="text-lg font-semibold text-slate-900">How WhatsApp calling works here</h2>
      <p>
        Meta delivers WhatsApp calls to your own SIP server over TLS (port 5061, digest authentication, encrypted media). This controller keeps one SIP trunk per business
        number, identifies Meta's calls by the <code>x-wa-meta-phone-number-id</code> header, and routes them to a voice account, an IVR flow or an AI agent. When SIP is
        enabled for a number, Meta's Graph API call-control endpoints are not available for it, so signalling is SIP only.
      </p>
      <h3 className="font-medium text-slate-900">What needs whom</h3>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          <Badge tone="blue">Meta-side</Badge> Business account, WABA, Cloud API number, system-user token, app secret, webhook subscription (<code>calls</code>, <code>messages</code>).
        </li>
        <li>
          <Badge tone="amber">Meta approval</Badge> Messaging limit of at least 2,000 unique recipients per day, Live app with Advanced <code>whatsapp_business_management</code>, business verification where Meta asks for it.
        </li>
        <li>
          <Badge tone="green">Automatic</Badge> Settings at Meta, SIP password storage, trunk rendering, TLS certificate, firewall for the confirmed Meta ranges, webhook verification and signature checks.
        </li>
        <li>
          <Badge tone="gray">Physical / DNS</Badge> The <code>sip-meta</code> DNS A record pointing straight at this server (no HTTP proxy).
        </li>
      </ul>
      <h3 className="font-medium text-slate-900">Call permissions (business-initiated calls)</h3>
      <p>
        A business may call a user only with the user's permission: requested with an interactive message inside the 24-hour service window, or with a template outside it.
        Meta allows 1 request per 24 hours and 2 per 7 days per user. Temporary permission lasts 7 days; Meta sends no event when it expires. Two unanswered calls in a row
        show the user a reconsider message, four revoke the permission. Business-initiated calling is unavailable for numbers in the US, Canada, Egypt, Vietnam and Nigeria.
      </p>
      <h3 className="font-medium text-slate-900">Open questions that are only settled by a live test</h3>
      <ul className="list-disc space-y-1 pl-5">
        <li>Whether Meta authenticates with the number written with or without "+" (this panel accepts both for incoming calls).</li>
        <li>Whether business-initiated INVITEs need DTLS/ICE/Opus instead of SDES (if Meta answers 488, switch the connection to DTLS).</li>
        <li>Whether the call-permission read endpoint works while SIP is enabled; webhooks are the primary source here.</li>
        <li>The concurrent-call ceiling (Meta's own pages say 1,000 and 5,000): confirm with Meta; the default channel limit here is 10.</li>
      </ul>
      <h3 className="font-medium text-slate-900">Typical errors</h3>
      <CodeBlock
        title="Quick reference"
        code={[
          '407 repeats      -> username form or password differs: check the SIP password was applied (Reset SIP password).',
          '488              -> media negotiation: use SDES, or DTLS if Meta requires ICE.',
          'audio stops ~30s -> rewrite_contact must be off (it is, in the generated trunk); check ACK reaches Asterisk.',
          'no incoming call -> calling disabled at Meta, number not eligible, or Meta IP ranges/firewall not confirmed.',
        ].join('\n')}
      />
      <h3 className="font-medium text-slate-900">Meta documentation used (read {sources[0]?.readOn ?? '2026-12-10'})</h3>
      <ul className="space-y-1">
        {sources.map((s) => (
          <li key={s.id} className="break-all">
            <span className="font-mono text-xs">{s.id}</span> {s.topic}:{' '}
            <a className="underline" href={s.url} target="_blank" rel="noreferrer noopener">
              {s.url}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
