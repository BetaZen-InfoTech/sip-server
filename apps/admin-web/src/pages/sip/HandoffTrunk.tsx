import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, type HandoffTrunkPreview } from '../../api';
import type { HandoffView } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Spinner } from '../../ui';

/** SIP-01: create a trunk from a carrier handoff (Network > Hardware). Nothing is guessed: missing carrier values are listed as refusals. */
export function HandoffTrunkSection({ reload }: { reload: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const [handoffs, setHandoffs] = useState<HandoffView[] | null>(null);
  const [id, setId] = useState('');
  const [preview, setPreview] = useState<HandoffTrunkPreview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'' | 'udp' | 'tcp' | 'tls'>('');
  const [enabled, setEnabled] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');

  const [listError, setListError] = useState<unknown>(null);
  const loadHandoffs = useCallback(() => {
    api<{ items: HandoffView[] }>('GET', '/hardware/handoffs', undefined, { background: true })
      .then((r) => {
        setHandoffs(r.items);
        setListError(null);
      })
      .catch((e) => setListError(e));
  }, []);
  useEffect(() => loadHandoffs(), [loadHandoffs]);

  const load = useCallback(async (hid: string) => {
    setPreview(null);
    setDone(null);
    if (!hid) return;
    try {
      setPreview(await api<HandoffTrunkPreview>('GET', `/sip/trunks/from-handoff/${encodeURIComponent(hid)}`));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = { name: name.trim(), enabled };
    if (transport) body.transport = transport;
    if (preview?.prefill?.authMode === 'register') {
      body.username = username.trim();
      if (password) body.password = password;
    }
    try {
      await withStepUp(() => api('POST', `/sip/trunks/from-handoff/${encodeURIComponent(id)}`, body));
      setDone(`Trunk ${name.trim()} created${enabled ? '' : ' (disabled; enable it after the carrier confirms)'}. Apply the SIP configuration to use it.`);
      setName('');
      setPassword('');
      await reload();
      await load(id);
    } catch (err) {
      setError(err);
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  const p = preview?.prefill;
  return (
    <section className="card p-5" data-testid="sip-handoff-trunk">
      <h2 className="font-medium">3b. Create a trunk from a carrier handoff</h2>
      <p className="mt-1 text-sm text-slate-600">
        Uses the values recorded in <a className="underline" href="#/hardware">Network &gt; Hardware</a> (SIP proxy, signalling networks, codecs, DTMF, channel and call-rate limits). A value the carrier did not give is never filled in:
        the handoff must be completed first.
      </p>
      <ErrorNote error={error} />
      {listError ? (
        <div data-testid="handoffs-load-failed">
          <ErrorNote error={listError} />
          <button type="button" className="btn btn-secondary mt-2" onClick={loadHandoffs}>Retry</button>
        </div>
      ) : null}
      {handoffs === null ? (
        listError ? null : <Spinner className="mt-3 h-5 w-5 text-slate-400" />
      ) : handoffs.length === 0 ? (
        <p className="mt-3 rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-500">No carrier handoff recorded yet. Create one in Network &gt; Hardware &gt; Handoffs.</p>
      ) : (
        <div className="mt-3 max-w-xl">
          <Field label="Carrier handoff">
            <select
              className="input"
              value={id}
              onChange={(e) => {
                setId(e.target.value);
                void load(e.target.value);
              }}
              data-testid="handoff-select"
            >
              <option value="">Choose a handoff</option>
              {handoffs.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.label} ({h.operator}, {h.status.replace(/_/g, ' ')})
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
      {preview && (
        <div className="mt-2 space-y-3" data-testid="handoff-preview">
          {preview.refusals.length > 0 && (
            <div className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900" data-testid="handoff-refusals">
              <p className="font-medium">A trunk cannot be created from "{preview.handoffLabel}" yet:</p>
              <ul className="ml-5 list-disc">
                {preview.refusals.map((r) => (
                  <li key={r.path}>
                    <span className="font-mono text-xs">{r.path}</span>: {r.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {p && (
            <>
              <table className="w-full max-w-xl text-sm">
                <tbody>
                  {[
                    ['Operator', p.operator],
                    ['Authentication', p.authMode === 'ip' ? 'IP' : 'Registration (digest)'],
                    ['Carrier host : port', `${p.host}:${p.port}`],
                    ['Signalling networks', p.matchCidrs.join(', ') || '-'],
                    ['Codecs', p.codecs.join(', ')],
                    ['DTMF', p.dtmfMode],
                    ['Channels', String(p.maxChannels)],
                    ['Calls per second', p.maxCps === null ? 'global limit' : String(p.maxCps)],
                  ].map(([k, v]) => (
                    <tr key={k} className="border-t border-slate-100">
                      <td className="py-1 pr-3 text-xs text-slate-500">{k}</td>
                      <td className="font-mono text-xs">{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.notes.map((n) => (
                <p key={n} className="text-xs text-amber-800">
                  {n}
                </p>
              ))}
              {preview.existingTrunks.length > 0 && <p className="text-xs text-slate-600">Already used by trunk(s): {preview.existingTrunks.join(', ')}.</p>}
              <form onSubmit={(e) => void submit(e)} className="max-w-xl">
                <Field label="Trunk name" hint="2-31 characters: a-z, 0-9, dash.">
                  <input className="input font-mono" value={name} onChange={(e) => setName(e.target.value)} required placeholder="jio-main" />
                </Field>
                <Field label="Signalling transport" hint="Leave on the default unless the carrier says otherwise. TLS needs the SIP certificate and port 5061.">
                  <select className="input" value={transport} onChange={(e) => setTransport(e.target.value as typeof transport)}>
                    <option value="">UDP (default)</option>
                    <option value="tcp">TCP</option>
                    <option value="tls">TLS</option>
                  </select>
                </Field>
                {p.authMode === 'register' && (
                  <>
                    <Field label="Carrier username">
                      <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} required />
                    </Field>
                    <Field label="Carrier password" hint="Stored encrypted, never shown again.">
                      <input className="input" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
                    </Field>
                  </>
                )}
                <label className="mb-4 flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                  Enable immediately <Badge tone="gray">default off</Badge>
                </label>
                <button type="submit" className="btn btn-primary" disabled={busy || !preview.ok}>
                  {busy && <Spinner />}Create trunk
                </button>
              </form>
            </>
          )}
          {done && (
            <p className="text-sm text-emerald-800" data-testid="handoff-done">
              {done}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
