import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { api, ApiFailure, listOf, type ApplicationDetail, type VoiceAccount } from '../../api';
import type { IvrFlowDetail, IvrFlowView, IvrGraph, IvrNode, IvrNodeType, ValidationIssue } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, Field, Loading, LoadFailed, Tabs } from '../../ui';
import { useAction } from '../applications/hooks';
import { ConfirmDialog, IssueList, LANG_RE, Modal, NODE_RE, useAiLookups, useDebounced, useSipLookups, VoiceError } from '../voice/common';
import { BindingsTab } from './BindingsTab';
import { FlowPreview } from './FlowPreview';
import { allPromptKeys, BLOCKED_NODE_TYPES, defaultNode, NODE_TYPES, removeNodeIn, renameNodeIn } from './graph';
import { NodeForm, type NodeCtx } from './NodeForm';
import { PromptsTab } from './PromptsTab';
import { CallbacksTab } from './CallbacksTab';
import { RunsTab } from './RunsTab';
import { SimulatorTab } from './SimulatorTab';
import { VersionsTab } from './VersionsTab';
import { useResource } from '../applications/hooks';

type Tab = 'design' | 'prompts' | 'versions' | 'simulator' | 'bindings' | 'runs' | 'callbacks';
const TABS: { id: Tab; label: string }[] = [
  { id: 'design', label: 'Design' },
  { id: 'prompts', label: 'Prompts' },
  { id: 'versions', label: 'Versions' },
  { id: 'simulator', label: 'Simulator' },
  { id: 'bindings', label: 'Numbers' },
  { id: 'runs', label: 'Runs' },
  { id: 'callbacks', label: 'Call-backs' },
];

export function FlowEditor({ id, onBack, onOpenOther }: { id: string; onBack: () => void; onOpenOther: (id: string) => void }) {
  const [flow, setFlow] = useState<IvrFlowDetail | null>(null);
  const [graph, setGraph] = useState<IvrGraph | null>(null);
  const [base, setBase] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState<Tab>('design');

  const load = useCallback(async () => {
    try {
      const d = await api<IvrFlowDetail>('GET', `/ivr/flows/${encodeURIComponent(id)}`);
      setFlow(d);
      setGraph(d.graph);
      setBase(JSON.stringify(d.graph));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!flow || !graph) {
    return (
      <div>
        <button className="btn btn-secondary mb-4" onClick={onBack}>
          Back to flows
        </button>
        {error ? <LoadFailed error={error} onRetry={() => void load()} /> : <Loading />}
      </div>
    );
  }
  const dirty = JSON.stringify(graph) !== base;
  return (
    <div data-testid="ivr-editor">
      <Header flow={flow} dirty={dirty} onBack={onBack} onChanged={load} graph={graph} />
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="Flow sections" />
      {tab === 'design' && <Design flow={flow} graph={graph} setGraph={setGraph} dirty={dirty} onSaved={load} />}
      {tab === 'prompts' && <PromptsTab flowId={flow.id} graph={graph} />}
      {tab === 'versions' && <VersionsTab flow={flow} dirty={dirty} onChanged={load} onImported={onOpenOther} />}
      {tab === 'simulator' && <SimulatorTab flow={flow} dirty={dirty} />}
      {tab === 'bindings' && <BindingsTab flow={flow} />}
      {tab === 'runs' && <RunsTab flowId={flow.id} />}
      {tab === 'callbacks' && <CallbacksTab flowId={flow.id} />}
    </div>
  );
}

function Header({ flow, dirty, onBack, onChanged, graph }: { flow: IvrFlowDetail; dirty: boolean; onBack: () => void; onChanged: () => Promise<void>; graph: IvrGraph }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [testing, setTesting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [renaming, setRenaming] = useState(false);
  void graph;
  async function archive() {
    setArchiving(false);
    await run(async () => {
      await withStepUp(() => api<IvrFlowView>('POST', `/ivr/flows/${flow.id}/${flow.archived ? 'unarchive' : 'archive'}`));
      await onChanged();
    });
  }
  return (
    <div className="mb-4">
      <button className="btn btn-secondary mb-3" onClick={onBack}>
        Back to flows
      </button>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold" data-testid="flow-title">
          {flow.name}
        </h2>
        {flow.archived ? <Badge tone="gray">Archived</Badge> : flow.publishedVersion != null ? <Badge tone="green">Live v{flow.publishedVersion}</Badge> : <Badge tone="amber">Not published</Badge>}
        {dirty && <Badge tone="amber">Unsaved changes</Badge>}
        <div className="ml-auto flex flex-wrap gap-2">
          <button className="btn btn-secondary" onClick={() => setRenaming(true)} disabled={busy}>
            Rename
          </button>
          <button className="btn btn-secondary" onClick={() => setTesting(true)} disabled={busy || flow.archived}>
            Test call
          </button>
          <button className="btn btn-secondary" onClick={() => setArchiving(true)} disabled={busy}>
            {flow.archived ? 'Restore' : 'Archive'}
          </button>
        </div>
      </div>
      <VoiceError error={error} />
      {testing && <TestCall flow={flow} dirty={dirty} onClose={() => setTesting(false)} />}
      {renaming && (
        <Rename
          flow={flow}
          onClose={() => setRenaming(false)}
          onDone={async () => {
            setRenaming(false);
            await onChanged();
          }}
        />
      )}
      {archiving && (
        <ConfirmDialog title={flow.archived ? 'Restore this flow?' : 'Archive this flow?'} confirmLabel={flow.archived ? 'Restore' : 'Archive'} busy={busy} onConfirm={() => void archive()} onCancel={() => setArchiving(false)}>
          {flow.archived ? 'The flow can be edited, published and routed again.' : 'An archived flow cannot be routed or edited. Archiving is refused while a number is routed to it or an AI agent hands over to it. Versions are kept.'}
        </ConfirmDialog>
      )}
    </div>
  );
}

function Rename({ flow, onClose, onDone }: { flow: IvrFlowDetail; onClose: () => void; onDone: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const [name, setName] = useState(flow.name);
  const [description, setDescription] = useState(flow.description);
  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await api('PATCH', `/ivr/flows/${flow.id}`, { name: name.trim(), description });
      await onDone();
    });
  }
  return (
    <Modal title="Rename flow" onClose={onClose}>
      <form onSubmit={submit}>
        <VoiceError error={error} />
        <Field label="Flow name">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={80} required />
        </Field>
        <Field label="Description (optional)">
          <textarea className="input" rows={2} value={description} maxLength={300} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <button type="submit" className="btn btn-primary w-full" disabled={busy}>
          Save
        </button>
      </form>
    </Modal>
  );
}

function TestCall({ flow, dirty, onClose }: { flow: IvrFlowDetail; dirty: boolean; onClose: () => void }) {
  const sip = useSipLookups();
  const { busy, error, run } = useAction();
  const [endpointId, setEndpointId] = useState('');
  const [source, setSource] = useState<'draft' | 'published'>(flow.publishedVersion != null ? 'published' : 'draft');
  const [sessionId, setSessionId] = useState<string | null>(null);
  async function start() {
    await run(async () => {
      const r = await api<{ sessionId: string }>('POST', `/ivr/flows/${flow.id}/test-call`, { endpointId, source });
      setSessionId(r.sessionId);
    });
  }
  return (
    <Modal title="Test call" onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">The server rings one of your extensions. When you answer, the flow starts as if you had dialed in. Register a phone on that extension first.</p>
      <VoiceError error={error} />
      {sip.error && !sip.data ? (
        <LoadFailed error={sip.error} onRetry={() => void sip.reload()} />
      ) : !sip.data ? (
        <Loading />
      ) : (
        <>
          <Field label="Ring this extension">
            <select className="input" value={endpointId} onChange={(e) => setEndpointId(e.target.value)}>
              <option value="">Choose…</option>
              {sip.data.endpoints
                .filter((e) => e.enabled && !e.appId)
                .map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.extension} {e.displayName}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Run">
            <select className="input" value={source} onChange={(e) => setSource(e.target.value as 'draft' | 'published')}>
              <option value="published" disabled={flow.publishedVersion == null}>
                Published version
              </option>
              <option value="draft">Saved draft</option>
            </select>
          </Field>
          {dirty && source === 'draft' && <div className="mb-3 text-sm text-amber-800">Unsaved changes are not included. Save the draft first.</div>}
          {sessionId ? (
            <div className="text-sm text-emerald-700" data-testid="test-call-started">
              Calling now. Follow it on the <a className="underline" href="#/calls/live">Calls page</a>.
            </div>
          ) : (
            <button className="btn btn-primary w-full" disabled={busy || !endpointId} onClick={() => void start()}>
              Start test call
            </button>
          )}
        </>
      )}
    </Modal>
  );
}

function Design({ flow, graph, setGraph, dirty, onSaved }: { flow: IvrFlowDetail; graph: IvrGraph; setGraph: (g: IvrGraph) => void; dirty: boolean; onSaved: () => Promise<void> }) {
  const { busy, error, run } = useAction();
  const sip = useSipLookups();
  const ai = useAiLookups();
  const accounts = useResource(async () => (flow.appId ? listOf<VoiceAccount>(await api('GET', `/applications/${flow.appId}/voice-accounts`), 'voiceAccounts') : []), [flow.appId]);
  const hooks = useResource(async () => (flow.appId ? (await api<ApplicationDetail>('GET', `/applications/${flow.appId}`)).webhooks.map((w) => ({ id: w.id, url: w.url, enabled: w.enabled })) : []), [flow.appId]);
  const [selected, setSelected] = useState<string>(graph.entry);
  const [issues, setIssues] = useState<ValidationIssue[]>(flow.issues);
  const [newId, setNewId] = useState('');
  const [newType, setNewType] = useState<IvrNodeType>('menu');
  const [conflict, setConflict] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [renameTo, setRenameTo] = useState('');
  const [langText, setLangText] = useState(graph.languages.join(', '));

  // Live validation of the working copy (debounced).
  const debounced = useDebounced(graph, 600);
  const [validationFailed, setValidationFailed] = useState(false);
  const [validateTick, setValidateTick] = useState(0);
  useEffect(() => {
    let alive = true;
    api<{ issues: ValidationIssue[] }>('POST', `/ivr/flows/${flow.id}/validate`, { graph: debounced }, { background: true })
      .then((r) => {
        if (!alive) return;
        setIssues(r.issues);
        setValidationFailed(false);
      })
      .catch(() => alive && setValidationFailed(true));
    return () => {
      alive = false;
    };
  }, [debounced, flow.id, validateTick]);

  const node = graph.nodes[selected] ?? null;
  useEffect(() => {
    if (!graph.nodes[selected]) setSelected(graph.entry);
    setRenameTo('');
  }, [graph.nodes, graph.entry, selected]);

  const ctx: NodeCtx = useMemo(
    () => ({
      graph,
      lookups: { sip: sip.data, voiceAccounts: (accounts.data ?? []).map((a) => ({ id: a.id, displayName: a.displayName })) },
      agents: ai.agents.data ?? [],
      translators: ai.translators.data ?? [],
      promptKeys: allPromptKeys(graph),
      appFlow: !!flow.appId,
      webhooks: hooks.data ?? [],
    }),
    [graph, sip.data, accounts.data, ai.agents.data, ai.translators.data, flow.appId, hooks.data],
  );

  const patch = (nid: string, n: IvrNode) => setGraph({ ...graph, nodes: { ...graph.nodes, [nid]: n } });
  const idOk = NODE_RE.test(newId) && !graph.nodes[newId];
  const errCount = issues.filter((i) => i.severity === 'error').length;

  async function save() {
    setConflict(false);
    await run(async () => {
      try {
        await api('PUT', `/ivr/flows/${flow.id}/draft`, { graph, draftRev: flow.draftRev });
      } catch (e) {
        if (e instanceof ApiFailure && e.code === 'draft_conflict') {
          setConflict(true);
          return;
        }
        throw e;
      }
      await onSaved();
    });
  }

  function setLanguages(text: string) {
    setLangText(text);
    const langs = [...new Set(text.split(',').map((s) => s.trim()).filter(Boolean))];
    if (langs.length >= 1 && langs.length <= 10 && langs.every((l) => LANG_RE.test(l))) {
      setGraph({ ...graph, languages: langs, defaultLanguage: langs.includes(graph.defaultLanguage) ? graph.defaultLanguage : langs[0]! });
    }
  }
  const langBad = !(graph.languages.join(', ') === langText.trim() || langText.split(',').map((s) => s.trim()).filter(Boolean).every((l) => LANG_RE.test(l)));

  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]" data-testid="ivr-design">
      <div className="min-w-0 space-y-4">
        <VoiceError error={error} />
        {conflict && (
          <div role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="draft-conflict">
            The draft was saved by someone else since you opened it. Your edits were not saved.
            <button className="btn btn-secondary ml-3 px-2 py-1 text-xs" onClick={() => void onSaved()}>
              Reload the saved draft (discards your edits)
            </button>
          </div>
        )}
        <section className="card p-4">
          <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Start node">
              <select className="input font-mono" value={graph.entry} onChange={(e) => setGraph({ ...graph, entry: e.target.value })}>
                {Object.keys(graph.nodes).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Fallback node" hint="Used once when something goes wrong or a limit is hit.">
              <select className="input font-mono" value={graph.fallback} onChange={(e) => setGraph({ ...graph, fallback: e.target.value })}>
                {Object.keys(graph.nodes).map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Languages (comma separated)" hint={langBad ? <span className="text-rose-700">Use codes like en, hi, bn.</span> : 'Up to 10.'}>
              <input className="input font-mono" value={langText} onChange={(e) => setLanguages(e.target.value)} />
            </Field>
            <Field label="Default language">
              <select className="input" value={graph.defaultLanguage} onChange={(e) => setGraph({ ...graph, defaultLanguage: e.target.value })}>
                {graph.languages.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </section>

        <FlowPreview graph={graph} issues={issues} selected={selected} onSelect={setSelected} />

        <section className="card p-4">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <h3 className="font-medium">Node</h3>
            <select className="input max-w-[16rem] font-mono" aria-label="Choose a node" value={selected} onChange={(e) => setSelected(e.target.value)}>
              {Object.entries(graph.nodes).map(([nid, n]) => (
                <option key={nid} value={nid}>
                  {nid} ({n.type})
                </option>
              ))}
            </select>
            {node && <Badge tone="blue">{NODE_TYPES.find((t) => t.type === node.type)?.label}</Badge>}
          </div>
          {node ? (
            <>
              <NodeForm id={selected} node={node} ctx={ctx} onChange={(n) => patch(selected, n)} />
              <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-slate-100 pt-3">
                <div className="min-w-[10rem]">
                  <label className="label" htmlFor="rename-node">
                    Rename this node
                  </label>
                  <input id="rename-node" className="input font-mono" value={renameTo} placeholder={selected} onChange={(e) => setRenameTo(e.target.value)} />
                </div>
                <button
                  className="btn btn-secondary"
                  disabled={!NODE_RE.test(renameTo) || !!graph.nodes[renameTo]}
                  onClick={() => {
                    setGraph(renameNodeIn(graph, selected, renameTo));
                    setSelected(renameTo);
                  }}
                >
                  Rename (updates references)
                </button>
                <button className="btn btn-secondary ml-auto" disabled={Object.keys(graph.nodes).length <= 1} onClick={() => setRemoving(selected)}>
                  Delete node
                </button>
              </div>
            </>
          ) : (
            <p className="text-sm text-slate-500">This flow has no nodes.</p>
          )}
        </section>

        <section className="card p-4">
          <h3 className="mb-3 font-medium">Add a node</h3>
          <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label="New node name" hint={newId && !idOk ? <span className="text-rose-700">Lowercase letters, digits, - and _; must be new.</span> : 'Example: main_menu'}>
              <input className="input font-mono" value={newId} maxLength={32} onChange={(e) => setNewId(e.target.value)} />
            </Field>
            <Field label="Type" hint={<ul className="space-y-1" data-testid="blocked-node-types">
                {BLOCKED_NODE_TYPES.map((t) => (
                  <li key={t.type}>
                    <strong>{t.label}:</strong> {t.reason}
                  </li>
                ))}
              </ul>}>
              <select className="input" value={newType} onChange={(e) => setNewType(e.target.value as IvrNodeType)}>
                {NODE_TYPES.map((t) => (
                  <option key={t.type} value={t.type}>
                    {t.label}
                  </option>
                ))}
                {BLOCKED_NODE_TYPES.map((t) => (
                  <option key={t.type} value={t.type} disabled>
                    {t.label}
                  </option>
                ))}
              </select>
            </Field>
            <div className="mb-4">
              <button
                className="btn btn-secondary w-full"
                disabled={!idOk || Object.keys(graph.nodes).length >= 200}
                onClick={() => {
                  setGraph({ ...graph, nodes: { ...graph.nodes, [newId]: defaultNode(newType, graph, newId) } });
                  setSelected(newId);
                  setNewId('');
                }}
              >
                Add node
              </button>
            </div>
          </div>
        </section>
      </div>

      <aside className="min-w-0 space-y-4">
        <section className="card p-4 xl:sticky xl:top-4">
          <h3 className="mb-2 font-medium">Save</h3>
          <button className="btn btn-primary w-full" disabled={busy || !dirty || flow.archived} onClick={() => void save()}>
            Save draft
          </button>
          <p className="mt-2 text-xs text-slate-500">
            {dirty ? 'You have unsaved changes.' : 'Saved.'} A draft with errors can be saved but not published. Draft revision {flow.draftRev}.
          </p>
          <h3 className="mb-2 mt-5 font-medium">
            Checks {errCount > 0 ? <Badge tone="red">{errCount} error(s)</Badge> : <Badge tone="green">no errors</Badge>}
          </h3>
          {validationFailed && (
            <p className="mb-2 rounded bg-amber-50 p-2 text-xs text-amber-900" data-testid="validation-failed">
              Validation could not run, the issue list may be out of date. Publishing is checked again by the server.{' '}
              <button type="button" className="underline" onClick={() => setValidateTick((n) => n + 1)}>Retry</button>
            </p>
          )}
          <IssueList issues={issues} onPick={setSelected} />
          {removing && (
            <ConfirmDialog
              title={`Delete node "${removing}"?`}
              confirmLabel="Delete node"
              danger
              onConfirm={() => {
                const redirect = Object.keys(graph.nodes).find((n) => n !== removing && n !== graph.fallback) ?? Object.keys(graph.nodes).find((n) => n !== removing)!;
                setGraph(removeNodeIn(graph, removing, redirect));
                setRemoving(null);
              }}
              onCancel={() => setRemoving(null)}
            >
              Every reference to it is redirected to another node. Review the issue list afterwards. The change is only kept when you save the draft.
            </ConfirmDialog>
          )}
        </section>
      </aside>
    </div>
  );
}
