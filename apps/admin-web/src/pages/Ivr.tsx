import { useState } from 'react';
import { PageHeader } from '../ui';
import { FlowEditor } from './ivr/FlowEditor';
import { FlowList } from './ivr/FlowList';

/** IVR flows: build, voice, publish and route call menus. */
export function Ivr() {
  const [flowId, setFlowId] = useState<string | null>(null);
  return (
    <>
      <PageHeader
        title="IVR"
        description="Automatic call menus. Build a flow of messages, key menus, opening hours and transfers, add voice prompts, publish it and route a number to it."
      />
      {flowId ? <FlowEditor key={flowId} id={flowId} onBack={() => setFlowId(null)} onOpenOther={setFlowId} /> : <FlowList onOpen={setFlowId} />}
    </>
  );
}
