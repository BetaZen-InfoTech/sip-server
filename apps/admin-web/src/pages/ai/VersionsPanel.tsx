import { useState } from 'react';
import { api, ApiFailure } from '../../api';
import type { AiAgentDetail } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, Field, formatTime, TableWrap } from '../../ui';
import { useAction } from '../applications/hooks';
import { ConfirmDialog, VoiceError } from '../voice/common';

export function VersionsPanel({ agent, dirty, onChanged }: { agent: AiAgentDetail; dirty: boolean; onChanged: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState<{ kind: 'publish' } | { kind: 'rollback'; v: number } | null>(null);
  const errors = agent.issues.filter((i) => i.severity === 'error' && i.code !== 'provider_key_missing').length;
  const keyMissing = agent.issues.some((i) => i.code === 'provider_key_missing');
  const apiIssues = error instanceof ApiFailure && Array.isArray(error.body.issues) ? (error.body.issues as { message: string }[]) : [];

  async function publish() {
    setConfirm(null);
    await run(async () => {
      await withStepUp(() => api('POST', `/ai/agents/${agent.id}/publish`, { draftRev: agent.draftRev, ...(note.trim() ? { note: note.trim() } : {}) }));
      setNote('');
      await onChanged();
    });
  }
  async function rollback(v: number) {
    setConfirm(null);
    await run(async () => {
      await withStepUp(() => api('POST', `/ai/agents/${agent.id}/rollback`, { version: v }));
      await onChanged();
    });
  }

  return (
    <div data-testid="agent-versions">
      <section className="mb-6 rounded-lg border border-slate-200 p-4">
        <h3 className="font-medium">Publish the draft</h3>
        <p className="mt-1 text-sm text-slate-600">
          Publishing checks the draft, generates the disclosure and message speech with your text-to-speech provider, and freezes a new version. Calls already running keep their version.
        </p>
        <VoiceError error={error} />
        {apiIssues.length > 0 && (
          <ul className="mb-3 list-disc pl-5 text-sm text-rose-800">
            {apiIssues.slice(0, 8).map((i, n) => (
              <li key={n}>{i.message}</li>
            ))}
          </ul>
        )}
        {keyMissing && <div className="mb-3 text-sm text-amber-800">BLOCKED: a provider used by this draft has no API key. Publishing is refused until the key is set.</div>}
        {dirty && <div className="mb-3 text-sm text-amber-800">You have unsaved changes. Save the draft first.</div>}
        {errors > 0 && <div className="mb-3 text-sm text-rose-800">The draft has {errors} error(s). Fix them on the Configure tab first.</div>}
        <Field label="Note for this version (optional)">
          <input className="input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <button className="btn btn-primary" disabled={busy || dirty || errors > 0 || agent.archived} onClick={() => setConfirm({ kind: 'publish' })}>
          Publish
        </button>
      </section>
      <h3 className="mb-2 font-medium">Versions</h3>
      {agent.versions.length === 0 ? (
        <EmptyState testId="agent-versions-empty">Nothing is published yet.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Version</th>
                <th className="pr-3">Created</th>
                <th className="pr-3">Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {agent.versions.map((v) => (
                <tr key={v.version} className="border-t border-slate-100">
                  <td className="py-1.5 pr-3">
                    v{v.version} {v.published && <Badge tone="green">live</Badge>}
                  </td>
                  <td className="pr-3 text-xs">{formatTime(v.createdAt)}</td>
                  <td className="pr-3 text-xs">{v.note || <span className="text-slate-500">-</span>}</td>
                  <td className="text-right">
                    <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy || v.published || agent.archived} onClick={() => setConfirm({ kind: 'rollback', v: v.version })}>
                      Roll back to this
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {confirm?.kind === 'publish' && (
        <ConfirmDialog title="Publish this agent?" confirmLabel="Publish" busy={busy} onConfirm={() => void publish()} onCancel={() => setConfirm(null)}>
          The saved draft becomes the live version. Speech for the disclosure and messages is generated now and may be billed by the provider.
          {agent.config.kind === 'voice_agent' && agent.config.handover.target?.kind === 'external' && ' The handover dials an external number, so a fresh verification is required.'}
        </ConfirmDialog>
      )}
      {confirm?.kind === 'rollback' && (
        <ConfirmDialog title={`Roll back to v${confirm.v}?`} confirmLabel="Roll back" busy={busy} onConfirm={() => void rollback(confirm.v)} onCancel={() => setConfirm(null)}>
          Version {confirm.v} becomes the live version. The draft is not changed.
        </ConfirmDialog>
      )}
    </div>
  );
}
