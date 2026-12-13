import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { JobError } from '../jobs/job.service';
import { sshHardening } from '../system/system-info';
import { jobGuard, type BackupService } from './backup.service';
import { SETTING_MAINTENANCE, type RestoreService } from './restore.service';
import { NO_MAINTENANCE, OpsError, getSetting, iso, ocol, shortError, type BackupJobDoc, type MaintenanceSetting, type OpsDeps, type RequestMeta } from './model';

const DAY = 86_400_000;
const HOUR = 3_600_000;

export type CheckStatus = 'ok' | 'warn' | 'fail' | 'blocked' | 'unknown';

interface CheckRow {
  _id: string;
  status: CheckStatus;
  evidence: string;
  checked_at: Date;
  attested_at?: Date | null;
  attested_by?: string | null;
  attest_note?: string | null;
  attest_expires_at?: Date | null;
}

interface CheckDef {
  id: string;
  title: string;
  attestable: boolean;
  runbook: string;
}

export const CHECKS: readonly CheckDef[] = [
  { id: 'backup.recent', title: 'A recent backup exists', attestable: false, runbook: 'backup-create' },
  { id: 'backup.verified', title: 'A backup was restore-tested recently', attestable: false, runbook: 'backup-verify' },
  { id: 'backup.offsite', title: 'Backups are copied off the server', attestable: false, runbook: 'offsite-setup' },
  { id: 'backup.owner_key', title: 'Backups can be opened with your own key', attestable: false, runbook: 'owner-key' },
  { id: 'recovery_kit.exported', title: 'Recovery kit downloaded and stored safely', attestable: true, runbook: 'recovery-kit' },
  { id: 'owner.recovery_codes', title: 'Owner recovery codes remain', attestable: false, runbook: 'recovery-codes' },
  { id: 'owner.totp', title: 'Authenticator (TOTP) is enrolled', attestable: false, runbook: 'owner-totp' },
  { id: 'console.access', title: 'Provider console login was tested', attestable: true, runbook: 'console-access' },
  { id: 'ssh.key_access', title: 'SSH key access works and passwords are off', attestable: true, runbook: 'ssh-access' },
  { id: 'release.previous', title: 'A previous release is kept for rollback', attestable: false, runbook: 'update-rollback' },
  { id: 'release.signing_key', title: 'Release signing key is pinned', attestable: false, runbook: 'release-key' },
  { id: 'sip.revisions', title: 'Previous SIP configuration revisions are kept', attestable: false, runbook: 'sip-rollback' },
  { id: 'disk.backup_space', title: 'Enough free space for the next backup', attestable: false, runbook: 'disk-space' },
];
const BY_ID = new Map(CHECKS.map((c) => [c.id, c]));
const ATTEST_DAYS: Record<string, number> = { 'recovery_kit.exported': 365, 'console.access': 90, 'ssh.key_access': 90 };

export const AttestInput = z.object({ note: z.string().max(300).default('') }).strict();
export const SipRollbackInput = z.object({ confirm: z.string().max(100) }).strict();

export interface RecoveryCheckView {
  id: string;
  title: string;
  status: CheckStatus;
  evidence: string;
  checkedAt: string;
  attestable: boolean;
  attestedAt: string | null;
  attestExpiresAt: string | null;
  runbook: string;
}

export interface SipRevisionView {
  revision: number;
  createdAt: string;
  applied: boolean;
  kept: boolean;
}

/** Revisions the helper keeps on disk (`ast_install_stage` prunes everything older than the newest 10). */
const KEPT_REVISIONS = 10;

export class RecoveryService {
  constructor(
    private readonly d: OpsDeps,
    private readonly backups: BackupService,
    private readonly restores: RestoreService,
  ) {}

  private rows() {
    return ocol<CheckRow>(this.d.store, 'recovery_checks');
  }

  // ------------------------------------------------------------------------ checks

  private attestation(row: CheckRow | undefined, id: string): { ok: boolean; at: Date | null; expired: boolean } {
    const at = row?.attested_at ?? null;
    if (!at) return { ok: false, at: null, expired: false };
    const exp = row?.attest_expires_at ?? new Date(at.getTime() + (ATTEST_DAYS[id] ?? 90) * DAY);
    return { ok: exp.getTime() > this.d.now().getTime(), at, expired: exp.getTime() <= this.d.now().getTime() };
  }

  private async compute(id: string, att: CheckRow | undefined): Promise<{ status: CheckStatus; evidence: string }> {
    const now = this.d.now().getTime();
    switch (id) {
      case 'backup.recent': {
        const last = await ocol<BackupJobDoc>(this.d.store, 'backup_jobs').find({ state: 'local_ok' }, { sort: { started_at: -1 }, limit: 1 }).next();
        if (!last) return { status: 'fail', evidence: 'No backup exists yet.' };
        const age = now - last.started_at.getTime();
        const hours = Math.round(age / HOUR);
        if (age < 26 * HOUR) return { status: 'ok', evidence: `Last backup ${last._id} is ${hours} h old.` };
        return { status: age < 7 * DAY ? 'warn' : 'fail', evidence: `Last backup ${last._id} is ${hours} h old.` };
      }
      case 'backup.verified': {
        const v = await ocol<BackupJobDoc>(this.d.store, 'backup_jobs').find({ 'verify.state': 'ok' }, { sort: { 'verify.at': -1 }, limit: 1 }).next();
        if (!v?.verify.at) return { status: 'fail', evidence: 'No backup was ever restore-tested (run a verification).' };
        const age = now - v.verify.at.getTime();
        return { status: age < 30 * DAY ? 'ok' : 'warn', evidence: `Backup ${v._id} was verified ${Math.round(age / DAY)} d ago.` };
      }
      case 'backup.offsite': {
        const off = await getSetting<{ endpoint?: string } | null>(this.d.store, 'backup.offsite', null);
        if (!off) return { status: 'blocked', evidence: 'BLOCKED: no S3-compatible storage is configured (needs endpoint, bucket and access key).' };
        const up = await ocol<BackupJobDoc>(this.d.store, 'backup_jobs').find({ 'offsite.state': 'uploaded' }, { sort: { 'offsite.at': -1 }, limit: 1 }).next();
        if (!up?.offsite.at) return { status: 'fail', evidence: 'Off-site storage is configured but no backup was uploaded yet.' };
        const age = now - up.offsite.at.getTime();
        return { status: age < 50 * HOUR ? 'ok' : 'fail', evidence: `Newest upload ${up._id} is ${Math.round(age / HOUR)} h old.` };
      }
      case 'backup.owner_key': {
        const key = await this.backups.ownerKey();
        if (!key) return { status: 'fail', evidence: 'No owner backup key is set: backups can only be opened by this server.' };
        const settings = await this.backups.settings();
        if (!settings.appliedAt) return { status: 'fail', evidence: 'The owner key is set but the backup settings were not applied to the server yet.' };
        return { status: 'ok', evidence: `Owner key (${key.type}) set ${key.setAt}.` };
      }
      case 'owner.recovery_codes': {
        const left = await ocol(this.d.store, 'recovery_codes').countDocuments({ used_at: null });
        if (left >= 3) return { status: 'ok', evidence: `${left} unused recovery codes.` };
        return { status: left === 0 ? 'fail' : 'warn', evidence: `${left} unused recovery code(s) left.` };
      }
      case 'owner.totp': {
        const owner = await ocol<{ totp_enrolled_at: Date | null }>(this.d.store, 'owner_account').findOne({});
        return owner?.totp_enrolled_at ? { status: 'ok', evidence: `TOTP enrolled ${owner.totp_enrolled_at.toISOString()}.` } : { status: 'fail', evidence: 'The owner has no authenticator enrolled.' };
      }
      case 'release.previous': {
        const rel = await this.backups.status.releases();
        const n = rel?.available.length ?? 0;
        return n >= 2 ? { status: 'ok', evidence: `${n} releases kept.` } : { status: 'warn', evidence: n ? 'Only the running release is kept; a rollback needs a previous one.' : 'The release index is not available (installer step missing).' };
      }
      case 'release.signing_key': {
        try {
          const pem = await readFile(this.d.releaseKeyFile, 'utf8');
          if (pem.trim()) return { status: 'ok', evidence: 'A release signing key is pinned.' };
        } catch {
          /* absent */
        }
        return { status: 'blocked', evidence: 'BLOCKED: no release signing key is pinned. Install it once with: sudo bash install.sh --release-key=FILE' };
      }
      case 'sip.revisions': {
        const n = await ocol(this.d.store, 'config_versions').countDocuments({ status: { $in: ['applied', 'superseded'] } });
        return n >= 2 ? { status: 'ok', evidence: `${Math.min(n, KEPT_REVISIONS)} SIP revisions can be restored.` } : { status: 'warn', evidence: `${n} applied SIP revision(s); a rollback needs at least two.` };
      }
      case 'disk.backup_space': {
        try {
          const { statfs } = await import('node:fs/promises');
          const s = await statfs(this.d.backupsDir);
          const free = Number(s.bavail) * Number(s.bsize);
          const last = await ocol<BackupJobDoc>(this.d.store, 'backup_jobs').find({ state: 'local_ok', bytes: { $ne: null } }, { sort: { started_at: -1 }, limit: 1 }).next();
          const need = (last?.bytes ?? 0) * 2;
          const mb = (b: number) => `${Math.round(b / 1_048_576)} MB`;
          return free >= need ? { status: 'ok', evidence: `${mb(free)} free (a backup needs about ${mb(need)}).` } : { status: 'warn', evidence: `${mb(free)} free but about ${mb(need)} are needed.` };
        } catch {
          return { status: 'unknown', evidence: 'The backup directory does not exist yet.' };
        }
      }
      case 'ssh.key_access': {
        const a = this.attestation(att, id);
        const ssh = sshHardening();
        const facts = ssh.readable ? `PasswordAuthentication=${ssh.passwordAuthentication ?? 'default'}, PermitRootLogin=${ssh.permitRootLogin ?? 'default'}` : 'sshd settings not readable';
        if (a.ok) return { status: ssh.readable && ssh.passwordAuthentication === 'yes' ? 'warn' : 'ok', evidence: `Confirmed ${iso(a.at)}. ${facts}.` };
        return { status: 'warn', evidence: `${a.expired ? 'The confirmation expired.' : 'Not confirmed yet.'} ${facts}.` };
      }
      default: {
        const a = this.attestation(att, id);
        if (a.ok) return { status: 'ok', evidence: `Confirmed by the owner ${iso(a.at)}${att?.attest_note ? `: ${att.attest_note}` : ''}.` };
        return { status: 'warn', evidence: a.expired ? 'The confirmation expired; confirm again.' : 'Not confirmed yet.' };
      }
    }
  }

  private toView(def: CheckDef, row: CheckRow): RecoveryCheckView {
    return {
      id: def.id,
      title: def.title,
      status: row.status,
      evidence: row.evidence,
      checkedAt: row.checked_at.toISOString(),
      attestable: def.attestable,
      attestedAt: iso(row.attested_at ?? null),
      attestExpiresAt: iso(row.attest_expires_at ?? null),
      runbook: def.runbook,
    };
  }

  /** Recomputes every check and stores the result (attestations are kept). */
  async runChecks(): Promise<RecoveryCheckView[]> {
    const existing = new Map((await this.rows().find({}).toArray()).map((r) => [r._id, r]));
    const now = this.d.now();
    const out: RecoveryCheckView[] = [];
    for (const def of CHECKS) {
      let res: { status: CheckStatus; evidence: string };
      try {
        res = await this.compute(def.id, existing.get(def.id));
      } catch (err) {
        res = { status: 'unknown', evidence: `Could not be checked: ${shortError(err, 120)}` };
      }
      await this.rows().updateOne({ _id: def.id }, { $set: { status: res.status, evidence: res.evidence.slice(0, 500), checked_at: now } }, { upsert: true });
      out.push(this.toView(def, { ...(existing.get(def.id) ?? { _id: def.id }), status: res.status, evidence: res.evidence, checked_at: now } as CheckRow));
    }
    return out;
  }

  async checks(): Promise<RecoveryCheckView[]> {
    const rows = await this.rows().find({}).toArray();
    const byId = new Map(rows.map((r) => [r._id, r]));
    const stale = CHECKS.some((c) => {
      const r = byId.get(c.id);
      return !r || r.status === 'unknown' && r.evidence === '' || this.d.now().getTime() - r.checked_at.getTime() > 5 * 60_000;
    });
    if (stale) return this.runChecks();
    return CHECKS.map((c) => this.toView(c, byId.get(c.id)!));
  }

  async attest(id: string, input: unknown, actorId: string, meta: RequestMeta): Promise<RecoveryCheckView[]> {
    const def = BY_ID.get(id);
    if (!def) throw new OpsError(404, 'not_found', 'unknown check');
    if (!def.attestable) throw new OpsError(422, 'validation_failed', 'this check is measured by the server and cannot be confirmed by hand');
    const p = AttestInput.parse(input);
    const now = this.d.now();
    await this.rows().updateOne(
      { _id: id },
      {
        $set: { attested_at: now, attested_by: actorId, attest_note: p.note, attest_expires_at: new Date(now.getTime() + (ATTEST_DAYS[id] ?? 90) * DAY) },
        $setOnInsert: { status: 'unknown', evidence: '', checked_at: now },
      },
      { upsert: true },
    );
    await this.audit('recovery.attested', actorId, meta, { check: id, hasNote: p.note.length > 0 }, id);
    return this.runChecks();
  }

  // ------------------------------------------------------------------------ overview

  async overview() {
    const [checks, maintenance, lastRun, fw] = await Promise.all([
      this.checks(),
      getSetting<MaintenanceSetting>(this.d.store, SETTING_MAINTENANCE, NO_MAINTENANCE),
      ocol<{ _id: string }>(this.d.store, 'restore_runs').find({ mode: 'restore' }, { sort: { created_at: -1 }, limit: 1 }).next(),
      this.backups.status.firewall() as Promise<{ at?: string; active?: boolean; defaultIncoming?: string | null; sipRules?: number } | null>,
    ]);
    return {
      checks,
      maintenance: { active: maintenance.active, kind: maintenance.kind, since: maintenance.since },
      lastRestore: lastRun ? await this.restores.get(lastRun._id) : null,
      firewall: fw ? { active: fw.active ?? null, defaultIncoming: fw.defaultIncoming ?? null, sipRules: fw.sipRules ?? null, at: fw.at ?? null } : null,
      networkRollback: { available: false as const, reason: 'Network and VPN changes are rolled back per change in the Network Planner (open the change and choose Roll back). Use the provider console runbook if the server is no longer reachable.' },
    };
  }

  // ------------------------------------------------------------------------ firewall and SIP revisions

  async inspectFirewall(actorId: string, meta: RequestMeta) {
    try {
      return { job: await this.d.jobs.start('firewall.status', {}, actorId, meta) };
    } catch (err) {
      return jobGuard(err);
    }
  }

  async sipRevisions(): Promise<SipRevisionView[]> {
    const rows = await ocol<{ revision: number; created_at: Date; status: string }>(this.d.store, 'config_versions')
      .find({ kind: 'asterisk' as never }, { sort: { revision: -1 }, limit: 50 })
      .toArray();
    const restorable = rows.filter((r) => r.status === 'applied' || r.status === 'superseded');
    const keep = new Set(restorable.slice(0, KEPT_REVISIONS).map((r) => r.revision));
    const applied = restorable.find((r) => r.status === 'applied')?.revision ?? null;
    return rows.map((r) => ({ revision: r.revision, createdAt: r.created_at.toISOString(), applied: r.revision === applied, kept: keep.has(r.revision) }));
  }

  async rollbackSip(revision: number, input: unknown, actorId: string, meta: RequestMeta) {
    const p = SipRollbackInput.parse(input);
    if (!Number.isInteger(revision) || revision < 1) throw new OpsError(422, 'validation_failed', 'invalid revision');
    if (p.confirm !== `ROLLBACK ${revision}`) throw new OpsError(422, 'confirmation_mismatch', `type ROLLBACK ${revision} to confirm`);
    const revs = await this.sipRevisions();
    const target = revs.find((r) => r.revision === revision);
    if (!target || !target.kept) throw new OpsError(404, 'not_found', 'that revision is not kept on this server');
    if (target.applied) throw new OpsError(409, 'conflict', 'that revision is already the applied one');
    let job;
    try {
      job = await this.d.jobs.start('asterisk.rollback', { revision }, actorId, meta);
    } catch (err) {
      if (err instanceof JobError) return jobGuard(err);
      throw err;
    }
    await this.audit('recovery.sip_rollback.requested', actorId, meta, { revision }, String(revision));
    return { job };
  }

  private async audit(action: string, actorId: string, meta: RequestMeta, details: Record<string, unknown>, targetId: string) {
    await this.d.audit
      .append({ actorType: 'owner', actorId, action, targetType: 'recovery', targetId, result: 'success', ip: meta.ip, requestId: meta.requestId, details })
      .catch((e) => this.d.log('warn', `audit ${action} failed: ${shortError(e)}`));
  }
}
