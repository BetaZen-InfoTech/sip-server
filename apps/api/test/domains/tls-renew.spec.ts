import { helperSteps, OP_SCHEMAS } from '../../src/agent/ops';
import '../../src/diagnostics/catalog'; // load the catalog first: the test files and helpers import each other
import type { DiagContext } from '../../src/diagnostics/catalog';
import { certTests } from '../../src/diagnostics/tests/cert';
import { DomainsController } from '../../src/http/domains.controller';
import type { AppContext } from '../../src/app-context';
import { JobError } from '../../src/jobs/job.service';

describe('Renew now: helper argv', () => {
  const base = { adminHost: 'sip-admin.example.com', apiHost: 'sip-api.example.com', staging: false, email: null };
  it('adds --force-renewal as the first helper argument only when asked', () => {
    expect(helperSteps('domains.activate', { ...base, forceRenewal: true })[0]).toEqual({ argv: ['tls-issue', '--force-renewal', 'production', '-', 'sip-admin.example.com', 'sip-api.example.com'] });
    expect(helperSteps('domains.activate', { ...base, forceRenewal: false })[0]).toEqual({ argv: ['tls-issue', 'production', '-', 'sip-admin.example.com', 'sip-api.example.com'] });
    expect(helperSteps('domains.activate', base)[0]!.argv).not.toContain('--force-renewal');
  });
  it('the parameter is a strict boolean', () => {
    expect(() => OP_SCHEMAS['domains.activate'].parse({ ...base, forceRenewal: 'yes' })).toThrow();
    expect(() => OP_SCHEMAS['domains.activate'].parse({ ...base, forceRenewal: true, other: 1 })).toThrow();
  });
});

describe('Renew now: owner route', () => {
  const req = { ownerSession: { ownerId: 'owner-1' }, headers: {}, ip: '10.0.0.1', get: () => 'jest' } as never;
  function ctx(active: unknown, startImpl?: (op: string, p: unknown) => Promise<unknown>) {
    const started: Array<{ op: string; p: unknown }> = [];
    const audits: Array<Record<string, unknown>> = [];
    const c = {
      store: { col: () => ({ findOne: async () => (active ? { _id: 'domains.active', value: active } : null) }) },
      jobs: { start: async (op: string, p: unknown) => (started.push({ op, p }), startImpl ? startImpl(op, p) : { _id: 'job-1', op, status: 'queued' }) },
      audit: { append: async (e: Record<string, unknown>) => void audits.push(e) },
      now: () => new Date(),
    } as unknown as AppContext;
    return { controller: new DomainsController(c), started, audits };
  }
  const active = { adminHost: 'sip-admin.example.com', apiHost: 'sip-api.example.com', staging: true, activatedAt: 'x', jobId: 'j' };

  it('starts one forced renewal job for the hostnames served now and writes an audit entry', async () => {
    const { controller, started, audits } = ctx(active);
    const r = await controller.renewNow({ confirm: true }, req);
    expect(r).toEqual({ job: { id: 'job-1', op: 'domains.activate', status: 'queued' } });
    expect(started).toEqual([{ op: 'domains.activate', p: { adminHost: 'sip-admin.example.com', apiHost: 'sip-api.example.com', staging: true, email: null, forceRenewal: true } }]);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'domains.tls_renew_requested', actorId: 'owner-1', result: 'success' });
  });
  it('needs the explicit confirmation, takes no hostnames from the caller and refuses unknown fields', async () => {
    const { controller, started } = ctx(active);
    for (const body of [{}, { confirm: false }, { confirm: true, adminHost: 'evil.example.org' }, { confirm: true, email: 'not an email' }]) await expect(controller.renewNow(body, req)).rejects.toBeDefined();
    expect(started).toHaveLength(0);
  });
  it('refuses when no certificate is active, and maps a running job to 409', async () => {
    await expect(ctx(null).controller.renewNow({ confirm: true }, req)).rejects.toMatchObject({ status: 409, code: 'not_active' });
    const busy = ctx(active, async () => {
      throw new JobError('busy', 'another privileged job is still running');
    });
    await expect(busy.controller.renewNow({ confirm: true }, req)).rejects.toMatchObject({ status: 409, code: 'busy' });
    expect(busy.audits).toHaveLength(0);
  });
});

describe('certificate diagnostics for the role hosts', () => {
  const find = (id: string) => certTests.find((t) => t.id === id)!;
  const c = (hosts: unknown[], rtc = { enabled: false, turnTls: false }) => ({ hosts: async () => hosts, rtc: async () => rtc }) as unknown as DiagContext;
  it('are in the catalog and skip when nothing applies', async () => {
    expect(find('cert.sip_tls')).toBeDefined();
    expect(find('cert.hosts_expiry')).toBeDefined();
    expect(await find('cert.sip_tls').run(c([{ role: 'rtc', fqdn: 'rtc.example.com', enabled: true }]))).toMatchObject({ status: 'skipped' });
    expect(await find('cert.sip_tls').run(c([{ role: 'sip', fqdn: 'sip.example.com', enabled: false }]))).toMatchObject({ status: 'skipped' });
    expect(await find('cert.hosts_expiry').run(c([{ role: 'turn', fqdn: 'turn.example.com', enabled: true }]))).toMatchObject({ status: 'skipped' });
    expect(await find('cert.hosts_expiry').run(c([]))).toMatchObject({ status: 'skipped' });
  });
});
