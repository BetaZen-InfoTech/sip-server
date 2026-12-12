import { All, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AppContext } from '../app-context';
import { APP_CONTEXT } from '../http/tokens';
import { MetaError } from '../integrations/meta/model';

const HOOK_KEY_RE = /^[A-Za-z0-9_-]{32,64}$/;

/**
 * Meta's webhook endpoint (Phase 11, ADR-53). Unauthenticated by design: Meta cannot send our tokens. The
 * hook key in the URL selects the connection, the verify token (GET) and the HMAC signature over the raw
 * bytes (POST) prove the caller. Every failure answers a bare status, never a reason.
 */
@Controller('integrations/meta/webhook')
export class MetaWebhookController {
  constructor(@Inject(APP_CONTEXT) private readonly ctx: AppContext) {}

  @Get(':hookKey')
  async handshake(@Param('hookKey') hookKey: string, @Query() q: Record<string, unknown>, @Res() res: Response) {
    const s = (v: unknown) => (typeof v === 'string' ? v : undefined);
    if (!HOOK_KEY_RE.test(hookKey)) return res.status(404).type('text/plain').send('not found');
    try {
      const challenge = await this.ctx.meta.webhooks.handshake(hookKey, { mode: s(q['hub.mode']), token: s(q['hub.verify_token']), challenge: s(q['hub.challenge']) });
      return res.status(200).type('text/plain').send(challenge);
    } catch (err) {
      if (err instanceof MetaError) return res.status(403).type('text/plain').send('forbidden');
      throw err;
    }
  }

  @Post(':hookKey')
  @HttpCode(200)
  async deliver(@Param('hookKey') hookKey: string, @Headers('x-hub-signature-256') signature: string | undefined, @Req() req: Request, @Res() res: Response) {
    if (!HOOK_KEY_RE.test(hookKey)) return res.status(404).type('text/plain').send('not found');
    const raw = Buffer.isBuffer(req.body) ? req.body : null;
    if (!raw || raw.length === 0) return res.status(400).type('text/plain').send('bad request');
    try {
      await this.ctx.meta.webhooks.receive(hookKey, raw, signature, 'webhook');
      return res.status(200).type('text/plain').send('ok');
    } catch (err) {
      if (err instanceof MetaError) {
        const status = err.status === 401 ? 401 : err.status === 404 ? 404 : err.status === 422 ? 400 : 503;
        return res.status(status).type('text/plain').send(status === 503 ? 'retry' : 'rejected');
      }
      throw err;
    }
  }

  /** Anything else on this path is not a Meta call. */
  @All(':hookKey')
  other(@Res() res: Response) {
    return res.status(405).type('text/plain').send('method not allowed');
  }
}
