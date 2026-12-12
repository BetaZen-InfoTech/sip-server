import { buildReport, reportToMarkdown, reportFilename } from '../../src/setup/report';
import type { WizardView } from '../../src/setup/wizard-model';

const view = (): WizardView => ({
  nodeId: 'n', startedAt: null, completedAt: null, currentStep: null, productionReady: false, checkedAt: null,
  progress: { ready: 0, total: 1, required: 1, requiredReady: 0, deferred: 0, notInstalled: 0 },
  steps: [{
    id: 'tls', number: 5, title: 'TLS | <b>certs</b>', purpose: 'p', ownerPhase: 5, required: true, deferrable: false, status: 'failed',
    summary: 'bad | cert\nnewline', evidence: [{ id: 'a', label: 'L', ok: false, detail: 'd | x', source: 'check', at: 'z' }],
    automatic: [], external: [{ id: 'x', label: 'Added records', who: 'owner', attestable: true, attestedAt: '2026-01-01T00:00:00Z' }],
    fix: null, links: [], prerequisites: [], blockedBy: [], checkedAt: null, lastReadyAt: null, deferred: null,
  }],
});

describe('readiness report', () => {
  const now = new Date('2026-03-04T05:06:07Z');
  it('builds JSON without internal fields and marks attestations as owner statements', () => {
    const r = buildReport(view(), null, '0.7.0', now);
    expect(r.steps[0]!.external).toEqual([{ label: 'Added records', attested: true }]);
    expect(r.notes.length).toBeGreaterThan(0);
    expect(Object.keys(r).sort()).toEqual(['diagnostics', 'generatedAt', 'nodeId', 'notes', 'productionReady', 'steps', 'version']);
  });
  it('escapes Markdown table separators and newlines', () => {
    const md = reportToMarkdown(buildReport(view(), null, '0.7.0', now));
    expect(md).not.toContain('bad | cert');
    expect(md).not.toMatch(/bad .*\nnewline/);
    expect(md).toContain('confirmed by you');
  });
  it('filenames are timestamped and safe', () => {
    expect(reportFilename(now, 'json')).toMatch(/^[A-Za-z0-9._-]+\.json$/);
    expect(reportFilename(now, 'md')).toMatch(/\.md$/);
  });
});
