import { existsSync } from 'node:fs';
import { chmod, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AppContext } from '../app-context';
import { SETTING_ACTIVE_DOMAINS } from '../http/operations.controller';
import { setupStatus } from './setup-status';
import { ariStatus, diskUsage, hostFacts, managedServices, serviceStates, sshHardening, tlsCertInfo } from './system-info';

export interface SelfTestResult {
  name: string;
  ok: boolean;
  /** Failure reason, or a note for a check that passed with a caveat. */
  detail?: string;
}

/**
 * Exercises, read-only, everything the admin panel's pages read: database collections, host
 * facts, DNS/IP detection, certificates, jobs, applications, setup status, audit chain.
 *
 * The installer runs it as the service user inside the service's own systemd sandbox, so a call
 * the sandbox refuses (a missing address family, a read-only path, a database privilege) fails the
 * install instead of surfacing later as an "internal error" in the panel.
 */
export async function selfTest(ctx: AppContext): Promise<SelfTestResult[]> {
  const checks: Array<[string, () => Promise<string | void>]> = [
    ['database', async () => {
      const i = await ctx.store.info();
      if (!i.transactions) throw new Error('transactions are not available');
      return `MongoDB ${i.version}`;
    }],
    ['host facts', async () => void hostFacts()],
    ['disk usage', async () => ((await diskUsage('/')) ? undefined : 'not measurable')],
    ['service states', async () => {
      const s = await serviceStates(managedServices(ctx.config));
      const unknown = Object.entries(s).filter(([, v]) => v === 'unknown').map(([k]) => k);
      if (unknown.length === Object.keys(s).length) throw new Error('systemctl gave no answer for any service');
      return unknown.length ? `unknown: ${unknown.join(', ')}` : undefined;
    }],
    ['asterisk ari', async () => {
      const a = await ariStatus(ctx.config.BETAZEN_RUNTIME_ENV_FILE);
      return a.reachable ? undefined : `not reachable (${a.error ?? 'unknown'})`;
    }],
    ['call runtime', async () => {
      const st = await ctx.calls.status();
      await ctx.calls.active();
      return st.connected ? undefined : `not connected (${st.lastError ?? 'runtime off'})`;
    }],
    ['recordings and cdr', async () => {
      await ctx.recordings.policy();
      await ctx.recordings.list({ limit: 1 });
      const c = await ctx.cdr.status();
      await ctx.cdr.list({ limit: 1 });
      return c.configured ? undefined : 'cdr file not present yet';
    }],
    // Phase 10: the API must be able to write IVR and AI prompt audio.
    ['prompts_dir_writable', async () => {
      const dir = ctx.config.BETAZEN_PROMPTS_DIR;
      if (!existsSync(dir)) return `missing: ${dir} (the installer creates it)`;
      const probe = join(dir, `.selftest-${process.pid}`);
      await writeFile(probe, 'x', { mode: 0o640 });
      await chmod(probe, 0o640);
      await unlink(probe);
    }],
    ['ssh settings', async () => void sshHardening()],
    ['ip certificate', async () => {
      const t = tlsCertInfo(ctx.config.BETAZEN_TLS_CERT_FILE, ctx.now());
      if (t.error) throw new Error(t.error);
      return t.present ? undefined : 'no certificate file';
    }],
    ['domains & public ip', async () => {
      const o = await ctx.domains.overview();
      return o.publicIpv4.effective ? `public IPv4 ${o.publicIpv4.effective}` : 'public IPv4 not detected (enter it in Domains & SSL)';
    }],
    ['tls state', async () => {
      await ctx.store.col<{ _id: string }>('server_settings').findOne({ _id: SETTING_ACTIVE_DOMAINS });
      await ctx.jobs.lastSucceeded('domains.activate');
    }],
    ['jobs', async () => void (await ctx.jobs.list(5))],
    ['applications', async () => {
      for (const a of await ctx.apps.list()) {
        await ctx.apps.credentials(a._id);
        await ctx.webhooks.list(a._id);
      }
    }],
    ['setup status', async () => {
      const owner = await ctx.auth.ownerProfile();
      await setupStatus(ctx, owner?.id ?? '00000000-0000-4000-8000-000000000000');
      return owner ? undefined : 'no owner enrolled yet';
    }],
    ['audit chain', async () => {
      const v = await ctx.audit.verifyChain();
      if (!v.ok) throw new Error(`hash chain broken at entry ${v.brokenAtId}`);
      return `${v.checked} entries`;
    }],
  ];
  const out: SelfTestResult[] = [];
  for (const [name, run] of checks) {
    try {
      const detail = await run();
      out.push(detail ? { name, ok: true, detail } : { name, ok: true });
    } catch (err) {
      out.push({ name, ok: false, detail: err instanceof Error ? `${err.name}: ${err.message}` : String(err) });
    }
  }
  return out;
}
