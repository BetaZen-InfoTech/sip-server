import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiFailure } from '../../api';
import type { IvrFlowDetail, IvrFlowView } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, Field, formatTime, Loading, LoadFailed, SubmitButton, TableWrap } from '../../ui';
import { useAction, useAppNames } from '../applications/hooks';
import { LANG_OPTIONS, LANG_RE, Modal, useDebounced, VoiceError } from '../voice/common';
import { IvrSettingsDialog } from './IvrSettingsDialog';

export function FlowList({ onOpen }: { onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const [appId, setAppId] = useState('');
  const dq = useDebounced(q, 300);
  const [rows, setRows] = useState<IvrFlowView[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [settings, setSettings] = useState(false);
  const seq = useRef(0);
  const appNames = useAppNames();
  const importRef = useRef<HTMLInputElement>(null);
  const { busy, error: actionError, run } = useAction();

  const load = useCallback(
    async (cursor: string | null) => {
      const mine = ++seq.current;
      setLoading(true);
      try {
        const qs = new URLSearchParams({ limit: '25' });
        if (dq) qs.set('q', dq);
        if (archived) qs.set('archived', 'true');
        if (appId) qs.set('appId', appId);
        if (cursor) qs.set('cursor', cursor);
        const r = await api<{ flows: IvrFlowView[]; nextCursor: string | null }>('GET', `/ivr/flows?${qs}`);
        if (mine !== seq.current) return;
        setRows((prev) => (cursor && prev ? [...prev, ...r.flows] : r.flows));
        setNext(r.nextCursor);
        setError(null);
      } catch (e) {
        if (mine === seq.current) setError(e);
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [dq, archived, appId],
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  async function importFile(file: File) {
    await run(async () => {
      let document: unknown;
      try {
        document = JSON.parse(await file.text());
      } catch {
        throw new ApiFailure(0, 'invalid_file', 'The file is not valid JSON.');
      }
      const d = await api<IvrFlowDetail>('POST', '/ivr/flows/import', { document });
      onOpen(d.id);
    });
  }

  return (
    <div data-testid="ivr-flow-list">
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-[10rem] flex-1">
          <label className="label" htmlFor="flow-search">
            Search flows
          </label>
          <input id="flow-search" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name" />
        </div>
        <div>
          <label className="label" htmlFor="flow-app">
            Owner
          </label>
          <select id="flow-app" className="input" value={appId} onChange={(e) => setAppId(e.target.value)}>
            <option value="">All</option>
            {Object.entries(appNames).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
        </label>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-secondary" onClick={() => importRef.current?.click()} disabled={busy}>
            Import JSON
          </button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Import flow file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void importFile(f);
            }}
          />
          <button className="btn btn-secondary" onClick={() => setSettings(true)}>
            Limits
          </button>
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            New flow
          </button>
        </div>
      </div>
      <VoiceError error={actionError} />
      {loading && !rows ? (
        <Loading />
      ) : error && !rows ? (
        <LoadFailed error={error} onRetry={() => void load(null)} />
      ) : (rows ?? []).length === 0 ? (
        <EmptyState testId="ivr-empty">
          No IVR flows{dq || appId || archived ? ' match these filters' : ' yet'}. An IVR answers the call, plays prompts, reads key presses and sends the caller to an extension or an AI agent. Create a flow, add
          its prompts, publish it, then route a number to it on the Bindings tab.
        </EmptyState>
      ) : (
        <>
          <TableWrap>
            <table className="w-full text-sm" data-testid="ivr-flow-table">
              <thead className="text-left text-xs text-slate-500">
                <tr>
                  <th className="py-1 pr-3">Name</th>
                  <th className="pr-3">Status</th>
                  <th className="pr-3">Languages</th>
                  <th className="pr-3">Numbers</th>
                  <th className="pr-3">Owner</th>
                  <th className="pr-3">Updated</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows!.map((f) => (
                  <tr key={f.id} className="border-t border-slate-100 align-top" data-testid={`flow-row-${f.name}`}>
                    <td className="py-1.5 pr-3 font-medium">{f.name}</td>
                    <td className="pr-3">
                      <div className="flex flex-wrap gap-1">
                        {f.archived ? <Badge tone="gray">Archived</Badge> : f.publishedVersion != null ? <Badge tone="green">Live v{f.publishedVersion}</Badge> : <Badge tone="amber">Draft only</Badge>}
                        {f.errorCount > 0 && <Badge tone="red">{f.errorCount} error(s)</Badge>}
                        {f.warningCount > 0 && <Badge tone="amber">{f.warningCount} warning(s)</Badge>}
                        {f.hasExternalTransfer && <Badge tone="blue">external transfer</Badge>}
                      </div>
                    </td>
                    <td className="pr-3 font-mono text-xs">{f.languages.join(', ')}</td>
                    <td className="pr-3 font-mono text-xs">{f.routedDids.length ? f.routedDids.join(', ') : <span className="text-slate-500">not routed</span>}</td>
                    <td className="pr-3 text-xs">{f.appId ? (appNames[f.appId] ?? 'application') : 'Owner'}</td>
                    <td className="pr-3 text-xs">{formatTime(f.updatedAt)}</td>
                    <td className="text-right">
                      <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => onOpen(f.id)}>
                        Open
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
          {error && <LoadFailed error={error} onRetry={() => void load(next)} />}
          {next && (
            <button className="btn btn-secondary mt-3" disabled={loading} onClick={() => void load(next)}>
              Load more
            </button>
          )}
        </>
      )}
      {creating && (
        <CreateFlow
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            onOpen(id);
          }}
        />
      )}
      {settings && <IvrSettingsDialog onClose={() => setSettings(false)} />}
    </div>
  );
}

function CreateFlow({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [name, setName] = useState('');
  const [langs, setLangs] = useState<string[]>(['en']);
  const [custom, setCustom] = useState('');
  const [def, setDef] = useState('en');
  const bad = custom && !LANG_RE.test(custom);

  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      const d = await withStepUp(() => api<IvrFlowDetail>('POST', '/ivr/flows', { name: name.trim(), languages: langs, defaultLanguage: def }));
      onCreated(d.id);
    });
  }
  function toggle(code: string) {
    setLangs((l) => {
      const next = l.includes(code) ? l.filter((x) => x !== code) : [...l, code].slice(0, 10);
      if (!next.includes(def)) setDef(next[0] ?? 'en');
      return next;
    });
  }
  return (
    <Modal title="New IVR flow" onClose={onClose}>
      <form onSubmit={submit}>
        <VoiceError error={error} />
        <Field label="Flow name" hint="2 to 80 characters. Example: Support line">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={80} required />
        </Field>
        <fieldset className="mb-4">
          <legend className="label">Languages the flow speaks</legend>
          <div className="flex flex-wrap gap-3">
            {LANG_OPTIONS.map((l) => (
              <label key={l.code} className="flex items-center gap-1 text-sm">
                <input type="checkbox" checked={langs.includes(l.code)} onChange={() => toggle(l.code)} /> {l.label}
              </label>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <input className="input font-mono" placeholder="other code, e.g. as" aria-label="Other language code" value={custom} onChange={(e) => setCustom(e.target.value)} />
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!custom || !!bad || langs.includes(custom) || langs.length >= 10}
              onClick={() => {
                setLangs([...langs, custom]);
                setCustom('');
              }}
            >
              Add
            </button>
          </div>
          {bad && <div className="mt-1 text-xs text-rose-700">Use a code like en or en-IN.</div>}
        </fieldset>
        <Field label="Default language" hint="Used when a prompt has no audio in the caller's language.">
          <select className="input" value={def} onChange={(e) => setDef(e.target.value)}>
            {langs.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <p className="mb-4 text-sm text-slate-600">The flow starts with a welcome message and a hang up. You then edit it, add audio, and publish.</p>
        <SubmitButton busy={busy}>Create flow</SubmitButton>
      </form>
    </Modal>
  );
}
