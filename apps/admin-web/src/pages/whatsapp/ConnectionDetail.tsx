import { useCallback, useState } from 'react';
import { metaApi, STATE_LABEL, STATE_TONE, type MetaCheck, type MetaConnectionView, type MetaDirection, type MetaOverviewView } from '../../api-meta';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, Spinner, Tabs, TableWrap, formatTime } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { BlockerList, ChecksPanel } from './ChecksPanel';
import { Permissions } from './Permissions';
import { CredentialsStep, EnableStep, RouteStep, SipStep, WebhookStep, type StepProps } from './steps';

type DetailTab = 'status' | 'credentials' | 'sip' | 'routing' | 'permissions' | 'activity';
const TABS: { id: DetailTab; label: string }[] = [
  { id: 'status', label: 'Status & checks' },
  { id: 'credentials', label: 'Credentials' },
  { id: 'sip', label: 'SIP' },
  { id: 'routing', label: 'Routing' },
  { id: 'permissions', label: 'Permissions' },
  { id: 'activity', label: 'Activity' },
];

export function ConnectionDetail({
  initial,
  overview,
  onChanged,
  onDeleted,
  onWizard,
  reloadOverview,
}: {
  initial: MetaConnectionView;
  overview: MetaOverviewView | null;
  onChanged: () => void;
  onDeleted: () => void;
  onWizard: () => void;
  reloadOverview: () => void;
}) {
  const [c, setC] = useState(initial);
  const [tab, setTab] = useState<DetailTab>('status');
  const setConn = useCallback(
    (n: MetaConnectionView) => {
      setC(n);
      onChanged();
    },
    [onChanged],
  );
  const props: StepProps = { c, overview, setConn, reloadOverview };

  return (
    <div className="space-y-4" data-testid="meta-detail">
      <section className="card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="break-words text-lg font-semibold">{c.label}</h2>
            <p className="text-sm text-slate-600">
              {c.businessNumber} · {c.appName} · <Badge tone={STATE_TONE[c.state]}>{STATE_LABEL[c.state]}</Badge>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              WABA <span className="font-mono">{c.wabaId}</span> · phone number ID <span className="font-mono">{c.phoneNumberId}</span> · trunk <span className="font-mono">{c.sip.trunkName}</span>
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={onWizard}>
            Open setup wizard
          </button>
        </div>
        {c.lastError && (
          <div role="alert" className="mt-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800" data-testid="meta-last-error">
            Last error ({formatTime(c.lastError.at)}): {c.lastError.message}
            {c.lastError.graphCode != null && <span className="ml-1 font-mono text-xs">Meta code {c.lastError.graphCode}{c.lastError.graphSubcode != null ? `/${c.lastError.graphSubcode}` : ''}</span>}
            {c.lastError.fbtraceId && <span className="ml-1 font-mono text-xs">trace {c.lastError.fbtraceId}</span>}
          </div>
        )}
      </section>
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="Connection sections" />
      <section className="card p-5">
        {tab === 'status' && <StatusTab {...props} onDeleted={onDeleted} />}
        {tab === 'credentials' && (
          <div className="space-y-8">
            <CredentialsStep {...props} />
            <div className="border-t border-slate-100 pt-6">
              <WebhookStep {...props} />
            </div>
          </div>
        )}
        {tab === 'sip' && (
          <div className="space-y-8">
            <SipStep {...props} />
            <div className="border-t border-slate-100 pt-6">
              <EnableStep {...props} />
            </div>
          </div>
        )}
        {tab === 'routing' && <RouteStep {...props} />}
        {tab === 'permissions' && <Permissions c={c} />}
        {tab === 'activity' && <Activity c={c} />}
      </section>
    </div>
  );
}

// ------------------------------------------------------------------ status & checks

function StatusTab({ c, setConn, onDeleted }: StepProps & { onDeleted: () => void }) {
  const withStepUp = useStepUp();
  const check = useAction();
  const ops = useAction();
  const [checks, setChecks] = useState<MetaCheck[] | null>(null);
  const [alsoCalling, setAlsoCalling] = useState(false);
  const [direction, setDirection] = useState<MetaDirection>(c.callingDirection);
  const [typed, setTyped] = useState('');

  async function runChecks() {
    const r = await check.run(() => metaApi.check(c.id));
    if (r) {
      setChecks(r.checks);
      setConn(r.connection);
    }
  }
  async function disable() {
    if (!window.confirm(`Disable ${c.label}? SIP is switched off at Meta${alsoCalling ? ' and calling is disabled' : ''}, the trunk is removed from service and business-initiated calls stop.`)) return;
    const r = await ops.run(() => withStepUp(() => metaApi.disable(c.id, alsoCalling)));
    if (r) setConn(r);
  }
  async function saveDirection() {
    const r = await ops.run(() => metaApi.update(c.id, { callingDirection: direction }));
    if (r) setConn(r);
  }
  async function remove() {
    if (!window.confirm(`Delete the connection ${c.label}? Its trunk, stored credentials, call permissions and request history are deleted. This cannot be undone.`)) return;
    const ok = await ops.run(async () => {
      await withStepUp(() => metaApi.remove(c.id));
      return true;
    });
    if (ok) onDeleted();
  }
  const cap = c.capabilities;

  return (
    <div className="space-y-6" data-testid="meta-status">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-medium">Blockers</h3>
          <button type="button" className="btn btn-primary" disabled={check.busy} onClick={() => void runChecks()}>
            {check.busy && <Spinner />}Run checks
          </button>
        </div>
        <ErrorNote error={check.error} />
        <div className="mt-3">
          <BlockerList blockers={c.blockers} />
        </div>
      </div>
      {checks && (
        <div>
          <h3 className="mb-2 font-medium">Check results</h3>
          <ChecksPanel checks={checks} />
        </div>
      )}
      {cap && (
        <div data-testid="meta-capabilities">
          <h3 className="mb-2 font-medium">What Meta reported ({formatTime(cap.checkedAt)})</h3>
          <dl className="grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
            {(
              [
                ['Display number', cap.display_phone_number],
                ['Verified name', cap.verified_name],
                ['Platform', cap.platform_type],
                ['Quality rating', cap.quality_rating],
                ['Number status', cap.status],
                ['Messaging limit', cap.messaging_limit ?? 'unknown, check WhatsApp Manager'],
                ['Calling', cap.calling_status],
                ['SIP', cap.sip_status],
                ['Media key exchange', cap.srtp_key_exchange_protocol],
                ['Can receive SIP calls', cap.can_receive_call_sip],
                ['Webhook app subscribed', cap.waba_subscribed == null ? null : cap.waba_subscribed ? 'yes' : 'no'],
                ['Opus in Asterisk', cap.opus_transcoder == null ? null : cap.opus_transcoder ? 'yes' : 'no'],
              ] as [string, string | null][]
            ).map(([k, v]) => (
              <div key={k}>
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd className="break-words">{v ?? 'not reported'}</dd>
              </div>
            ))}
          </dl>
          {cap.health_errors.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-sm text-rose-800">
              {cap.health_errors.map((h) => (
                <li key={h.code}>
                  <span className="font-mono">{h.code}</span> {h.description}
                </li>
              ))}
            </ul>
          )}
          {cap.restrictions.length > 0 && <p className="mt-2 text-sm text-amber-900">Meta restrictions: {cap.restrictions.map((r) => r.type).join(', ')}</p>}
        </div>
      )}
      <div className="border-t border-slate-100 pt-4">
        <h3 className="font-medium">Calling direction</h3>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <Field label="Direction">
            <select className="input" value={direction} onChange={(e) => setDirection(e.target.value as MetaDirection)}>
              <option value="inbound">Incoming only</option>
              <option value="outbound">Business-initiated only</option>
              <option value="both">Both</option>
            </select>
          </Field>
          <button type="button" className="btn btn-secondary mb-4" disabled={ops.busy || direction === c.callingDirection} onClick={() => void saveDirection()}>
            Save direction
          </button>
        </div>
      </div>
      <div className="border-t border-slate-100 pt-4">
        <h3 className="font-medium">Danger zone</h3>
        <ErrorNote error={ops.error} />
        <label className="mt-2 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={alsoCalling} onChange={(e) => setAlsoCalling(e.target.checked)} />
          Also turn calling off at Meta (hides the call button)
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary" disabled={ops.busy || c.state === 'disabled'} onClick={() => void disable()}>
            Disable connection
          </button>
        </div>
        <div className="mt-4 rounded-lg border border-rose-200 p-3">
          <p className="text-sm text-rose-800">Delete is only possible for a disabled or never configured connection. Type the phone number ID ({c.phoneNumberId}) to enable the button.</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input className="input max-w-xs font-mono" aria-label="Type the phone number ID to delete" value={typed} onChange={(e) => setTyped(e.target.value)} />
            <button type="button" className="btn btn-danger" disabled={ops.busy || typed.trim() !== c.phoneNumberId} onClick={() => void remove()}>
              Delete connection
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ activity

function Activity({ c }: { c: MetaConnectionView }) {
  const { data, error, loading, reload } = useResource(() => metaApi.activity(c.id), [c.id]);
  if (loading && !data) return <Loading />;
  if (error && !data) return <LoadFailed error={error} onRetry={() => void reload()} />;
  const a = data!;
  return (
    <div className="space-y-6" data-testid="meta-activity">
      <div className="flex justify-end">
        <button type="button" className="btn btn-secondary" onClick={() => void reload(true)}>
          Refresh
        </button>
      </div>
      <ErrorNote error={error} />
      <div>
        <h3 className="mb-2 font-medium">Webhook events (last 100, no message content is stored)</h3>
        {a.webhookEvents.length === 0 ? (
          <EmptyState testId="meta-activity-events-empty">No signed events received yet.</EmptyState>
        ) : (
          <TableWrap>
            <table className="w-full text-xs">
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Time</th>
                  <th className="pr-3">Field</th>
                  <th className="pr-3">Kind</th>
                  <th>Path</th>
                </tr>
              </thead>
              <tbody>
                {a.webhookEvents.map((e, i) => (
                  <tr key={i} className="border-t border-slate-100">
                    <td className="py-1 pr-3">{formatTime(e.receivedAt)}</td>
                    <td className="pr-3">{e.field}</td>
                    <td className="pr-3 font-mono">{e.kind}</td>
                    <td>{e.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
      <div>
        <h3 className="mb-2 font-medium">Calls (last 50)</h3>
        {a.callLinks.length === 0 ? (
          <EmptyState>No WhatsApp calls recorded yet.</EmptyState>
        ) : (
          <TableWrap>
            <table className="w-full text-xs">
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Time</th>
                  <th className="pr-3">Direction</th>
                  <th className="pr-3">Meta event</th>
                  <th className="pr-3">Status</th>
                  <th className="pr-3">Duration</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {a.callLinks.map((l) => (
                  <tr key={l.id} className="border-t border-slate-100">
                    <td className="py-1 pr-3">{formatTime(l.createdAt)}</td>
                    <td className="pr-3">{l.direction === 'user_initiated' ? 'incoming' : 'business-initiated'}</td>
                    <td className="pr-3">{l.metaEvent ?? '—'}</td>
                    <td className="pr-3">{l.metaStatus ?? '—'}</td>
                    <td className="pr-3">{l.durationS != null ? `${l.durationS}s` : '—'}</td>
                    <td>{l.errorCode ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
      <div>
        <h3 className="mb-2 font-medium">Permission requests (last 50)</h3>
        {a.permissionRequests.length === 0 ? (
          <EmptyState>No permission requests sent yet.</EmptyState>
        ) : (
          <TableWrap>
            <table className="w-full text-xs">
              <thead className="text-left text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Time</th>
                  <th className="pr-3">Kind</th>
                  <th className="pr-3">State</th>
                  <th className="pr-3">By</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                {a.permissionRequests.map((p) => (
                  <tr key={p.id} className="border-t border-slate-100">
                    <td className="py-1 pr-3">{formatTime(p.createdAt)}</td>
                    <td className="pr-3">{p.kind}</td>
                    <td className="pr-3">{p.state}</td>
                    <td className="pr-3">{p.requestedBy}</td>
                    <td>{p.errorCode ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </div>
    </div>
  );
}
