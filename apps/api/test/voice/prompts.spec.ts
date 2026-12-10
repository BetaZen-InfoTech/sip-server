import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, statSync, utimesSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditLog } from '../../src/security/audit-log';
import { PromptService } from '../../src/voice/prompt.service';
import { IvrService, OWNER_SCOPE } from '../../src/voice/ivr.service';
import { VoiceError } from '../../src/voice/errors';
import { createTestStore, type TestStore } from '../support/mongo-db';
import { wav } from '../support/voice-fixtures';

const ACTOR = { type: 'owner' as const, id: 'owner-1', appId: null };

describe('voice prompts', () => {
  let store: TestStore;
  let dir: string;
  let now: Date;
  let prompts: PromptService;
  let ivr: IvrService;
  let flowId: string;
  beforeEach(async () => {
    store = await createTestStore();
    dir = mkdtempSync(join(tmpdir(), 'bz-prompts-'));
    now = new Date();
    const audit = new AuditLog(store, () => now);
    prompts = new PromptService(store, audit, () => now, dir);
    ivr = new IvrService(store, audit, () => now, prompts);
    flowId = (await ivr.create(OWNER_SCOPE, { name: 'Main menu', languages: ['en', 'hi'], defaultLanguage: 'en' }, ACTOR)).id;
  });
  afterEach(async () => store.close());

  const mk = (key = 'welcome', lang = 'en') => prompts.create({ ownerKind: 'ivr_flow', ownerId: flowId, key, lang, text: 'Hello' }, ACTOR);
  const fileCount = () => readdirSync(dir).flatMap((d) => (/^[0-9a-f]{2}$/.test(d) ? readdirSync(join(dir, d)) : [])).length;

  it.each([
    ['8 kHz mono', { rate: 8000 }],
    ['16 kHz mono', { rate: 16000 }],
    ['44.1 kHz mono', { rate: 44100 }],
    ['stereo', { channels: 2 }],
    ['8-bit', { bits: 8 as const }],
    ['24-bit', { bits: 24 as const }],
    ['float32', { float: true, bits: 32 as const }],
  ])('accepts %s WAV and stores a 16 kHz asset', async (_n, o) => {
    const p = await mk();
    const v = await prompts.uploadAudio(p.id, wav({ seconds: 0.5, ...o }), ACTOR);
    expect(v.hasAudio).toBe(true);
    expect(v.durationMs).toBeGreaterThan(450);
    expect(v.durationMs).toBeLessThan(550);
    expect(await prompts.assetExists(v.sha256!)).toBe(true);
    expect(await prompts.verifyAsset(v.sha256!)).toBe(true);
  });

  it('is content addressed: the same audio is one file; the media URI is derived from the hash', async () => {
    const a = await mk('welcome');
    const b = await mk('thanks');
    const w = wav();
    const va = await prompts.uploadAudio(a.id, w, ACTOR);
    const vb = await prompts.uploadAudio(b.id, w, ACTOR);
    expect(va.sha256).toBe(vb.sha256);
    expect(fileCount()).toBe(1);
    expect(prompts.mediaUri(va.sha256!)).toBe(`sound:bz-prompts/${va.sha256!.slice(0, 2)}/${va.sha256}`);
    const file = join(dir, va.sha256!.slice(0, 2), `${va.sha256}.sln16`);
    expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(va.sha256);
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o777).toBe(0o640);
      expect(statSync(join(dir, va.sha256!.slice(0, 2))).mode & 0o7777).toBe(0o2750);
    }
  });

  it('refuses invalid RIFF, empty, too long and oversized audio', async () => {
    const p = await mk();
    await expect(prompts.uploadAudio(p.id, Buffer.from('not a wav file at all, definitely'.repeat(3)), ACTOR)).rejects.toMatchObject({ code: 'audio_invalid' });
    await expect(prompts.uploadAudio(p.id, wav({ seconds: 0.01 }), ACTOR)).rejects.toMatchObject({ code: 'audio_invalid' });
    await expect(prompts.uploadAudio(p.id, wav({ seconds: 121, rate: 8000, bits: 8 }), ACTOR)).rejects.toMatchObject({ code: 'audio_invalid' });
    await expect(prompts.uploadAudio(p.id, Buffer.alloc(6 * 1024 * 1024 + 1), ACTOR)).rejects.toMatchObject({ code: 'payload_too_large' });
    expect(fileCount()).toBe(0);
  });

  it('manifest lists the missing (key, language) pairs', async () => {
    const p = await mk('welcome', 'en');
    await prompts.uploadAudio(p.id, wav(), ACTOR);
    const m = await prompts.manifest({ kind: 'ivr_flow', id: flowId }, ['welcome'], ['en', 'hi']);
    expect(Object.keys(m.manifest.welcome!)).toEqual(['en']);
    expect(m.missing).toEqual([{ key: 'welcome', lang: 'hi' }]);
  });

  it('synthesis is BLOCKED without a synthesizer or key, and works with one', async () => {
    const p = await mk();
    await expect(prompts.synthesize(p.id, { providerId: 'prov-1' }, ACTOR)).rejects.toMatchObject({ code: 'provider_key_missing' });
    prompts.useSynthesizer(async () => ({ samples: new Int16Array(16000).fill(300), sampleRate: 16000 }));
    const v = await prompts.synthesize(p.id, { providerId: 'prov-1' }, ACTOR);
    expect(v).toMatchObject({ hasAudio: true, source: 'tts' });
    prompts.useSynthesizer(async () => {
      throw Object.assign(new Error('no key'), { code: 'provider_key_missing' });
    });
    await expect(prompts.synthesize(p.id, { providerId: 'prov-1' }, ACTOR)).rejects.toBeInstanceOf(VoiceError);
  });

  it('gc keeps referenced and recent assets and removes old orphans', async () => {
    const a = await mk('welcome');
    const keep = await prompts.uploadAudio(a.id, wav({ freq: 300 }), ACTOR);
    const orphan = await prompts.writeAsset(new Int16Array(1600).fill(7));
    const recent = await prompts.writeAsset(new Int16Array(1600).fill(9));
    const old = new Date(Date.now() - 10 * 86_400_000);
    for (const sha of [keep.sha256!, orphan.sha256]) utimesSync(join(dir, sha.slice(0, 2), `${sha}.sln16`), old, old);
    now = new Date();
    const r = await prompts.gc();
    expect(r.deleted).toBe(1);
    expect(await prompts.assetExists(keep.sha256!)).toBe(true);
    expect(await prompts.assetExists(orphan.sha256)).toBe(false);
    expect(await prompts.assetExists(recent.sha256)).toBe(true);
  });
});
