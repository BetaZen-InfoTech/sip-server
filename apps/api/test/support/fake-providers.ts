import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { localCert } from './local-cert';

export interface FakeRequest { method: string; url: string; headers: IncomingMessage['headers']; body: Buffer }
export type FakeHandler = (req: FakeRequest, res: ServerResponse) => boolean | void;

/** HTTPS fake of provider origins on 127.0.0.1 (the test certificate is the CA). Default routes behave like OpenAI. */
export class FakeProviders {
  server!: Server;
  origin = '';
  ca = '';
  requests: FakeRequest[] = [];
  /** Key the fake accepts; any other bearer answers 401. */
  acceptKey = 'sk-test-not-a-key';
  /** Extra handlers tried first. */
  handlers: FakeHandler[] = [];
  models = ['gpt-4o-mini', 'gpt-4o-mini-tts', 'gpt-4o-mini-transcribe'];
  replyText = 'Hello from the fake model.';

  static available(): boolean {
    return localCert() !== null;
  }

  async start(): Promise<void> {
    const c = localCert();
    if (!c) throw new Error('openssl is not available');
    this.ca = c.cert;
    this.server = createServer({ key: c.key, cert: c.cert }, (req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (d: Buffer) => chunks.push(d));
      req.on('end', () => {
        const fr: FakeRequest = { method: req.method ?? 'GET', url: req.url ?? '/', headers: req.headers, body: Buffer.concat(chunks) };
        this.requests.push(fr);
        for (const h of this.handlers) if (h(fr, res)) return;
        this.route(fr, res);
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.origin = `https://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  private route(r: FakeRequest, res: ServerResponse): void {
    if (r.headers.authorization !== `Bearer ${this.acceptKey}`) {
      res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":{"message":"bad key"}}');
      return;
    }
    if (r.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: this.models.map((id) => ({ id })) }));
    } else if (r.url === '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const words = this.replyText.split(' ');
      for (const w of words) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `${w} ` } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: words.length } })}\n\n`);
      res.end('data: [DONE]\n\n');
    } else if (r.url === '/v1/audio/speech') {
      const pcm = Buffer.alloc(24000 * 2 * 0.5); // 0.5 s of 24 kHz s16le tone
      for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / 24000) * 8000), i * 2);
      res.writeHead(200, { 'content-type': 'audio/pcm' }).end(pcm);
    } else if (r.url === '/v1/audio/transcriptions') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: 'hello there', language: 'en' }));
    } else {
      res.writeHead(404).end('{}');
    }
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => this.server.close(() => r()));
  }
}
