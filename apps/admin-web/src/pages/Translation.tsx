import { useState } from 'react';
import { PageHeader } from '../ui';
import { AgentList } from './ai/AgentList';
import { AgentWorkspace } from './ai/AgentWorkspace';
import { SessionsTable } from './ai/SessionsTable';

/** Real-time two-way voice translation between the two parties of a call. */
export function Translation() {
  const [id, setId] = useState<string | null>(null);
  return (
    <>
      <PageHeader
        title="Translation"
        description="Translators let two people who speak different languages talk on one call. Start translation from a live call on the Calls page, or from an IVR transfer."
      />
      {id ? (
        <AgentWorkspace key={id} id={id} onBack={() => setId(null)} />
      ) : (
        <div className="space-y-8">
          <section>
            <h2 className="mb-3 font-medium">Translators</h2>
            <AgentList kind="translator" onOpen={setId} />
          </section>
          <section>
            <h2 className="mb-3 font-medium">Live and recent translation sessions</h2>
            <SessionsTable kind="translator" poll pageSize={10} />
          </section>
        </div>
      )}
    </>
  );
}
