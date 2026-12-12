import { downloadFile, useAction, Info, Section } from '../ops-common';
import { ErrorNote, Spinner } from '../../ui';

/** Readiness report: JSON or Markdown, no secrets, generated from the stored wizard state. */
export function Report() {
  const a = useAction();
  return (
    <Section title="Readiness report" hint="A snapshot of every wizard step with its evidence and the latest diagnostics summary. It contains no secrets, no sessions and no owner email.">
      <Info>Keep it as evidence for your own records. Run "Check all" on the Wizard tab first so the report is current.</Info>
      <ErrorNote error={a.error} />
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" disabled={a.busy} onClick={() => void a.run(() => downloadFile('/setup/report?format=md', 'betazen-readiness.md'))}>
          {a.busy && <Spinner />}Download Markdown
        </button>
        <button type="button" className="btn btn-secondary" disabled={a.busy} onClick={() => void a.run(() => downloadFile('/setup/report?format=json', 'betazen-readiness.json'))}>
          Download JSON
        </button>
      </div>
    </Section>
  );
}
