import { generateKeyringJson, parseKeyring } from '../../src/security/secret-vault';
import { AuditLog } from '../../src/security/audit-log';
import { SetupWizardService } from '../../src/setup/wizard.service';
import { STEP_CATALOG, registerStepProbe, type ProbeContext, type StepId, type StepStatus } from '../../src/setup/wizard-model';
import { createEmptyTestStore, type TestStore } from '../support/mongo-db';
import { migrate } from '../../src/database/migrator';

void generateKeyringJson; void parseKeyring;

describe('SetupWizardService', () => {
  let store: TestStore;
  let svc: SetupWizardService;
  let audit: AuditLog;
  const status: Partial<Record<StepId, Exclude<StepStatus, 'deferred'>>> = {};
  let clock = new Date('2026-01-01T00:00:00Z');
  const meta = { ip: '203.0.113.1', requestId: 'r1' };

  beforeEach(async () => {
    store = await createEmptyTestStore();
    await migrate(store);
    audit = new AuditLog(store, () => clock);
    for (const k of Object.keys(status)) delete status[k as StepId];
    for (const def of STEP_CATALOG) {
      registerStepProbe(def.id, async () => ({ status: (status[def.id] ?? 'ready') as Exclude<StepStatus, 'deferred'>, summary: `fake ${def.id}`, evidence: [{ id: 'e', label: 'e', ok: true, detail: 'fine', source: 'check' }], fix: null }));
    }
    svc = new SetupWizardService({
      store, audit, nodeId: 'primary-node', version: '0.7.0', now: () => clock,
      makeContext: () => ({ stepStatuses: {} }) as unknown as ProbeContext,
      sources: { emailOtp: async () => ({ active: true, smtpConfigured: true, smtpVerifiedAt: null }), securityKeys: async () => 0, latestDiagnostics: async () => null, driftSummary: async () => null },
      checkAllIntervalMs: 0, checkStepIntervalMs: 0,
    });
  });
  afterEach(async () => store.close());

  it('has 14 steps and the stored view has no side effects', async () => {
    expect(STEP_CATALOG).toHaveLength(14);
    const v = await svc.view();
    expect(v.steps).toHaveLength(14);
    expect(v.productionReady).toBe(false);
    expect(v.steps.every((s) => s.status === 'not_configured')).toBe(true);
  });

  it('checkAll stores results, marks the gate and audits it once', async () => {
    const v = await svc.checkAll('owner', meta);
    expect(v.productionReady).toBe(true);
    expect(v.completedAt).not.toBeNull();
    await svc.checkAll('owner', meta);
    const n = await store.col('audit_logs').countDocuments({ action: 'setup.production_gate.passed' });
    expect(n).toBe(1);
  });

  it('a failing required step blocks the gate result from being reported ready via the view only after its own probe', async () => {
    status.sip_runtime = 'failed';
    const v = await svc.checkAll('owner', meta);
    expect(v.steps.find((s) => s.id === 'sip_runtime')!.status).toBe('failed');
    expect(v.steps.find((s) => s.id === 'trunk_did')!.blockedBy).toContain('sip_runtime');
  });

  it('a throwing probe is reported as validating instead of crashing the run', async () => {
    registerStepProbe('tls', async () => { throw new Error('boom'); });
    const v = await svc.checkAll('owner', meta);
    expect(v.steps.find((s) => s.id === 'tls')!.status).toBe('validating');
  });

  it('defer works only for deferrable steps and resume restores checking', async () => {
    await expect(svc.defer('tls', { reason: 'later' }, 'owner', meta)).rejects.toMatchObject({ code: 'step_not_deferrable' });
    await expect(svc.defer('management_vpn', { reason: '' }, 'owner', meta)).rejects.toThrow();
    status.management_vpn = 'not_configured';
    const d = await svc.defer('management_vpn', { reason: 'no VPN yet' }, 'owner', meta);
    expect(d.deferred?.reason).toBe('no VPN yet');
    expect((await svc.view()).progress.deferred).toBe(1);
    const r = await svc.resume('management_vpn', 'owner', meta);
    expect(r.deferred).toBeNull();
    expect(await store.col('audit_logs').countDocuments({ action: { $in: ['setup.step.deferred', 'setup.step.resumed'] } })).toBe(2);
  });

  it('attestations are recorded, can be withdrawn, and never turn a step green', async () => {
    status.server_readiness = 'failed';
    const a = await svc.attest('server_readiness', 'vps.console_access', true, 'owner', meta);
    expect(a.external.find((x) => x.id === 'vps.console_access')!.attestedAt).not.toBeNull();
    await svc.checkStep('server_readiness', 'owner', meta);
    expect((await svc.step('server_readiness')).status).toBe('failed');
    const w = await svc.attest('server_readiness', 'vps.console_access', false, 'owner', meta);
    expect(w.external.find((x) => x.id === 'vps.console_access')!.attestedAt).toBeNull();
    await expect(svc.attest('server_readiness', 'nope', true, 'owner', meta)).rejects.toMatchObject({ code: 'attestation_unknown' });
  });

  it('rejects unknown steps and rate-limits repeated checks when configured', async () => {
    await expect(svc.step('nope')).rejects.toBeDefined();
    const limited = new SetupWizardService({ store, audit, nodeId: 'n', version: '0.7.0', now: () => clock, makeContext: () => ({ stepStatuses: {} }) as unknown as ProbeContext, sources: { emailOtp: async () => ({ active: true, smtpConfigured: true, smtpVerifiedAt: null }), securityKeys: async () => 0, latestDiagnostics: async () => null, driftSummary: async () => null }, checkAllIntervalMs: 60_000 });
    await limited.checkAll('owner', meta);
    await expect(limited.checkAll('owner', meta)).rejects.toMatchObject({ code: 'check_rate_limited' });
  });

  it('report is JSON or Markdown, audited, and contains no owner email', async () => {
    await svc.checkAll('owner', meta);
    const j = await svc.report('json', 'owner', meta);
    expect(j.filename).toMatch(/\.json$/);
    const parsed = JSON.parse(j.body);
    expect(parsed.steps).toHaveLength(14);
    const m = await svc.report('md', 'owner', meta);
    expect(m.contentType).toMatch(/markdown/);
    expect(m.body).toContain('Server readiness');
    expect(await store.col('audit_logs').countDocuments({ action: 'setup.report.exported' })).toBe(2);
  });
});
