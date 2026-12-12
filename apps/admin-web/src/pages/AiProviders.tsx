import { useState } from 'react';
import { api, listOf } from '../api';
import type { AiCircuit } from '../api-hardening';
import type { AiOverview, AiProviderView, ProviderKindInfo, ProviderTestResult } from '../api-voice';
import { useStepUp } from '../StepUp';
import { Badge, EmptyState, formatTime, Loading, LoadFailed, PageHeader, TableWrap } from '../ui';
import { ComplianceCard } from './ai/ComplianceCard';
import { KeyDialog } from './ai/KeyDialog';
import { MediaSelfTestCard } from './ai/MediaSelfTestCard';
import { ProviderForm } from './ai/ProviderForm';
import { SettingsCard } from './ai/SettingsCard';
import { useAction, useResource } from './applications/hooks';
import { Blocked, ConfirmDialog, Modal, StatusChip, VoiceError } from './voice/common';

export function AiProviders() {
  const withStepUp = useStepUp();
  const overview = useResource(() => api<AiOverview>('GET', '/ai/overview'), []);
  const kinds = useResource(async () => listOf<ProviderKindInfo>(await api('GET', '/ai/provider-kinds'), 'kinds'), []);
  const circuits = useResource(async () => (await api<{ items: AiCircuit[] }>('GET', '/ai/circuits')).items, []);
  const providers = useResource(async () => listOf<AiProviderView>(await api('GET', '/ai/providers'), 'providers'), []);
  const { busy, error, run } = useAction();
  const [editing, setEditing] = useState<AiProviderView | 'new' | null>(null);
  const [keyFor, setKeyFor] = useState<AiProviderView | null>(null);
  const [removing, setRemoving] = useState<AiProviderView | null>(null);
  const [clearing, setClearing] = useState<AiProviderView | null>(null);
  const [deepFor, setDeepFor] = useState<AiProviderView | null>(null);
  const [tests, setTests] = useState<Record<string, ProviderTestResult>>({});
  const [testing, setTesting] = useState<string | null>(null);
  const [enableAsk, setEnableAsk] = useState(false);

  const reloadAll = async () => {
    await Promise.all([overview.reload(true), providers.reload(true)]);
  };
  const o = overview.data;
  const list = providers.data ?? [];
  const kindInfo = (k: string) => kinds.data?.find((x) => x.kind === k);

  async function test(p: AiProviderView, deep: boolean) {
    setDeepFor(null);
    setTesting(p.id);
    await run(async () => {
      try {
        const r = await api<ProviderTestResult>('POST', `/ai/providers/${p.id}/test`, { deep });
        setTests((t) => ({ ...t, [p.id]: r }));
        await reloadAll();
      } finally {
        setTesting(null);
      }
    });
  }
  async function setEnabled(on: boolean) {
    if (!o) return;
    setEnableAsk(false);
    await run(async () => {
      await withStepUp(() => api('PUT', '/ai/settings', { ...o.settings, enabled: on }));
      await reloadAll();
    });
  }

  return (
    <>
      <PageHeader title="AI providers" description="Connect the AI services used for voice agents, live translation, speech prompts and transcription. Keys are write-only and stored encrypted." />
      <VoiceError error={error} />
      {overview.loading && !o ? (
        <Loading />
      ) : overview.error && !o ? (
        <LoadFailed error={overview.error} onRetry={() => void overview.reload()} />
      ) : o ? (
        <div className="space-y-5">
          {o.blockers.length > 0 && (
            <div data-testid="ai-blockers">
              {o.blockers.map((b) => (
                <Blocked key={b}>{b}</Blocked>
              ))}
            </div>
          )}
          <section className="card p-5" data-testid="ai-status">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">AI calling</h2>
              {o.enabled ? <Badge tone="green">Enabled</Badge> : <Badge tone="gray">Off</Badge>}
              {!o.runtimeConnected && <Badge tone="amber">Call runtime not connected to Asterisk</Badge>}
              <div className="ml-auto">
                {o.enabled ? (
                  <button className="btn btn-secondary" disabled={busy} onClick={() => void setEnabled(false)}>
                    Switch AI off
                  </button>
                ) : (
                  <button className="btn btn-primary" disabled={busy || !o.compliance.acknowledged} onClick={() => setEnableAsk(true)} title={o.compliance.acknowledged ? '' : 'Acknowledge the data-processing statement first'}>
                    Switch AI on
                  </button>
                )}
              </div>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              <div>
                <dt className="text-slate-500">Providers working</dt>
                <dd className="text-lg font-semibold">
                  {o.providers.ok} of {o.providers.total}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Blocked (no key)</dt>
                <dd className="text-lg font-semibold">{o.providers.blocked}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Active agents / translations</dt>
                <dd className="text-lg font-semibold">
                  {o.active.agents} / {o.active.translations}
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Sessions today</dt>
                <dd className="text-lg font-semibold">{o.today.sessions}</dd>
              </div>
            </dl>
          </section>

          <ComplianceCard overview={o} onChanged={reloadAll} />

          <section className="card p-5" data-testid="ai-providers">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-medium">Providers</h2>
              <button className="btn btn-primary ml-auto" onClick={() => setEditing('new')} disabled={!kinds.data}>
                Add provider
              </button>
            </div>
            {!!kinds.error && !kinds.data && <LoadFailed error={kinds.error} onRetry={() => void kinds.reload()} />}
            {providers.loading && !providers.data ? (
              <Loading />
            ) : providers.error && !providers.data ? (
              <LoadFailed error={providers.error} onRetry={() => void providers.reload()} />
            ) : list.length === 0 ? (
              <div className="mt-3">
                <EmptyState testId="providers-empty">
                  No provider is connected. Add OpenAI, Deepgram, ElevenLabs or Google, then enter its API key. Nothing that needs AI works until a key is set; IVR flows with uploaded audio work without any.
                </EmptyState>
              </div>
            ) : (
              <TableWrap>
                <table className="mt-3 w-full text-sm">
                  <thead className="text-left text-xs text-slate-500">
                    <tr>
                      <th className="py-1 pr-3">Name</th>
                      <th className="pr-3">Status</th>
                      <th className="pr-3">Functions</th>
                      <th className="pr-3">Last test</th>
                      <th className="pr-3">Used by</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((p) => {
                      const t = tests[p.id];
                      return (
                        <tr key={p.id} className="border-t border-slate-100 align-top" data-testid={`provider-${p.name}`}>
                          <td className="py-1.5 pr-3">
                            <div className="font-medium">{p.name}</div>
                            <div className="text-xs text-slate-500">{kindInfo(p.kind)?.label ?? p.kind}</div>
                          </td>
                          <td className="pr-3">
                            <StatusChip status={p.status} />
                            {(circuits.data ?? []).filter((c) => c.providerId === p.id).map((c) => (
                              <div key={c.capability} className="mt-1 text-xs text-amber-800" data-testid="circuit-open">
                                circuit open ({c.capability}) until {new Date(c.openUntil).toLocaleTimeString()}
                              </div>
                            ))}
                            {p.keySet && p.keyUpdatedAt && <div className="mt-1 text-xs text-slate-500">key set {formatTime(p.keyUpdatedAt)}</div>}
                          </td>
                          <td className="pr-3 text-xs">{p.capabilities.join(', ')}</td>
                          <td className="pr-3 text-xs">
                            {t ? (
                              <span className={t.ok ? 'text-emerald-700' : 'text-rose-700'}>
                                {t.ok ? 'OK' : (t.errorCode ?? 'failed')} {t.latencyMs != null ? `${t.latencyMs} ms` : ''}
                                {t.message && <div>{t.message}</div>}
                                {t.warnings.map((w) => (
                                  <div key={w} className="text-amber-800">
                                    {w}
                                  </div>
                                ))}
                              </span>
                            ) : p.lastTest ? (
                              <span className={p.lastTest.ok ? 'text-emerald-700' : 'text-rose-700'}>
                                {formatTime(p.lastTest.at)}: {p.lastTest.ok ? 'OK' : (p.lastTest.errorCode ?? 'failed')}
                                {p.lastTest.deep ? ' (deep)' : ''}
                                {p.lastTest.message && <div>{p.lastTest.message}</div>}
                              </span>
                            ) : (
                              <span className="text-slate-500">never</span>
                            )}
                          </td>
                          <td className="pr-3">{p.usedBy.agents} agent(s)</td>
                          <td className="text-right">
                            <div className="flex flex-wrap justify-end gap-1">
                              <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setKeyFor(p)}>
                                {p.keySet ? 'Replace key' : 'Set key'}
                              </button>
                              <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy || !p.keySet || !p.enabled} title={p.keySet ? '' : 'BLOCKED: set the key first'} onClick={() => void test(p, false)}>
                                {testing === p.id ? 'Testing…' : 'Test'}
                              </button>
                              <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy || !p.keySet || !p.enabled} onClick={() => setDeepFor(p)}>
                                Deep test
                              </button>
                              <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setEditing(p)}>
                                Edit
                              </button>
                              {p.keySet && (
                                <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setClearing(p)}>
                                  Remove key
                                </button>
                              )}
                              <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setRemoving(p)}>
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
            )}
          </section>

          <MediaSelfTestCard overview={o} onChanged={reloadAll} />
          <SettingsCard settings={o.settings} providers={list} onSaved={reloadAll} />
        </div>
      ) : null}

      {editing && kinds.data && <ProviderForm kinds={kinds.data} existing={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={async () => (setEditing(null), await reloadAll())} />}
      {keyFor && (
        <KeyDialog
          provider={keyFor}
          info={kindInfo(keyFor.kind)}
          onClose={() => setKeyFor(null)}
          onSaved={async () => {
            setKeyFor(null);
            await reloadAll();
          }}
        />
      )}
      {deepFor && (
        <Modal title={`Deep test of ${deepFor.name}`} onClose={() => setDeepFor(null)}>
          <p className="text-sm text-slate-700">
            The deep test makes real requests that the provider may bill: it speaks one short sentence, transcribes it and asks the language model for one token (only the functions this provider has). It also
            proves the configured models exist. The ordinary Test only lists models and costs nothing.
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn btn-secondary" onClick={() => setDeepFor(null)}>
              Cancel
            </button>
            <button className="btn btn-primary" onClick={() => void test(deepFor, true)}>
              Run deep test
            </button>
          </div>
        </Modal>
      )}
      {clearing && (
        <ConfirmDialog
          title={`Remove the key of ${clearing.name}?`}
          confirmLabel="Remove key"
          danger
          busy={busy}
          onCancel={() => setClearing(null)}
          onConfirm={() => {
            const p = clearing;
            setClearing(null);
            void run(async () => {
              await withStepUp(() => api('DELETE', `/ai/providers/${p.id}/key`));
              await reloadAll();
            });
          }}
        >
          The provider becomes BLOCKED. Agents that use it fail over or hand over until a key is set again.
        </ConfirmDialog>
      )}
      {removing && (
        <ConfirmDialog
          title={`Delete ${removing.name}?`}
          confirmLabel="Delete provider"
          danger
          busy={busy}
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const p = removing;
            setRemoving(null);
            void run(async () => {
              await withStepUp(() => api('DELETE', `/ai/providers/${p.id}`));
              await reloadAll();
            });
          }}
        >
          The stored key is erased. Refused while a published agent version uses the provider (archive or re-point those agents first).
        </ConfirmDialog>
      )}
      {enableAsk && (
        <ConfirmDialog title="Switch AI calling on?" confirmLabel="Switch on" busy={busy} onConfirm={() => void setEnabled(true)} onCancel={() => setEnableAsk(false)}>
          Published agents and translators can start taking calls, and call audio is sent to the configured providers. Your acknowledgment ({o?.compliance.version}) applies.
        </ConfirmDialog>
      )}
    </>
  );
}
