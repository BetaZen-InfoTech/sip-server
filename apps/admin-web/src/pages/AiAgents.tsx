import { useState } from 'react';
import { PageHeader } from '../ui';
import { AgentList } from './ai/AgentList';
import { AgentWorkspace } from './ai/AgentWorkspace';

/** AI voice agents: instructions, voice pipeline, languages, limits, handover. */
export function AiAgents() {
  const [id, setId] = useState<string | null>(null);
  return (
    <>
      <PageHeader
        title="AI agents"
        description="Voice agents that answer calls by themselves in the caller's language and hand over to a person. Needs a provider with a key and the data-processing acknowledgment on the AI providers page."
      />
      {id ? <AgentWorkspace key={id} id={id} onBack={() => setId(null)} /> : <AgentList kind="voice_agent" onOpen={setId} />}
    </>
  );
}
