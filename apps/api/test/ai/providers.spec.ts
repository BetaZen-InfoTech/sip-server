import { ProviderHttp, scrub, mapStatus } from '../../src/ai/providers/http';
import { OpenAiAdapter } from '../../src/ai/providers/openai';
import { FakeProviders } from '../support/fake-providers';
import { wav } from '../support/voice-fixtures';

describe('scrub / mapStatus', () => {
  it('removes keys and key-shaped strings', () => {
    expect(scrub('bad key sk-test-not-a-key here', 'sk-test-not-a-key')).not.toContain('sk-test');
    expect(scrub('Authorization: Bearer abcdefghijklmnop')).not.toContain('abcdefghijklmnop');
  });
  it('maps statuses to typed provider errors', () => {
    expect(mapStatus(401, '', undefined, 'k').code).toBe('auth_failed');
    expect(mapStatus(429, '', '7', 'k').code).toBe('rate_limited');
    expect(mapStatus(503, '', undefined, 'k').code).toBe('unavailable');
    expect(mapStatus(404, 'model gpt-x not found', undefined, 'k').code).toBe('model_not_found');
  });
});

const run = FakeProviders.available() ? describe : describe.skip;
run('OpenAI adapter against the fake origin', () => {
  let fake: FakeProviders;
  let ad: OpenAiAdapter;
  beforeAll(async () => {
    fake = new FakeProviders();
    await fake.start();
    ad = new OpenAiAdapter(new ProviderHttp('openai', fake.acceptKey, { testOrigin: fake.origin, ca: fake.ca }));
  });
  afterAll(async () => {
    await fake.stop();
  });

  it('streams chat text and usage; the key travels only in the Authorization header', async () => {
    let text = '';
    let usage: unknown;
    for await (const c of ad.chat([{ role: 'user', content: 'hi' }], { model: 'gpt-4o-mini' })) {
      if ('text' in c) text += c.text;
      else if ('usage' in c) usage = c.usage;
    }
    expect(text.trim()).toBe('Hello from the fake model.');
    expect(usage).toMatchObject({ inputTokens: 10 });
    const r = fake.requests[fake.requests.length - 1]!;
    expect(r.headers.authorization).toBe(`Bearer ${fake.acceptKey}`);
    expect(r.url).not.toContain(fake.acceptKey);
    expect(r.body.toString()).not.toContain(fake.acceptKey);
  });

  it('synthesizes 24 kHz PCM into 16 kHz samples', async () => {
    let n = 0;
    for await (const c of ad.synthesize('hello', { lang: 'en' })) n += c.length;
    expect(Math.abs(n - 8000)).toBeLessThan(80);
  });

  it('transcribes a WAV with a multipart upload', async () => {
    const r = await ad.transcribe(wav({ seconds: 0.2 }), { lang: 'en-IN' });
    expect(r.text).toBe('hello there');
    const req = fake.requests[fake.requests.length - 1]!;
    expect(req.headers['content-type']).toContain('multipart/form-data');
    expect(req.body.toString('latin1')).toContain('name="language"');
  });

  it('a rejected key is a typed auth_failed and the key never leaks into the message', async () => {
    const bad = new OpenAiAdapter(new ProviderHttp('openai', 'sk-wrong-key-12345678', { testOrigin: fake.origin, ca: fake.ca }));
    await expect(bad.test([])).rejects.toMatchObject({ code: 'auth_failed' });
    await bad.test([]).catch((e: Error) => expect(e.message).not.toContain('sk-wrong'));
  });

  it('does not talk to an origin whose certificate it does not trust', async () => {
    const noCa = new OpenAiAdapter(new ProviderHttp('openai', fake.acceptKey, { testOrigin: fake.origin }));
    await expect(noCa.test([])).rejects.toBeDefined();
  });
});
