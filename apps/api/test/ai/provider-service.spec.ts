import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { AuditLog } from '../../src/security/audit-log';
import { ProviderService } from '../../src/ai/provider.service';
import { AiError } from '../../src/ai/errors';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';
import { FakeProviders } from '../support/fake-providers';

const run = FakeProviders.available() ? describe : describe.skip;

run('ProviderService (fake HTTPS provider)', () => {
  let store: TestStore;
  let svc: ProviderService;
  let fake: FakeProviders;
  const now = () => new Date('2026-12-10T10:00:00Z');

  beforeAll(async () => {
    fake = new FakeProviders();
    await fake.start();
    store = await createEmptyTestStore();
    const vault = new SecretVault(store, parseKeyring(generateKeyringJson()));
    svc = new ProviderService(store, vault, new AuditLog(store, now), now, { origins: { openai: fake.origin }, ca: fake.ca });
  });
  afterAll(async () => {
    await store.close();
    await fake.stop();
  });

  it('creates a provider without a key as blocked and never returns the key', async () => {
    const p = await svc.create({ name: 'OpenAI main', kind: 'openai', models: { llm: 'gpt-4o-mini' } }, 'owner');
    expect(p.keySet).toBe(false);
    expect(p.status).toBe('blocked_no_key');
    expect(JSON.stringify(p)).not.toContain('sk-test');
  });

  it('answers provider_key_missing (not a fake success) when testing without a key', async () => {
    const [p] = await svc.list();
    await expect(svc.test(p!.id, false, 'owner')).rejects.toMatchObject({ code: 'provider_key_missing' });
    await expect(svc.resolve('llm', p!.id, null)).rejects.toBeInstanceOf(AiError);
  });

  it('a wrong key is reported as auth_failed and the key is not echoed', async () => {
    const [p] = await svc.list();
    await svc.setKey(p!.id, { apiKey: 'sk-wrong-key-12345678' }, 'owner');
    const r = await svc.test(p!.id, false, 'owner');
    expect(r.ok).toBe(false);
    expect(r.errorCode).toBe('auth_failed');
    expect(JSON.stringify(r)).not.toContain('sk-wrong');
  });

  it('the right key passes, warns about missing models, and sends the key only in a header', async () => {
    const [p] = await svc.list();
    await svc.update(p!.id, { models: { llm: 'gpt-nope' } }, 'owner');
    await svc.setKey(p!.id, { apiKey: fake.acceptKey }, 'owner');
    const r = await svc.test(p!.id, false, 'owner');
    expect(r.ok).toBe(true);
    expect(r.warnings.join(' ')).toContain('gpt-nope');
    const last = fake.requests[fake.requests.length - 1]!;
    expect(last.url).toBe('/v1/models');
    expect(last.url).not.toContain(fake.acceptKey);
  });

  it('rate-limits tests to 6 per minute', async () => {
    const [p] = await svc.list();
    let err: unknown;
    for (let i = 0; i < 8; i++) {
      try {
        await svc.test(p!.id, false, 'owner');
      } catch (e) {
        err = e;
      }
    }
    expect(err).toMatchObject({ code: 'rate_limited' });
  });

  it('resolve enforces the per-application allow list', async () => {
    const [p] = await svc.list();
    svc.setPolicyCheck(async () => false);
    await expect(svc.resolve('llm', p!.id, 'app1')).rejects.toMatchObject({ code: 'provider_not_allowed' });
    svc.setPolicyCheck(async () => true);
    await expect(svc.resolve('llm', p!.id, 'app1')).resolves.toBeDefined();
  });

  it('clearing the key blocks the provider again', async () => {
    const [p] = await svc.list();
    const v = await svc.clearKey(p!.id, 'owner');
    expect(v.keySet).toBe(false);
    await expect(svc.resolve('llm', p!.id, null)).rejects.toMatchObject({ code: 'provider_key_missing' });
  });
});
