import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { AppContext } from '../../app-context';
import { RateLimiter } from '../../http/http-support';
import { DOCS_BASIC_USER, verifyDocsPassword } from '../admin-views';

/**
 * Public Bizenly documentation portal: `/docs/bizenly[/<page>]`, `/docs/bizenly/search-index.json`.
 * Mounted by the public app before Nest (outside the `v1` prefix). Contract-only content: no account data, no secrets.
 * The owner option `docs_access: basic` (per Bizenly application, entitlements) puts HTTP Basic auth in front.
 */

const MODE_TTL_MS = 10_000;
const FAIL_LIMIT = 10;
const FAIL_WINDOW_MS = 15 * 60_000;

interface AuthMode {
  basic: boolean;
  hashes: string[];
  at: number;
}

function sha(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest();
}

/** Constant-time string equality (hash both sides, so lengths never leak). */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha(a), sha(b));
}

export function cspFor(nonce: string): string {
  return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}

export function createDocsPortal(ctx: AppContext): express.Router {
  const router = express.Router();
  const general = new RateLimiter(240, 60_000);
  const failures = new Map<string, { count: number; resetAt: number }>();
  let mode: AuthMode | null = null;

  async function authMode(): Promise<AuthMode> {
    const now = ctx.now().getTime();
    if (mode && now - mode.at < MODE_TTL_MS) return mode;
    const ents = await ctx.store.col<{ _id: string; docs_access?: string }>('app_entitlements').find({ docs_access: 'basic' } as never, { projection: { _id: 1 } }).toArray();
    let hashes: string[] = [];
    if (ents.length) {
      const states = await ctx.store.col<{ _id: string; docs_basic_hash?: string | null }>('integration_state').find({ _id: { $in: ents.map((e) => e._id) } } as never, { projection: { docs_basic_hash: 1 } }).toArray();
      hashes = states.map((s) => s.docs_basic_hash).filter((h): h is string => typeof h === 'string' && h !== '');
    }
    mode = { basic: ents.length > 0, hashes, at: now };
    return mode;
  }

  function failed(ip: string): void {
    const now = ctx.now().getTime();
    const f = failures.get(ip);
    if (!f || f.resetAt <= now) {
      if (failures.size > 5000) for (const [k, v] of failures) if (v.resetAt <= now) failures.delete(k);
      failures.set(ip, { count: 1, resetAt: now + FAIL_WINDOW_MS });
    } else f.count++;
  }
  const blocked = (ip: string): number => {
    const f = failures.get(ip);
    const now = ctx.now().getTime();
    return f && f.resetAt > now && f.count >= FAIL_LIMIT ? Math.ceil((f.resetAt - now) / 1000) : 0;
  };

  function baseHeaders(res: Response, nonce: string, cache: string): void {
    res.setHeader('Content-Security-Policy', cspFor(nonce));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cache-Control', cache);
    res.setHeader('X-Robots-Tag', 'noindex');
  }

  function plain(res: Response, status: number, text: string, extra: Record<string, string> = {}): void {
    const nonce = randomBytes(16).toString('base64');
    baseHeaders(res, nonce, 'no-store');
    for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
    res.status(status).type('text/plain; charset=utf-8').send(text);
  }

  router.use(async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') return plain(res, 405, 'method not allowed', { Allow: 'GET, HEAD' });
      const ip = req.ip ?? 'unknown';
      const wait = general.check(`docs:${ip}`);
      if (wait > 0) return plain(res, 429, 'too many requests', { 'Retry-After': String(wait) });
      const m = await authMode();
      (res.locals as { docsBasic?: boolean }).docsBasic = m.basic;
      if (!m.basic) return next();
      const lock = blocked(ip);
      if (lock > 0) return plain(res, 429, 'too many failed attempts', { 'Retry-After': String(lock) });
      const challenge = { 'WWW-Authenticate': 'Basic realm="Bizenly integration documentation", charset="UTF-8"' };
      const header = /^Basic ([A-Za-z0-9+/=]{1,600})$/.exec(req.get('authorization') ?? '');
      if (!header) return plain(res, 401, 'authentication required', challenge);
      const decoded = Buffer.from(header[1]!, 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      const user = i < 0 ? '' : decoded.slice(0, i);
      const pass = i < 0 ? '' : decoded.slice(i + 1);
      // Always evaluate both the user name and every stored hash (fail closed when none is set).
      let ok = safeEqual(user, DOCS_BASIC_USER);
      let passOk = false;
      for (const h of m.hashes) if (verifyDocsPassword(pass, h)) passOk = true;
      ok = ok && passOk;
      if (!ok) {
        failed(ip);
        return plain(res, 401, 'authentication required', challenge);
      }
      return next();
    } catch (err) {
      return next(err);
    }
  });

  router.get('/search-index.json', (_req, res) => {
    const nonce = randomBytes(16).toString('base64');
    const basic = (res.locals as { docsBasic?: boolean }).docsBasic === true;
    baseHeaders(res, nonce, basic ? 'private, no-store' : 'public, max-age=300');
    res.type('application/json; charset=utf-8').send(JSON.stringify(ctx.bz.docs.searchIndex()));
  });

  router.get(/^\/?([a-z][a-z-]{1,40})?\/?$/, (req, res) => {
    const name = (req.params as unknown as string[])[0] || 'index';
    const nonce = randomBytes(16).toString('base64');
    const html = ctx.bz.docs.renderPage(name, nonce);
    if (html === null) return plain(res, 404, 'documentation page not found');
    const basic = (res.locals as { docsBasic?: boolean }).docsBasic === true;
    baseHeaders(res, nonce, basic ? 'private, no-store' : 'public, max-age=300');
    res.type('text/html; charset=utf-8').send(html);
  });

  router.use((_req, res) => plain(res, 404, 'not found'));
  return router;
}
