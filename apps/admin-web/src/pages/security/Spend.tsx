import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { SpendView } from '../../api-security';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Loading, LoadFailed, TableWrap } from '../../ui';
import { useAction, useAppNames, useResource } from '../applications/hooks';
import { Blocked, Help, microsToText, savePolicy, textToMicros, usePolicy } from './common';

export function Spend() {
  const names = useAppNames();
  const spend = useResource(() => api<SpendView>('GET', '/security/spend'), []);
  const pol = usePolicy();
  const withStepUp = useStepUp();
  const action = useAction();
  const [g, setG] = useState('');
  const [a, setA] = useState('');
  const [e, setE] = useState('');
  const [refuse, setRefuse] = useState(true);
  const [cut, setCut] = useState(true);

  useEffect(() => {
    const p = pol.data;
    if (!p) return;
    setG(microsToText(p.spend.globalDailyMicros));
    setA(microsToText(p.spend.appDailyMicros));
    setE(microsToText(p.spend.endpointDailyMicros));
    setRefuse(p.spend.refuseUnrated);
    setCut(p.spend.cutActiveCalls);
  }, [pol.data]);

  if ((spend.loading && !spend.data) || (pol.loading && !pol.data)) return <Loading />;
  if (!spend.data) return <LoadFailed error={spend.error} onRetry={() => void spend.reload()} />;
  if (!pol.data) return <LoadFailed error={pol.error} onRetry={() => void pol.reload()} />;
  const s = spend.data;
  const [gm, am, em] = [textToMicros(g), textToMicros(a), textToMicros(e)];
  const invalid = gm === undefined || am === undefined || em === undefined;
  const anyCap = gm !== null || am !== null || em !== null;

  async function save() {
    if (invalid || !pol.data) return;
    if (!window.confirm(`Save the daily spend caps? ${anyCap ? 'Outbound calls are refused (and live calls ended) once a cap is reached, until the next UTC day.' : 'All spend caps will be removed.'}`)) return;
    await action.run(async () => {
      await withStepUp(() => savePolicy({ ...pol.data!, spend: { globalDailyMicros: gm ?? null, appDailyMicros: am ?? null, endpointDailyMicros: em ?? null, refuseUnrated: refuse, cutActiveCalls: cut } }));
      await Promise.all([pol.reload(true), spend.reload(true)]);
    });
  }

  return (
    <section className="card p-5" data-testid="sipsec-spend">
      <h2 className="font-medium">Daily spend caps</h2>
      <Help>
        Limits what outbound calls can cost per UTC day, using the cost rate cards from Billing. The controller prices every call before it connects and ends live calls that pass a cap. Amounts are in {s.currency}.
      </Help>
      {s.unratedTrunks.length > 0 && (
        <Blocked>
          Trunk {s.unratedTrunks.join(', ')} has no cost rate card, so a spend cap cannot be enforced for calls through it. Enter a cost rate card under Billing, rate cards, then save the caps. Until then calls through it are {refuse ? 'refused when a cap is set' : 'not capped'}.
        </Blocked>
      )}
      {s.currencyMismatch > 0 && <p className="mt-2 text-sm text-amber-800">{s.currencyMismatch} cost records today are in another currency and are not counted.</p>}
      <ErrorNote error={action.error} />
      <div className="mt-4 grid gap-3 sm:grid-cols-3">
        <Field label="Whole server" hint="Empty = no cap.">
          <input className="input" value={g} onChange={(x) => setG(x.target.value)} aria-label="Server daily cap" />
        </Field>
        <Field label="Each application (default)">
          <input className="input" value={a} onChange={(x) => setA(x.target.value)} aria-label="Application daily cap" />
        </Field>
        <Field label="Each desk phone (default)">
          <input className="input" value={e} onChange={(x) => setE(x.target.value)} aria-label="Desk phone daily cap" />
        </Field>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={refuse} onChange={(x) => setRefuse(x.target.checked)} /> Refuse calls that cannot be priced while a cap is set
      </label>
      <label className="mt-1 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={cut} onChange={(x) => setCut(x.target.checked)} /> End live calls when a cap is reached
      </label>
      {invalid && <p className="mt-2 text-sm text-rose-700">Amounts look like 500 or 1250.50.</p>}
      <button className="btn btn-primary mt-3" disabled={invalid || action.busy} onClick={() => void save()}>
        Save spend caps
      </button>
      <h3 className="mt-6 text-sm font-medium">
        Spent today ({s.day}) <Badge tone="gray">{microsToText(s.globalMicros) || '0'} {s.currency}</Badge>
      </h3>
      <TableWrap>
        <table className="mt-2 w-full text-left text-sm">
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th className="py-1">Subject</th>
              <th>Spent</th>
              <th>Cap</th>
            </tr>
          </thead>
          <tbody>
            {s.apps.map((r) => (
              <tr key={r.appId} className="border-t border-slate-100">
                <td className="py-1">App {names[r.appId] ?? r.appId}</td>
                <td>{microsToText(r.micros) || '0'}</td>
                <td>{r.capMicros === null ? 'none' : microsToText(r.capMicros)}</td>
              </tr>
            ))}
            {s.endpoints.map((r) => (
              <tr key={r.endpoint} className="border-t border-slate-100">
                <td className="py-1">Desk phone {r.endpoint}</td>
                <td>{microsToText(r.micros) || '0'}</td>
                <td>{r.capMicros === null ? 'none' : microsToText(r.capMicros)}</td>
              </tr>
            ))}
            {s.apps.length + s.endpoints.length === 0 && (
              <tr>
                <td className="py-2 text-slate-500" colSpan={3}>
                  No priced outbound calls yet today.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}
