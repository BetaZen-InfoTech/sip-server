import { DisclosureService } from '../../src/ai/disclosure.service';
import { AiError } from '../../src/ai/errors';
import { AuditLog } from '../../src/security/audit-log';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';

describe('DisclosureService', () => {
  let store: TestStore;
  let svc: DisclosureService;
  const now = () => new Date('2026-12-10T10:00:00Z');
  beforeAll(async () => {
    store = await createEmptyTestStore();
    svc = new DisclosureService(store, new AuditLog(store, now), now);
  });
  afterAll(() => store.close());

  it('creates a draft, edits it, approves it and then refuses edits', async () => {
    const t = await svc.create({ name: 'Standard', texts: { en: 'This call is handled by an AI assistant.' } }, 'owner');
    expect(t).toMatchObject({ version: 1, state: 'draft', languages: ['en'] });
    const e = await svc.update(t.id, { texts: { en: 'You are talking to an AI assistant.', hi: 'आप एक AI सहायक से बात कर रहे हैं।' } }, 'owner');
    expect(e.languages).toEqual(['en', 'hi']);
    const a = await svc.approve(t.id, 'owner');
    expect(a.state).toBe('approved');
    expect(a.approvedBy).toBe('owner');
    await expect(svc.update(t.id, { name: 'Other' }, 'owner')).rejects.toMatchObject({ code: 'conflict' });
    await expect(svc.approve(t.id, 'owner')).rejects.toMatchObject({ code: 'conflict' });
    expect((await svc.findApproved(t.id))?._id).toBe(t.id);
  });

  it('validates texts and names', async () => {
    await expect(svc.create({ name: '', texts: { en: 'x' } }, 'o')).rejects.toBeInstanceOf(AiError);
    await expect(svc.create({ name: 'N', texts: {} }, 'o')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(svc.create({ name: 'N', texts: { 'not a lang': 'x' } }, 'o')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(svc.create({ name: 'N', texts: { en: 'x'.repeat(301) } }, 'o')).rejects.toMatchObject({ code: 'validation_failed' });
    await expect(svc.create({ name: 'Standard', texts: { en: 'dup' } }, 'o')).rejects.toMatchObject({ code: 'conflict' });
    await expect(svc.get('00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('versions: an approved template gets a new draft version, once', async () => {
    const [t] = await svc.list('approved');
    const v2 = await svc.newVersion(t!.id, 'owner');
    expect(v2).toMatchObject({ name: 'Standard', version: 2, state: 'draft' });
    await expect(svc.newVersion(t!.id, 'owner')).rejects.toMatchObject({ code: 'conflict' });
    await svc.approve(v2.id, 'owner');
    expect((await svc.listApproved()).map((x) => x.version)).toEqual([2, 1]);
  });

  it('retire blocks use; approvedMatching only accepts word-for-word texts', async () => {
    const [latest, v1] = await svc.listApproved();
    expect(await svc.approvedMatching({ en: 'You are talking to an AI assistant.' })).not.toBeNull();
    expect(await svc.approvedMatching({ en: 'You are talking to an AI assistant!' })).toBeNull();
    expect(await svc.approvedMatching({})).toBeNull();
    await svc.retire(v1!.id, 'owner');
    expect(await svc.findApproved(v1!.id)).toBeNull();
    expect(await svc.findApproved('not-a-uuid')).toBeNull();
    expect((await svc.findApproved(latest!.id))?._id).toBe(latest!.id);
    await expect(svc.retire(v1!.id, 'owner')).rejects.toMatchObject({ code: 'conflict' });
  });

  it('settings default to requiring a template and persist', async () => {
    expect(await svc.settings()).toEqual({ requireTemplateForApps: true });
    await svc.putSettings({ requireTemplateForApps: false }, 'owner');
    expect(await svc.settings()).toEqual({ requireTemplateForApps: false });
    await expect(svc.putSettings({ requireTemplateForApps: 'no' }, 'owner')).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
