import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { DEFAULT_RING_POLICY, RingPolicyInput, ringPolicyFromDoc, ringPolicyToDoc, type RingPolicy, type RingPolicyDoc } from '../rtc/ring-model';
import type { PushSender } from '../rtc/contracts';
import type { RequestMeta } from './application.service';

/** Owner-set quotas and permissions per application (APP-03). A missing document means the safe defaults. */
export interface AppPolicyDoc {
  _id: string; // application id
  max_voice_accounts: number;
  max_concurrent_calls: number;
  calls_per_minute: number;
  requests_per_minute: number;
  allow_outbound: boolean;
  allowed_prefixes: string[];
  extension_range: { from: number; to: number } | null;
  /** Phase 9 incoming-call (ring session) settings; absent = defaults. */
  ring?: RingPolicyDoc;
  updated_at: Date;
  updated_by: string;
}

export interface Policy {
  maxVoiceAccounts: number;
  maxConcurrentCalls: number;
  callsPerMinute: number;
  requestsPerMinute: number;
  allowOutbound: boolean;
  allowedPrefixes: string[];
  extensionRange: { from: number; to: number } | null;
  ring: RingPolicy;
}

export const DEFAULT_POLICY: Policy = {
  maxVoiceAccounts: 0,
  maxConcurrentCalls: 0,
  callsPerMinute: 10,
  requestsPerMinute: 600,
  allowOutbound: false,
  allowedPrefixes: [],
  extensionRange: null,
  ring: { ...DEFAULT_RING_POLICY },
};

const ext = z.number().int().min(100).max(999_999);

export const PolicyInput = z
  .object({
    maxVoiceAccounts: z.number().int().min(0).max(10_000),
    maxConcurrentCalls: z.number().int().min(0).max(1000),
    callsPerMinute: z.number().int().min(1).max(600),
    requestsPerMinute: z.number().int().min(60).max(6000),
    allowOutbound: z.boolean(),
    allowedPrefixes: z.array(z.string().trim().regex(/^\+[1-9][0-9]{0,5}$/, 'prefix like +91 or +9180')).max(20),
    extensionRange: z
      .object({ from: ext, to: ext })
      .strict()
      .refine((r) => r.from <= r.to, 'the range start must not be above its end')
      .refine((r) => r.to - r.from + 1 <= 10_000, 'at most 10000 extensions')
      .nullable(),
    ring: RingPolicyInput.optional(),
  })
  .strict();
export type PolicyInput = z.infer<typeof PolicyInput>;

export class PolicyError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid',
    message: string,
    readonly fields: { path: string; message: string }[] = [],
  ) {
    super(message);
  }
}

export const policyView = (p: Policy) => ({ ...p });

const CACHE_MS = 10_000;

export class PolicyService {
  private readonly cache = new Map<string, { at: number; policy: Policy }>();

  private push: Pick<PushSender, 'configured'> | null = null;

  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
  ) {}

  /** Lets the policy refuse `directPush` while the application has no push credentials (wired once in the app context). */
  usePush(push: Pick<PushSender, 'configured'>) {
    this.push = push;
  }

  private col() {
    return this.store.col<AppPolicyDoc>('app_policies');
  }

  private static fromDoc(d: AppPolicyDoc | null): Policy {
    if (!d) return { ...DEFAULT_POLICY, allowedPrefixes: [], ring: { ...DEFAULT_RING_POLICY } };
    return {
      maxVoiceAccounts: d.max_voice_accounts,
      maxConcurrentCalls: d.max_concurrent_calls,
      callsPerMinute: d.calls_per_minute,
      requestsPerMinute: d.requests_per_minute,
      allowOutbound: d.allow_outbound,
      allowedPrefixes: d.allowed_prefixes,
      extensionRange: d.extension_range ?? null,
      ring: ringPolicyFromDoc(d.ring),
    };
  }

  /** Uncached read (services that enforce quotas inside a flow). */
  async get(appId: string): Promise<Policy> {
    return PolicyService.fromDoc(await this.col().findOne({ _id: appId }));
  }

  /** Cached for 10 s, invalidated on every change made through this process. Used per /v1 request. */
  async cached(appId: string): Promise<Policy> {
    const hit = this.cache.get(appId);
    const t = this.now().getTime();
    if (hit && t - hit.at < CACHE_MS) return hit.policy;
    const policy = await this.get(appId);
    this.cache.set(appId, { at: t, policy });
    if (this.cache.size > 5000) this.cache.clear();
    return policy;
  }

  invalidate(appId: string) {
    this.cache.delete(appId);
  }

  /** Every application's extension range (for "suggest a free range" and the overlap check). */
  async ranges(): Promise<{ appId: string; from: number; to: number }[]> {
    const docs = await this.col().find({ extension_range: { $ne: null } }).toArray();
    return docs.map((d) => ({ appId: d._id, from: d.extension_range!.from, to: d.extension_range!.to }));
  }

  async put(appId: string, raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<Policy> {
    const input = PolicyInput.parse(raw);
    if (input.extensionRange) {
      const { from, to } = input.extensionRange;
      const clash = (await this.ranges()).find((r) => r.appId !== appId && r.from <= to && from <= r.to);
      if (clash) {
        throw new PolicyError('invalid', 'extension range overlaps another application', [
          { path: 'extensionRange', message: `overlaps ${clash.from}-${clash.to} used by another application` },
        ]);
      }
    }
    const before = await this.get(appId);
    const ring: RingPolicy = { ...before.ring, ...(input.ring ?? {}) };
    if (ring.directPush && (input.ring?.directPush !== undefined || !before.ring.directPush)) {
      const configured = this.push ? await this.push.configured(appId).catch(() => ({ fcm: false, apns: false })) : { fcm: false, apns: false };
      if (!configured.fcm && !configured.apns) {
        throw new PolicyError('invalid', 'direct push needs push credentials: configure FCM or APNs for this application first', [{ path: 'ring.directPush', message: 'configure push credentials first' }]);
      }
    }
    const doc: AppPolicyDoc = {
      _id: appId,
      max_voice_accounts: input.maxVoiceAccounts,
      max_concurrent_calls: input.maxConcurrentCalls,
      calls_per_minute: input.callsPerMinute,
      requests_per_minute: input.requestsPerMinute,
      allow_outbound: input.allowOutbound,
      allowed_prefixes: [...new Set(input.allowedPrefixes)],
      extension_range: input.extensionRange,
      ring: ringPolicyToDoc(ring),
      updated_at: this.now(),
      updated_by: actorId,
    };
    await this.store.transaction(async (tx) => {
      await this.col().replaceOne({ _id: appId }, doc, { upsert: true, session: tx });
      await this.audit.append(
        {
          actorType: 'owner',
          actorId,
          action: 'app_policy.updated',
          result: 'success',
          ip: meta.ip,
          requestId: meta.requestId,
          targetType: 'application',
          targetId: appId,
          details: { before, after: PolicyService.fromDoc(doc) },
        },
        tx,
      );
    });
    this.invalidate(appId);
    return PolicyService.fromDoc(doc);
  }
}
