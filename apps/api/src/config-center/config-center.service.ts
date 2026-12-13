import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import type { Store } from '../database/mongo';
import type { JobDoc, JobService, RequestMeta } from '../jobs/job.service';
import { JobError } from '../jobs/job.service';
import type { OpsModule } from '../ops';
import { OpsError } from '../ops/model';
import type { IceService } from '../rtc/ice.service';
import type { AuditLog } from '../security/audit-log';
import { ApiError } from '../http/http-support';
import { p15col } from '../security/p15-security';
import type { SipService } from '../telephony/sip.service';
import { SipError } from '../telephony/sip.service';
import { redactText } from '../jobs/redact';
import { diffText, parseUnified, type FileDiff } from './diff';
import { DriftService, readDriftFile, type DriftView } from './drift.service';
import { allConfigSets, findConfigSet, findFileSet, type ConfigSetDef, type DriftState } from './sets';

export interface ConfigSetView {
  id: string;
  title: string;
  description: string;
  source: 'generated' | 'installer' | 'mixed';
  files: { id: string; path: string; secret: boolean; drift: DriftState | 'unknown'; scannedAt: string | null }[];
  appliedRevision: number | null;
  pendingChanges: boolean | null;
  actions: { validate: boolean; apply: boolean; rollback: boolean; page: string | null };
  lastChange: { at: string; actor: string; summary: string } | null;
}
export interface ConfigHistoryEntry {
  at: string;
  kind: 'revision' | 'job' | 'drift_accept' | 'drift_reconcile' | 'audit';
  status: string;
  actor: string | null;
  revision: number | null;
  jobId: string | null;
  summary: string;
}
export interface ValidateView {
  ok: boolean;
  problems: string[];
  preview: unknown;
  /** Services that applying or restoring this set can reload or restart (informational). */
  affectedServices: string[];
  /** Calls in progress right now, or null when the call runtime cannot be asked. */
  activeCalls: number | null;
  callImpact: string;
  /** Helper-side syntax check job (asterisk.generated only); poll it from the Command Center. */
  helperCheck: { state: 'started'; jobId: string } | { state: 'unavailable'; reason: string } | null;
}
export interface FileDownload {
  filename: string;
  content: string;
  /** 'redacted' = secret-looking lines removed; 'hash_only' = the file holds secrets, only its hash and metadata are exported. */
  mode: 'full' | 'redacted' | 'hash_only';
  sha256: string | null;
}

export interface DiffView {
  from: string;
  to: string;
  files: FileDiff[];
}

export interface ConfigCenterDeps {
  store: Store;
  audit: AuditLog;
  jobs: JobService;
  sip: SipService;
  ops: OpsModule;
  rtc?: IceService;
  /** Live call count for the Validate impact line (UI-13); absent means unknown. */
  calls?: { status(): Promise<{ activeCalls: number }> };
  opsDir: string;
  now: () => Date;
  log: (l: 'warn' | 'error', m: string) => void;
}

interface VersionDoc {
  _id: string;
  revision: number;
  status: string;
  created_at: Date;
  created_by: string;
  files: { pjsip: string; dialplan: string };
}

const SECRET_LINE = /(secret|password|passwd|token|key)["']?\s*[=:]/i;
const SECRET_DIRECTIVE = /\b(secret|password|passwd|token|api[_-]?key|authorization|bearer)\b["']?\s+["'\w]/i;
const MAX_FILE_BYTES = 262_144;
const READABLE_ROOTS = ['/etc/', '/usr/local/sbin/', '/lib/systemd/', '/usr/lib/systemd/'];

function redactContent(text: string): string {
  return text
    .split('\n')
    .map((l) => (SECRET_LINE.test(l) ? l.replace(/([=:])\s*.*$/, '$1 [REDACTED]') : SECRET_DIRECTIVE.test(l) || redactText(l) !== l ? l.replace(/^(\s*).*$/, '$1[REDACTED]') : l))
    .join('\n');
}

function jobGuard(err: unknown): never {
  if (err instanceof JobError) throw new ApiError(err.code === 'busy' ? 409 : 422, err.code, err.message);
  if (err instanceof OpsError) throw new ApiError(err.status, err.code, err.message, err.extra);
  if (err instanceof SipError) {
    const status = err.code === 'not_found' ? 404 : err.code === 'invalid' ? 422 : 409;
    throw new ApiError(status, err.code, err.message);
  }
  throw err;
}

export class ConfigCenterService {
  readonly driftSvc: DriftService;

  constructor(private readonly d: ConfigCenterDeps) {
    this.driftSvc = new DriftService(d.store, d.audit, d.opsDir, d.now, d.log);
    const refresh = async () => {
      await this.driftSvc.ingest();
    };
    d.jobs.onSuccess('config.drift_scan' as never, refresh);
    d.jobs.onSuccess('config.baseline' as never, async (job: JobDoc) => {
      await refresh();
      const fileId = String((job.params as { fileId?: unknown }).fileId ?? '');
      const row = await this.driftSvc.row(fileId);
      await this.driftSvc.noteAccepted(fileId, job.requested_by, row?.accepted_note ?? '');
    });
    d.jobs.onSuccess('config.restore_baseline' as never, refresh);
  }

  private versions() {
    return p15col<VersionDoc>(this.d.store, 'config_versions');
  }

  private def(id: string): ConfigSetDef {
    const s = findConfigSet(id);
    if (!s) throw new ApiError(404, 'config_set_unknown', 'unknown configuration set');
    return s;
  }

  private async appliedRevision(): Promise<number | null> {
    const v = await this.versions().find({ status: 'applied', kind: 'asterisk' } as never).sort({ revision: -1 }).limit(1).toArray();
    return v[0]?.revision ?? null;
  }

  private async toView(def: ConfigSetDef, rows: Map<string, { path: string; state: DriftState; scanned_at: Date }>): Promise<ConfigSetView> {
    const generated = def.id === 'asterisk.generated';
    let pending: boolean | null = null;
    if (generated) pending = await this.d.sip.hasPendingChanges().catch(() => null);
    const files = def.fileIds.map((id) => {
      const r = rows.get(id);
      return { id, path: r?.path ?? '', secret: def.secretIds.includes(id), drift: (r?.state ?? 'unknown') as DriftState | 'unknown', scannedAt: r ? new Date(r.scanned_at).toISOString() : null };
    });
    let lastChange: ConfigSetView['lastChange'] = null;
    if (generated) {
      const v = await this.versions().find({ kind: 'asterisk' } as never).sort({ revision: -1 }).limit(1).toArray();
      if (v[0]) lastChange = { at: new Date(v[0].created_at).toISOString(), actor: v[0].created_by, summary: `revision ${v[0].revision} (${v[0].status})` };
    } else {
      const job = await p15col<JobDoc>(this.d.store, 'privileged_jobs')
        .find({ op: { $in: ['config.baseline', 'config.restore_baseline'] }, 'params.fileId': { $in: def.fileIds }, status: 'succeeded' } as never, { projection: { output: 0 } })
        .sort({ created_at: -1 })
        .limit(1)
        .toArray();
      if (job[0]) lastChange = { at: new Date(job[0].created_at).toISOString(), actor: job[0].requested_by, summary: `${job[0].op} ${String(job[0].params.fileId)}` };
    }
    return {
      id: def.id,
      title: def.title,
      description: def.description,
      source: def.source,
      files,
      appliedRevision: generated ? await this.appliedRevision() : null,
      pendingChanges: pending,
      actions: { ...def.capabilities, page: def.page },
      lastChange,
    };
  }

  private async driftRows() {
    const rows = await p15col<{ _id: string; path: string; state: DriftState; scanned_at: Date }>(this.d.store, 'configuration_drift').find({}).toArray();
    return new Map(rows.map((r) => [r._id, r]));
  }

  async sets(): Promise<ConfigSetView[]> {
    const rows = await this.driftRows();
    return Promise.all(allConfigSets().map((s) => this.toView(s, rows)));
  }

  async set(id: string): Promise<ConfigSetView & { history: ConfigHistoryEntry[]; revisions: { revision: number; status: string; createdAt: string }[] }> {
    const def = this.def(id);
    const base = await this.toView(def, await this.driftRows());
    const history: ConfigHistoryEntry[] = [];
    let revisions: { revision: number; status: string; createdAt: string }[] = [];
    if (def.id === 'asterisk.generated') {
      const vs = await this.versions().find({ kind: 'asterisk' } as never, { projection: { files: 0 } }).sort({ revision: -1 }).limit(50).toArray();
      revisions = vs.map((v) => ({ revision: v.revision, status: v.status, createdAt: new Date(v.created_at).toISOString() }));
      for (const v of vs) history.push({ at: new Date(v.created_at).toISOString(), kind: 'revision', status: v.status, actor: v.created_by, revision: v.revision, jobId: null, summary: `revision ${v.revision}` });
    }
    const ops = def.id === 'asterisk.generated' ? ['asterisk.apply', 'asterisk.rollback'] : ['config.baseline', 'config.restore_baseline'];
    const filter: Record<string, unknown> = { op: { $in: ops } };
    if (def.id !== 'asterisk.generated') filter['params.fileId'] = { $in: def.fileIds };
    const jobs = await p15col<JobDoc>(this.d.store, 'privileged_jobs').find(filter as never, { projection: { output: 0 } }).sort({ created_at: -1 }).limit(30).toArray();
    for (const j of jobs) {
      history.push({
        at: new Date(j.created_at).toISOString(),
        kind: j.op === 'config.baseline' ? 'drift_accept' : j.op === 'config.restore_baseline' ? 'drift_reconcile' : 'job',
        status: j.status,
        actor: j.requested_by,
        revision: typeof j.params.revision === 'number' ? j.params.revision : null,
        jobId: j._id,
        summary: `${j.op}${j.params.fileId ? ` ${String(j.params.fileId)}` : ''}${j.error ? `: ${j.error.slice(0, 120)}` : ''}`,
      });
    }
    history.sort((a, b) => b.at.localeCompare(a.at));
    return { ...base, history: history.slice(0, 60), revisions };
  }

  // ------------------------------------------------------------------ diff and content

  private async revisionFiles(ref: string): Promise<{ pjsip: string; dialplan: string }> {
    if (ref === 'current') {
      const p = await this.d.sip.preview().catch((e) => jobGuard(e));
      return { pjsip: p.pjsip, dialplan: p.dialplan };
    }
    if (!/^[0-9]{1,9}$/.test(ref)) throw new ApiError(422, 'validation_failed', 'a revision number or "current" is required');
    const v = await this.versions().findOne({ kind: 'asterisk', revision: Number(ref) } as never);
    if (!v) throw new ApiError(404, 'not_found', 'revision not found');
    return v.files;
  }

  async diff(id: string, from: string, to: string): Promise<DiffView> {
    const def = this.def(id);
    if (def.id === 'asterisk.generated') {
      const [a, b] = await Promise.all([this.revisionFiles(from), this.revisionFiles(to)]);
      return {
        from,
        to,
        files: [diffText('pjsip (secrets redacted)', a.pjsip, b.pjsip), diffText('dialplan', a.dialplan, b.dialplan)].filter((f) => f.hunks.length > 0 || f.truncated),
      };
    }
    if (from !== 'baseline' || to !== 'current') throw new ApiError(422, 'validation_failed', 'only baseline to current can be compared for this set');
    const rows = await p15col<{ _id: string; preview?: { lines: string[]; truncated: boolean } | null }>(this.d.store, 'configuration_drift').find({ _id: { $in: def.fileIds } } as never).toArray();
    const files = rows
      .filter((r) => !def.secretIds.includes(r._id) && r.preview && r.preview.lines.length > 0)
      .map((r) => parseUnified(r._id, r.preview!.lines, r.preview!.truncated));
    return { from, to, files };
  }

  async file(id: string, fileId: string, ref: string): Promise<{ content: string; redacted: boolean }> {
    const def = this.def(id);
    if (!def.fileIds.includes(fileId)) throw new ApiError(404, 'not_found', 'unknown file in this set');
    if (def.secretIds.includes(fileId)) throw new ApiError(403, 'secret_file', 'this file contains secrets; only its hash is shown');
    if (def.id === 'asterisk.generated') {
      const f = await this.revisionFiles(ref || 'current');
      if (fileId === 'asterisk.betazen_pjsip') return { content: f.pjsip, redacted: true };
      if (fileId === 'asterisk.betazen_extensions') return { content: f.dialplan, redacted: false };
      throw new ApiError(404, 'not_found', 'this file has no stored content');
    }
    const row = await this.driftSvc.row(fileId);
    if (!row || !READABLE_ROOTS.some((r) => row.path.startsWith(r)) || row.path.includes('..')) throw new ApiError(404, 'not_found', 'file not scanned yet');
    try {
      const st = await lstat(row.path);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) throw new ApiError(409, 'unreadable', 'the file is not a regular file or is too large');
      return { content: redactContent(await readFile(row.path, 'utf8')), redacted: true };
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError(409, 'unreadable', 'the service account cannot read this file; use the scan preview instead');
    }
  }

  /**
   * One file as a download (UI-13): full text for non-secret generated content, secret-looking lines removed for installed files,
   * hash and metadata only for files that hold secrets. Each export is audited; the controller sends it no-store.
   */
  async download(id: string, fileId: string, ref: string, actorId: string, meta: RequestMeta): Promise<FileDownload> {
    const def = this.def(id);
    if (!def.fileIds.includes(fileId)) throw new ApiError(404, 'not_found', 'unknown file in this set');
    if (fileId === 'asterisk.betazen_dir') throw new ApiError(422, 'not_a_file', 'this entry is a directory');
    const row = await this.driftSvc.row(fileId);
    const base = (row?.path ?? '').split('/').pop() || `${fileId}.txt`;
    const filename = base.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
    let out: FileDownload;
    if (def.secretIds.includes(fileId)) {
      const c = row?.current;
      const lines = [
        '# BetaZen SIP Controller: hash-only export',
        `# file id: ${fileId}`,
        `# path: ${row?.path ?? 'not scanned yet'}`,
        `# sha256: ${c?.sha256 ?? 'unknown'}`,
        `# size: ${c?.size ?? 'unknown'} bytes, mode: ${c?.mode ?? 'unknown'}, owner: ${c?.owner ?? 'unknown'}`,
        `# last scan: ${row ? new Date(row.scanned_at).toISOString() : 'never'}`,
        '# This file holds secrets, so its content is never exported. Compare the hash with: sha256sum <path>',
      ];
      out = { filename: `${filename}.hash.txt`, content: `${lines.join('\n')}\n`, mode: 'hash_only', sha256: c?.sha256 ?? null };
    } else {
      const f = await this.file(id, fileId, ref);
      out = { filename, content: f.content, mode: f.redacted ? 'redacted' : 'full', sha256: createHash('sha256').update(f.content, 'utf8').digest('hex') };
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'config.file.downloaded', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'managed_file', targetId: fileId, details: { set: def.id, mode: out.mode, ref, sha256: out.sha256 } });
    return out;
  }

  // ------------------------------------------------------------------ actions

  private async impact(def: ConfigSetDef): Promise<Pick<ValidateView, 'affectedServices' | 'activeCalls' | 'callImpact'>> {
    const affectedServices = def.services ?? [];
    let activeCalls: number | null = null;
    try {
      if (this.d.calls) activeCalls = (await this.d.calls.status()).activeCalls;
    } catch {
      activeCalls = null;
    }
    const touchesCalls = affectedServices.some((s) => ['asterisk', 'coturn', 'wireguard', 'ufw', 'nginx'].includes(s));
    const callImpact =
      activeCalls === null
        ? 'The number of calls in progress could not be read.'
        : activeCalls === 0
          ? 'No calls are in progress.'
          : touchesCalls
            ? `${activeCalls} call(s) are in progress; applying a change here can interrupt or degrade them. Wait for a quiet moment or accept the risk.`
            : `${activeCalls} call(s) are in progress; this set does not carry call media.`;
    return { affectedServices, activeCalls, callImpact };
  }

  async validate(id: string, actorId: string, meta: RequestMeta): Promise<ValidateView> {
    const def = this.def(id);
    const impact = await this.impact(def);
    const done = async (v: Omit<ValidateView, 'affectedServices' | 'activeCalls' | 'callImpact'>): Promise<ValidateView> => {
      await this.d.audit
        .append({ actorType: 'owner', actorId, action: 'config.set.validated', result: v.ok ? 'success' : 'failure', ip: meta.ip, requestId: meta.requestId, targetType: 'config_set', targetId: def.id, details: { problems: v.problems.length, helperCheck: v.helperCheck?.state ?? null } })
        .catch((e) => this.d.log('warn', `audit validate failed: ${String(e)}`));
      return { ...v, ...impact };
    };
    if (def.id === 'asterisk.generated') {
      try {
        const p = await this.d.sip.preview();
        let helperCheck: ValidateView['helperCheck'] = null;
        try {
          const r = await this.d.sip.startValidation(actorId, meta);
          helperCheck = { state: 'started', jobId: r.job._id };
        } catch (e) {
          helperCheck = { state: 'unavailable', reason: e instanceof JobError ? e.message : e instanceof Error ? e.message.slice(0, 160) : 'the helper check could not be started' };
        }
        return done({ ok: true, problems: [], preview: { revision: p.revision, pendingChanges: p.pendingChanges, sha256: p.sha256, firewallCidrs: p.firewallCidrs }, helperCheck });
      } catch (err) {
        return done({ ok: false, problems: [err instanceof Error ? err.message : 'the configuration could not be rendered'], preview: null, helperCheck: null });
      }
    }
    // Other sets are validated by the helper when a baseline is restored; here only the recorded state is judged.
    const rows = await this.driftRows();
    const problems: string[] = [];
    for (const f of def.fileIds) {
      const r = rows.get(f);
      if (!r) problems.push(`${f}: not scanned yet`);
      else if (r.state === 'missing' || r.state === 'unreadable') problems.push(`${f}: ${r.state}`);
    }
    return done({ ok: problems.length === 0, problems, preview: { checked: 'recorded_state', note: 'Only the file state of the last drift scan was checked. The syntax check of this set (nginx -t, sshd -t and so on) runs when a baseline is restored; it is not run by Validate.' }, helperCheck: null });
  }

  async apply(id: string, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc; revision?: number }> {
    const def = this.def(id);
    if (def.id !== 'asterisk.generated') {
      throw new ApiError(409, 'reconcile_unsupported', `this set is applied from ${def.page ?? 'the installer'}; use that page`);
    }
    try {
      return await this.d.sip.apply(actorId, meta);
    } catch (e) {
      return jobGuard(e);
    }
  }

  async rollback(id: string, revision: number, confirm: string, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc }> {
    const def = this.def(id);
    if (def.id !== 'asterisk.generated') throw new ApiError(409, 'reconcile_unsupported', 'rollback is not available for this set');
    const kept = (await this.d.ops.recovery.sipRevisions()).find((r) => r.revision === revision);
    if (!kept?.kept) throw new ApiError(409, 'revision_not_kept', 'that revision is no longer kept on this server');
    try {
      return await this.d.ops.recovery.rollbackSip(revision, { confirm }, actorId, meta);
    } catch (e) {
      return jobGuard(e);
    }
  }

  drift(): Promise<DriftView> {
    return this.driftSvc.view();
  }

  async scan(actorId: string, meta: RequestMeta): Promise<JobDoc> {
    try {
      return await this.d.jobs.start('config.drift_scan' as never, {}, actorId, meta);
    } catch (e) {
      return jobGuard(e);
    }
  }

  async accept(fileId: string, note: string, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc }> {
    const set = findFileSet(fileId);
    if (!set) throw new ApiError(404, 'drift_not_found', 'unknown managed file');
    const row = await this.driftSvc.row(fileId);
    if (!row) throw new ApiError(404, 'drift_not_found', 'this file has not been scanned yet; run a scan first');
    if (row.state === 'missing') throw new ApiError(409, 'reconcile_unsupported', 'a missing file cannot become the baseline; restore it first');
    const cleanNote = note.trim().slice(0, 300);
    await p15col(this.d.store, 'configuration_drift').updateOne({ _id: fileId as never }, { $set: { accepted_note: cleanNote } });
    let job: JobDoc;
    try {
      job = await this.d.jobs.start('config.baseline' as never, { fileId }, actorId, meta);
    } catch (e) {
      return jobGuard(e);
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'config.drift.accepted', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'managed_file', targetId: fileId, details: { jobId: job._id } });
    return { job };
  }

  async reconcile(fileId: string, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc } | { manual: { where: 'VPS SSH (root)'; command: string; explanation: string } }> {
    const set = findFileSet(fileId);
    if (!set) throw new ApiError(404, 'drift_not_found', 'unknown managed file');
    const row = await this.driftSvc.row(fileId);
    if (!row) throw new ApiError(404, 'drift_not_found', 'this file has not been scanned yet; run a scan first');
    if (set.id === 'asterisk.generated') {
      const applied = await this.appliedRevision();
      if (applied === null) {
        return { manual: { where: 'VPS SSH (root)', command: 'sudo bash install.sh', explanation: 'No applied SIP revision exists, so there is nothing to restore. Apply a revision from the SIP page.' } };
      }
      try {
        const job = await this.d.jobs.start('asterisk.rollback', { revision: applied }, actorId, meta);
        await this.d.audit.append({ actorType: 'owner', actorId, action: 'config.drift.reconcile_requested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'managed_file', targetId: fileId, details: { via: 'asterisk.rollback', revision: applied } });
        return { job };
      } catch (e) {
        return jobGuard(e);
      }
    }
    if (set.baselineRestorable.includes(fileId) && !set.secretIds.includes(fileId)) {
      if (row.state === 'unknown_baseline') throw new ApiError(409, 'reconcile_unsupported', 'there is no baseline to restore; accept the current state instead');
      try {
        const job = await this.d.jobs.start('config.restore_baseline' as never, { fileId }, actorId, meta);
        await this.d.audit.append({ actorType: 'owner', actorId, action: 'config.drift.reconcile_requested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'managed_file', targetId: fileId, details: { via: 'restore_baseline' } });
        return { job };
      } catch (e) {
        return jobGuard(e);
      }
    }
    return {
      manual: {
        where: 'VPS SSH (root)',
        command: set.page && set.id !== 'system' ? `Open ${set.page} in the panel` : 'sudo bash install.sh',
        explanation: set.secretIds.includes(fileId)
          ? 'This file holds secrets and is regenerated from its settings; apply those settings again from the owning page, or re-run the installer.'
          : 'This file is owned by the installer. Re-running the installer restores it without touching your data.',
      },
    };
  }

  driftSummary(): Promise<{ drifted: number; missing: number; scannedAt: string | null } | null> {
    return this.driftSvc.summary();
  }
}
export { readDriftFile };
