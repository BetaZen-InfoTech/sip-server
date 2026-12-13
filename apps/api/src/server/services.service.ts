import { hostname } from 'node:os';
import { z } from 'zod';
import type { RequestMeta } from '../auth/owner-auth.service';
import type { Store } from '../database/mongo';
import type { JobDoc, JobService } from '../jobs/job.service';
import type { AuditLog } from '../security/audit-log';
import { ALLOWED_UNITS, UNIT_ACTIONS, type AllowedUnit, type ServiceAction } from '../agent/ops-p15';
import { ServerError } from './errors';
import { readRebootFile } from './ops-files';
import { readEnvFile } from '../config';

export interface ServicesDeps {
  store: Store;
  audit: AuditLog;
  jobs: JobService;
  opsDir: string;
  runtimeEnvFile: string;
  now: () => Date;
  /** Calls that would be cut off (0 when the call runtime is off). */
  activeCalls: () => Promise<number>;
  hostname?: () => string;
}

const ControlBody = z.object({ force: z.boolean().optional(), confirm: z.string().max(80).optional() }).strict();
const RebootBody = z.object({ delaySeconds: z.number().int().min(60).max(600).default(120), confirm: z.string().max(120), force: z.boolean().optional() }).strict();

/** Fixed phrases for the service actions that interrupt live calls. */
const CALL_PHRASE: Partial<Record<`${AllowedUnit}:${ServiceAction}`, string>> = { 'asterisk:restart': 'RESTART ASTERISK', 'asterisk:stop': 'STOP ASTERISK', 'betazen-api:restart': 'RESTART API' };

export class ServerServicesService {
  constructor(private readonly d: ServicesDeps) {}

  /** Records what a successful reboot job scheduled or cancelled. */
  async recordReboot(job: JobDoc, cancelled: boolean): Promise<void> {
    const file = await readRebootFile(this.d.opsDir);
    await this.d.store.col<{ _id: string; value: unknown; updated_at: Date; updated_by: string }>('server_settings').updateOne(
      { _id: 'server.reboot' },
      { $set: { value: { scheduledFor: cancelled ? null : (file?.scheduledFor ?? null), jobId: job._id }, updated_at: this.d.now(), updated_by: job.requested_by } },
      { upsert: true },
    );
  }

  async control(unitRaw: string, actionRaw: string, bodyRaw: unknown, actorId: string, meta: RequestMeta): Promise<JobDoc> {
    if (!(ALLOWED_UNITS as readonly string[]).includes(unitRaw)) throw new ServerError(404, 'unit_not_allowed', 'this service cannot be controlled from the panel');
    const unit = unitRaw as AllowedUnit;
    if (!(UNIT_ACTIONS[unit] as readonly string[]).includes(actionRaw)) throw new ServerError(422, 'action_not_allowed', `${actionRaw} is not allowed for ${unit}`);
    const action = actionRaw as ServiceAction;
    const body = ControlBody.parse(bodyRaw ?? {});
    if (unit === 'coturn' && readEnvFile(this.d.runtimeEnvFile).TURN_ENABLED !== '1') {
      throw new ServerError(409, 'turn_disabled', 'TURN is switched off; enable it on the WebRTC page first');
    }
    const phrase = CALL_PHRASE[`${unit}:${action}`];
    if (phrase) {
      const active = await this.d.activeCalls();
      if (active > 0) {
        if (!body.force) throw new ServerError(409, 'active_calls', `${active} call(s) are active and would be cut off`, { activeCalls: active, confirmPhrase: phrase });
        if (body.confirm !== phrase) throw new ServerError(422, 'confirmation_mismatch', `type ${phrase} to confirm`, { confirmPhrase: phrase });
      }
    }
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'server.service.control_requested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'service', targetId: unit, details: { unit, action, forced: Boolean(body.force) } });
    return this.d.jobs.start('service.control', { unit, action }, actorId, meta);
  }

  async reboot(bodyRaw: unknown, actorId: string, meta: RequestMeta): Promise<JobDoc> {
    const body = RebootBody.parse(bodyRaw ?? {});
    const host = (this.d.hostname ?? hostname)();
    if (body.confirm !== `REBOOT ${host}`) throw new ServerError(422, 'confirmation_mismatch', `type REBOOT ${host} to confirm`, { confirmPhrase: `REBOOT ${host}` });
    const active = await this.d.activeCalls();
    if (active > 0 && !body.force) throw new ServerError(409, 'active_calls', `${active} call(s) are active and would be cut off; schedule the reboot later or repeat the request with force`, { activeCalls: active });
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'server.reboot.requested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'server', targetId: host, details: { delaySeconds: body.delaySeconds, activeCalls: active, forced: Boolean(body.force) } });
    return this.d.jobs.start('system.reboot', { delaySeconds: body.delaySeconds }, actorId, meta);
  }

  async cancelReboot(actorId: string, meta: RequestMeta): Promise<JobDoc> {
    await this.d.audit.append({ actorType: 'owner', actorId, action: 'server.reboot.cancel_requested', result: 'success', ip: meta.ip, requestId: meta.requestId, targetType: 'server', targetId: null });
    return this.d.jobs.start('system.reboot_cancel', {}, actorId, meta);
  }
}
