import { randomUUID } from 'node:crypto';
import { OWNER, metaWorld, type MetaWorld } from './meta-world';

describe('Meta route target scope for application callers', () => {
  const FLOW_OWNER = randomUUID();
  const FLOW_APP = randomUUID();
  const AGENT_OWNER = randomUUID();
  let w: MetaWorld;
  beforeEach(async () => {
    w = await metaWorld();
  });
  afterEach(async () => w.close());

  const flow = (id: string, appId: string | null) =>
    w.h.db.col('ivr_flows').insertOne({ _id: id, app_id: appId, tenant_id: null, published_version: 1, archived_at: null } as never, { bypassDocumentValidation: true });
  const agent = (id: string, appId: string | null) =>
    w.h.db.col('ai_agents').insertOne({ _id: id, kind: 'voice_agent', app_id: appId, tenant_id: null, published_version: 1, archived_at: null } as never, { bypassDocumentValidation: true });

  it('an application cannot route to an owner IVR flow; the owner can; its own flow works', async () => {
    const c = await w.create();
    await flow(FLOW_OWNER, null);
    await flow(FLOW_APP, c.app_id);
    const scope = { appId: c.app_id, allowedTenants: null };
    await expect(w.h.ctx.meta.connections.setRoute(c._id, { kind: 'ivr', flowId: FLOW_OWNER }, { type: 'application', id: c.app_id }, {}, scope)).rejects.toMatchObject({ code: 'target_not_allowed' });
    await expect(w.h.ctx.meta.connections.setRoute(c._id, { kind: 'ivr', flowId: FLOW_APP }, { type: 'application', id: c.app_id }, {}, scope)).resolves.toBeTruthy();
    await expect(w.h.ctx.meta.connections.setRoute(c._id, { kind: 'ivr', flowId: FLOW_OWNER }, OWNER)).resolves.toBeTruthy();
  });

  it('an application cannot route to an owner AI agent unless its policy allows it', async () => {
    const c = await w.create();
    await agent(AGENT_OWNER, null);
    const scope = { appId: c.app_id, allowedTenants: null };
    const actor = { type: 'application', id: c.app_id } as const;
    await expect(w.h.ctx.meta.connections.setRoute(c._id, { kind: 'ai_agent', agentId: AGENT_OWNER }, actor, {}, scope)).rejects.toMatchObject({ code: 'target_not_allowed' });
    await w.h.db.col('app_ai_policies').insertOne({ _id: c.app_id, enabled: true, allowed_agent_ids: [AGENT_OWNER] } as never, { bypassDocumentValidation: true });
    await expect(w.h.ctx.meta.connections.setRoute(c._id, { kind: 'ai_agent', agentId: AGENT_OWNER }, actor, {}, scope)).resolves.toBeTruthy();
  });
});
