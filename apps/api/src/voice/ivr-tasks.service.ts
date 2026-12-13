import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signWebhook, type WebhookEndpointDoc } from '../apps/webhook.service';
import { safePost, type SafePostOptions } from '../apps/safe-https';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import type { SecretVault } from '../security/secret-vault';
import { E164_STRICT, type ManagedCallInfo } from './contracts';

/**
 * Work of the IVR nodes that leaves the call (AI-01): the signed `api_tool` request to the application's
 * registered endpoint and the stored `callback` request. Both are called from the call's own chain and
 * never throw: a failure is a value the flow handles through the node's `onFailure`.
 */

export const TOOL_EVENT = 'ivr.tool';
export const MAX_TOOL_BODY = 8 * 1024;
const MAX_VALUE = 64;

/** What the application answers: `{"variables": {"<name>": "<short text>"}}` and nothing else. */
const ToolResponse = z.object({ variables: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])) }).strict();

export interface ToolRequest {
  flowId: string;
  node: string;
  endpointId: string;
  tool: string;
  params: Record<string, string>;
  outputs: string[];
  timeoutSec: number;
  lang: string;
}
export interface ToolResult {
  ok: boolean;
  vars?: Record<string, string>;
  /** Why it failed (never contains parameter or response values). */
  reason?: string;
}

export interface IvrCallbackDoc {
  _id: string;
  session_id: string;
  flow_id: string;
  node: string;
  app_id: string | null;
  tenant_id: string | null;
  number: string;
  did: string | null;
  language: string | null;
  state: 'pending' | 'done' | 'cancelled';
  due_at: Date;
  created_at: Date;
}

export interface IvrCallbackView {
  id: string;
  sessionId: string;
  flowId: string;
  node: string;
  appId: string | null;
  number: string;
  did: string | null;
  state: IvrCallbackDoc['state'];
  dueAt: string;
  createdAt: string;
}

export class IvrTasksService {
  constructor(
    private readonly store: Store,
    private readonly vault: SecretVault,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
    /** Tests only: loopback receiver with a private CA. */
    private readonly testing?: SafePostOptions['testing'],
  ) {}

  private async auditTool(info: ManagedCallInfo, req: ToolRequest, result: 'success' | 'failure' | 'denied', details: Record<string, unknown>): Promise<void> {
    await this.audit
      .append({
        actorType: 'system',
        actorId: 'voice',
        action: 'ivr.tool.called',
        targetType: 'ivr_flow',
        targetId: req.flowId,
        result,
        // Parameter names and values and the response body are never written: only the outcome.
        details: { sessionId: info.sessionId, appId: info.appId, node: req.node, tool: req.tool, endpointId: req.endpointId, ...details },
      })
      .catch(() => undefined);
  }

  async callTool(info: ManagedCallInfo, req: ToolRequest): Promise<ToolResult> {
    const fail = async (reason: string, result: 'failure' | 'denied' = 'failure', extra: Record<string, unknown> = {}): Promise<ToolResult> => {
      await this.auditTool(info, req, result, { reason, ...extra });
      return { ok: false, reason };
    };
    // A flow of the owner has no registered endpoint: only an application flow calls tools, and only its own endpoints.
    if (!info.appId) return fail('not_application_call', 'denied');
    const endpoint = await this.store.col<WebhookEndpointDoc>('webhook_endpoints').findOne({ _id: req.endpointId, app_id: info.appId, enabled: true });
    if (!endpoint) return fail('endpoint_not_found', 'denied');
    const secret = await this.vault.getById(endpoint.secret_id).catch(() => null);
    if (!secret) return fail('secret_missing');
    const at = this.now();
    const ts = Math.floor(at.getTime() / 1000);
    const body = JSON.stringify({
      event: TOOL_EVENT,
      id: randomUUID(),
      timestamp: at.toISOString(),
      tool: req.tool,
      callId: info.sessionId,
      flowId: req.flowId,
      node: req.node,
      caller: info.from,
      did: info.did,
      language: req.lang,
      tenantId: info.tenantId,
      params: req.params,
    });
    if (Buffer.byteLength(body) > MAX_TOOL_BODY) return fail('request_too_large');
    const res = await safePost(endpoint.url, body, {
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'BetaZen-SIP-Webhooks/1',
        'X-BetaZen-Event': TOOL_EVENT,
        [TIMESTAMP_HEADER]: String(ts),
        [SIGNATURE_HEADER]: signWebhook(secret, ts, body),
      },
      timeoutMs: Math.max(1, Math.min(10, req.timeoutSec)) * 1000,
      totalTimeoutMs: Math.max(1, Math.min(10, req.timeoutSec)) * 1000,
      ...(this.testing ? { testing: this.testing } : {}),
    });
    const meta = { status: res.status, durationMs: res.durationMs };
    if (res.blocked) return fail('blocked_address', 'denied', meta);
    if (!res.ok) return fail(res.error ? 'http_error' : 'failed', 'failure', meta);
    let parsed: z.infer<typeof ToolResponse>;
    try {
      parsed = ToolResponse.parse(JSON.parse(res.snippet));
    } catch {
      return fail('bad_response', 'failure', meta); // not JSON, wrong shape, or longer than the 512 characters read
    }
    const vars: Record<string, string> = {};
    for (const name of req.outputs) {
      const raw = parsed.variables[name];
      const v = raw === undefined ? undefined : String(raw);
      if (v === undefined || v.length > MAX_VALUE || /[\u0000-\u001f]/.test(v)) return fail('bad_response', 'failure', meta);
      vars[name] = v;
    }
    await this.auditTool(info, req, 'success', meta);
    return { ok: true, vars };
  }

  /** Stores one call-back request for the number the caller is calling from. */
  async requestCallback(info: ManagedCallInfo, req: { flowId: string; node: string; delayMinutes: number; lang: string }, out?: { replayed?: boolean }): Promise<IvrCallbackDoc | null> {
    if (!E164_STRICT.test(info.from)) return null; // an extension or a hidden number cannot be called back
    const at = this.now();
    const doc: IvrCallbackDoc = {
      _id: `${info.sessionId}:${req.node}`,
      session_id: info.sessionId,
      flow_id: req.flowId,
      node: req.node,
      app_id: info.appId,
      tenant_id: info.tenantId,
      number: info.from,
      did: info.did,
      language: req.lang || null,
      state: 'pending',
      due_at: new Date(at.getTime() + req.delayMinutes * 60_000),
      created_at: at,
    };
    try {
      await this.store.col<IvrCallbackDoc>('ivr_callbacks').insertOne(doc);
    } catch (err) {
      if (!isDuplicateKey(err)) throw err;
      if (out) out.replayed = true;
      return (await this.store.col<IvrCallbackDoc>('ivr_callbacks').findOne({ _id: doc._id })) ?? doc; // the same step replayed: one request
    }
    await this.audit
      .append({ actorType: 'system', actorId: 'voice', action: 'ivr.callback.requested', targetType: 'ivr_flow', targetId: req.flowId, result: 'success', details: { sessionId: info.sessionId, appId: info.appId, node: req.node, dueAt: doc.due_at.toISOString() } })
      .catch(() => undefined);
    return doc;
  }

  /** Call-back requests, newest due first (the panel's list). */
  async list(o: { appId?: string | null; flowId?: string; state?: IvrCallbackDoc['state']; limit: number }): Promise<IvrCallbackDoc[]> {
    const filter = { ...(o.appId !== undefined ? { app_id: o.appId } : {}), ...(o.flowId ? { flow_id: o.flowId } : {}), ...(o.state ? { state: o.state } : {}) };
    return this.store.col<IvrCallbackDoc>('ivr_callbacks').find(filter, { sort: { due_at: 1 }, limit: o.limit }).toArray();
  }

  async view(o: { appId?: string | null; flowId?: string; state?: IvrCallbackDoc['state']; limit: number }): Promise<IvrCallbackView[]> {
    return (await this.list(o)).map((c) => ({ id: c._id, sessionId: c.session_id, flowId: c.flow_id, node: c.node, appId: c.app_id, number: c.number, did: c.did, state: c.state, dueAt: c.due_at.toISOString(), createdAt: c.created_at.toISOString() }));
  }
}
