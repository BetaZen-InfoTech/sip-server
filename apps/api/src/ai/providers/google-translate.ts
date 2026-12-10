import type { ProviderHttp } from './http';
import type { TranslateStage } from './types';

/** Wire format of Cloud Translation v2: POST /language/translate/v2 and /detect (key in x-goog-api-key). */
export class GoogleTranslateAdapter implements TranslateStage {
  constructor(private readonly http: ProviderHttp) {}

  async test(): Promise<{ warnings: string[] }> {
    await this.http.json('GET', '/language/translate/v2/languages?target=en');
    return { warnings: [] };
  }

  async translate(text: string, o: { source?: string; target: string; signal?: AbortSignal }) {
    const body = { q: text, target: o.target.split('-')[0], ...(o.source ? { source: o.source.split('-')[0] } : {}), format: 'text' };
    const r = await this.http.json<{ data?: { translations?: { translatedText: string; detectedSourceLanguage?: string }[] } }>('POST', '/language/translate/v2', body, { signal: o.signal });
    const t = r.data?.translations?.[0];
    return { text: decodeEntities(t?.translatedText ?? ''), detected: t?.detectedSourceLanguage, usage: { inputTokens: 0, outputTokens: 0, chars: text.length } };
  }

  async detect(text: string, candidates: string[]): Promise<{ lang: string; confidence: number }> {
    const r = await this.http.json<{ data?: { detections?: { language: string; confidence: number }[][] } }>('POST', '/language/translate/v2/detect', { q: text });
    const list = r.data?.detections?.[0] ?? [];
    const allowed = new Set(candidates.map((c) => c.split('-')[0]));
    const hit = list.find((d) => allowed.has(d.language)) ?? list[0];
    return hit ? { lang: hit.language, confidence: hit.confidence } : { lang: candidates[0] ?? 'en', confidence: 0 };
  }
}

function decodeEntities(s: string): string {
  return s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
