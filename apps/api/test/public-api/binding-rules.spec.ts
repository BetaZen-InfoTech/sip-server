import { BINDING_RULES, bindingRule } from '../../src/public-api/binding-rules';
import { ROUTES } from '../../src/public-api/contract';

describe('token binding rule table', () => {
  it('every /v1 route has a rule, so a new route cannot ship without a binding decision', () => {
    const missing = ROUTES.filter((r) => bindingRule(r.operationId) === null).map((r) => r.operationId);
    expect(missing).toEqual([]);
  });

  it('has no rule for a route that does not exist', () => {
    const ids = new Set(ROUTES.map((r) => r.operationId));
    expect(Object.keys(BINDING_RULES).filter((k) => !ids.has(k))).toEqual([]);
  });

  it('setDidRoute looks up the body field that really exists (did), so other tenants numbers are refused', () => {
    const route = ROUTES.find((r) => r.operationId === 'setDidRoute')!;
    const shape = (route.body as unknown as { shape: Record<string, unknown> }).shape;
    const rule = bindingRule('setDidRoute')!;
    for (const f of Object.keys(rule.body ?? {})) expect(Object.keys(shape)).toContain(f);
    expect(rule.body).toEqual({ did: 'did' });
  });

  it('an unknown id has no rule (bound tokens are then refused, fail closed)', () => {
    expect(bindingRule('doesNotExist')).toBeNull();
    // inherited object keys must not look like rules
    expect(bindingRule('constructor')).toBeNull();
    expect(bindingRule('__proto__')).toBeNull();
    expect(bindingRule('toString')).toBeNull();
  });

  it('every route that names a resource in its path or body is checked for bound tokens', () => {
    for (const r of ROUTES) {
      const rule = bindingRule(r.operationId)!;
      if (rule.bound === 'deny') continue;
      const hasIdParam = /:(id|number)\b/.test(r.path);
      const bodyFields = r.body && 'shape' in (r.body as object) ? Object.keys((r.body as unknown as { shape: Record<string, unknown> }).shape) : [];
      if (hasIdParam) {
        // a path id must be looked up (params) unless the whole route is application wide or provisioning
        const covered = !!rule.params || rule.unbound === 'allow' || rule.handlerFilter === true; // handlerFilter: the handler resolves the resource with the binding scope (recordings: the service loads the call by app and binding)
        expect([r.operationId, covered]).toEqual([r.operationId, true]);
      }
      for (const f of bodyFields) {
        if (['tenantId', 'voiceAccountId', 'connectionId'].includes(f)) {
          const named = Object.keys({ ...(rule.body ?? {}), ...(rule.bodyShared ?? {}) });
          expect([r.operationId, f, named.includes(f)]).toEqual([r.operationId, f, true]);
        }
      }
    }
  });

  it('management routes refuse voice-account-bound tokens', () => {
    for (const id of ['createVoiceAccount', 'updateVoiceAccount', 'rotateVoiceAccount', 'disableVoiceAccount', 'enableVoiceAccount', 'setDidRoute', 'createAiAgent', 'publishIvrFlow', 'provisionMeta', 'setMetaRoute']) {
      expect([id, bindingRule(id)?.voiceAccount]).toEqual([id, 'deny']);
    }
  });

  it('application wide aggregates are closed to bound tokens', () => {
    for (const id of ['usage', 'channelsUsage', 'listWebhooks', 'billingSummary', 'listStatements', 'getStatement', 'listDidRoutes', 'listAiAgents', 'listIvrFlows', 'relayMetaWebhook']) {
      expect([id, bindingRule(id)?.bound]).toEqual([id, 'deny']);
    }
  });
});
