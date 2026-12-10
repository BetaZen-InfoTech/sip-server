import { useEffect, useState, type FormEvent } from 'react';
import { api, listOf, type ApplicationDetail } from '../../api';
import type { AiAgentView, AiProviderView, AppAiPolicyView } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, formatTime, Loading, LoadFailed, SubmitButton } from '../../ui';
import { Check, Num, toggleIn } from '../ai/form';
import { VoiceError } from '../voice/common';
import { useAction, useResource } from './hooks';

/** What an application may do with AI: providers, agents, outbound AI calls, limits and transcript access. */
export function AiPolicyTab({ app }: { app: ApplicationDetail }) {
  const withStepUp = useStepUp();
  const policy = useResource(() => api<AppAiPolicyView>('GET', `/applications/${app.id}/ai-policy`), [app.id]);
  const providers = useResource(async () => listOf<AiProviderView>(await api('GET', '/ai/providers'), 'providers'), []);
  const agents = useResource(async () => listOf<AiAgentView>(await api('GET', '/ai/agents?limit=200'), 'agents'), []);
  const { busy, error, run } = useAction();
  const [p, setP] = useState<AppAiPolicyView | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => setP(policy.data), [policy.data]);
  const edit = (patch: Partial<AppAiPolicyView>) => {
    setSaved(false);
    setP({ ...p!, ...patch });
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!p) return;
    await run(async () => {
      const { appId: _appId, updatedAt: _u, ...body } = p;
      void _appId;
      void _u;
      const r = await withStepUp(() => api<AppAiPolicyView>('PUT', `/applications/${app.id}/ai-policy`, body));
      policy.setData(r);
      setSaved(true);
    });
  }

  if (policy.loading && !policy.data) return <Loading />;
  if (policy.error && !policy.data) return <LoadFailed error={policy.error} onRetry={() => void policy.reload()} />;
  if (!p) return null;
  const usableProviders = (providers.data ?? []).filter((x) => x.allowedAppIds.includes(app.id));
  const ownAgents = (agents.data ?? []).filter((a) => a.appId === app.id || a.appId === null);

  return (
    <section className="card p-5" data-testid="app-ai-policy">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">AI policy</h3>
        {p.enabled ? <Badge tone="green">AI allowed</Badge> : <Badge tone="gray">AI off for this application</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">
        Controls what this application can do with AI over the API. Saving needs a fresh verification. The application never sees provider keys; it uses the providers you allow here.
        {p.updatedAt && ` Last saved ${formatTime(p.updatedAt)}.`}
      </p>
      <form onSubmit={save} className="mt-4">
        <VoiceError error={error} />
        <Check label="Allow this application to use AI agents, translation and transcripts" checked={p.enabled} onChange={(v) => edit({ enabled: v })} />
        <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
          <legend className="px-1 text-sm font-medium">Providers it may use</legend>
          <p className="mb-2 text-xs text-slate-500">Only providers that list this application on the AI providers page can be chosen.</p>
          {providers.loading && !providers.data ? (
            <Loading />
          ) : usableProviders.length === 0 ? (
            <EmptyState testId="policy-no-providers">No provider is shared with this application. Edit a provider on the AI providers page and tick this application.</EmptyState>
          ) : (
            usableProviders.map((x) => <Check key={x.id} label={`${x.name}${x.keySet ? '' : ' (BLOCKED: no key)'}`} checked={p.allowedProviderIds.includes(x.id)} onChange={() => edit({ allowedProviderIds: toggleIn(p.allowedProviderIds, x.id) })} />)
          )}
        </fieldset>
        <fieldset className="mb-4 rounded-lg border border-slate-200 p-3">
          <legend className="px-1 text-sm font-medium">Agents it may start</legend>
          {ownAgents.length === 0 ? (
            <EmptyState>No agent or translator exists yet.</EmptyState>
          ) : (
            ownAgents.map((a) => (
              <Check
                key={a.id}
                label={`${a.name} (${a.kind === 'voice_agent' ? 'agent' : 'translator'}${a.appId ? ', owned by the application' : ', owner'}${a.publishedVersion == null ? ', not published' : ''})`}
                checked={p.allowedAgentIds.includes(a.id)}
                onChange={() => edit({ allowedAgentIds: toggleIn(p.allowedAgentIds, a.id) })}
              />
            ))
          )}
        </fieldset>
        <Check
          label="Allow outbound AI calls"
          checked={p.outboundAiAllowed}
          onChange={(v) => edit({ outboundAiAllowed: v })}
          hint="The application may place calls that an AI agent handles. Check local telemarketing and consent rules before enabling."
        />
        <Check label="Allow reading transcripts and summaries over the API" checked={p.transcriptsAccess} onChange={(v) => edit({ transcriptsAccess: v })} hint="Needs the transcripts:read scope as well. Transcripts are never sent in webhooks." />
        <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-4">
          <Num label="AI calls at once" value={p.maxConcurrent} min={0} max={100} onChange={(v) => edit({ maxConcurrent: v ?? 0 })} hint="0 to 100, 0 blocks all" />
          <Num label="Audio minutes per day" value={p.maxAudioMinutesPerDay} min={1} max={1000000} optional onChange={(v) => edit({ maxAudioMinutesPerDay: v ?? null })} />
          <Num label="Tokens per day" value={p.maxTokensPerDay} min={1} max={1000000000} optional onChange={(v) => edit({ maxTokensPerDay: v ?? null })} />
          <Num label="Speech characters per day" value={p.maxTtsCharsPerDay} min={1} max={1000000000} optional onChange={(v) => edit({ maxTtsCharsPerDay: v ?? null })} />
        </div>
        {saved && <div className="mb-3 text-sm text-emerald-700">Saved.</div>}
        <SubmitButton busy={busy} className="btn btn-primary">
          Save AI policy
        </SubmitButton>
      </form>
    </section>
  );
}
