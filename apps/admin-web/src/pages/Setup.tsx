import { useEffect, useState } from 'react';
import { api, type SetupItem } from '../api';
import { Badge, ErrorNote, PageHeader, Spinner, Tabs } from '../ui';
import { Report } from './setup/Report';
import { Wizard } from './setup/Wizard';

const GROUPS: { id: SetupItem['group']; title: string }[] = [
  { id: 'security', title: 'Security' },
  { id: 'platform', title: 'Platform' },
  { id: 'telephony', title: 'Telephony' },
  { id: 'integrations', title: 'Integrations' },
];

const STATUS: Record<SetupItem['status'], { tone: 'green' | 'amber' | 'red' | 'gray'; label: string }> = {
  done: { tone: 'green', label: 'Done' },
  warning: { tone: 'amber', label: 'Attention' },
  action_required: { tone: 'red', label: 'Action required' },
  not_available: { tone: 'gray', label: 'Not available' },
  optional: { tone: 'gray', label: 'Optional, not set up' },
};

/** Setup Center: the step wizard (default), the evidence checklist and the readiness report. */
export function Setup() {
  const [tab, setTab] = useState<'wizard' | 'checklist' | 'report'>('wizard');
  return (
    <>
      {tab !== 'checklist' && <PageHeader title="Setup Center" description="Step by step from a fresh server to a production-ready controller." />}
      <Tabs label="Setup Center" value={tab} onChange={setTab} tabs={[{ id: 'wizard', label: 'Wizard' }, { id: 'checklist', label: 'Checklist' }, { id: 'report', label: 'Readiness report' }]} />
      {tab === 'wizard' && <Wizard />}
      {tab === 'checklist' && <Checklist />}
      {tab === 'report' && <Report />}
    </>
  );
}

function Checklist() {
  const [items, setItems] = useState<SetupItem[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    try {
      setItems((await api<{ items: SetupItem[] }>('GET', '/setup/status')).items);
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);

  const done = items?.filter((i) => i.status === 'done').length ?? 0;
  const applicable = items?.filter((i) => i.status !== 'not_available' && i.status !== 'optional').length ?? 0;

  return (
    <>
      <PageHeader
        title="Setup Center"
        description="Every item is checked live against the server. Nothing is marked done without evidence."
        actions={
          <button className="btn btn-secondary" onClick={() => void load()} disabled={busy}>
            {busy && <Spinner />}Re-check
          </button>
        }
      />
      <ErrorNote error={error} />
      {items && (
        <div className="mb-6 card p-5">
          <div className="flex items-baseline justify-between">
            <span className="font-medium">Readiness</span>
            <span className="text-sm text-slate-600">
              {done} of {applicable} checks passed
            </span>
          </div>
          <div
            className="mt-3 h-2 overflow-hidden rounded-full bg-slate-100"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={applicable ? Math.round((done / applicable) * 100) : 0}
            aria-label="Setup checks passed"
          >
            <div className="h-full bg-emerald-500" style={{ width: `${applicable ? Math.round((done / applicable) * 100) : 0}%` }} />
          </div>
        </div>
      )}
      <div className="space-y-6">
        {items &&
          GROUPS.map((g) => {
            const list = items.filter((i) => i.group === g.id);
            if (!list.length) return null;
            return (
              <section key={g.id} className="card">
                <h2 className="border-b border-slate-200 px-5 py-3 font-medium">{g.title}</h2>
                <ul className="divide-y divide-slate-100">
                  {list.map((i) => (
                    <li key={i.id} className="px-5 py-4" data-testid={`setup-${i.id}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">{i.title}</span>
                        <Badge tone={STATUS[i.status].tone}>{STATUS[i.status].label}</Badge>
                      </div>
                      <p className="mt-1 text-sm text-slate-600">{i.evidence}</p>
                      {i.action && i.status !== 'done' && <p className="mt-1 text-sm text-sky-800">→ {i.action}</p>}
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
      </div>
    </>
  );
}
