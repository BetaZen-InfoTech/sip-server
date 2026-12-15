import { useMemo, useState, type FormEvent } from 'react';
import { appsApi } from '../../../api-bizenly';
import type { Delivery, WebhookEndpoint } from '../../../api';
import { useStepUp } from '../../../StepUp';
import { FilterSelect, Pagination, SearchBox, useClientTable } from '../../../table';
import { Badge, EmptyState, ErrorNote, Field, Loading, SecretOnce, SubmitButton, formatTime } from '../../../ui';
import { ConfirmPanel } from '../../ops-common';
import { useAction, useResource } from '../../applications/hooks';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

type Panel = { kind: 'edit' | 'rotate' | 'delete' | 'log' | 'endOverlap'; id: string } | null;
const DEFAULT_EVENTS = ['call.incoming', 'call.answered', 'call.completed', 'call.failed', 'call.missed'];

/** Webhook endpoints of the application: create, edit, test, rotate the signing secret, pause, delete. */
export default function Webhooks({ appId, app, reloadApp }: SectionProps) {
  const withStepUp = useStepUp();
  const catalog = useResource(() => appsApi.catalog(), []);
  const act = useAction();
  const [panel, setPanel] = useState<Panel>(null);
  const [secret, setSecret] = useState<{ items: { label: string; value: string }[]; notice: string } | null>(null);
  const [tests, setTests] = useState<Record<string, Delivery>>({});
  const [log, setLog] = useState<{ id: string; rows: Delivery[] } | null>(null);
  const [overlap, setOverlap] = useState('24');
  const [edit, setEdit] = useState({ url: '', description: '', events: [] as string[] });

  const table = useClientTable<WebhookEndpoint>(app.webhooks, {
    search: (h) => `${h.url} ${h.description ?? ''} ${h.events.join(' ')}`,
    filters: { state: (h) => (h.enabled ? 'enabled' : 'paused') },
    pageSize: 8,
  });

  async function run(fn: () => Promise<unknown>) {
    const ok = await act.run(async () => {
      await fn();
      return true;
    });
    if (ok) reloadApp();
    return ok;
  }

  function startEdit(h: WebhookEndpoint) {
    setEdit({ url: h.url, description: h.description ?? '', events: [...h.events] });
    setPanel({ kind: 'edit', id: h.id });
  }

  async function saveEdit(h: WebhookEndpoint, e: FormEvent) {
    e.preventDefault();
    const body: { url?: string; events?: string[]; description?: string } = {};
    if (edit.url.trim() !== h.url) body.url = edit.url.trim();
    if (edit.description.trim() !== (h.description ?? '')) body.description = edit.description.trim();
    if (edit.events.slice().sort().join() !== h.events.slice().sort().join()) body.events = edit.events;
    if (Object.keys(body).length === 0) {
      setPanel(null);
      return;
    }
    if (await run(() => withStepUp(() => appsApi.updateWebhook(appId, h.id, body)))) setPanel(null);
  }

  async function rotate(h: WebhookEndpoint) {
    const ok = await act.run(async () => {
      const r = await withStepUp(() => appsApi.rotateWebhook(appId, h.id, Number(overlap)));
      setSecret({ notice: r.previousValidUntil ? `${r.notice} The previous secret also works until ${formatTime(r.previousValidUntil)}.` : r.notice, items: [{ label: 'signing_secret', value: r.signingSecret }] });
      return true;
    });
    if (ok) {
      setPanel(null);
      reloadApp();
    }
  }

  async function showLog(h: WebhookEndpoint) {
    if (panel?.kind === 'log' && panel.id === h.id) return setPanel(null);
    const rows = await act.run(() => appsApi.deliveries(appId, h.id));
    if (rows) {
      setLog({ id: h.id, rows });
      setPanel({ kind: 'log', id: h.id });
    }
  }

  return (
    <section className="card p-5" data-testid="bizenly-webhooks">
      <SectionHeader
        title="Webhooks"
        help={
          <>
            <p>
              The server calls these HTTPS addresses when events happen (incoming call, answered, completed...). Each delivery is signed with the endpoint's signing secret (<code>X-BetaZen-Signature</code>, <code>X-BetaZen-Timestamp</code>),
              so the receiver can verify it and reject replays. Private, loopback and cloud-metadata addresses are refused and redirects are not followed.
            </p>
            <p>
              When you rotate the secret you can keep the old one valid for a while: deliveries then also carry <code>X-BetaZen-Signature-Previous</code>, so the receiver can switch without losing events. Delivery history and dead letters are under{' '}
              <em>Webhook Logs</em>.
            </p>
          </>
        }
      />
      {secret && (
        <div className="mb-4" data-testid="app-secret">
          <SecretOnce items={secret.items} notice={secret.notice} onDone={() => setSecret(null)} />
        </div>
      )}
      <ErrorNote error={panel === null ? act.error : null} />

      <div className="mb-3 flex flex-wrap items-end gap-3">
        <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search URL, description or event" testId="webhooks-search" />
        <FilterSelect label="State" value={table.filters.state ?? ''} options={[{ value: 'enabled', label: 'Enabled' }, { value: 'paused', label: 'Paused' }]} onChange={(v) => table.setFilter('state', v)} />
      </div>

      {app.webhooks.length === 0 ? (
        <EmptyState testId="webhooks-empty">No webhook is registered. Without one the application is not told about incoming calls; add the HTTPS address of the Bizenly backend below, then send a test.</EmptyState>
      ) : table.rows.length === 0 ? (
        <EmptyState>No webhook matches the search or filter.</EmptyState>
      ) : (
        <div className="space-y-3" data-testid="bizenly-webhooks-list">
          {table.rows.map((h) => {
            const test = tests[h.id];
            const overlapActive = h.previousSecretValidUntil && new Date(h.previousSecretValidUntil).getTime() > Date.now();
            return (
              <div key={h.id} className="rounded-lg border border-slate-200 p-3" data-testid={`webhook-${h.id}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="break-all font-mono text-sm">{h.url}</span>
                  <span className="flex flex-wrap items-center gap-2">
                    {h.enabled ? <Badge tone="green">enabled</Badge> : <Badge tone="gray">paused</Badge>}
                    {(h.consecutiveFailures ?? 0) > 0 && <Badge tone="amber">{h.consecutiveFailures} failure(s) in a row</Badge>}
                    {h.lastStatus && <Badge tone={h.lastStatus === 'delivered' ? 'green' : 'red'}>{h.lastStatus}</Badge>}
                  </span>
                </div>
                {h.description && <div className="mt-1 text-sm text-slate-600">{h.description}</div>}
                <div className="mt-1 text-xs text-slate-500">{h.events.join(', ')}</div>
                <div className="mt-1 text-xs text-slate-400">{h.lastDeliveryAt ? `last delivery ${formatTime(h.lastDeliveryAt)}` : 'no delivery yet'}</div>
                {overlapActive && (
                  <p className="mt-1 text-xs text-amber-800" data-testid={`previous-secret-${h.id}`}>
                    The previous signing secret is also accepted until {formatTime(h.previousSecretValidUntil!)}.{' '}
                    <button type="button" className="underline" disabled={act.busy} onClick={() => setPanel({ kind: 'endOverlap', id: h.id })}>
                      End overlap now
                    </button>
                  </p>
                )}
                {test && (
                  <p className={`mt-2 text-sm ${test.status === 'delivered' ? 'text-emerald-700' : 'text-rose-700'}`} data-testid="webhook-test-result">
                    Test {test.status}
                    {test.httpStatus ? ` (HTTP ${test.httpStatus}, ${test.durationMs} ms)` : ''}
                    {test.error ? `: ${test.error}` : ''}
                  </p>
                )}
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-secondary px-2 py-1 text-xs"
                    disabled={act.busy}
                    onClick={() =>
                      void act.run(async () => {
                        const d = await appsApi.testWebhook(appId, h.id);
                        setTests((t) => ({ ...t, [h.id]: d }));
                        reloadApp();
                      })
                    }
                  >
                    Send test
                  </button>
                  <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} onClick={() => startEdit(h)}>
                    Edit
                  </button>
                  <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} onClick={() => void run(() => appsApi.updateWebhook(appId, h.id, { enabled: !h.enabled }))}>
                    {h.enabled ? 'Pause' : 'Resume'}
                  </button>
                  <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} onClick={() => setPanel({ kind: 'rotate', id: h.id })}>
                    Rotate secret
                  </button>
                  <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} onClick={() => void showLog(h)}>
                    Delivery log
                  </button>
                  <button type="button" className="btn btn-secondary px-2 py-1 text-xs text-rose-700" disabled={act.busy} onClick={() => setPanel({ kind: 'delete', id: h.id })}>
                    Delete
                  </button>
                </div>

                {panel?.id === h.id && panel.kind === 'edit' && (
                  <form onSubmit={(e) => void saveEdit(h, e)} className="mt-3 rounded-lg bg-slate-50 p-3" data-testid="webhook-edit">
                    <ErrorNote error={act.error} />
                    <Field label="Endpoint URL (https)" hint="Changing the address needs a fresh identity check: deliveries (and what they contain) go to the new place.">
                      <input className="input font-mono" value={edit.url} onChange={(e) => setEdit({ ...edit, url: e.target.value })} required />
                    </Field>
                    <Field label="Description (optional)">
                      <input className="input" value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} maxLength={200} />
                    </Field>
                    <EventPicker events={catalog.data?.events ?? []} loading={catalog.loading && !catalog.data} picked={edit.events} onChange={(events) => setEdit({ ...edit, events })} />
                    <div className="flex gap-2">
                      <SubmitButton busy={act.busy} className="btn btn-primary">
                        Save changes
                      </SubmitButton>
                      <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
                {panel?.id === h.id && panel.kind === 'rotate' && (
                  <div className="mt-3 rounded-lg bg-slate-50 p-3" data-testid="rotate-dialog">
                    <ErrorNote error={act.error} />
                    <Field label="Keep the old secret valid for" hint="During the overlap each delivery also carries X-BetaZen-Signature-Previous, so you can update the receiver without losing events.">
                      <select className="input max-w-xs" value={overlap} onChange={(e) => setOverlap(e.target.value)}>
                        <option value="0">0 hours (switch immediately)</option>
                        <option value="1">1 hour</option>
                        <option value="24">24 hours</option>
                        <option value="72">72 hours</option>
                        <option value="168">168 hours (7 days)</option>
                      </select>
                    </Field>
                    <div className="flex gap-2">
                      <button type="button" className="btn btn-primary" disabled={act.busy} onClick={() => void rotate(h)}>
                        Rotate now
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={() => setPanel(null)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                {panel?.id === h.id && panel.kind === 'endOverlap' && (
                  <ConfirmPanel
                    title="End the overlap now?"
                    confirmLabel="End overlap"
                    danger
                    busy={act.busy}
                    error={act.error}
                    onCancel={() => setPanel(null)}
                    onConfirm={() => void run(() => appsApi.endOverlap(appId, h.id)).then((ok) => ok && setPanel(null))}
                  >
                    Receivers still using the previous secret fail their signature check immediately.
                  </ConfirmPanel>
                )}
                {panel?.id === h.id && panel.kind === 'delete' && (
                  <ConfirmPanel
                    title="Delete this webhook?"
                    confirmLabel="Delete webhook"
                    danger
                    busy={act.busy}
                    error={act.error}
                    onCancel={() => setPanel(null)}
                    onConfirm={() => void run(() => appsApi.deleteWebhook(appId, h.id)).then((ok) => ok && setPanel(null))}
                    testId="webhook-delete-confirm"
                  >
                    Deliveries stop, queued deliveries to it are dropped and its delivery history is removed.
                  </ConfirmPanel>
                )}
                {panel?.id === h.id && panel.kind === 'log' && log?.id === h.id && (
                  <div className="mt-3 overflow-x-auto" data-testid="webhook-log">
                    <table className="w-full text-xs">
                      <tbody className="divide-y divide-slate-100">
                        {log.rows.length === 0 && (
                          <tr>
                            <td className="py-1 text-slate-500">No deliveries yet.</td>
                          </tr>
                        )}
                        {log.rows.map((d) => (
                          <tr key={d.id}>
                            <td className="py-1 pr-2">{formatTime(d.createdAt)}</td>
                            <td className="py-1 pr-2 font-mono">
                              {d.event}
                              {d.attempt ? ` #${d.attempt}` : ''}
                            </td>
                            <td className="py-1 pr-2">{d.status}</td>
                            <td className="py-1 pr-2">{d.httpStatus ?? '-'}</td>
                            <td className="py-1 text-slate-500">{d.error ?? `${d.durationMs} ms`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="mt-1 text-xs text-slate-500">The last 50 deliveries. Retries, dead letters and replay are under Webhook Logs.</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />

      <Create appId={appId} events={catalog.data?.events ?? []} eventsLoading={catalog.loading && !catalog.data} onCreated={(s) => { setSecret(s); reloadApp(); }} />
    </section>
  );
}

function EventPicker({ events, loading, picked, onChange }: { events: string[]; loading: boolean; picked: string[]; onChange: (e: string[]) => void }) {
  const [q, setQ] = useState('');
  const shown = useMemo(() => events.filter((e) => e.includes(q.trim().toLowerCase())), [events, q]);
  return (
    <fieldset className="mb-4">
      <legend className="label">Events ({picked.length} selected)</legend>
      {loading ? (
        <Loading />
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <SearchBox value={q} onChange={setQ} placeholder="Filter events" />
            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => onChange([...new Set([...picked, ...shown])])}>
              Select shown
            </button>
            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => onChange(picked.filter((p) => !shown.includes(p)))}>
              Clear shown
            </button>
          </div>
          <div className="grid max-h-56 grid-cols-1 gap-1 overflow-y-auto sm:grid-cols-3">
            {shown.map((ev) => (
              <label key={ev} className="flex items-center gap-2 font-mono text-xs">
                <input type="checkbox" checked={picked.includes(ev)} onChange={(e) => onChange(e.target.checked ? [...picked, ev] : picked.filter((x) => x !== ev))} />
                {ev}
              </label>
            ))}
          </div>
        </>
      )}
    </fieldset>
  );
}

function Create({ appId, events, eventsLoading, onCreated }: { appId: string; events: string[]; eventsLoading: boolean; onCreated: (s: { items: { label: string; value: string }[]; notice: string }) => void }) {
  const withStepUp = useStepUp();
  const act = useAction();
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [picked, setPicked] = useState<string[]>(DEFAULT_EVENTS);
  const httpsOk = /^https:\/\//i.test(url.trim());

  async function submit(e: FormEvent) {
    e.preventDefault();
    const ok = await act.run(async () => {
      const r = await withStepUp(() => appsApi.createWebhook(appId, { url: url.trim(), events: picked, ...(description.trim() ? { description: description.trim() } : {}) }));
      onCreated({ notice: r.notice, items: [{ label: 'signing_secret', value: r.signingSecret }] });
      return true;
    });
    if (ok) {
      setUrl('');
      setDescription('');
    }
  }

  return (
    <form onSubmit={submit} className="mt-5 border-t border-slate-100 pt-4" data-testid="webhook-create">
      <h3 className="mb-2 font-medium">Add a webhook</h3>
      <ErrorNote error={act.error} />
      <Field label="Endpoint URL (https)" hint={url && !httpsOk ? 'Must start with https://' : 'Must be a public HTTPS address; the server refuses private and internal addresses.'}>
        <input className="input font-mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/betazen/webhook" required />
      </Field>
      <Field label="Description (optional)">
        <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={200} />
      </Field>
      <EventPicker events={events} loading={eventsLoading} picked={picked} onChange={setPicked} />
      <SubmitButton busy={act.busy} className="btn btn-primary">
        Add webhook
      </SubmitButton>
    </form>
  );
}
