import { SecretVault, generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { AuditLog } from '../../src/security/audit-log';
import { ProviderService } from '../../src/ai/provider.service';
import { ProviderHttp } from '../../src/ai/providers/http';
import { buildStages } from '../../src/ai/providers/adapters';
import { PROVIDER_CATALOG, kindInfo } from '../../src/ai/providers/catalog';
import { createEmptyTestStore } from '../support/mongo-db';
import { FakeProviders, type FakeRequest } from '../support/fake-providers';
import { wav } from '../support/voice-fixtures';
import type { ServerResponse } from 'node:http';

const run = FakeProviders.available() ? describe : describe.skip;
const KEY = 'azure-key-not-real-123456';
const json = (res: ServerResponse, body: unknown, status = 200): true => {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  return true;
};

describe('Azure OpenAI host rule (ADR-115)', () => {
  const ok = ['my-res.openai.azure.com', 'a.openai.azure.com', 'my-res.services.ai.azure.com'];
  const bad = ['evil.com', 'openai.azure.com', 'x.openai.azure.com.evil.com', 'x.y.openai.azure.com', '-x.openai.azure.com', 'x.openai.azure.com:8443', 'x.OPENAI.azure.com/path', '127.0.0.1', 'x.cognitiveservices.azure.com'];
  it.each(ok)('accepts %s', (h) => expect(PROVIDER_CATALOG.azure_openai.hostPattern!.test(h)).toBe(true));
  it.each(bad)('refuses %s', (h) => expect(PROVIDER_CATALOG.azure_openai.hostPattern!.test(h)).toBe(false));
  it('ProviderHttp refuses a missing or foreign host and never connects', () => {
    expect(() => new ProviderHttp('azure_openai', KEY, {})).toThrow(/endpoint host/);
    expect(() => new ProviderHttp('azure_openai', KEY, { host: 'evil.com' })).toThrow(/endpoint host/);
    expect(() => new ProviderHttp('azure_openai', KEY, { host: 'my-res.openai.azure.com' })).not.toThrow();
  });
  it('a kind with fixed origins refuses an arbitrary sibling origin', () => {
    const h = new ProviderHttp('google_cloud_speech', KEY, {});
    expect(() => h.forOrigin('https://evil.example.com')).toThrow(/provider origins/);
    expect(() => h.forOrigin('https://texttospeech.googleapis.com')).not.toThrow();
  });
  it('lists Gemini Live as blocked in the catalog notes and the new kinds with their capabilities', () => {
    expect(PROVIDER_CATALOG.google_gemini.notes).toMatch(/Gemini Live is BLOCKED/);
    expect(kindInfo('azure_openai')).toMatchObject({ capabilities: ['stt', 'llm', 'translate'], endpointHostExample: 'your-resource.openai.azure.com' });
    expect(kindInfo('google_cloud_speech').capabilities).toEqual(['stt', 'tts']);
  });
});

run('Azure OpenAI and Google Cloud Speech adapters against a local fake', () => {
  let fake: FakeProviders;
  const last = () => fake.requests[fake.requests.length - 1]!;
  const azure = () => buildStages('azure_openai', new ProviderHttp('azure_openai', KEY, { testOrigin: fake.origin, ca: fake.ca, host: 'my-res.openai.azure.com' }));
  const google = () => buildStages('google_cloud_speech', new ProviderHttp('google_cloud_speech', KEY, { testOrigin: fake.origin, ca: fake.ca }));

  beforeAll(async () => {
    fake = new FakeProviders();
    await fake.start();
    fake.handlers.push((r: FakeRequest, res) => {
      if (r.url === '/openai/v1/chat/completions') {
        if (r.headers['api-key'] !== KEY) return json(res, { error: { message: 'bad key' } }, 401);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Namaste ' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } })}\n\n`);
        res.end('data: [DONE]\n\n');
        return true;
      }
      if (r.url === '/openai/v1/audio/transcriptions') {
        if (r.headers['api-key'] !== KEY) return json(res, { error: {} }, 401);
        json(res, { text: 'azure heard this' });
        return true;
      }
      if (r.url === '/v1/voices?languageCode=en-US') {
        if (r.headers['x-goog-api-key'] !== KEY) return json(res, { error: { message: 'bad key' } }, 403);
        json(res, { voices: [] });
        return true;
      }
      if (r.url === '/v1/text:synthesize') {
        const b = JSON.parse(r.body.toString());
        // 24 kHz WAV so the adapter must resample to 16 kHz; the language comes from the voice name.
        const audioContent = wav({ rate: 24000, seconds: 0.5 }).toString('base64');
        json(res, b.audioConfig.audioEncoding === 'LINEAR16' ? { audioContent } : {}, r.headers['x-goog-api-key'] === KEY ? 200 : 403);
        return true;
      }
      if (r.url === '/v1/speech:recognize') {
        const b = JSON.parse(r.body.toString());
        json(res, { results: [{ alternatives: [{ transcript: `heard ${b.config.languageCode}`, confidence: 0.9 }], resultEndTime: '1.5s', languageCode: b.config.languageCode }] });
        return true;
      }
      return false;
    });
  });
  afterAll(async () => fake.stop());

  it('Azure chat: /openai/v1 path, api-key header (never Authorization or the URL), deployment as model', async () => {
    let text = '';
    for await (const c of azure().llm!.chat([{ role: 'user', content: 'hi' }], { model: 'my-gpt-deployment' })) if ('text' in c) text += c.text;
    expect(text.trim()).toBe('Namaste');
    expect(last().headers['api-key']).toBe(KEY);
    expect(last().headers.authorization).toBeUndefined();
    expect(last().url).not.toContain(KEY);
    expect(JSON.parse(last().body.toString())).toMatchObject({ model: 'my-gpt-deployment', stream: true });
    expect(azure().tts).toBeUndefined(); // BLOCKED: audio formats of the Azure speech endpoint are not confirmed
  });

  it('Azure needs a deployment name instead of guessing a model', async () => {
    await expect((async () => { for await (const c of azure().llm!.chat([{ role: 'user', content: 'x' }], { model: '' })) void c; })()).rejects.toMatchObject({ code: 'bad_request' });
    await expect(azure().test([])).rejects.toMatchObject({ code: 'bad_request' });
    await expect(azure().sttBatch!.transcribe(wav(), {})).rejects.toMatchObject({ code: 'bad_request' });
  });

  it('Azure test() is one chat call on the deployment; a wrong key is auth_failed', async () => {
    await expect(azure().test(['my-gpt-deployment'])).resolves.toEqual({ warnings: [] });
    const bad = buildStages('azure_openai', new ProviderHttp('azure_openai', 'wrong-key-123456', { testOrigin: fake.origin, ca: fake.ca, host: 'my-res.openai.azure.com' }));
    await expect(bad.test(['d'])).rejects.toMatchObject({ code: 'auth_failed' });
  });

  it('Azure transcription posts multipart to /openai/v1/audio/transcriptions with the deployment as model', async () => {
    const r = await azure().sttBatch!.transcribe(wav(), { model: 'my-stt-deployment', lang: 'en-US' });
    expect(r.text).toBe('azure heard this');
    expect(last().url).toBe('/openai/v1/audio/transcriptions');
    expect(last().headers['content-type']).toMatch(/^multipart\/form-data/);
    expect(last().body.toString('latin1')).toContain('name="model"\r\n\r\nmy-stt-deployment');
  });

  it('Google credential check lists voices with the x-goog-api-key header', async () => {
    const r = await google().test([]);
    expect(r.warnings[0]).toMatch(/Text-to-Speech/);
    expect(last().headers['x-goog-api-key']).toBe(KEY);
    const bad = buildStages('google_cloud_speech', new ProviderHttp('google_cloud_speech', 'wrong-key-123456', { testOrigin: fake.origin, ca: fake.ca }));
    await expect(bad.test([])).rejects.toMatchObject({ code: 'auth_failed' });
  });

  it('Google TTS: request fields, language from the voice name, WAV header stripped and resampled to 16 kHz', async () => {
    let n = 0;
    for await (const c of google().tts!.synthesize('namaste', { voice: 'hi-IN-Neural2-A', lang: 'hi' })) n += c.length;
    expect(Math.abs(n - 8000)).toBeLessThan(60);
    expect(JSON.parse(last().body.toString())).toEqual({ input: { text: 'namaste' }, voice: { languageCode: 'hi-IN', name: 'hi-IN-Neural2-A' }, audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 16000 } });
  });

  it('Google STT: base64 WAV, regional language code, model, text and confidence; 130 s audio is sent in 3 pieces with offsets', async () => {
    const r = await google().sttBatch!.transcribe(wav({ seconds: 1 }), { lang: 'hi', model: 'latest_short' });
    expect(r.segments).toEqual([{ text: 'heard hi-IN', confidence: 0.9, lang: 'hi-IN', startMs: 0, endMs: 1500 }]);
    const body = JSON.parse(last().body.toString());
    expect(body.config).toEqual({ languageCode: 'hi-IN', model: 'latest_short' });
    expect(Buffer.from(body.audio.content, 'base64').toString('ascii', 0, 4)).toBe('RIFF');
    const before = fake.requests.filter((x) => x.url === '/v1/speech:recognize').length;
    const long = await google().sttBatch!.transcribe(wav({ seconds: 130 }), { lang: 'en-US' });
    expect(fake.requests.filter((x) => x.url === '/v1/speech:recognize').length - before).toBe(3);
    expect(long.segments.map((s) => s.startMs)).toEqual([0, 55_000, 110_000]);
  });
});

run('ProviderService with the new kinds', () => {
  it('requires a valid Azure host, refuses a host on other kinds, stores and returns the host, never the key', async () => {
    const store = await createEmptyTestStore();
    const fake = new FakeProviders();
    await fake.start();
    try {
      const now = () => new Date('2026-12-12T10:00:00Z');
      const svc = new ProviderService(store, new SecretVault(store, parseKeyring(generateKeyringJson())), new AuditLog(store, now), now, { origins: { azure_openai: fake.origin }, ca: fake.ca });
      await expect(svc.create({ name: 'Azure a', kind: 'azure_openai' }, 'owner')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(svc.create({ name: 'Azure a', kind: 'azure_openai', endpointHost: 'evil.com' }, 'owner')).rejects.toMatchObject({ code: 'validation_failed' });
      await expect(svc.create({ name: 'OAI', kind: 'openai', endpointHost: 'x.openai.azure.com' }, 'owner')).rejects.toMatchObject({ code: 'validation_failed' });
      const p = await svc.create({ name: 'Azure a', kind: 'azure_openai', endpointHost: 'My-Res.openai.azure.com', models: { llm: 'dep1' } }, 'owner');
      expect(p).toMatchObject({ kind: 'azure_openai', endpointHost: 'my-res.openai.azure.com', capabilities: ['stt', 'llm', 'translate'], status: 'blocked_no_key' });
      await expect(svc.update(p.id, { endpointHost: 'evil.com' }, 'owner')).rejects.toMatchObject({ code: 'validation_failed' });
      const g = await svc.create({ name: 'Google speech', kind: 'google_cloud_speech' }, 'owner');
      expect(g.capabilities).toEqual(['stt', 'tts']);
      expect(g.endpointHost).toBeNull();
    } finally {
      await store.close();
      await fake.stop();
    }
  });
});
