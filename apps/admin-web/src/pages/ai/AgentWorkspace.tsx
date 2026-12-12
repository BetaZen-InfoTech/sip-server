import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiFailure, listOf, type VoiceAccount } from '../../api';
import type { AiAgentDetail, AiProviderView, IvrFlowView, ProviderKindInfo, TranslatorConfig, ValidationIssue, VoiceAgentConfig } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, Field, Loading, LoadFailed, Tabs } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { Blocked, ConfirmDialog, IssueList, Modal, useDebounced, useSipLookups, VoiceError } from '../voice/common';
import { AgentEditor } from './AgentEditor';
import type { AiLookupData } from './StageEditor';
import { TranslatorEditor } from './TranslatorEditor';
import { VersionsPanel } from './VersionsPanel';

type Tab = 'configure' | 'versions';

/** A freshly created agent is a bare draft (the server fills defaults only when it is published); give the editor every field it reads. */
function withEditorDefaults(c: AiAgentDetail['config']): AiAgentDetail['config'] {
  if (c.kind !== 'voice_agent') return c;
  return {
    ...c,
    pipeline: c.pipeline ?? { type: 'realtime', providerId: '', model: '' },
    turn: c.turn ?? { endSilenceMs: 600, bargeIn: true, bargeInMinMs: 250, maxResponseSec: 30 },
    limits: c.limits ?? { maxSessionSec: 600, maxTurns: 100, maxConcurrent: 5 },
    handover: c.handover ?? { target: null, onProviderFailure: 'hangup', onBudget: 'hangup' },
    tools: c.tools ?? { handover: true, endCall: true },
  };
}

export function AgentWorkspace({ id, onBack }: { id: string; onBack: () => void }) {
  const [agent, setAgent] = useState<AiAgentDetail | null>(null);
  const [config, setConfig] = useState<AiAgentDetail['config'] | null>(null);
  const [base, setBase] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [tab, setTab] = useState<Tab>('configure');

  const load = useCallback(async () => {
    try {
      const d = await api<AiAgentDetail>('GET', `/ai/agents/${encodeURIComponent(id)}`);
      const cfg = withEditorDefaults(d.config);
      setAgent(d);
      setConfig(cfg);
      setBase(JSON.stringify(cfg));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!agent || !config) {
    return (
      <div>
        <button className="btn btn-secondary mb-4" onClick={onBack}>
          Back to the list
        </button>
        {error ? <LoadFailed error={error} onRetry={() => void load()} /> : <Loading />}
      </div>
    );
  }
  const dirty = JSON.stringify(config) !== base;
  return (
    <Inner key={`${agent.id}-${agent.draftRev}`} agent={agent} config={config} setConfig={setConfig} dirty={dirty} tab={tab} setTab={setTab} onBack={onBack} reload={load} />
  );
}

function Inner({
  agent,
  config,
  setConfig,
  dirty,
  tab,
  setTab,
  onBack,
  reload,
}: {
  agent: AiAgentDetail;
  config: AiAgentDetail['config'];
  setConfig: (c: AiAgentDetail['config']) => void;
  dirty: boolean;
  tab: Tab;
  setTab: (t: Tab) => void;
  onBack: () => void;
  reload: () => Promise<void>;
}) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const providers = useResource(async () => listOf<AiProviderView>(await api('GET', '/ai/providers'), 'providers'), []);
  const kinds = useResource(async () => listOf<ProviderKindInfo>(await api('GET', '/ai/provider-kinds'), 'kinds'), []);
  const sip = useSipLookups();
  const flows = useResource(async () => listOf<IvrFlowView>(await api('GET', '/ivr/flows?limit=100'), 'flows'), []);
  const accounts = useResource(async () => (agent.appId ? listOf<VoiceAccount>(await api('GET', `/applications/${agent.appId}/voice-accounts`), 'voiceAccounts') : []), [agent.appId]);
  const [issues, setIssues] = useState<ValidationIssue[]>(agent.issues);
  const [conflict, setConflict] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [testing, setTesting] = useState(false);

  const debounced = useDebounced(config, 700);
  useEffect(() => {
    let alive = true;
    api<{ issues: ValidationIssue[] }>('POST', `/ai/agents/${agent.id}/validate`, { config: debounced }, { background: true })
      .then((r) => alive && setIssues(r.issues))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [debounced, agent.id]);

  const data: AiLookupData = useMemo(() => ({ providers: providers.data ?? [], kinds: kinds.data ?? [] }), [providers.data, kinds.data]);
  const lookups = useMemo(() => ({ sip: sip.data, flows: flows.data ?? [], voiceAccounts: (accounts.data ?? []).map((a) => ({ id: a.id, displayName: a.displayName })) }), [sip.data, flows.data, accounts.data]);
  const errCount = issues.filter((i) => i.severity === 'error' && i.code !== 'provider_key_missing').length;
  const keyIssues = issues.filter((i) => i.code === 'provider_key_missing');

  async function save() {
    setConflict(false);
    await run(async () => {
      try {
        await api('PUT', `/ai/agents/${agent.id}/draft`, { config, draftRev: agent.draftRev });
      } catch (e) {
        if (e instanceof ApiFailure && e.code === 'draft_conflict') {
          setConflict(true);
          return;
        }
        throw e;
      }
      await reload();
    });
  }
  async function archive() {
    setArchiving(false);
    await run(async () => {
      await withStepUp(() => api('POST', `/ai/agents/${agent.id}/${agent.archived ? 'unarchive' : 'archive'}`));
      await reload();
    });
  }

  return (
    <div data-testid="agent-workspace">
      <button className="btn btn-secondary mb-3" onClick={onBack}>
        Back to the list
      </button>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold" data-testid="agent-title">
          {agent.name}
        </h2>
        {agent.archived ? <Badge tone="gray">Archived</Badge> : agent.publishedVersion != null ? <Badge tone="green">Live v{agent.publishedVersion}</Badge> : <Badge tone="amber">Not published</Badge>}
        {dirty && <Badge tone="amber">Unsaved changes</Badge>}
        <div className="ml-auto flex flex-wrap gap-2">
          {agent.kind === 'voice_agent' && (
            <button className="btn btn-secondary" disabled={agent.publishedVersion == null || agent.archived} title={agent.publishedVersion == null ? 'Publish first' : ''} onClick={() => setTesting(true)}>
              Test call
            </button>
          )}
          <button className="btn btn-secondary" disabled={busy} onClick={() => setArchiving(true)}>
            {agent.archived ? 'Restore' : 'Archive'}
          </button>
        </div>
      </div>
      <VoiceError error={error} />
      {conflict && (
        <div role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="draft-conflict">
          The draft was saved by someone else since you opened it. Your edits were not saved.
          <button className="btn btn-secondary ml-3 px-2 py-1 text-xs" onClick={() => void reload()}>
            Reload the saved draft (discards your edits)
          </button>
        </div>
      )}
      {keyIssues.length > 0 && <Blocked testId="agent-key-blocked">A provider used here has no API key. You can edit and save, but publishing and test calls are blocked until the key is set on the AI providers page.</Blocked>}
      <Tabs
        tabs={[
          { id: 'configure' as Tab, label: 'Configure' },
          { id: 'versions' as Tab, label: 'Versions & publish' },
        ]}
        value={tab}
        onChange={setTab}
        label="Agent sections"
      />
      {(providers.error && !providers.data) || (kinds.error && !kinds.data) ? (
        <LoadFailed
          error={providers.error ?? kinds.error}
          onRetry={() => {
            void providers.reload();
            void kinds.reload();
          }}
        />
      ) : tab === 'configure' ? (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0">
            {config.kind === 'voice_agent' ? (
              <AgentEditor config={config as VoiceAgentConfig} onChange={setConfig} data={data} lookups={lookups} appOwned={!!agent.appId} />
            ) : (
              <TranslatorEditor config={config as TranslatorConfig} onChange={setConfig} data={data} />
            )}
          </div>
          <aside className="min-w-0">
            <section className="card p-4 xl:sticky xl:top-4">
              <button className="btn btn-primary w-full" disabled={busy || !dirty || agent.archived} onClick={() => void save()}>
                Save draft
              </button>
              <p className="mt-2 text-xs text-slate-500">{dirty ? 'You have unsaved changes.' : 'Saved.'} Draft revision {agent.draftRev}.</p>
              <h3 className="mb-2 mt-4 font-medium">
                Checks {errCount > 0 ? <Badge tone="red">{errCount} error(s)</Badge> : <Badge tone="green">no errors</Badge>}
              </h3>
              <IssueList issues={issues} />
            </section>
          </aside>
        </div>
      ) : (
        <VersionsPanel agent={{ ...agent, issues }} dirty={dirty} onChanged={reload} />
      )}
      {archiving && (
        <ConfirmDialog title={agent.archived ? 'Restore?' : 'Archive?'} confirmLabel={agent.archived ? 'Restore' : 'Archive'} busy={busy} onConfirm={() => void archive()} onCancel={() => setArchiving(false)}>
          {agent.archived ? 'It can be edited, published and used again.' : 'An archived agent cannot take calls or be edited. Versions are kept. Refused while a number or an IVR still points to it.'}
        </ConfirmDialog>
      )}
      {testing && <AgentTestCall agent={agent} dirty={dirty} onClose={() => setTesting(false)} />}
    </div>
  );
}

function AgentTestCall({ agent, dirty, onClose }: { agent: AiAgentDetail; dirty: boolean; onClose: () => void }) {
  const sip = useSipLookups();
  const { busy, error, run } = useAction();
  const [endpointId, setEndpointId] = useState('');
  const [source, setSource] = useState<'draft' | 'published'>('published');
  const [started, setStarted] = useState(false);
  return (
    <Modal title="Test call" onClose={onClose}>
      <p className="mb-3 text-sm text-slate-600">The server rings one of your extensions. When you answer, you hear the AI disclosure and then the agent. This uses the provider and may be billed.</p>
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
              <option value="published">Published version</option>
              <option value="draft">Saved draft</option>
            </select>
          </Field>
          {dirty && source === 'draft' && <div className="mb-3 text-sm text-amber-800">Unsaved changes are not included.</div>}
          {started ? (
            <div className="text-sm text-emerald-700" data-testid="agent-test-started">
              Calling now. Follow it on the <a className="underline" href="#/calls/live">Calls page</a>.
            </div>
          ) : (
            <button
              className="btn btn-primary w-full"
              disabled={busy || !endpointId}
              onClick={() =>
                void run(async () => {
                  await api('POST', `/ai/agents/${agent.id}/test-call`, { endpointId, source });
                  setStarted(true);
                })
              }
            >
              Start test call
            </button>
          )}
        </>
      )}
    </Modal>
  );
}
