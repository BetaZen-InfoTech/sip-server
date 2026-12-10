import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import {
  BillingError,
  MAX_RULE_PREFIX,
  UNITS_FOR_KIND,
  USAGE_KINDS,
  type Direction,
  type QuantityUnit,
  type Rated,
  type RateCardDoc,
  type RateRule,
  type RateUnit,
  type UsageKind,
} from './model';
import { CURRENCY_CODES, MoneyError, formatMoney, formatRate, parseMoney, type Currency } from './money';
import { matchRule, rateAmount, type RateInput } from './rating';

/**
 * Rate cards (ADR-45). A card is a draft until activated; an active card is immutable and cannot
 * be back-dated, so changing a rate never rewrites history. Activating a card retires the card
 * that was active for the same (kind, scope) in the same transaction.
 */

const SCOPE_RE = /^(trunk:(\*|[a-z0-9][a-z0-9_-]{0,39})|app:(\*|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))$/;
const DEC = /^\d{1,13}(\.\d{1,6})?$/;
const decimal = z.string().trim().regex(DEC, 'a decimal number with at most 6 fraction digits');

export const RuleInput = z
  .object({
    id: z.string().trim().regex(/^[A-Za-z0-9_.-]{1,40}$/).optional(),
    usageKind: z.enum(USAGE_KINDS as unknown as [UsageKind, ...UsageKind[]]),
    direction: z.enum(['inbound', 'outbound', 'internal', 'any']),
    leg: z.enum(['trunk', 'endpoint', 'any']),
    prefix: z.string().trim().regex(/^(\+[0-9]{0,15})?$/, 'empty, or + followed by digits'),
    unit: z.enum(['minute', 'second', 'day', 'gb_month', 'call', 'k_tokens']),
    rate: decimal,
    connectFee: decimal.optional(),
  })
  .strict();
export type RuleInput = z.infer<typeof RuleInput>;

const Rounding = z.object({ incrementS: z.number().int().min(1).max(3600), minimumS: z.number().int().min(0).max(3600) }).strict();

export const CardInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    kind: z.enum(['cost', 'price']),
    scopeKey: z.string().trim().regex(SCOPE_RE, 'trunk:<name|*> for cost cards, app:<id|*> for price cards'),
    currency: z.enum(CURRENCY_CODES),
    rounding: Rounding.default({ incrementS: 1, minimumS: 0 }),
    rules: z.array(RuleInput).max(500),
    notes: z.string().max(500).default(''),
  })
  .strict();
export type CardInput = z.infer<typeof CardInput>;

export const CardPatch = z
  .object({ name: z.string().trim().min(1).max(80).optional(), scopeKey: CardInput.shape.scopeKey.optional(), currency: CardInput.shape.currency.optional(), rounding: Rounding.optional(), rules: z.array(RuleInput).max(500).optional(), notes: z.string().max(500).optional() })
  .strict();

export const ActivateInput = z.object({ effectiveFrom: z.string().datetime({ offset: true }).optional() }).strict();

export const SimulateInput = z
  .object({
    kind: z.enum(['cost', 'price']),
    scopeKey: CardInput.shape.scopeKey,
    usageKind: z.enum(USAGE_KINDS as unknown as [UsageKind, ...UsageKind[]]),
    direction: z.enum(['inbound', 'outbound', 'internal']).nullable().optional(),
    leg: z.enum(['trunk', 'endpoint']).nullable().optional(),
    number: z.string().regex(/^\+[0-9]{1,15}$/).nullable().optional(),
    quantity: z.number().min(0).max(1e13),
    at: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

export const ListCardsQuery = z.object({ kind: z.enum(['cost', 'price']).optional(), state: z.enum(['draft', 'active', 'retired']).optional() });

// ---------------------------------------------------------------------------- views

export interface RatedView {
  cardId: string;
  cardVersion: number;
  ruleId: string;
  currency: string;
  billableUnits: number;
  amountMicros: number;
  amount: string;
}

export const ratedView = (r: Rated | null): RatedView | null =>
  r ? { cardId: r.card_id, cardVersion: r.card_version, ruleId: r.rule_id, currency: r.currency, billableUnits: r.billable_units, amountMicros: r.amount_micros, amount: formatMoney(r.amount_micros, r.currency) } : null;

export interface RateCardView {
  id: string;
  name: string;
  kind: 'cost' | 'price';
  scopeKey: string;
  scopeLabel: string;
  currency: string;
  version: number;
  state: 'draft' | 'active' | 'retired';
  effectiveFrom: string | null;
  effectiveTo: string | null;
  rounding: { incrementS: number; minimumS: number };
  rules: { id: string; usageKind: string; direction: string; leg: string; prefix: string; unit: string; rateMicros: number; rate: string; connectFeeMicros: number; connectFee: string }[];
  notes: string;
  supersedesId: string | null;
  createdAt: string;
  activatedAt: string | null;
}

export const QUANTITY_UNIT: Record<UsageKind, QuantityUnit> = {
  call_leg: 'second',
  did_rental: 'day',
  recording_storage: 'byte_day',
  ai_tokens: 'token',
  ai_audio: 'second_audio',
  translation: 'second_audio',
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export class RateCardService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
  ) {}

  private col() {
    return this.store.col<RateCardDoc>('rate_cards');
  }

  private async scopeLabel(scopeKey: string): Promise<string> {
    if (scopeKey === 'trunk:*') return 'All trunks';
    if (scopeKey === 'app:*') return 'All applications';
    if (scopeKey.startsWith('trunk:')) return `Trunk ${scopeKey.slice(6)}`;
    const app = await this.store.col<{ name: string }>('applications').findOne({ _id: scopeKey.slice(4) as never });
    return `Application ${app?.name ?? scopeKey.slice(4, 12)}`;
  }

  async view(c: RateCardDoc): Promise<RateCardView> {
    return {
      id: c._id,
      name: c.name,
      kind: c.kind,
      scopeKey: c.scope_key,
      scopeLabel: await this.scopeLabel(c.scope_key),
      currency: c.currency,
      version: c.version,
      state: c.state,
      effectiveFrom: iso(c.effective_from),
      effectiveTo: iso(c.effective_to),
      rounding: { incrementS: c.rounding.increment_s, minimumS: c.rounding.minimum_s },
      rules: c.rules.map((r) => ({ id: r.id, usageKind: r.usage_kind, direction: r.direction, leg: r.leg, prefix: r.prefix, unit: r.unit, rateMicros: r.rate_micros, rate: formatRate(r.rate_micros), connectFeeMicros: r.connect_fee_micros, connectFee: formatRate(r.connect_fee_micros) })),
      notes: c.notes,
      supersedesId: c.supersedes_id,
      createdAt: c.created_at.toISOString(),
      activatedAt: iso(c.activated_at),
    };
  }

  // ------------------------------------------------------------------ validation

  private parse<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
    const r = schema.safeParse(raw ?? {});
    if (!r.success) throw new BillingError('validation_failed', 'the rate card is invalid', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
    return r.data;
  }

  /** Cross-field checks and conversion of decimal strings to micros. */
  private async buildRules(rules: RuleInput[]): Promise<RateRule[]> {
    const out: RateRule[] = [];
    const seen = new Set<string>();
    rules.forEach((r, i) => {
      const fail = (path: string, message: string): never => {
        throw new BillingError('validation_failed', 'the rate card is invalid', [{ path: `rules.${i}.${path}`, message }]);
      };
      const id = r.id ?? `r${i + 1}`;
      if (seen.has(id)) fail('id', 'rule ids must be unique');
      seen.add(id);
      if (!(UNITS_FOR_KIND[r.usageKind] as readonly RateUnit[]).includes(r.unit)) fail('unit', `${r.usageKind} is rated per ${UNITS_FOR_KIND[r.usageKind].join(' or ')}`);
      // Usage records keep only "+" and the first five digits of a number, never the full number.
      if (r.prefix.length > MAX_RULE_PREFIX) fail('prefix', `prefixes can be at most ${MAX_RULE_PREFIX} characters ("+" and 5 digits): full numbers are not stored`);
      if (r.prefix === '+') fail('prefix', 'a prefix needs at least one digit after "+"');
      try {
        out.push({ id, usage_kind: r.usageKind, direction: r.direction, leg: r.leg, prefix: r.prefix, unit: r.unit, rate_micros: parseMoney(r.rate), connect_fee_micros: parseMoney(r.connectFee ?? '0') });
      } catch (err) {
        if (err instanceof MoneyError) throw new BillingError('invalid_money', err.message, [{ path: `rules.${i}.rate`, message: err.message }]);
        throw err;
      }
    });
    return out;
  }

  private async checkScope(kind: 'cost' | 'price', scopeKey: string): Promise<void> {
    const fail = (message: string): never => {
      throw new BillingError('validation_failed', 'the rate card is invalid', [{ path: 'scopeKey', message }]);
    };
    if (kind === 'cost' && !scopeKey.startsWith('trunk:')) fail('cost cards are scoped to a trunk (trunk:<name> or trunk:*)');
    if (kind === 'price' && !scopeKey.startsWith('app:')) fail('price cards are scoped to an application (app:<id> or app:*)');
    if (/^trunk:[^*]/.test(scopeKey) && !(await this.store.col('sip_trunks').findOne({ name: scopeKey.slice(6) }))) fail('no such trunk');
    if (/^app:[^*]/.test(scopeKey) && !(await this.store.col('applications').findOne({ _id: scopeKey.slice(4) as never }))) fail('no such application');
  }

  // ------------------------------------------------------------------ reads

  async list(rawQuery: unknown): Promise<RateCardView[]> {
    const q = ListCardsQuery.parse(rawQuery ?? {});
    const rows = await this.col()
      .find({ ...(q.kind ? { kind: q.kind } : {}), ...(q.state ? { state: q.state } : {}) }, { sort: { kind: 1, name: 1, version: -1 }, limit: 200 })
      .toArray();
    return Promise.all(rows.map((r) => this.view(r)));
  }

  async getDoc(id: string): Promise<RateCardDoc> {
    const c = await this.col().findOne({ _id: id });
    if (!c) throw new BillingError('not_found', 'rate card not found');
    return c;
  }

  async get(id: string): Promise<RateCardView> {
    return this.view(await this.getDoc(id));
  }

  // ------------------------------------------------------------------ drafts

  async create(raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<RateCardView> {
    const input = this.parse(CardInput, raw);
    await this.checkScope(input.kind, input.scopeKey);
    const rules = await this.buildRules(input.rules);
    const last = await this.col().find({ kind: input.kind, name: input.name }, { sort: { version: -1 }, limit: 1 }).toArray();
    const doc: RateCardDoc = {
      _id: randomUUID(),
      name: input.name,
      kind: input.kind,
      scope_key: input.scopeKey,
      currency: input.currency,
      version: (last[0]?.version ?? 0) + 1,
      state: 'draft',
      effective_from: null,
      effective_to: null,
      rounding: { increment_s: input.rounding.incrementS, minimum_s: input.rounding.minimumS },
      rules,
      notes: input.notes,
      supersedes_id: null,
      created_at: this.now(),
      created_by: actorId,
      activated_at: null,
      activated_by: null,
    };
    await this.col().insertOne(doc);
    await this.log('billing.card.created', doc, actorId, meta, { kind: doc.kind, scope: doc.scope_key, version: doc.version });
    return this.view(doc);
  }

  async update(id: string, raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<RateCardView> {
    const patch = this.parse(CardPatch, raw);
    const cur = await this.getDoc(id);
    if (cur.state !== 'draft') throw new BillingError('card_not_draft', 'only a draft can be edited; clone the card to change an active one');
    const set: Partial<RateCardDoc> = {};
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.currency !== undefined) set.currency = patch.currency;
    if (patch.notes !== undefined) set.notes = patch.notes;
    if (patch.rounding) set.rounding = { increment_s: patch.rounding.incrementS, minimum_s: patch.rounding.minimumS };
    if (patch.scopeKey !== undefined) {
      await this.checkScope(cur.kind, patch.scopeKey);
      set.scope_key = patch.scopeKey;
    }
    if (patch.rules) set.rules = await this.buildRules(patch.rules);
    if (Object.keys(set).length) {
      try {
        const r = await this.col().updateOne({ _id: id, state: 'draft' }, { $set: set });
        if (!r.matchedCount) throw new BillingError('card_not_draft', 'only a draft can be edited');
      } catch (err) {
        if ((err as { code?: number }).code === 11000) throw new BillingError('validation_failed', 'a card with this name and version exists', [{ path: 'name', message: 'already used' }]);
        throw err;
      }
    }
    const doc = await this.getDoc(id);
    await this.log('billing.card.updated', doc, actorId, meta, { fields: Object.keys(set) });
    return this.view(doc);
  }

  async delete(id: string, actorId: string, meta: RequestMeta = {}): Promise<void> {
    const cur = await this.getDoc(id);
    if (cur.state !== 'draft') throw new BillingError('card_not_draft', 'only a draft can be deleted');
    const r = await this.col().deleteOne({ _id: id, state: 'draft' });
    if (!r.deletedCount) throw new BillingError('card_not_draft', 'only a draft can be deleted');
    await this.log('billing.card.deleted', cur, actorId, meta, {});
  }

  async clone(id: string, actorId: string, meta: RequestMeta = {}): Promise<RateCardView> {
    const src = await this.getDoc(id);
    const last = await this.col().find({ kind: src.kind, name: src.name }, { sort: { version: -1 }, limit: 1 }).toArray();
    const doc: RateCardDoc = { ...src, _id: randomUUID(), version: (last[0]?.version ?? src.version) + 1, state: 'draft', effective_from: null, effective_to: null, supersedes_id: src._id, created_at: this.now(), created_by: actorId, activated_at: null, activated_by: null };
    await this.col().insertOne(doc);
    await this.log('billing.card.cloned', doc, actorId, meta, { from: src._id, version: doc.version });
    return this.view(doc);
  }

  // ------------------------------------------------------------------ activation

  async activate(id: string, raw: unknown, actorId: string, meta: RequestMeta = {}): Promise<RateCardView> {
    const input = this.parse(ActivateInput, raw);
    const at = this.now();
    const from = input.effectiveFrom ? new Date(input.effectiveFrom) : at;
    if (from.getTime() < at.getTime() - 60_000) throw new BillingError('not_retroactive', 'a rate card cannot take effect in the past: past usage keeps the rates it was priced with');
    const replaced = await this.store.transaction(async (tx) => {
      const draft = await this.col().findOne({ _id: id }, { session: tx });
      if (!draft) throw new BillingError('not_found', 'rate card not found');
      if (draft.state !== 'draft') throw new BillingError('card_not_draft', 'only a draft can be activated');
      if (!draft.rules.length) throw new BillingError('validation_failed', 'the rate card has no rules', [{ path: 'rules', message: 'add at least one rule' }]);
      const active = await this.col().findOne({ kind: draft.kind, scope_key: draft.scope_key, state: 'active' }, { session: tx });
      if (active) {
        if (active.effective_from && from.getTime() < active.effective_from.getTime()) throw new BillingError('not_retroactive', 'the new card would start before the card it replaces');
        await this.col().updateOne({ _id: active._id }, { $set: { state: 'retired', effective_to: from } }, { session: tx });
      }
      await this.col().updateOne({ _id: id }, { $set: { state: 'active', effective_from: from, activated_at: at, activated_by: actorId, supersedes_id: draft.supersedes_id ?? active?._id ?? null } }, { session: tx });
      return active?._id ?? null;
    });
    const doc = await this.getDoc(id);
    await this.log('billing.card.activated', doc, actorId, meta, { effectiveFrom: from.toISOString(), replaced });
    return this.view(doc);
  }

  async retire(id: string, actorId: string, meta: RequestMeta = {}): Promise<RateCardView> {
    const cur = await this.getDoc(id);
    if (cur.state !== 'active') throw new BillingError('validation_failed', 'only an active card can be retired');
    const now = this.now();
    // A card that has not started yet never takes effect: end it at its own start.
    const to = cur.effective_from && cur.effective_from.getTime() > now.getTime() ? cur.effective_from : now;
    await this.col().updateOne({ _id: id, state: 'active' }, { $set: { state: 'retired', effective_to: to } });
    const doc = await this.getDoc(id);
    await this.log('billing.card.retired', doc, actorId, meta, {});
    return this.view(doc);
  }

  // ------------------------------------------------------------------ lookup and simulation

  /** The card in force at `at` for the first scope key that has one (specific first, then the wildcard). */
  async cardAt(kind: 'cost' | 'price', scopeKeys: string[], at: Date): Promise<RateCardDoc | null> {
    for (const key of scopeKeys) {
      const c = await this.col()
        .find({ kind, scope_key: key, state: { $in: ['active', 'retired'] }, effective_from: { $lte: at }, $or: [{ effective_to: null }, { effective_to: { $gt: at } }] }, { sort: { version: -1 }, limit: 1 })
        .toArray();
      if (c[0]) return c[0];
    }
    return null;
  }

  /** Rates one usage without writing anything. */
  async simulate(raw: unknown): Promise<{ rated: RatedView } | { unrated: true; reason: string }> {
    const q = this.parse(SimulateInput, raw);
    const at = q.at ? new Date(q.at) : this.now();
    const wildcard = q.scopeKey.startsWith('trunk:') ? 'trunk:*' : 'app:*';
    const card = await this.cardAt(q.kind, q.scopeKey === wildcard ? [wildcard] : [q.scopeKey, wildcard], at);
    if (!card) return { unrated: true, reason: 'no active rate card for this scope at that time' };
    const input: RateInput = { usageKind: q.usageKind, direction: (q.direction ?? null) as Direction | null, leg: q.leg ?? null, number: q.number ?? null, quantity: q.quantity, quantityUnit: QUANTITY_UNIT[q.usageKind], at };
    const rule = matchRule(card, input);
    if (!rule) return { unrated: true, reason: `card "${card.name}" v${card.version} has no rule for this usage` };
    const { billableUnits, amountMicros } = rateAmount(card, rule, input);
    return { rated: ratedView({ card_id: card._id, card_version: card.version, rule_id: rule.id, currency: card.currency as Currency, billable_units: billableUnits, amount_micros: amountMicros })! };
  }

  private async log(action: string, c: RateCardDoc, actorId: string, meta: RequestMeta, details: Record<string, unknown>) {
    await this.audit.append({ actorType: 'owner', actorId, action, targetType: 'rate_card', targetId: c._id, result: 'success', ip: meta.ip, requestId: meta.requestId, details: { name: c.name, ...details } });
  }
}
