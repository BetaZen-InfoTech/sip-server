import { useEffect, useState } from 'react';
import { api } from '../../api';
import { Badge, CodeBlock, ErrorNote, Loading } from '../../ui';
import type { ManualCommand } from './types';

const RISK: Record<ManualCommand['risk'], { label: string; tone: 'green' | 'amber' | 'red' }> = {
  read_only: { label: 'Read only', tone: 'green' },
  changes_state: { label: 'Changes state', tone: 'amber' },
  disruptive: { label: 'Disruptive', tone: 'red' },
};

/** Typed catalog of commands the owner can copy into their own shell. The panel never runs them. */
export function ManualCommandsTab() {
  const [data, setData] = useState<{ places: Record<string, string>; commands: ManualCommand[] } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [topic, setTopic] = useState('');
  const [q, setQ] = useState('');

  useEffect(() => {
    api<{ places: Record<string, string>; commands: ManualCommand[] }>('GET', '/operations/manual-commands')
      .then(setData)
      .catch(setError);
  }, []);

  const topics = [...new Set((data?.commands ?? []).map((c) => c.topic))];
  const shown = (data?.commands ?? []).filter((c) => (!topic || c.topic === topic) && (!q || `${c.title} ${c.command} ${c.note}`.toLowerCase().includes(q.toLowerCase())));

  return (
    <>
      <p className="mb-3 text-sm text-slate-600" data-testid="manual-commands-note">
        These commands are for your own SSH or MikroTik session. The panel only shows and copies them; it never runs them. Prefer the panel page named under each command, which validates, logs and can roll back.
      </p>
      <ErrorNote error={error} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="mb-3 flex flex-wrap gap-2">
            <input type="search" className="input max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search commands" aria-label="Search commands" />
            <select className="input w-auto" value={topic} onChange={(e) => setTopic(e.target.value)} aria-label="Topic">
              <option value="">All topics</option>
              {topics.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          {shown.length === 0 && <p className="text-sm text-slate-600">No command matches.</p>}
          <div className="space-y-4" data-testid="manual-commands">
            {shown.map((c) => (
              <section key={c.id} className="card p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-medium">{c.title}</h3>
                  <Badge tone={RISK[c.risk].tone}>{RISK[c.risk].label}</Badge>
                  <Badge tone="gray">{data.places[c.runsOn] ?? c.runsOn}</Badge>
                </div>
                <CodeBlock code={c.command} />
                <p className="text-sm">
                  <span className="font-medium">Expected: </span>
                  {c.expected}
                </p>
                <p className="mt-1 text-sm text-slate-600">{c.note}</p>
                {c.panelAlternative && <p className="mt-1 text-xs text-slate-500">In the panel: {c.panelAlternative}</p>}
              </section>
            ))}
          </div>
        </>
      )}
    </>
  );
}
