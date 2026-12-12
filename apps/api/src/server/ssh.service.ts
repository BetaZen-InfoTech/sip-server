import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { RequestMeta } from '../auth/owner-auth.service';
import { isDuplicateKey, type Store } from '../database/mongo';
import type { JobDoc, JobService } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { sshHardening } from '../system/system-info';
import { SSH_USER_RE } from '../agent/ops-p15';
import { ServerError } from './errors';
import { readSshHardenFile, readSshLoginFile, readSshStatusFile, type SshStatusFile } from './ops-files';
import { checkLabel, parsePublicKey, SshKeyError } from './ssh-keys';

export interface SshKeyView { type: string; bits: number | null; fingerprint: string; comment: string; managed: boolean; hasOptions: boolean }
export interface SshUserView { user: string; uid: number; shell: string; passwordLocked: boolean | null; authorizedKeysFile: 'ok' | 'missing' | 'symlink' | 'unreadable'; keys: SshKeyView[] }
export interface SshAccessView {
  since: string;
  accepted: { at: string; user: string; method: string; ip: string; fingerprint: string | null }[];
  acceptedCount: Record<string, number>;
  failedCount: number;
  topFailedIps: { ip: string; count: number }[];
  fail2ban: { active: boolean; banned: number | null };
}
export interface SshRunView {
  id: string;
  kind: 'verify_login' | 'harden' | 'revert';
  state: string;
  user: string;
  fingerprint: string | null;
  startedAt: string;
  expiresAt: string | null;
  appliedAt: string | null;
  deadlineAt: string | null;
  confirmedAt: string | null;
  rolledBackAt: string | null;
  evidence: { at: string; ip: string } | null;
  error: string | null;
  instructions: string[] | null;
}
export interface SshView {
  source: 'snapshot' | 'unprivileged';
  at: string | null;
  ageSeconds: number | null;
  effective: { passwordAuthentication: string; permitRootLogin: string; pubkeyAuthentication: string | null; kbdInteractiveAuthentication: string | null; authenticationMethods: string | null; ports: number[] };
  dropins: { name: string; managed: boolean; sets: string[] }[];
  users: SshUserView[];
  access: SshAccessView | null;
  hardening: { applied: boolean; activeRun: SshRunView | null; lastRun: SshRunView | null };
  recovery: { consoleInstructions: string[] };
}

type OpKind = 'verify_login' | 'harden' | 'key_add' | 'key_remove' | 'revert';
interface OpDoc {
  _id: string;
  kind: OpKind;
  state: string;
  user: string;
  started_at: Date;
  created_by: string;
  fingerprint?: string | null;
  expires_at?: Date | null;
  applied_at?: Date | null;
  deadline_at?: Date | null;
  confirmed_at?: Date | null;
  rolled_back_at?: Date | null;
  verify_run_id?: string | null;
  permit_root_login?: 'prohibit-password' | 'no' | null;
  rollback_seconds?: number;
  evidence?: { at: string; ip: string; verifiedAt?: string } | null;
  job_ids?: string[];
  error?: string | null;
  active?: true;
}

export interface SshDeps {
  store: Store;
  audit: AuditLog;
  jobs: JobService;
  opsDir: string;
  sshdRoot?: string;
  now: () => Date;
  /** The address the owner connects to (shown in the instructions). */
  serverAddress: () => Promise<string | null>;
}

const VERIFY_TTL_MS = 30 * 60_000;
export const CONSOLE_INSTRUCTIONS = [
  'Before restricting SSH, make sure you can reach the server WITHOUT SSH: open your VPS provider web console (VNC/KVM/serial) and confirm you can log in there with the root password or your provider recovery method.',
  'If SSH ever stops working, log in on that console, remove /etc/ssh/sshd_config.d/00-betazen-hardening.conf and run: systemctl reload ssh.',
  'The panel restores the previous SSH settings automatically if you do not confirm a new key login in time; the console is only the last resort.',
];

const FP = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/);
const AddKeyBody = z.object({ user: z.string().regex(SSH_USER_RE), publicKey: z.string().min(20).max(16_384), label: z.string().max(80).default('') }).strict();
const RemoveKeyBody = z.object({ user: z.string().regex(SSH_USER_RE), fingerprint: FP }).strict();
const VerifyBody = z.object({ user: z.string().regex(SSH_USER_RE), fingerprint: FP }).strict();
const ApplyBody = z
  .object({
    verifyRunId: z.string().uuid(),
    permitRootLogin: z.enum(['prohibit-password', 'no']),
    rollbackSeconds: z.number().int().min(120).max(900).default(300),
    acknowledgeConsoleRecovery: z.literal(true),
    confirm: z.string(),
  })
  .strict();
const RevertBody = z.object({ confirm: z.string() }).strict();

export class SshService {
  constructor(private readonly d: SshDeps) {}

  private ops() {
    return this.d.store.col<OpDoc>('ssh_operations');
  }

  // ------------------------------------------------------------------ job hooks (registered by createServerModule)
  async onLoginChecked(job: JobDoc): Promise<void> {
    const runId = String(job.params.runId);
    const file = await readSshLoginFile(this.d.opsDir, runId);
    if (!file?.found) return;
    const evidence = { at: file.at ?? this.d.now().toISOString(), ip: file.ip ?? '', verifiedAt: this.d.now().toISOString() };
    const r = await this.ops().updateOne({ _id: runId, state: 'waiting_login' }, { $set: { state: 'verified', evidence }, $addToSet: { job_ids: job._id } });
    if (r.modifiedCount > 0) await this.audit('ssh.login_check.verified', 'success', runId, { user: String(job.params.user) }, job.requested_by);
  }
  async onHardenApplied(job: JobDoc): Promise<void> {
    const runId = String(job.params.runId);
    const f = await readSshHardenFile(this.d.opsDir, runId);
    if (!f) throw new Error('the helper reported success but wrote no hardening state');
    await this.ops().updateOne({ _id: runId }, { $set: { state: f.state, applied_at: new Date(f.appliedAt), deadline_at: new Date(f.deadline), error: null }, $addToSet: { job_ids: job._id } });
    if (f.state !== 'pending_confirm') await this.ops().updateOne({ _id: runId }, { $unset: { active: '' } });
    await this.audit('ssh.hardening.pending_confirm', 'success', runId, { deadline: f.deadline }, job.requested_by);
  }
  async onHardenFailed(job: JobDoc, error: string | null): Promise<void> {
    const runId = String(job.params.runId);
    await this.ops().updateOne({ _id: runId, state: 'applying' }, { $set: { state: 'failed', error: (error ?? 'failed').slice(0, 500) }, $unset: { active: '' }, $addToSet: { job_ids: job._id } });
  }
  async onHardenConfirmed(job: JobDoc): Promise<void> {
    const runId = String(job.params.runId);
    await this.ops().updateOne({ _id: runId }, { $set: { state: 'confirmed', confirmed_at: this.d.now(), error: null }, $unset: { active: '' }, $addToSet: { job_ids: job._id } });
    await this.audit('ssh.hardening.confirmed', 'success', runId, {}, job.requested_by);
  }
  async onConfirmFailed(job: JobDoc, error: string | null): Promise<void> {
    // The run stays pending (the rollback timer keeps running); the owner sees why the confirmation was refused.
    await this.ops().updateOne({ _id: String(job.params.runId), state: 'pending_confirm' }, { $set: { error: (error ?? 'confirmation failed').slice(0, 500) } });
  }
  async onRolledBack(job: JobDoc): Promise<void> {
    const runId = String(job.params.runId);
    await this.ops().updateOne({ _id: runId }, { $set: { state: 'rolled_back', rolled_back_at: this.d.now() }, $unset: { active: '' }, $addToSet: { job_ids: job._id } });
    await this.audit('ssh.hardening.rolled_back', 'success', runId, { by: 'owner' }, job.requested_by);
  }
  /** Marks the newest requested key operation of this user and key as done or failed. */
  async onKeyJobDone(job: JobDoc, ok: boolean, error?: string | null): Promise<void> {
    const kind = job.op === 'ssh.key_add' ? 'key_add' : 'key_remove';
    const doc = await this.ops().findOne({ kind, user: String(job.params.user), fingerprint: String(job.params.fingerprint), state: 'requested' }, { sort: { started_at: -1 } });
    if (doc) await this.ops().updateOne({ _id: doc._id }, { $set: { state: ok ? 'done' : 'failed', error: ok ? null : (error ?? 'failed').slice(0, 500) }, $addToSet: { job_ids: job._id } });
  }
  async onRevertDone(job: JobDoc): Promise<void> {
    await this.ops().insertOne({ _id: randomUUID(), kind: 'revert', state: 'done', user: 'root', started_at: this.d.now(), created_by: job.requested_by, job_ids: [job._id] });
  }

  // ------------------------------------------------------------------ views
  private async audit(action: string, result: 'success' | 'failure' | 'denied', targetId: string | null, details: Record<string, unknown>, actorId: string, meta: RequestMeta = {}) {
    await this.d.audit.append({ actorType: 'owner', actorId, action, result, ip: meta.ip, requestId: meta.requestId, targetType: 'ssh', targetId, details });
  }

  /** Updates run records from the root-written state files (the file is the truth after a restart or when the timer fired). */
  private async reconcile(): Promise<void> {
    const now = this.d.now();
    const open = await this.ops().find({ kind: { $in: ['verify_login', 'harden'] }, state: { $in: ['waiting_login', 'verified', 'applying', 'pending_confirm'] } }).limit(50).toArray();
    for (const op of open) {
      if (op.kind === 'verify_login') {
        if (op.state === 'waiting_login') {
          const file = await readSshLoginFile(this.d.opsDir, op._id);
          if (file?.found) {
            await this.ops().updateOne({ _id: op._id, state: 'waiting_login' }, { $set: { state: 'verified', evidence: { at: file.at ?? now.toISOString(), ip: file.ip ?? '', verifiedAt: file.checkedAt } } });
            continue;
          }
          if (op.expires_at && op.expires_at.getTime() < now.getTime()) await this.ops().updateOne({ _id: op._id, state: 'waiting_login' }, { $set: { state: 'expired' } });
        } else if (op.state === 'verified' && op.evidence?.verifiedAt && Date.parse(op.evidence.verifiedAt) + VERIFY_TTL_MS < now.getTime()) {
          await this.ops().updateOne({ _id: op._id, state: 'verified' }, { $set: { state: 'expired' } });
        }
        continue;
      }
      const f = await readSshHardenFile(this.d.opsDir, op._id);
      if (!f) continue;
      if (f.state === 'pending_confirm' && op.state !== 'pending_confirm') await this.ops().updateOne({ _id: op._id }, { $set: { state: 'pending_confirm', applied_at: new Date(f.appliedAt), deadline_at: new Date(f.deadline) } });
      else if (f.state === 'confirmed') await this.ops().updateOne({ _id: op._id }, { $set: { state: 'confirmed', confirmed_at: new Date(f.confirmedAt ?? now), error: null }, $unset: { active: '' } });
      else if (f.state === 'rolled_back') await this.ops().updateOne({ _id: op._id }, { $set: { state: 'rolled_back', rolled_back_at: new Date(f.rolledBackAt ?? now) }, $unset: { active: '' } });
      else if (f.state === 'rollback_failed') await this.ops().updateOne({ _id: op._id }, { $set: { state: 'rollback_failed', rolled_back_at: new Date(f.rolledBackAt ?? now), error: f.error ?? 'automatic rollback failed' }, $unset: { active: '' } });
      if (f.state === 'rolled_back' && op.state === 'pending_confirm') await this.audit('ssh.hardening.rolled_back', 'success', op._id, { by: f.rollbackBy ?? 'timer' }, 'system');
    }
    // An apply job that never reached the helper (API restart) leaves 'applying' without a file: fail it after a grace period.
    await this.ops().updateMany({ kind: 'harden', state: 'applying', started_at: { $lt: new Date(now.getTime() - 10 * 60_000) } }, { $set: { state: 'failed', error: 'the apply did not finish; check the job log' }, $unset: { active: '' } });
  }

  private async runView(op: OpDoc): Promise<SshRunView> {
    const kind = op.kind === 'verify_login' || op.kind === 'harden' ? op.kind : 'revert';
    let instructions: string[] | null = null;
    if (op.kind === 'verify_login' && op.state === 'waiting_login') {
      const addr = (await this.d.serverAddress()) ?? '<server address>';
      instructions = [
        `On YOUR computer (not on the server) open a terminal and run: ssh -i <your private key file> ${op.user}@${addr}`,
        'The login must use the key you chose; a password login does not count.',
        'When the login works, press "Check login" here. You have 30 minutes.',
      ];
    } else if (op.kind === 'harden' && op.state === 'pending_confirm') {
      const addr = (await this.d.serverAddress()) ?? '<server address>';
      instructions = [
        'Password login is now off. Open a NEW terminal on your computer and run:',
        `ssh -i <your private key file> ${op.user}@${addr}`,
        'Keep your current session open. When the new login works, press "Confirm" before the deadline; otherwise the previous settings come back automatically.',
      ];
    }
    const iso = (d?: Date | null) => (d ? d.toISOString() : null);
    return {
      id: op._id,
      kind,
      state: op.state,
      user: op.user,
      fingerprint: op.fingerprint ?? null,
      startedAt: op.started_at.toISOString(),
      expiresAt: iso(op.expires_at),
      appliedAt: iso(op.applied_at),
      deadlineAt: iso(op.deadline_at),
      confirmedAt: iso(op.confirmed_at),
      rolledBackAt: iso(op.rolled_back_at),
      evidence: op.evidence ? { at: op.evidence.at, ip: op.evidence.ip } : null,
      error: op.error ?? null,
      instructions,
    };
  }

  async run(id: string): Promise<SshRunView> {
    await this.reconcile();
    const op = await this.ops().findOne({ _id: id });
    if (!op || (op.kind !== 'verify_login' && op.kind !== 'harden')) throw new ServerError(404, 'not_found', 'run not found');
    return this.runView(op);
  }

  async status(): Promise<{ file: SshStatusFile | null; ageSeconds: number | null }> {
    const file = await readSshStatusFile(this.d.opsDir);
    return { file, ageSeconds: file ? Math.max(0, Math.floor((this.d.now().getTime() - Date.parse(file.at)) / 1000)) : null };
  }

  async view(): Promise<SshView> {
    await this.reconcile();
    const { file, ageSeconds } = await this.status();
    const [active, last, confirmed] = await Promise.all([
      this.ops().findOne({ kind: 'harden', state: { $in: ['applying', 'pending_confirm'] } }, { sort: { started_at: -1 } }),
      this.ops().findOne({ kind: { $in: ['harden', 'verify_login'] } }, { sort: { started_at: -1 } }),
      this.ops().findOne({ kind: 'harden', state: 'confirmed' }, { sort: { started_at: -1 } }),
    ]);
    let effective: SshView['effective'];
    if (file) effective = file.effective;
    else {
      const h = sshHardening(this.d.sshdRoot);
      effective = { passwordAuthentication: h.readable ? (h.passwordAuthentication ?? 'unknown') : 'unknown', permitRootLogin: h.readable ? (h.permitRootLogin ?? 'unknown') : 'unknown', pubkeyAuthentication: null, kbdInteractiveAuthentication: null, authenticationMethods: null, ports: [] };
    }
    const dropinManaged = file?.dropins.some((x) => x.managed && x.name === '00-betazen-hardening.conf') ?? false;
    return {
      source: file ? 'snapshot' : 'unprivileged',
      at: file?.at ?? null,
      ageSeconds,
      effective,
      dropins: file?.dropins ?? [],
      users: file?.users ?? [],
      access: file?.access ?? null,
      hardening: { applied: Boolean(confirmed) || dropinManaged, activeRun: active ? await this.runView(active) : null, lastRun: last ? await this.runView(last) : null },
      recovery: { consoleInstructions: CONSOLE_INSTRUCTIONS },
    };
  }

  // ------------------------------------------------------------------ commands
  private async requireSnapshot(): Promise<SshStatusFile> {
    const { file } = await this.status();
    if (!file) throw new ServerError(409, 'snapshot_missing', 'read the SSH state first (Refresh); the keys on the server are not known yet');
    return file;
  }
  private userIn(file: SshStatusFile, user: string) {
    const u = file.users.find((x) => x.user === user);
    if (!u) throw new ServerError(422, 'ssh_user_not_allowed', `${user} is not an account the controller may manage keys for`);
    return u;
  }

  refresh(actorId: string, meta: RequestMeta): Promise<JobDoc> {
    return this.d.jobs.start('ssh.status', {}, actorId, meta);
  }

  async addKey(raw: unknown, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc; fingerprint: string }> {
    const body = AddKeyBody.parse(raw);
    let parsed;
    try {
      parsed = parsePublicKey(body.publicKey);
      checkLabel(body.label);
    } catch (err) {
      if (err instanceof SshKeyError) throw new ServerError(422, err.code, err.message);
      throw err;
    }
    const file = await this.requireSnapshot();
    const u = this.userIn(file, body.user);
    if (u.keys.some((k) => k.fingerprint === parsed.fingerprint)) throw new ServerError(409, 'ssh_key_exists', 'this key is already authorized for that user');
    if (u.keys.length >= 50) throw new ServerError(422, 'ssh_key_invalid', 'that user already has 50 keys');
    await this.audit('ssh.key.add_requested', 'success', body.user, { user: body.user, fingerprint: parsed.fingerprint, type: parsed.type, label: body.label.slice(0, 60) }, actorId, meta);
    const job = await this.d.jobs.start('ssh.key_add', { user: body.user, fingerprint: parsed.fingerprint }, actorId, meta, { publicKey: `${parsed.type} ${parsed.blob}`, label: body.label.trim() });
    await this.ops().insertOne({ _id: randomUUID(), kind: 'key_add', state: 'requested', user: body.user, fingerprint: parsed.fingerprint, started_at: this.d.now(), created_by: actorId, job_ids: [job._id] });
    return { job, fingerprint: parsed.fingerprint };
  }

  async removeKey(raw: unknown, actorId: string, meta: RequestMeta): Promise<JobDoc> {
    const body = RemoveKeyBody.parse(raw);
    const file = await this.requireSnapshot();
    const u = this.userIn(file, body.user);
    if (!u.keys.some((k) => k.fingerprint === body.fingerprint)) throw new ServerError(404, 'not_found', 'that key is not in the list (refresh first)');
    const pending = await this.ops().findOne({ kind: 'harden', state: { $in: ['applying', 'pending_confirm'] }, fingerprint: body.fingerprint });
    if (pending) throw new ServerError(409, 'ssh_last_key', 'this key is the proof of the SSH hardening run that is waiting for confirmation');
    if (u.keys.length <= 1 && file.effective.passwordAuthentication === 'no') {
      throw new ServerError(409, 'ssh_last_key', 'this is the last key of that user and password login is off; removing it would lock you out. Add another key first.');
    }
    await this.audit('ssh.key.remove_requested', 'success', body.user, { user: body.user, fingerprint: body.fingerprint }, actorId, meta);
    const job = await this.d.jobs.start('ssh.key_remove', { user: body.user, fingerprint: body.fingerprint }, actorId, meta);
    await this.ops().insertOne({ _id: randomUUID(), kind: 'key_remove', state: 'requested', user: body.user, fingerprint: body.fingerprint, started_at: this.d.now(), created_by: actorId, job_ids: [job._id] });
    return job;
  }

  async startVerify(raw: unknown, actorId: string, meta: RequestMeta): Promise<SshRunView> {
    const body = VerifyBody.parse(raw);
    const file = await this.requireSnapshot();
    const u = this.userIn(file, body.user);
    if (!u.keys.some((k) => k.fingerprint === body.fingerprint)) throw new ServerError(422, 'ssh_key_invalid', 'that key is not authorized for the user (add it first, then refresh)');
    const now = this.d.now();
    const op: OpDoc = { _id: randomUUID(), kind: 'verify_login', state: 'waiting_login', user: body.user, fingerprint: body.fingerprint, started_at: now, expires_at: new Date(now.getTime() + VERIFY_TTL_MS), created_by: actorId, job_ids: [] };
    await this.ops().insertOne(op);
    await this.audit('ssh.login_check.started', 'success', op._id, { user: body.user, fingerprint: body.fingerprint }, actorId, meta);
    return this.runView(op);
  }

  async checkVerify(id: string, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc; run: SshRunView }> {
    await this.reconcile();
    const op = await this.ops().findOne({ _id: id, kind: 'verify_login' });
    if (!op) throw new ServerError(404, 'not_found', 'verification not found');
    if (op.state === 'expired') throw new ServerError(409, 'ssh_verification_expired', 'the 30 minutes are over; start the verification again');
    if (op.state !== 'waiting_login') return { job: await this.d.jobs.start('ssh.status', {}, actorId, meta), run: await this.runView(op) };
    const job = await this.d.jobs.start('ssh.login_check', { runId: op._id, user: op.user, fingerprint: op.fingerprint, since: Math.floor(op.started_at.getTime() / 1000) }, actorId, meta);
    return { job, run: await this.runView(op) };
  }

  async applyHardening(raw: unknown, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc; run: SshRunView }> {
    const body = ApplyBody.parse(raw);
    if (body.confirm !== 'HARDEN SSH') throw new ServerError(422, 'confirmation_mismatch', 'type HARDEN SSH to confirm', { confirmPhrase: 'HARDEN SSH' });
    await this.reconcile();
    const verify = await this.ops().findOne({ _id: body.verifyRunId, kind: 'verify_login' });
    if (!verify || verify.state !== 'verified' || !verify.fingerprint) throw new ServerError(409, 'ssh_login_not_verified', 'a key login of this user was not verified yet; verify it first');
    const verifiedAt = Date.parse(verify.evidence?.verifiedAt ?? '');
    const now = this.d.now();
    if (!Number.isFinite(verifiedAt) || now.getTime() - verifiedAt > VERIFY_TTL_MS) throw new ServerError(409, 'ssh_verification_expired', 'the verification is older than 30 minutes; verify the login again');
    if (verify.user === 'root' && body.permitRootLogin !== 'prohibit-password') throw new ServerError(422, 'ssh_root_lockout', 'you verified a root login: PermitRootLogin must stay "prohibit-password" (key only), otherwise root could no longer log in');
    const active = await this.ops().findOne({ kind: 'harden', active: true });
    if (active) throw new ServerError(409, 'ssh_hardening_active', 'another hardening run is waiting for confirmation or being applied');
    const file = await this.requireSnapshot();
    const u = this.userIn(file, verify.user);
    if (!u.keys.some((k) => k.fingerprint === verify.fingerprint)) throw new ServerError(409, 'ssh_login_not_verified', 'the verified key is no longer authorized for the user');
    const op: OpDoc = {
      _id: randomUUID(),
      kind: 'harden',
      state: 'applying',
      user: verify.user,
      fingerprint: verify.fingerprint,
      started_at: now,
      created_by: actorId,
      verify_run_id: verify._id,
      permit_root_login: body.permitRootLogin,
      rollback_seconds: body.rollbackSeconds,
      job_ids: [],
      active: true,
    };
    try {
      await this.ops().insertOne(op);
    } catch (err) {
      if (isDuplicateKey(err)) throw new ServerError(409, 'ssh_hardening_active', 'another hardening run is waiting for confirmation or being applied');
      throw err;
    }
    await this.audit('ssh.hardening.apply_requested', 'success', op._id, { user: op.user, fingerprint: op.fingerprint, permitRootLogin: body.permitRootLogin, rollbackSeconds: body.rollbackSeconds }, actorId, meta);
    try {
      const job = await this.d.jobs.start(
        'ssh.harden_apply',
        { runId: op._id, user: op.user, fingerprint: op.fingerprint, verifiedSince: Math.floor(verify.started_at.getTime() / 1000), permitRootLogin: body.permitRootLogin, rollbackSeconds: body.rollbackSeconds },
        actorId,
        meta,
      );
      await this.ops().updateOne({ _id: op._id }, { $addToSet: { job_ids: job._id } });
      return { job, run: await this.runView(op) };
    } catch (err) {
      await this.ops().deleteOne({ _id: op._id });
      throw err;
    }
  }

  private async pendingRun(id: string): Promise<OpDoc> {
    await this.reconcile();
    const op = await this.ops().findOne({ _id: id, kind: 'harden' });
    if (!op) throw new ServerError(404, 'not_found', 'run not found');
    if (op.state !== 'pending_confirm') throw new ServerError(409, 'ssh_run_not_pending', 'this run is not waiting for confirmation');
    return op;
  }

  async confirm(id: string, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc; run: SshRunView }> {
    const op = await this.pendingRun(id);
    const job = await this.d.jobs.start('ssh.harden_confirm', { runId: op._id }, actorId, meta);
    return { job, run: await this.runView(op) };
  }

  /** Protective: no step-up (it only restores the previous state that worked before). */
  async rollback(id: string, actorId: string, meta: RequestMeta): Promise<{ job: JobDoc; run: SshRunView }> {
    const op = await this.pendingRun(id);
    const job = await this.d.jobs.start('ssh.harden_rollback', { runId: op._id }, actorId, meta);
    return { job, run: await this.runView(op) };
  }

  async revert(raw: unknown, actorId: string, meta: RequestMeta): Promise<JobDoc> {
    const body = RevertBody.parse(raw);
    if (body.confirm !== 'REVERT SSH HARDENING') throw new ServerError(422, 'confirmation_mismatch', 'type REVERT SSH HARDENING to confirm', { confirmPhrase: 'REVERT SSH HARDENING' });
    await this.reconcile();
    if (await this.ops().findOne({ kind: 'harden', active: true })) throw new ServerError(409, 'ssh_hardening_active', 'a hardening run is waiting for confirmation; confirm or roll it back first');
    await this.audit('ssh.hardening.revert_requested', 'success', null, {}, actorId, meta);
    return this.d.jobs.start('ssh.harden_revert', {}, actorId, meta);
  }
}
