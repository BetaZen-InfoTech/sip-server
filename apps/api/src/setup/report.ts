import type { DiagStatus, WizardView } from './wizard-model';

/**
 * Readiness report (JSON and Markdown). It contains no secrets, no owner email (shown as "owner"),
 * no session or token data and only evidence text produced by the probes.
 */
export interface ReadinessReport {
  generatedAt: string;
  nodeId: string;
  version: string;
  productionReady: boolean;
  steps: {
    id: string;
    number: number;
    title: string;
    status: string;
    summary: string;
    evidence: { label: string; ok: boolean | null; detail: string; source: string }[];
    external: { label: string; attested: boolean }[];
  }[];
  diagnostics: { id: string; finishedAt: string | null; summary: Record<DiagStatus, number>; criticalFailures: number } | null;
  notes: string[];
}

export const REPORT_NOTES = [
  'Statuses come from checks run by the server. Items marked "confirmed by you" are your own statements about things the server cannot see; they never turn a check green.',
  'Steps marked not_installed belong to modules that are not part of this release.',
  'This report contains no passwords, tokens, keys or personal data.',
];

export function buildReport(view: WizardView, diagnostics: ReadinessReport['diagnostics'], version: string, now: Date): ReadinessReport {
  return {
    generatedAt: now.toISOString(),
    nodeId: view.nodeId,
    version,
    productionReady: view.productionReady,
    steps: view.steps.map((s) => ({
      id: s.id,
      number: s.number,
      title: s.title,
      status: s.status,
      summary: s.summary,
      evidence: s.evidence.map((e) => ({ label: e.label, ok: e.ok, detail: e.detail, source: e.source })),
      external: s.external.map((x) => ({ label: x.label, attested: x.attestedAt !== null })),
    })),
    diagnostics,
    notes: REPORT_NOTES,
  };
}

const mark = (ok: boolean | null) => (ok === true ? 'OK' : ok === false ? 'NOT OK' : 'n/a');
/** Escapes the characters that would change Markdown structure; evidence text is data, not markup. */
const esc = (s: string) => s.replace(/[\\`*_{}[\]<>#|]/g, (c) => `\\${c}`).replace(/\r?\n/g, ' ');

export function reportToMarkdown(r: ReadinessReport): string {
  const out: string[] = [];
  out.push('# BetaZen SIP Controller readiness report', '');
  out.push(`- Generated: ${r.generatedAt}`, `- Node: ${esc(r.nodeId)}`, `- Version: ${esc(r.version)}`, `- Production ready: ${r.productionReady ? 'yes' : 'no'}`, '');
  out.push('## Steps', '');
  for (const s of r.steps) {
    out.push(`### ${s.number}. ${esc(s.title)} (${s.status})`, '', esc(s.summary), '');
    if (s.evidence.length) {
      out.push('Evidence:', '');
      for (const e of s.evidence) out.push(`- [${mark(e.ok)}] ${esc(e.label)}: ${esc(e.detail)} (${e.source})`);
      out.push('');
    }
    if (s.external.length) {
      out.push('Outside the server:', '');
      for (const x of s.external) out.push(`- ${x.attested ? '[confirmed by you]' : '[not confirmed]'} ${esc(x.label)}`);
      out.push('');
    }
  }
  out.push('## Diagnostics', '');
  if (r.diagnostics) {
    out.push(`- Run: ${r.diagnostics.id}`, `- Finished: ${r.diagnostics.finishedAt ?? 'running'}`, `- Critical failures: ${r.diagnostics.criticalFailures}`, `- Summary: ${Object.entries(r.diagnostics.summary).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  } else out.push('No diagnostics run yet.');
  out.push('', '## Notes', '');
  for (const n of r.notes) out.push(`- ${n}`);
  out.push('');
  return out.join('\n');
}

export function reportFilename(now: Date, ext: 'json' | 'md'): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `betazen-readiness-${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}.${ext}`;
}
