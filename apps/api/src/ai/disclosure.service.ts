import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Store } from '../database/mongo';
import type { RequestMeta } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { LANG_RE } from '../voice/contracts';
import { aiCol, isDup } from './db';
import { AiError } from './errors';

/**
 * Phase 13 (ADR-65): owner-approved AI disclosure templates. An application's AI agent may only speak a disclosure
 * text the owner has approved (an approved template is frozen; changing it means a new version). Nothing here is
 * legal advice: the seeded template is a draft the owner must read and approve.
 */

export interface DisclosureTemplateDoc {
  _id: string;
  name: string;
  version: number;
  state: 'draft' | 'approved' | 'retired';
  texts: Record<string, string>;
  created_at: Date;
  created_by: string;
  approved_at: Date | null;
  approved_by: string | null;
  retired_at: Date | null;
  updated_at: Date;
}

export interface DisclosureTemplateView {
  id: string;
  name: string;
  version: number;
  state: DisclosureTemplateDoc['state'];
  texts: Record<string, string>;
  languages: string[];
  createdAt: string;
  createdBy: string;
  approvedAt: string | null;
  approvedBy: string | null;
  retiredAt: string | null;
  updatedAt: string;
}

export const SETTING_DISCLOSURE = 'ai.disclosure';
export interface DisclosureSettings { requireTemplateForApps: boolean }
export const DEFAULT_DISCLOSURE_SETTINGS: DisclosureSettings = { requireTemplateForApps: true };

const lang = z.string().regex(LANG_RE, 'a language code like en, hi, bn or en-IN');
const text300 = z.string().trim().min(1).max(300);
const texts = z.record(lang, text300).refine((r) => Object.keys(r).length >= 1 && Object.keys(r).length <= 10, 'between 1 and 10 languages');
export const TemplateCreateInput = z.object({ name: z.string().trim().min(1).max(80), texts }).strict();
export const TemplateUpdateInput = z.object({ name: z.string().trim().min(1).max(80).optional(), texts: texts.optional() }).strict();
export const DisclosureSettingsInput = z.object({ requireTemplateForApps: z.boolean() }).strict();

const MAX_TEMPLATES = 200;

function zerr(e: z.ZodError): AiError {
  return new AiError('validation_failed', e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
}

export class DisclosureService {
  constructor(
    private readonly store: Store,
    private readonly audit: AuditLog,
    private readonly now: () => Date,
  ) {}

  private col() {
    return aiCol<DisclosureTemplateDoc>(this.store, 'ai_disclosure_templates');
  }

  static view(d: DisclosureTemplateDoc): DisclosureTemplateView {
    return {
      id: d._id,
      name: d.name,
      version: d.version,
      state: d.state,
      texts: d.texts,
      languages: Object.keys(d.texts).sort(),
      createdAt: d.created_at.toISOString(),
      createdBy: d.created_by,
      approvedAt: d.approved_at ? d.approved_at.toISOString() : null,
      approvedBy: d.approved_by,
      retiredAt: d.retired_at ? d.retired_at.toISOString() : null,
      updatedAt: d.updated_at.toISOString(),
    };
  }

  private async doc(id: string): Promise<DisclosureTemplateDoc> {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new AiError('not_found', 'template not found');
    const d = await this.col().findOne({ _id: id });
    if (!d) throw new AiError('not_found', 'template not found');
    return d;
  }

  private async record(action: string, actor: string, meta: RequestMeta, d: DisclosureTemplateDoc): Promise<void> {
    // Only languages and lengths are audited, never the full text.
    await this.audit.append({
      actorType: 'owner',
      actorId: actor,
      action: `ai.disclosure_template.${action}`,
      targetType: 'ai_disclosure_template',
      targetId: d._id,
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      details: { name: d.name, version: d.version, state: d.state, languages: Object.fromEntries(Object.entries(d.texts).map(([l, t]) => [l, t.length])) },
    });
  }

  async list(state?: DisclosureTemplateDoc['state']): Promise<DisclosureTemplateView[]> {
    const docs = await this.col().find(state ? { state } : {}, { sort: { name: 1, version: -1 }, limit: 500 }).toArray();
    return docs.map(DisclosureService.view);
  }

  async get(id: string): Promise<DisclosureTemplateView> {
    return DisclosureService.view(await this.doc(id));
  }

  async create(raw: unknown, actor: string, meta: RequestMeta = {}): Promise<DisclosureTemplateView> {
    const p = TemplateCreateInput.safeParse(raw);
    if (!p.success) throw zerr(p.error);
    if ((await this.col().countDocuments({})) >= MAX_TEMPLATES) throw new AiError('conflict', 'the limit of 200 templates is reached');
    if (await this.col().findOne({ name: p.data.name })) throw new AiError('conflict', 'a template with this name exists; create a new version of it instead');
    const now = this.now();
    const d: DisclosureTemplateDoc = { _id: randomUUID(), name: p.data.name, version: 1, state: 'draft', texts: p.data.texts, created_at: now, created_by: actor, approved_at: null, approved_by: null, retired_at: null, updated_at: now };
    try {
      await this.col().insertOne(d);
    } catch (e) {
      if (isDup(e)) throw new AiError('conflict', 'a template with this name exists');
      throw e;
    }
    await this.record('created', actor, meta, d);
    return DisclosureService.view(d);
  }

  async update(id: string, raw: unknown, actor: string, meta: RequestMeta = {}): Promise<DisclosureTemplateView> {
    const p = TemplateUpdateInput.safeParse(raw);
    if (!p.success) throw zerr(p.error);
    const cur = await this.doc(id);
    if (cur.state !== 'draft') throw new AiError('conflict', 'only a draft can be edited; create a new version of an approved template');
    const set: Partial<DisclosureTemplateDoc> = { updated_at: this.now() };
    if (p.data.name !== undefined && p.data.name !== cur.name) {
      if (cur.version !== 1 || (await this.col().findOne({ name: p.data.name }))) throw new AiError('conflict', 'a template with this name exists');
      set.name = p.data.name;
    }
    if (p.data.texts) set.texts = p.data.texts;
    const r = await this.col().findOneAndUpdate({ _id: id, state: 'draft' }, { $set: set }, { returnDocument: 'after' });
    if (!r) throw new AiError('conflict', 'the template is no longer a draft');
    await this.record('updated', actor, meta, r);
    return DisclosureService.view(r);
  }

  /** Approving freezes the texts. The controller demands step-up. */
  async approve(id: string, actor: string, meta: RequestMeta = {}): Promise<DisclosureTemplateView> {
    const now = this.now();
    const r = await this.col().findOneAndUpdate({ _id: id, state: 'draft' }, { $set: { state: 'approved', approved_at: now, approved_by: actor, updated_at: now } }, { returnDocument: 'after' });
    if (!r) {
      await this.doc(id);
      throw new AiError('conflict', 'only a draft can be approved');
    }
    await this.record('approved', actor, meta, r);
    return DisclosureService.view(r);
  }

  async newVersion(id: string, actor: string, meta: RequestMeta = {}): Promise<DisclosureTemplateView> {
    const cur = await this.doc(id);
    if (cur.state === 'draft') throw new AiError('conflict', 'this template is already a draft');
    const latest = await this.col().find({ name: cur.name }, { sort: { version: -1 }, limit: 1 }).next();
    if (latest && latest.state === 'draft') throw new AiError('conflict', `version ${latest.version} of this template is already a draft`);
    const now = this.now();
    const d: DisclosureTemplateDoc = { _id: randomUUID(), name: cur.name, version: (latest?.version ?? cur.version) + 1, state: 'draft', texts: { ...cur.texts }, created_at: now, created_by: actor, approved_at: null, approved_by: null, retired_at: null, updated_at: now };
    try {
      await this.col().insertOne(d);
    } catch (e) {
      if (isDup(e)) throw new AiError('conflict', 'another version was created at the same time; retry');
      throw e;
    }
    await this.record('version_created', actor, meta, d);
    return DisclosureService.view(d);
  }

  /** Retiring blocks new publishes with the template; versions that are already published keep working. */
  async retire(id: string, actor: string, meta: RequestMeta = {}): Promise<DisclosureTemplateView> {
    const now = this.now();
    const r = await this.col().findOneAndUpdate({ _id: id, state: 'approved' }, { $set: { state: 'retired', retired_at: now, updated_at: now } }, { returnDocument: 'after' });
    if (!r) {
      await this.doc(id);
      throw new AiError('conflict', 'only an approved template can be retired');
    }
    await this.record('retired', actor, meta, r);
    return DisclosureService.view(r);
  }

  // ------------------------------------------------------------------ use by agents

  async findApproved(id: string): Promise<DisclosureTemplateDoc | null> {
    if (!/^[0-9a-f-]{36}$/.test(id)) return null;
    const d = await this.col().findOne({ _id: id, state: 'approved' });
    return d ?? null;
  }

  /** An approved template whose text equals every given text (so a free-text disclosure that is word for word approved is accepted). */
  async approvedMatching(given: Record<string, string>): Promise<DisclosureTemplateDoc | null> {
    const langs = Object.keys(given);
    if (langs.length === 0) return null;
    const approved = await this.col().find({ state: 'approved' }, { sort: { version: -1 }, limit: 500 }).toArray();
    return approved.find((t) => langs.every((l) => t.texts[l] === given[l])) ?? null;
  }

  async listApproved(): Promise<{ id: string; name: string; version: number; languages: string[] }[]> {
    const docs = await this.col().find({ state: 'approved' }, { sort: { name: 1, version: -1 }, limit: 500 }).toArray();
    return docs.map((d) => ({ id: d._id, name: d.name, version: d.version, languages: Object.keys(d.texts).sort() }));
  }

  // ------------------------------------------------------------------ settings

  async settings(): Promise<DisclosureSettings> {
    const d = await aiCol<{ _id: string; value?: Partial<DisclosureSettings> }>(this.store, 'server_settings').findOne({ _id: SETTING_DISCLOSURE });
    return { ...DEFAULT_DISCLOSURE_SETTINGS, ...(d?.value ?? {}) };
  }

  async putSettings(raw: unknown, actor: string, meta: RequestMeta = {}): Promise<DisclosureSettings> {
    const p = DisclosureSettingsInput.safeParse(raw);
    if (!p.success) throw zerr(p.error);
    await aiCol<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>(this.store, 'server_settings').updateOne({ _id: SETTING_DISCLOSURE }, { $set: { value: p.data, updated_at: this.now(), updated_by: actor } }, { upsert: true });
    await this.audit.append({ actorType: 'owner', actorId: actor, action: 'ai.disclosure_settings.updated', targetType: 'setting', targetId: SETTING_DISCLOSURE, result: 'success', ip: meta.ip, requestId: meta.requestId, details: p.data });
    return p.data;
  }
}
