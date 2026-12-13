import { useCallback, useEffect, useState } from 'react';
import { api, ApiFailure, type DidFallback, type DidRoutingList, type DidSchedule, type DidTarget, type SipEndpoint, type SipOverview } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Spinner } from '../../ui';

interface FlowRow {
  id: string;
  name: string;
  publishedVersion: number | null;
  archived?: boolean;
}

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DEFAULT_TZ = 'Asia/Kolkata';

type TargetKind = 'none' | 'reject' | 'endpoint' | 'ivr';
interface TargetDraft {
  kind: TargetKind;
  ref: string;
}
const draftOf = (t: DidTarget | null): TargetDraft => (!t ? { kind: 'none', ref: '' } : t.kind === 'endpoint' ? { kind: 'endpoint', ref: t.endpointId } : t.kind === 'ivr' ? { kind: 'ivr', ref: t.flowId } : t.kind === 'reject' ? { kind: 'reject', ref: '' } : { kind: 'none', ref: '' });
const targetOf = (d: TargetDraft): DidTarget | null => (d.kind === 'none' ? null : d.kind === 'reject' ? { kind: 'reject' } : d.kind === 'endpoint' ? { kind: 'endpoint', endpointId: d.ref } : { kind: 'ivr', flowId: d.ref });

function describeTarget(t: DidTarget | null, endpoints: SipEndpoint[], flows: FlowRow[]): string {
  if (!t) return 'normal route';
  if (t.kind === 'reject') return 'reject the call';
  if (t.kind === 'endpoint') return `ring ${endpoints.find((e) => e.id === t.endpointId)?.username ?? 'endpoint'}`;
  if (t.kind === 'ivr') return `flow ${flows.find((f) => f.id === t.flowId)?.name ?? t.flowId}`;
  return 'voice account';
}

function TargetPicker({ label, value, onChange, endpoints, flows, allowNone }: { label: string; value: TargetDraft; onChange: (v: TargetDraft) => void; endpoints: SipEndpoint[]; flows: FlowRow[]; allowNone: boolean }) {
  return (
    <div className="mb-3 flex flex-wrap items-end gap-2">
      <Field label={label}>
        <select className="input" value={value.kind} onChange={(e) => onChange({ kind: e.target.value as TargetKind, ref: '' })}>
          {allowNone && <option value="none">Do nothing (call ends as before)</option>}
          <option value="reject">Reject the call</option>
          <option value="endpoint">Ring an endpoint</option>
          <option value="ivr">Play an IVR flow</option>
        </select>
      </Field>
      {value.kind === 'endpoint' && (
        <Field label="Endpoint">
          <select className="input" value={value.ref} onChange={(e) => onChange({ ...value, ref: e.target.value })} required>
            <option value="">Choose</option>
            {endpoints.map((e) => (
              <option key={e.id} value={e.id}>
                {e.username} ({e.extension})
              </option>
            ))}
          </select>
        </Field>
      )}
      {value.kind === 'ivr' && (
        <Field label="Published flow">
          <select className="input" value={value.ref} onChange={(e) => onChange({ ...value, ref: e.target.value })} required>
            <option value="">Choose</option>
            {flows.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} (v{f.publishedVersion})
              </option>
            ))}
          </select>
        </Field>
      )}
    </div>
  );
}

function Editor({ did, current, endpoints, flows, onChanged }: { did: string; current: DidRoutingList['items'][number] | undefined; endpoints: SipEndpoint[]; flows: FlowRow[]; onChanged: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const sc = current?.schedule ?? null;
  const fb = current?.fallback ?? null;
  const [tz, setTz] = useState(sc?.tz ?? DEFAULT_TZ);
  const [windows, setWindows] = useState(sc?.weekly ?? [{ days: [1, 2, 3, 4, 5], from: '09:00', to: '18:00' }]);
  const [holidays, setHolidays] = useState((sc?.holidays ?? []).join('\n'));
  const [closed, setClosed] = useState<TargetDraft>(draftOf(sc?.closedTarget ?? { kind: 'reject' }));
  const [after, setAfter] = useState(fb?.afterSec ?? 25);
  const [onBusy, setOnBusy] = useState<TargetDraft>(draftOf(fb?.onBusy ?? null));
  const [onNoAnswer, setOnNoAnswer] = useState<TargetDraft>(draftOf(fb?.onNoAnswer ?? null));
  const [onOffline, setOnOffline] = useState<TargetDraft>(draftOf(fb?.onOffline ?? null));
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState('');

  async function act(name: string, fn: () => Promise<unknown>) {
    setBusy(name);
    setError(null);
    try {
      await withStepUp(fn);
      await onChanged();
    } catch (e) {
      if (!(e instanceof ApiFailure && e.code === 'step_up_cancelled')) setError(e);
    } finally {
      setBusy('');
    }
  }
  const path = `/did-routes/${encodeURIComponent(did)}`;
  const saveSchedule = () =>
    act('sc', () => api('PUT', `${path}/schedule`, { tz: tz.trim(), weekly: windows, holidays: holidays.split(/[\s,;]+/).filter(Boolean), closedTarget: targetOf(closed) }));
  const saveFallback = () =>
    act('fb', () => api('PUT', `${path}/fallback`, { afterSec: after, onBusy: targetOf(onBusy), onNoAnswer: targetOf(onNoAnswer), onOffline: targetOf(onOffline) }));

  return (
    <div className="mt-4 rounded-lg border border-slate-200 p-4" data-testid="did-routing-editor">
      <h3 className="font-medium">
        Routing of <span className="font-mono">{did}</span>
      </h3>
      <ErrorNote error={error} />
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <h4 className="text-sm font-medium">Business hours</h4>
          <p className="mb-2 text-xs text-slate-500">Outside the hours (and on holidays) the call goes to the closed-hours target instead of the normal route.</p>
          <Field label="Time zone (IANA)">
            <input className="input font-mono" value={tz} onChange={(e) => setTz(e.target.value)} />
          </Field>
          {windows.map((w, i) => (
            <div key={i} className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              {DAYS.map((d, di) => (
                <label key={d} className="inline-flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={w.days.includes(di + 1)}
                    onChange={(e) => setWindows(windows.map((x, xi) => (xi === i ? { ...x, days: e.target.checked ? [...x.days, di + 1].sort() : x.days.filter((n) => n !== di + 1) } : x)))}
                  />
                  {d}
                </label>
              ))}
              <input className="input w-24" type="time" value={w.from} onChange={(e) => setWindows(windows.map((x, xi) => (xi === i ? { ...x, from: e.target.value } : x)))} aria-label="from" />
              <span>to</span>
              <input className="input w-24" type="time" value={w.to} onChange={(e) => setWindows(windows.map((x, xi) => (xi === i ? { ...x, to: e.target.value } : x)))} aria-label="to" />
              {windows.length > 1 && (
                <button type="button" className="btn btn-secondary px-2 py-1" onClick={() => setWindows(windows.filter((_, xi) => xi !== i))}>
                  Remove
                </button>
              )}
            </div>
          ))}
          <button type="button" className="btn btn-secondary mb-3 px-2 py-1" onClick={() => setWindows([...windows, { days: [6], from: '10:00', to: '14:00' }])} disabled={windows.length >= 14}>
            Add a time window
          </button>
          <Field label="Holidays (YYYY-MM-DD, one per line)">
            <textarea className="input h-20 font-mono text-xs" value={holidays} onChange={(e) => setHolidays(e.target.value)} />
          </Field>
          <TargetPicker label="When closed" value={closed} onChange={setClosed} endpoints={endpoints} flows={flows} allowNone={false} />
          <div className="flex gap-2">
            <button className="btn btn-primary" onClick={() => void saveSchedule()} disabled={busy !== '' || targetOf(closed) === null} data-testid="save-schedule">
              {busy === 'sc' && <Spinner />}Save business hours
            </button>
            {sc && (
              <button className="btn btn-secondary" onClick={() => window.confirm('Remove the business hours of this number?') && void act('scd', () => api('DELETE', `${path}/schedule`))} disabled={busy !== ''}>
                Remove
              </button>
            )}
          </div>
        </div>
        <div>
          <h4 className="text-sm font-medium">Fallback</h4>
          <p className="mb-2 text-xs text-slate-500">Used once per call when the normal destination is busy, does not answer in time, or is not registered.</p>
          <Field label="Ring the normal destination for (seconds)">
            <input className="input w-28" type="number" min={5} max={120} value={after} onChange={(e) => setAfter(Number(e.target.value))} />
          </Field>
          <TargetPicker label="When busy" value={onBusy} onChange={setOnBusy} endpoints={endpoints} flows={flows} allowNone />
          <TargetPicker label="When there is no answer" value={onNoAnswer} onChange={setOnNoAnswer} endpoints={endpoints} flows={flows} allowNone />
          <TargetPicker label="When the destination is offline" value={onOffline} onChange={setOnOffline} endpoints={endpoints} flows={flows} allowNone />
          <div className="flex gap-2">
            <button className="btn btn-primary" onClick={() => void saveFallback()} disabled={busy !== '' || (onBusy.kind === 'none' && onNoAnswer.kind === 'none' && onOffline.kind === 'none')} data-testid="save-fallback">
              {busy === 'fb' && <Spinner />}Save fallback
            </button>
            {fb && (
              <button className="btn btn-secondary" onClick={() => window.confirm('Remove the fallback of this number?') && void act('fbd', () => api('DELETE', `${path}/fallback`))} disabled={busy !== ''}>
                Remove
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** SIP-06: business hours and fallback per number. */
export function DidRoutingSection({ data }: { data: SipOverview }) {
  const [list, setList] = useState<DidRoutingList | null>(null);
  const [flows, setFlows] = useState<FlowRow[]>([]);
  const [flowsError, setFlowsError] = useState<unknown>(null);
  const [error, setError] = useState<unknown>(null);
  const [open, setOpen] = useState<string | null>(null);
  const endpoints = data.endpoints.filter((e) => !e.appId && e.enabled);

  const load = useCallback(async () => {
    try {
      setList(await api<DidRoutingList>('GET', '/did-routes/routing'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);
  const loadFlows = useCallback(() => {
    api<{ items?: FlowRow[]; flows?: FlowRow[] }>('GET', '/ivr/flows?limit=100', undefined, { background: true })
      .then((r) => {
        setFlows((r.items ?? r.flows ?? []).filter((f) => f.publishedVersion != null && !f.archived));
        setFlowsError(null);
      })
      .catch((e) => setFlowsError(e));
  }, []);
  useEffect(() => {
    void load();
    loadFlows();
  }, [load, loadFlows]);

  const dids = data.dids.filter((d) => d.enabled);
  const byDid = new Map((list?.items ?? []).map((i) => [i.did, i]));
  return (
    <section className="card p-5" data-testid="sip-did-routing">
      <h2 className="font-medium">4c. Business hours and fallback per number</h2>
      <ErrorNote error={error} />
      {flowsError ? (
        <div data-testid="flows-load-failed">
          <ErrorNote error={flowsError} />
          <p className="mb-2 text-xs text-slate-500">
            The list of IVR flows could not be read, so IVR targets are unavailable. <button type="button" className="underline" onClick={loadFlows}>Retry</button>
          </p>
        </div>
      ) : null}
      {list && !list.active && (
        <div className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="routing-inactive">
          {list.inactiveReason}
        </div>
      )}
      {dids.length === 0 ? (
        <p className="mt-2 text-sm text-slate-500">Add a number first.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="did-routing-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Number</th>
                <th className="pr-3">Business hours</th>
                <th className="pr-3">Fallback</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {dids.map((d) => {
                const r = byDid.get(d.number);
                return (
                  <tr key={d.number} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-3 font-mono text-xs">{d.number}</td>
                    <td className="pr-3 text-xs">
                      {r?.schedule ? (
                        <>
                          {r.schedule.tz}, {r.schedule.weekly.length} window(s) {r.closedNow ? <Badge tone="amber">closed now</Badge> : <Badge tone="green">open now</Badge>}
                          <br />
                          closed: {describeTarget((r.schedule as DidSchedule).closedTarget, data.endpoints, flows)}
                        </>
                      ) : (
                        <span className="text-slate-400">always open</span>
                      )}
                    </td>
                    <td className="pr-3 text-xs">
                      {r?.fallback ? (
                        <>
                          after {(r.fallback as DidFallback).afterSec}s
                          {(['onBusy', 'onNoAnswer', 'onOffline'] as const).map((k) => {
                            const t = (r.fallback as DidFallback)[k];
                            return t ? (
                              <div key={k}>
                                {k === 'onBusy' ? 'busy' : k === 'onNoAnswer' ? 'no answer' : 'offline'}: {describeTarget(t, data.endpoints, flows)}
                              </div>
                            ) : null;
                          })}
                        </>
                      ) : (
                        <span className="text-slate-400">none</span>
                      )}
                    </td>
                    <td className="text-right">
                      <button className="btn btn-secondary px-2 py-1" onClick={() => setOpen(open === d.number ? null : d.number)} data-testid={`routing-edit-${d.number}`}>
                        {open === d.number ? 'Close' : 'Edit'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {open && <Editor key={open + JSON.stringify(byDid.get(open) ?? null)} did={open} current={byDid.get(open)} endpoints={endpoints} flows={flows} onChanged={load} />}
      <p className="mt-3 text-xs text-slate-500">
        Changes take effect for new calls within about 10 seconds. A number that has business hours but no extension needs one SIP configuration apply (it then reaches the call runtime). Both features need the call runtime in controlled mode.
      </p>
    </section>
  );
}
