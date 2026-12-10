import { useState } from 'react';
import { api } from '../../api';
import type { AiOverview } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, formatTime } from '../../ui';
import { useAction } from '../applications/hooks';
import { ConfirmDialog, VoiceError } from '../voice/common';

/** The owner's acknowledgment that call audio may be processed by an external AI provider. Required before any AI audio leaves the server. */
export function ComplianceCard({ overview, onChanged }: { overview: AiOverview; onChanged: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [confirm, setConfirm] = useState(false);
  const c = overview.compliance;
  const current = c.acknowledged && c.version === c.currentVersion;

  async function ack() {
    setConfirm(false);
    await run(async () => {
      await withStepUp(() => api('POST', '/ai/compliance/acknowledge', { version: c.currentVersion }));
      await onChanged();
    });
  }
  return (
    <section className="card p-5" data-testid="ai-compliance">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-medium">Data-processing acknowledgment</h2>
        {current ? <Badge tone="green">Acknowledged</Badge> : <Badge tone="amber">BLOCKED until acknowledged</Badge>}
      </div>
      <VoiceError error={error} />
      <p className="mt-2 text-sm text-slate-600">
        AI agents, live translation and call transcription send call audio or text to external providers. Read the statement and acknowledge it once. Every AI or translation call also plays a spoken
        disclosure to the caller first; this cannot be switched off.
      </p>
      <details className="mt-3 rounded-lg bg-slate-50 p-3 text-sm">
        <summary className="cursor-pointer font-medium">Show the statement (version {c.currentVersion})</summary>
        <div className="mt-2 whitespace-pre-wrap text-slate-700" data-testid="compliance-text">
          {c.text}
        </div>
      </details>
      {c.acknowledged && (
        <p className="mt-2 text-xs text-slate-500">
          Acknowledged version {c.version}
          {c.at ? ` on ${formatTime(c.at)}` : ''}.{!current && ' A newer statement exists; acknowledge it again.'}
        </p>
      )}
      {!current && (
        <button className="btn btn-primary mt-3" disabled={busy} onClick={() => setConfirm(true)}>
          I have read it and acknowledge
        </button>
      )}
      {confirm && (
        <ConfirmDialog title="Acknowledge data processing?" confirmLabel="Acknowledge" busy={busy} onConfirm={() => void ack()} onCancel={() => setConfirm(false)}>
          You confirm that you are responsible for lawful use: caller disclosure, recording consent, cross-border processing, provider retention and the telemarketing rules that apply to you. This is
          recorded in the audit log.
        </ConfirmDialog>
      )}
    </section>
  );
}
