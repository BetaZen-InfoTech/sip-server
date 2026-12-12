import { useEffect, useState } from 'react';
import { useStepUp } from '../../StepUp';
import { ErrorNote, Field, Loading, LoadFailed } from '../../ui';
import { useAction } from '../applications/hooks';
import { Help, parsePrefixes, savePolicy, usePolicy } from './common';

export function Destinations() {
  const { data, error, loading, reload } = usePolicy();
  const withStepUp = useStepUp();
  const action = useAction();
  const [home, setHome] = useState('');
  const [mode, setMode] = useState<'block' | 'allow_listed'>('block');
  const [allow, setAllow] = useState('');
  const [blocked, setBlocked] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setHome(data.homeCountryCode);
    setMode(data.international);
    setAllow(data.internationalAllow.join(' '));
    setBlocked(data.blockedPrefixes.join(' '));
  }, [data]);

  if (loading && !data) return <Loading />;
  if (!data) return <LoadFailed error={error} onRetry={() => void reload()} />;

  const a = parsePrefixes(allow);
  const b = parsePrefixes(blocked);
  const homeOk = /^\+[1-9][0-9]{0,6}$/.test(home);
  const problem = !homeOk ? 'Home country code looks like +91.' : a.bad.length ? `Not a prefix: ${a.bad.join(', ')}` : b.bad.length ? `Not a prefix: ${b.bad.join(', ')}` : mode === 'allow_listed' && a.list.length === 0 ? 'Add at least one allowed prefix, or choose "Block all international".' : null;

  async function save() {
    if (problem || !data) return;
    if (!window.confirm(`Save the destination policy? Outbound calls to ${mode === 'block' ? `anywhere outside ${home}` : `countries not in the allow list`} will be refused for every application and desk phone. Calls already in progress are not affected.`)) return;
    await action.run(async () => {
      await withStepUp(() => savePolicy({ ...data, homeCountryCode: home, international: mode, internationalAllow: a.list, blockedPrefixes: b.list }));
      setMsg('Saved. The SIP configuration is updated in the background.');
      await reload(true);
    });
  }

  return (
    <section className="card p-5" data-testid="sipsec-destinations">
      <h2 className="font-medium">Destination policy</h2>
      <Help>
        Controls which countries can be called. A blocked prefix always wins, even over an allowed one. The seeded block list covers satellite, international premium-rate and shared-cost ranges that are used for toll fraud. Applications and desk phones can only
        dial inside these limits, on top of their own allowed prefixes.
      </Help>
      <ErrorNote error={action.error} />
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <Field label="Home country code" hint="Calls to this prefix are always allowed.">
          <input className="input" value={home} onChange={(e) => setHome(e.target.value)} aria-label="Home country code" />
        </Field>
        <Field label="International calls">
          <select className="input" value={mode} onChange={(e) => setMode(e.target.value as 'block' | 'allow_listed')} aria-label="International calls">
            <option value="block">Block all international</option>
            <option value="allow_listed">Allow listed countries only</option>
          </select>
        </Field>
        <Field label="Allowed international prefixes" hint="Separated by spaces or commas, for example +1 +44 +971.">
          <textarea className="input h-24" value={allow} onChange={(e) => setAllow(e.target.value)} disabled={mode === 'block'} aria-label="Allowed international prefixes" />
        </Field>
        <Field label="Blocked prefixes" hint="Never callable, for any application.">
          <textarea className="input h-24" value={blocked} onChange={(e) => setBlocked(e.target.value)} aria-label="Blocked prefixes" />
        </Field>
      </div>
      {problem && <p className="mt-2 text-sm text-rose-700">{problem}</p>}
      {msg && <p className="mt-2 text-sm text-emerald-700">{msg}</p>}
      <button className="btn btn-primary mt-4" disabled={!!problem || action.busy} onClick={() => void save()}>
        Save destination policy
      </button>
    </section>
  );
}
