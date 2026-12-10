import type { Store } from '../database/mongo';
import { JobError } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import type { RequestMeta } from './application.service';

export const SETTING_AUTO_APPLY = 'apps.auto_apply';

interface SettingDoc {
  _id: string;
  value: { enabled?: boolean } | unknown;
  updated_at: Date;
  updated_by: string;
}

export interface ProvisioningDeps {
  store: Store;
  audit: AuditLog;
  now: () => Date;
  /** Runs `SipService.apply`: renders and starts the apply job. Throws JobError('busy') while another job runs. */
  apply: (actorId: string, meta: RequestMeta) => Promise<unknown>;
  /** Number of voice accounts waiting for an apply. */
  pending: () => Promise<number>;
  log?: (level: 'warn' | 'error', msg: string) => void;
  debounceMs?: number;
  retryMs?: number;
  maxRetries?: number;
}

/**
 * Optional automatic apply (owner opt-in, default off). Voice-account changes call `touch()`; 30 s after
 * the last change the pending changes are applied, so applications get working accounts without the
 * owner clicking Apply. The owner can leave this off and keep applying by hand.
 */
export class ProvisioningApplier {
  private timer: NodeJS.Timeout | null = null;
  private retries = 0;
  private readonly debounceMs: number;
  private readonly retryMs: number;
  private readonly maxRetries: number;

  constructor(private readonly d: ProvisioningDeps) {
    this.debounceMs = d.debounceMs ?? 30_000;
    this.retryMs = d.retryMs ?? 30_000;
    this.maxRetries = d.maxRetries ?? 10;
  }

  private settings() {
    return this.d.store.col<SettingDoc>('server_settings');
  }

  async getSettings(): Promise<{ autoApply: boolean }> {
    const s = await this.settings().findOne({ _id: SETTING_AUTO_APPLY });
    return { autoApply: (s?.value as { enabled?: boolean } | undefined)?.enabled === true };
  }

  async setSettings(autoApply: boolean, actorId: string, meta: RequestMeta = {}): Promise<{ autoApply: boolean }> {
    await this.settings().updateOne({ _id: SETTING_AUTO_APPLY }, { $set: { value: { enabled: autoApply }, updated_at: this.d.now(), updated_by: actorId } }, { upsert: true });
    await this.d.audit.append({
      actorType: 'owner',
      actorId,
      action: 'provisioning.settings_updated',
      result: 'success',
      ip: meta.ip,
      requestId: meta.requestId,
      targetType: 'server_setting',
      targetId: SETTING_AUTO_APPLY,
      details: { autoApply },
    });
    if (autoApply) this.touch();
    return { autoApply };
  }

  /** A voice account changed: (re)start the debounce. */
  touch(): void {
    this.retries = 0;
    // Nothing is scheduled while the owner has not opted in.
    this.getSettings()
      .then((s) => {
        if (s.autoApply) this.schedule(this.debounceMs);
      })
      .catch(() => undefined);
  }

  private schedule(ms: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.run().catch((e) => this.d.log?.('error', `auto-apply failed: ${e instanceof Error ? e.message : String(e)}`));
    }, ms);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** One attempt. Never throws. Exposed for tests. */
  async run(): Promise<'applied' | 'off' | 'nothing' | 'busy' | 'gave_up' | 'failed'> {
    try {
      if (!(await this.getSettings()).autoApply) return 'off';
      if ((await this.d.pending()) === 0) return 'nothing';
      try {
        await this.d.apply('system', { requestId: 'auto-apply' });
      } catch (err) {
        if (err instanceof JobError && err.code === 'busy') {
          if (this.retries >= this.maxRetries) return 'gave_up';
          this.retries++;
          this.schedule(this.retryMs);
          return 'busy';
        }
        throw err;
      }
      await this.d.audit.append({
        actorType: 'system',
        actorId: 'system',
        action: 'provisioning.auto_apply_started',
        result: 'success',
        requestId: 'auto-apply',
        targetType: 'server_setting',
        targetId: SETTING_AUTO_APPLY,
        details: {},
      });
      return 'applied';
    } catch (err) {
      this.d.log?.('error', `auto-apply failed: ${err instanceof Error ? err.message : String(err)}`);
      return 'failed';
    }
  }
}
