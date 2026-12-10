import { useMemo, useState } from 'react';
import { api, listOf } from '../api';
import type { AiAgentView, AiOverview, AiProviderView, AiSessionView } from '../api-voice';
import { PageHeader, Tabs } from '../ui';
import { SessionDetail } from './ai/SessionDetail';
import { SessionsTable } from './ai/SessionsTable';
import { UsageTable } from './ai/UsageTable';
import { useAppNames, useResource } from './applications/hooks';

type Tab = 'agents' | 'translations' | 'usage';

/** AI sessions (agent and translation), their transcripts and usage. */
export function AiSessions() {
  const [tab, setTab] = useState<Tab>('agents');
  const [open, setOpen] = useState<AiSessionView | null>(null);
  const overview = useResource(() => api<AiOverview>('GET', '/ai/overview'), []);
  const providers = useResource(async () => listOf<AiProviderView>(await api('GET', '/ai/providers'), 'providers'), []);
  const agents = useResource(async () => listOf<AiAgentView>(await api('GET', '/ai/agents?limit=200'), 'agents'), []);
  const apps = useAppNames();
  const names = useMemo(
    () => ({
      providers: Object.fromEntries((providers.data ?? []).map((p) => [p.id, p.name])),
      agents: Object.fromEntries((agents.data ?? []).map((a) => [a.id, a.name])),
      apps,
    }),
    [providers.data, agents.data, apps],
  );
  return (
    <>
      <PageHeader title="AI sessions & usage" description="Every AI agent and translation session with its delays and transcript, and the provider usage by day, provider, agent or application." />
      <Tabs
        tabs={[
          { id: 'agents' as Tab, label: 'Agent sessions' },
          { id: 'translations' as Tab, label: 'Translation sessions' },
          { id: 'usage' as Tab, label: 'Usage' },
        ]}
        value={tab}
        onChange={(t) => {
          setTab(t);
          setOpen(null);
        }}
        label="AI sections"
      />
      {open && tab !== 'usage' ? (
        <SessionDetail s={open} warnMs={overview.data?.settings.limits.latencyWarnMs} onClose={() => setOpen(null)} />
      ) : tab === 'agents' ? (
        <SessionsTable kind="voice_agent" onOpen={setOpen} />
      ) : tab === 'translations' ? (
        <SessionsTable kind="translator" onOpen={setOpen} />
      ) : (
        <UsageTable names={names} />
      )}
    </>
  );
}
