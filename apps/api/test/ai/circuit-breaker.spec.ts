import { StageBreaker, StageGuard, countsAsProviderFailure } from '../../src/ai/runtime/breaker';
import { ProviderError } from '../../src/ai/providers/types';
import { ProviderService } from '../../src/ai/provider.service';
import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { AuditLog } from '../../src/security/audit-log';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('countsAsProviderFailure', () => {
  it.each(['timeout', 'unavailable', 'unreachable', 'bad_response', 'auth_failed', 'rate_limited'] as const)('counts %s', (code) => {
    expect(countsAsProviderFailure(new ProviderError(code, 'x'))).toBe(true);
  });
  it('does not count request or configuration problems or foreign errors', () => {
    expect(countsAsProviderFailure(new ProviderError('bad_request', 'x'))).toBe(false);
    expect(countsAsProviderFailure(new Error('boom'))).toBe(false);
    expect(countsAsProviderFailure('x')).toBe(false);
  });
});

describe('StageBreaker (media worker)', () => {
  it('opens after two consecutive failures in the window and goes half-open afterwards', () => {
    let t = 1000;
    const b = new StageBreaker(2, 30_000, () => t);
    expect(b.allow('p')).toBe(true);
    b.fail('p');
    expect(b.allow('p')).toBe(true);
    b.fail('p');
    expect(b.allow('p')).toBe(false);
    t += 29_999;
    expect(b.allow('p')).toBe(false);
    t += 1;
    expect(b.allow('p')).toBe(true); // one more try of the primary
  });
  it('a success closes it and ids are independent', () => {
    const b = new StageBreaker(2, 30_000, () => 0);
    b.fail('a');
    b.ok('a');
    b.fail('a');
    expect(b.allow('a')).toBe(true);
    b.fail('b');
    b.fail('b');
    expect(b.allow('b')).toBe(false);
    expect(b.allow('a')).toBe(true);
  });
  it('failures older than the window do not add up', () => {
    let t = 0;
    const b = new StageBreaker(2, 30_000, () => t);
    b.fail('p');
    t = 31_000;
    b.fail('p');
    expect(b.allow('p')).toBe(true);
  });
});

describe('StageGuard', () => {
  it('reports every counted failure, ignores uncounted ones and throttles successes', () => {
    let t = 0;
    const seen: [string, string, boolean, string | undefined][] = [];
    const g = new StageGuard((id, cap, ok, code) => seen.push([id, cap, ok, code]), 2, 30_000, () => t);
    expect(g.fail('p', 'llm', new ProviderError('bad_request', 'x'))).toBe(false);
    expect(seen).toHaveLength(0);
    expect(g.fail('p', 'llm', new ProviderError('timeout', 'x'))).toBe(true);
    expect(g.fail('p', 'llm', new ProviderError('unavailable', 'x'))).toBe(true);
    expect(g.allow('p', 'llm')).toBe(false);
    expect(g.allow('p', 'tts')).toBe(true); // per capability
    expect(seen.map((s) => s[3])).toEqual(['timeout', 'unavailable']);
    t = 100;
    g.ok('p', 'tts');
    g.ok('p', 'tts');
    t = 10_200;
    g.ok('p', 'tts');
    expect(seen.filter((s) => s[2])).toHaveLength(2);
  });
});

describe('ProviderService circuit (main thread)', () => {
  let store: TestStore;
  let svc: ProviderService;
  beforeAll(async () => {
    store = await createEmptyTestStore();
    const now = () => new Date();
    svc = new ProviderService(store, new SecretVault(store, parseKeyring(generateKeyringJson())), new AuditLog(store, now), now, undefined);
  });
  afterAll(() => store.close());

  it('opens after three failures, lists the circuit and closes on success', () => {
    svc.noteFailure('prov-1', 'stt');
    svc.noteFailure('prov-1', 'stt');
    expect(svc.openCircuits()).toEqual([]);
    svc.noteFailure('prov-1', 'stt');
    const open = svc.openCircuits();
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ providerId: 'prov-1', capability: 'stt' });
    expect(Date.parse(open[0]!.openUntil)).toBeGreaterThan(Date.now());
    svc.noteSuccess('prov-1', 'stt');
    expect(svc.openCircuits()).toEqual([]);
  });
});
