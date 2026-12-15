import { createHash } from 'node:crypto';
import { type CallHandler, type ExecutionContext, Inject, Injectable, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { defer, lastValueFrom, type Observable } from 'rxjs';
import type { AppContext } from '../app-context';
import { isDuplicateKey } from '../database/mongo';
import { ApiError } from '../http/http-support';
import { APP_CONTEXT } from '../http/tokens';
import { canonicalJson } from '../security/audit-log';
import { IDEMPOTENT, type PublicRequest } from './guard';

export interface IdempotencyDoc {
  _id: string; // sha256(appId + ':' + key)
  app_id: string;
  method: string;
  path: string;
  request_hash: string;
  state: 'in_progress' | 'completed';
  status?: number;
  response?: unknown;
  secret_redacted?: boolean;
  /** The response was too large to store: a replay cannot return it. */
  response_omitted?: boolean;
  created_at: Date;
}

export const IDEMPOTENCY_HEADER = 'idempotency-key';
const KEY_RE = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_STORED_BYTES = 64 * 1024;
const ABANDONED_MS = 120_000;

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * Secrets in a response never reach the database: the SIP password becomes null and the flag
 * `secretRedacted` is set on replay. A client whose first response was lost calls /rotate.
 */
export function redactResponse(body: unknown): { body: unknown; redacted: boolean } {
  if (body && typeof body === 'object') {
    let out = body as Record<string, unknown>;
    let redacted = false;
    const sip = out.sip as { password?: unknown } | undefined;
    if (sip && typeof sip === 'object' && typeof sip.password === 'string') {
      out = { ...out, sip: { ...sip, password: null } };
      redacted = true;
    }
    // Defense in depth (Phase 9): the routes that return a join token or TURN credentials are not idempotent, but if one ever is, those never reach the database.
    const join = out.join as { token?: unknown } | undefined;
    if (join && typeof join === 'object' && typeof join.token === 'string') {
      out = { ...out, join: { ...join, token: null } };
      redacted = true;
    }
    if (Array.isArray(out.iceServers)) {
      out = { ...out, iceServers: (out.iceServers as Array<Record<string, unknown>>).map((s) => (s && typeof s === 'object' && 'credential' in s ? { ...s, credential: null, username: null } : s)) };
      redacted = true;
    }
    if (redacted) return { body: out, redacted: true };
  }
  return { body, redacted: false };
}

/**
 * `Idempotency-Key` on idempotent POSTs (blueprint §19). The first request with a key runs; a repeat
 * with the same key and the same request replays the stored response; a different request with the
 * same key is refused; a repeat while the first is still running gets 409 + Retry-After.
 * A request that fails is forgotten, so the client can retry with the same key.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    @Inject(APP_CONTEXT) private readonly ctx: AppContext,
    private readonly reflector: Reflector,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const enabled = this.reflector.get<boolean | undefined>(IDEMPOTENT, context.getHandler());
    const req = context.switchToHttp().getRequest<PublicRequest>();
    const rawKey = req.get(IDEMPOTENCY_HEADER);
    if (!enabled || req.method !== 'POST' || rawKey === undefined) return next.handle();
    return defer(() => this.run(context, next, rawKey));
  }

  private async run(context: ExecutionContext, next: CallHandler, key: string): Promise<unknown> {
    const req = context.switchToHttp().getRequest<PublicRequest>();
    const res = context.switchToHttp().getResponse<Response>();
    if (!KEY_RE.test(key)) {
      throw new ApiError(422, 'validation_failed', 'Idempotency-Key must be 8-128 characters of letters, digits, - and _', { fields: [{ path: 'Idempotency-Key', message: 'invalid' }] });
    }
    const appId = req.application!.app._id;
    const col = this.ctx.store.col<IdempotencyDoc>('idempotency_keys');
    const id = sha256(`${appId}:${key}`);
    const path = req.path;
    // The token's binding is part of the request: a differently bound token must never replay another binding's stored response.
    // An unbound token keeps the 0.8.5 hash, so a retry that crosses the upgrade restart still replays its stored response.
    const binding = req.application?.binding ?? null;
    const requestHash = sha256(`${req.method} ${path} ${canonicalJson(req.body ?? {})}${binding ? ` ${canonicalJson(binding)}` : ''}`);
    const createdAt = this.ctx.now();
    try {
      await col.insertOne({ _id: id, app_id: appId, method: req.method, path, request_hash: requestHash, state: 'in_progress', created_at: createdAt });
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
      const row = await col.findOne({ _id: id, app_id: appId });
      if (!row) throw new ApiError(409, 'idempotency_in_progress', 'a request with this Idempotency-Key is in progress', {});
      if (row.request_hash !== requestHash) throw new ApiError(422, 'idempotency_key_reused', 'this Idempotency-Key was used with a different request');
      if (row.state === 'in_progress') {
        // A crashed process leaves its marker behind: after two minutes it is treated as abandoned.
        if (this.ctx.now().getTime() - row.created_at.getTime() > ABANDONED_MS) {
          const gone = await col.deleteOne({ _id: id, state: 'in_progress', created_at: row.created_at });
          if (gone.deletedCount === 1) return this.run(context, next, key);
        }
        res.setHeader('Retry-After', '1');
        throw new ApiError(409, 'idempotency_in_progress', 'a request with this Idempotency-Key is still being processed');
      }
      res.setHeader('Idempotent-Replayed', 'true');
      if (row.response_omitted) throw new ApiError(409, 'idempotent_response_unavailable', 'the original request completed, but its response was too large to store; read the resource instead of retrying');
      const stored = row.response;
      if (row.secret_redacted && stored && typeof stored === 'object') return { ...(stored as object), secretRedacted: true };
      return stored;
    }

    let result: unknown;
    try {
      result = await lastValueFrom(next.handle(), { defaultValue: undefined });
    } catch (err) {
      await col.deleteOne({ _id: id, app_id: appId, state: 'in_progress', created_at: createdAt }).catch(() => undefined);
      throw err;
    }
    const { body, redacted } = redactResponse(result ?? null);
    const status = res.statusCode && res.statusCode !== 200 ? res.statusCode : undefined;
    // Fenced on the marker this run wrote: a run whose marker was taken over writes nothing.
    const fence = { _id: id, app_id: appId, state: 'in_progress' as const, created_at: createdAt };
    if (Buffer.byteLength(JSON.stringify(body ?? null), 'utf8') > MAX_STORED_BYTES) {
      await col.updateOne(fence, { $set: { state: 'completed', ...(status ? { status } : {}), response: null, response_omitted: true, secret_redacted: false } });
    } else {
      await col.updateOne(fence, { $set: { state: 'completed', ...(status ? { status } : {}), response: body, secret_redacted: redacted } });
    }
    return result;
  }
}
