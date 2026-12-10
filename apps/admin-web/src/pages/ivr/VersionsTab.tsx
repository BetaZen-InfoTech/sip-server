import { useEffect, useRef, useState } from 'react';
import { api, ApiFailure } from '../../api';
import type { IvrFlowDetail, IvrFlowView, IvrVersionView, ValidationIssue } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, Field, formatTime, TableWrap } from '../../ui';
import { useAction } from '../applications/hooks';
import { ConfirmDialog, downloadJson, VoiceError } from '../voice/common';

export function VersionsTab({ flow, dirty, onChanged, onImported }: { flow: IvrFlowDetail; dirty: boolean; onChanged: () => Promise<void>; onImported: (id: string) => void }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState<{ kind: 'publish' } | { kind: 'rollback'; v: IvrVersionView } | null>(null);
  const importRef = useRef<HTMLInputElement>(null);
  // Re-check the saved draft when this tab opens: prompts may have been added since the flow was loaded.
  const [checked, setChecked] = useState<ValidationIssue[]>(flow.issues);
  useEffect(() => {
    let alive = true;
    api<{ issues: ValidationIssue[] }>('POST', `/ivr/flows/${flow.id}/validate`, {}, { background: true })
      .then((r) => alive && setChecked(r.issues))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [flow.id, flow.draftRev]);
  const errors = checked.filter((i) => i.severity === 'error').length;
  const missing = error instanceof ApiFailure && Array.isArray(error.body.missing) ? (error.body.missing as { key: string; lang: string }[]) : [];
  const issues = error instanceof ApiFailure && Array.isArray(error.body.issues) ? (error.body.issues as { message: string }[]) : [];

  async function publish() {
    setConfirm(null);
    await run(async () => {
      await withStepUp(() => api('POST', `/ivr/flows/${flow.id}/publish`, { draftRev: flow.draftRev, ...(note.trim() ? { note: note.trim() } : {}) }));
      setNote('');
      await onChanged();
    });
  }
  async function rollback(v: IvrVersionView) {
    setConfirm(null);
    await run(async () => {
      await withStepUp(() => api<IvrFlowView>('POST', `/ivr/flows/${flow.id}/rollback`, { version: v.version }));
      await onChanged();
    });
  }
  async function exportVersion(which: 'draft' | number) {
    await run(async () => {
      const doc = await api<unknown>('GET', `/ivr/flows/${flow.id}/export?version=${which}`);
      downloadJson(`${flow.name.replace(/[^A-Za-z0-9_-]+/g, '_')}-${which}.json`, doc);
    });
  }
  async function importFile(file: File) {
    await run(async () => {
      let document: unknown;
      try {
        document = JSON.parse(await file.text());
      } catch {
        throw new ApiFailure(0, 'invalid_file', 'The file is not valid JSON.');
      }
      const d = await api<IvrFlowDetail>('POST', '/ivr/flows/import', { document });
      onImported(d.id);
    });
  }

  return (
    <div data-testid="ivr-versions">
      <section className="mb-6 rounded-lg border border-slate-200 p-4">
        <h3 className="font-medium">Publish the draft</h3>
        <p className="mt-1 text-sm text-slate-600">
          Publishing freezes the saved draft as a new version and makes it live. Calls already in progress keep the version they started with. A version can be restored later with Roll back.
          {flow.hasExternalTransfer && ' This flow dials an external number, so publishing needs a fresh verification.'}
        </p>
        <VoiceError error={error} />
        {missing.length > 0 && (
          <ul className="mb-3 list-disc pl-5 text-sm text-rose-800" data-testid="missing-prompts">
            {missing.map((m) => (
              <li key={`${m.key}-${m.lang}`}>
                Prompt <span className="font-mono">{m.key}</span> has no audio in <span className="font-mono">{m.lang}</span>
              </li>
            ))}
          </ul>
        )}
        {issues.length > 0 && (
          <ul className="mb-3 list-disc pl-5 text-sm text-rose-800">
            {issues.slice(0, 8).map((i, n) => (
              <li key={n}>{i.message}</li>
            ))}
          </ul>
        )}
        {dirty && <div className="mb-3 text-sm text-amber-800">You have unsaved changes. Save the draft first.</div>}
        {errors > 0 && <div className="mb-3 text-sm text-rose-800">The draft has {errors} error(s). Fix them on the Design tab first.</div>}
        <Field label="Note for this version (optional)">
          <input className="input" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <button className="btn btn-primary" disabled={busy || dirty || errors > 0 || flow.archived} onClick={() => setConfirm({ kind: 'publish' })}>
          Publish
        </button>
      </section>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="font-medium">Versions</h3>
        <div className="ml-auto flex flex-wrap gap-2">
          <button className="btn btn-secondary px-3 py-1 text-xs" disabled={busy} onClick={() => void exportVersion('draft')}>
            Export draft
          </button>
          <button className="btn btn-secondary px-3 py-1 text-xs" disabled={busy} onClick={() => importRef.current?.click()}>
            Import as new flow
          </button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            aria-label="Import flow file"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void importFile(f);
            }}
          />
        </div>
      </div>
      {flow.versions.length === 0 ? (
        <EmptyState testId="versions-empty">Nothing is published yet. Callers get this flow only after you publish it and route a number to it.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-sm" data-testid="version-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Version</th>
                <th className="pr-3">Created</th>
                <th className="pr-3">Nodes</th>
                <th className="pr-3">Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {flow.versions.map((v) => (
                <tr key={v.version} className="border-t border-slate-100 align-top" data-testid={`version-${v.version}`}>
                  <td className="py-1.5 pr-3">
                    v{v.version} {v.published && <Badge tone="green">live</Badge>} {v.hasExternalTransfer && <Badge tone="blue">external</Badge>}
                  </td>
                  <td className="pr-3 text-xs">{formatTime(v.createdAt)}</td>
                  <td className="pr-3">{v.nodeCount}</td>
                  <td className="pr-3 text-xs">{v.note || <span className="text-slate-500">-</span>}</td>
                  <td className="whitespace-nowrap text-right">
                    <button className="btn btn-secondary mr-2 px-2 py-1 text-xs" disabled={busy} onClick={() => void exportVersion(v.version)}>
                      Export
                    </button>
                    <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy || v.published || flow.archived} onClick={() => setConfirm({ kind: 'rollback', v })}>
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
        <ConfirmDialog title="Publish this flow?" confirmLabel="Publish" busy={busy} onConfirm={() => void publish()} onCancel={() => setConfirm(null)}>
          The saved draft becomes version {(flow.versions[0]?.version ?? 0) + 1} and goes live for every number routed to this flow.
        </ConfirmDialog>
      )}
      {confirm?.kind === 'rollback' && (
        <ConfirmDialog title={`Roll back to v${confirm.v.version}?`} confirmLabel="Roll back" busy={busy} onConfirm={() => void rollback(confirm.v)} onCancel={() => setConfirm(null)}>
          Version {confirm.v.version} becomes the live version. The draft is not changed.
        </ConfirmDialog>
      )}
    </div>
  );
}
