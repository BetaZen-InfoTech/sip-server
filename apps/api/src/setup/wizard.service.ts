import { z } from 'zod';
import type { RequestMeta } from '../auth/owner-auth.service';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { AuditLog } from '../security/audit-log';
import { ServerError } from '../server/errors';
import { buildReport, reportFilename, reportToMarkdown } from './report';
import { getStepProbe, STEP_CATALOG, stepDef, type Evidence, type ProbeContext, type ProbeResult, type StepDef, type StepId, type StepStatus, type WizardSources, type WizardStepView, type WizardView } from './wizard-model';
import './step-probes';

interface StepDoc {
  _id: StepId;
  status: StepStatus;
  summary: string;
  evidence: Evidence[];
  updated_at: Date;
  version: number;
  checked_at?: Date | null;
  last_ready_at?: Date | null;
  deferred?: { at: Date; by: string; reason: string } | null;
  attestations?: Record<string, { at: Date; by: string }>;
  history?: { at: Date; status: StepStatus }[];
  node_id?: string;
  fix?: ProbeResult['fix'];
}

export interface SetupWizardDeps {
  store: Store;
  audit: AuditLog;
  nodeId: string;
  version: string;
  now: () => Date;
  /** Builds the probe context for one run (system facts are injected by phase15.ts, by fakes in tests). */
  makeContext: () => ProbeContext;
  sources: WizardSources;
  probeTimeoutMs?: number;
  checkAllIntervalMs?: number;
  checkStepIntervalMs?: number;
  log?: (level: 'warn' | 'error', msg: string) => void;
}

const DeferBody = z.object({ reason: z.string().trim().min(1).max(300) }).strict();
const AttestBody = z.object({ itemId: z.string().min(1).max(60), confirmed: z.boolean() }).strict();
const MAX_EVIDENCE = 40;
/** Item ids contain dots, which would be read as nested paths by MongoDB update operators. */
const attKey = (id: string) => id.replace(/\./g, '_');

export class SetupWizardService {
  private lastAll = 0;
  private readonly lastStep = new Map<StepId, number>();
  private running: Promise<WizardView> | null = null;

  constructor(private readonly d: SetupWizardDeps) {}

  private steps() {
    return this.d.store.col<StepDoc>('setup_steps');
  }
  private settings() {
    return this.d.store.col<{ _id: string; value: { startedAt: string | null; completedAt: string | null }; updated_at: Date; updated_by: string }>('server_settings');
  }

  // ------------------------------------------------------------------ views
  private buildStep(def: StepDef, doc: StepDoc | undefined, all: Map<StepId, StepDoc>): WizardStepView {
    const iso = (x?: Date | null) => (x ? x.toISOString() : null);
    const blockedBy = def.prerequisites.filter((p) => {
      const s = all.get(p)?.status;
      return s !== 'ready' && s !== 'deferred' && s !== 'not_installed';
    });
    return {
      id: def.id,
      number: def.number,
      title: def.title,
      purpose: def.purpose,
      ownerPhase: def.ownerPhase,
      required: def.required,
      deferrable: def.deferrable,
      status: doc?.status ?? 'not_configured',
      summary: doc?.summary ?? 'Not checked yet. Press "Check all".',
      evidence: doc?.evidence ?? [],
      automatic: def.automatic,
      external: def.external.map((x) => ({ id: x.id, label: x.label, who: x.who, attestable: true, attestedAt: iso(doc?.attestations?.[attKey(x.id)]?.at) })),
      fix: doc?.fix ?? null,
      links: def.links,
      prerequisites: def.prerequisites,
      blockedBy,
      checkedAt: iso(doc?.checked_at),
      lastReadyAt: iso(doc?.last_ready_at),
      deferred: doc?.deferred ? { at: doc.deferred.at.toISOString(), reason: doc.deferred.reason } : null,
    };
  }

  /** Stored state only: no probes run, so a GET never has side effects. */
  async view(): Promise<WizardView> {
    const docs = new Map((await this.steps().find({}).toArray()).map((s) => [s._id, s]));
    const steps = STEP_CATALOG.map((def) => this.buildStep(def, docs.get(def.id), docs));
    const setting = await this.settings().findOne({ _id: 'setup.wizard' });
    const current = steps.find((s) => !['ready', 'deferred', 'not_installed'].includes(s.status));
    const checked = [...docs.values()].map((x) => x.checked_at).filter((x): x is Date => Boolean(x)).sort((a, b) => b.getTime() - a.getTime())[0];
    const count = (f: (s: WizardStepView) => boolean) => steps.filter(f).length;
    return {
      nodeId: this.d.nodeId,
      startedAt: setting?.value?.startedAt ?? null,
      completedAt: setting?.value?.completedAt ?? null,
      currentStep: current?.id ?? null,
      progress: {
        ready: count((s) => s.status === 'ready'),
        total: steps.length,
        required: count((s) => s.required),
        requiredReady: count((s) => s.required && s.status === 'ready'),
        deferred: count((s) => s.status === 'deferred'),
        notInstalled: count((s) => s.status === 'not_installed'),
      },
      productionReady: steps.find((s) => s.id === 'production_gate')?.status === 'ready',
      checkedAt: checked ? checked.toISOString() : null,
      steps,
    };
  }

  async step(id: string): Promise<WizardStepView & { history: { at: string; status: StepStatus }[] }> {
    const def = this.def(id);
    const docs = new Map((await this.steps().find({}).toArray()).map((s) => [s._id, s]));
    const doc = docs.get(def.id);
    return { ...this.buildStep(def, doc, docs), history: (doc?.history ?? []).map((h) => ({ at: h.at.toISOString(), status: h.status })) };
  }

  private def(id: string): StepDef {
    const def = stepDef(id);
    if (!def) throw new ServerError(404, 'step_not_found', 'unknown setup step');
    return def;
  }

  // ------------------------------------------------------------------ checks
  private async runProbe(id: StepId, ctx: ProbeContext): Promise<ProbeResult> {
    const probe = getStepProbe(id);
    if (!probe) return { status: 'not_installed', summary: 'No check is registered for this step', evidence: [], fix: null };
    const timeoutMs = this.d.probeTimeoutMs ?? 8000;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        probe(ctx),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`the check took longer than ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs);
        }),
      ]);
    } catch (err) {
      this.d.log?.('warn', `setup probe ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
      return {
        status: 'validating',
        summary: `The check could not run: ${err instanceof Error ? err.message : 'unknown error'}`.slice(0, 300),
        evidence: [{ id: 'probe', label: 'The check ran', ok: null, detail: err instanceof Error ? err.message.slice(0, 250) : 'failed', source: 'check' }],
        fix: null,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async persist(def: StepDef, r: ProbeResult, actor: { id: string; meta: RequestMeta }): Promise<StepDoc> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const now = this.d.now();
      const cur = await this.steps().findOne({ _id: def.id });
      const at = now.toISOString();
      const evidence = r.evidence.slice(0, MAX_EVIDENCE).map((e) => ({ ...e, detail: e.detail.slice(0, 300), at }));
      const stored: StepStatus = cur?.status === 'deferred' ? 'deferred' : r.status;
      const changed = !cur || cur.status !== stored;
      const history = [...(cur?.history ?? []), ...(changed ? [{ at: now, status: stored }] : [])].slice(-20);
      const set: Partial<StepDoc> = {
        status: stored,
        summary: r.summary.slice(0, 500),
        evidence,
        fix: r.fix,
        updated_at: now,
        checked_at: now,
        history,
        node_id: this.d.nodeId,
        ...(r.status === 'ready' ? { last_ready_at: now } : {}),
      };
      try {
        if (!cur) {
          const doc: StepDoc = { _id: def.id, status: stored, summary: set.summary!, evidence, updated_at: now, version: 0, checked_at: now, last_ready_at: r.status === 'ready' ? now : null, deferred: null, attestations: {}, history, node_id: this.d.nodeId, fix: r.fix };
          await this.steps().insertOne(doc);
          if (changed) await this.auditChange(def.id, null, stored, actor);
          return doc;
        }
        const res = await this.steps().updateOne({ _id: def.id, version: cur.version }, { $set: set, $inc: { version: 1 } });
        if (res.matchedCount === 0) continue;
        if (changed) await this.auditChange(def.id, cur.status, stored, actor);
        return { ...cur, ...set, version: cur.version + 1 } as StepDoc;
      } catch (err) {
        if (isDuplicateKey(err)) continue;
        throw err;
      }
    }
    throw new ServerError(409, 'conflict', 'the step changed while it was being checked; try again');
  }

  private async auditChange(id: StepId, from: StepStatus | null, to: StepStatus, actor: { id: string; meta: RequestMeta }) {
    await this.d.audit.append({ actorType: actor.id === 'system' ? 'system' : 'owner', actorId: actor.id, action: 'setup.step.status_changed', result: 'success', ip: actor.meta.ip, requestId: actor.meta.requestId, targetType: 'setup_step', targetId: id, details: { from, to } });
  }

  private async statuses(): Promise<Partial<Record<StepId, StepStatus>>> {
    const out: Partial<Record<StepId, StepStatus>> = {};
    for (const s of await this.steps().find({}, { projection: { status: 1 } }).toArray()) out[s._id] = s.status;
    return out;
  }

  /** Runs every probe (the production gate last, from the fresh results) and stores the results. */
  async checkAll(actorId: string, meta: RequestMeta): Promise<WizardView> {
    if (this.running) return this.running;
    const interval = this.d.checkAllIntervalMs ?? 10_000;
    const wait = this.lastAll + interval - Date.now();
    if (wait > 0) throw new ServerError(429, 'check_rate_limited', 'the setup check was run a moment ago; wait a few seconds', { retryAfter: Math.ceil(wait / 1000) });
    this.lastAll = Date.now();
    this.running = this.doCheckAll({ id: actorId, meta }).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doCheckAll(actor: { id: string; meta: RequestMeta }): Promise<WizardView> {
    const ctx = this.d.makeContext();
    const stepStatuses = await this.statuses();
    ctx.stepStatuses = stepStatuses;
    const gate = STEP_CATALOG.find((s) => s.id === 'production_gate')!;
    const others = STEP_CATALOG.filter((s) => s !== gate);
    const results = await Promise.all(others.map((def) => this.runProbe(def.id, ctx).then((r) => [def, r] as const)));
    for (const [def, r] of results) {
      const doc = await this.persist(def, r, actor);
      stepStatuses[def.id] = doc.status;
    }
    ctx.stepStatuses = stepStatuses;
    await this.persist(gate, await this.runProbe(gate.id, ctx), actor);
    await this.afterCheck(actor);
    return this.view();
  }

  async checkStep(id: string, actorId: string, meta: RequestMeta): Promise<WizardStepView> {
    const def = this.def(id);
    const interval = this.d.checkStepIntervalMs ?? 5000;
    const last = this.lastStep.get(def.id) ?? 0;
    if (last + interval > Date.now()) throw new ServerError(429, 'check_rate_limited', 'this step was checked a moment ago; wait a few seconds', { retryAfter: Math.ceil((last + interval - Date.now()) / 1000) });
    this.lastStep.set(def.id, Date.now());
    return this.recheck(def, { id: actorId, meta });
  }

  private async recheck(def: StepDef, actor: { id: string; meta: RequestMeta }): Promise<WizardStepView> {
    const ctx = this.d.makeContext();
    ctx.stepStatuses = await this.statuses();
    await this.persist(def, await this.runProbe(def.id, ctx), actor);
    await this.afterCheck(actor);
    return this.step(def.id);
  }

  /** Tracks started and completed times and audits the production gate passing or being lost. */
  private async afterCheck(actor: { id: string; meta: RequestMeta }) {
    const now = this.d.now().toISOString();
    const cur = (await this.settings().findOne({ _id: 'setup.wizard' }))?.value ?? { startedAt: null, completedAt: null };
    const gate = await this.steps().findOne({ _id: 'production_gate' });
    const ready = gate?.status === 'ready';
    const next = { startedAt: cur.startedAt ?? now, completedAt: ready ? (cur.completedAt ?? now) : null };
    if (next.startedAt === cur.startedAt && next.completedAt === cur.completedAt) return;
    await this.settings().updateOne({ _id: 'setup.wizard' }, { $set: { value: next, updated_at: this.d.now(), updated_by: actor.id } }, { upsert: true });
    if (ready && !cur.completedAt) await this.d.audit.append({ actorType: 'system', actorId: 'setup-wizard', action: 'setup.production_gate.passed', result: 'success', targetType: 'setup', targetId: 'production_gate' });
    if (!ready && cur.completedAt) await this.d.audit.append({ actorType: 'system', actorId: 'setup-wizard', action: 'setup.production_gate.lost', result: 'success', targetType: 'setup', targetId: 'production_gate' });
  }

  // ------------------------------------------------------------------ owner decisions
  async defer(id: string, reasonRaw: unknown, actorId: string, meta: RequestMeta): Promise<WizardStepView> {
    const def = this.def(id);
    if (!def.deferrable) throw new ServerError(409, 'step_not_deferrable', 'this step is required and cannot be deferred');
    const { reason } = DeferBody.parse({ reason: typeof reasonRaw === 'object' && reasonRaw ? (reasonRaw as { reason?: unknown }).reason : reasonRaw });
    const now = this.d.now();
    const cur = await this.steps().findOne({ _id: def.id });
    const history = [...(cur?.history ?? []), { at: now, status: 'deferred' as StepStatus }].slice(-20);
    if (!cur) {
      await this.steps().insertOne({ _id: def.id, status: 'deferred', summary: 'Deferred by the owner', evidence: [], updated_at: now, version: 0, checked_at: null, last_ready_at: null, deferred: { at: now, by: actorId, reason }, attestations: {}, history, node_id: this.d.nodeId });
    } else {
      await this.steps().updateOne({ _id: def.id }, { $set: { status: 'deferred', deferred: { at: now, by: actorId, reason }, history, updated_at: now }, $inc: { version: 1 } });
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'setup.step.deferred', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'setup_step', targetId: def.id, details: { reason, from: cur?.status ?? null } });
    // Probes keep running for deferred steps so that resuming shows current data.
    return this.recheck(def, { id: actorId, meta });
  }

  async resume(id: string, actorId: string, meta: RequestMeta): Promise<WizardStepView> {
    const def = this.def(id);
    const cur = await this.steps().findOne({ _id: def.id });
    if (!cur || cur.status !== 'deferred') return this.step(def.id);
    const now = this.d.now();
    await this.steps().updateOne({ _id: def.id }, { $set: { status: 'not_configured', deferred: null, updated_at: now, history: [...(cur.history ?? []), { at: now, status: 'not_configured' as StepStatus }].slice(-20) }, $inc: { version: 1 } });
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'setup.step.resumed', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'setup_step', targetId: def.id });
    return this.recheck(def, { id: actorId, meta });
  }

  async attest(id: string, itemId: string, confirmed: boolean, actorId: string, meta: RequestMeta): Promise<WizardStepView> {
    const def = this.def(id);
    const body = AttestBody.parse({ itemId, confirmed });
    if (!def.external.some((x) => x.id === body.itemId)) throw new ServerError(422, 'attestation_unknown', 'this step has no such item to confirm');
    const now = this.d.now();
    const key = `attestations.${attKey(body.itemId)}`;
    const cur = await this.steps().findOne({ _id: def.id });
    if (!cur) {
      await this.steps().insertOne({ _id: def.id, status: 'not_configured', summary: 'Not checked yet. Press "Check all".', evidence: [], updated_at: now, version: 0, checked_at: null, last_ready_at: null, deferred: null, attestations: body.confirmed ? { [attKey(body.itemId)]: { at: now, by: actorId } } : {}, history: [], node_id: this.d.nodeId });
    } else {
      await this.steps().updateOne({ _id: def.id }, body.confirmed ? { $set: { [key]: { at: now, by: actorId }, updated_at: now }, $inc: { version: 1 } } : { $unset: { [key]: '' }, $set: { updated_at: now }, $inc: { version: 1 } });
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'setup.step.attested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'setup_step', targetId: def.id, details: { itemId: body.itemId, confirmed: body.confirmed } });
    return this.step(def.id);
  }

  // ------------------------------------------------------------------ report
  async report(format: 'json' | 'md', actorId = 'owner', meta: RequestMeta = {}): Promise<{ filename: string; contentType: string; body: string }> {
    const view = await this.view();
    const diag = await this.d.sources.latestDiagnostics();
    const now = this.d.now();
    const report = buildReport(view, diag, this.d.version, now);
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'setup.report.exported', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'setup', targetId: format });
    if (format === 'md') return { filename: reportFilename(now, 'md'), contentType: 'text/markdown; charset=utf-8', body: reportToMarkdown(report) };
    return { filename: reportFilename(now, 'json'), contentType: 'application/json; charset=utf-8', body: `${JSON.stringify(report, null, 2)}\n` };
  }
}
