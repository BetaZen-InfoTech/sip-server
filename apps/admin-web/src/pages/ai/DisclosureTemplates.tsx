import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { DisclosureSettings, DisclosureTemplate } from '../../api-hardening';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, SubmitButton } from '../../ui';
import { Gate, Section, fmtTime, useAction, useLoad } from '../ops-common';
import { Check, Text } from './form';

const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

function Editor({ initial, onDone, onCancel }: { initial: DisclosureTemplate | null; onDone: () => void; onCancel: () => void }) {
  const a = useAction();
  const [name, setName] = useState(initial?.name ?? '');
  const [rows, setRows] = useState<{ lang: string; text: string }[]>(
    initial ? Object.entries(initial.texts).map(([lang, text]) => ({ lang, text })) : [{ lang: 'en', text: '' }],
  );
  const [local, setLocal] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const langs = rows.map((r) => r.lang.trim());
    if (rows.length === 0) return setLocal('Add at least one language.');
    if (langs.some((l) => !LANG_RE.test(l))) return setLocal('Use language codes like en, hi, bn or en-IN.');
    if (new Set(langs).size !== langs.length) return setLocal('Each language can appear once.');
    if (rows.some((r) => r.text.trim() === '')) return setLocal('Every language needs a text.');
    setLocal(null);
    const texts = Object.fromEntries(rows.map((r) => [r.lang.trim(), r.text.trim()]));
    const r = await a.run(() => (initial ? api('PATCH', `/ai/disclosure-templates/${initial.id}`, { name: name.trim(), texts }) : api('POST', '/ai/disclosure-templates', { name: name.trim(), texts })));
    if (r !== undefined) onDone();
  }

  return (
    <form onSubmit={submit} className="my-3 rounded-lg border border-slate-200 p-4" data-testid="disclosure-editor">
      <Text label="Template name" value={name} onChange={setName} max={80} required />
      {rows.map((r, i) => (
        <div key={i} className="mb-3 grid grid-cols-1 gap-x-3 sm:grid-cols-[8rem_1fr_auto]">
          <input className="input" aria-label="Language code" value={r.lang} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, lang: e.target.value } : x)))} />
          <textarea className="input" rows={2} maxLength={300} aria-label={`Disclosure text (${r.lang})`} value={r.text} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={rows.length <= 1} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
            Remove
          </button>
        </div>
      ))}
      <button type="button" className="btn btn-secondary mb-3 px-2 py-1 text-xs" disabled={rows.length >= 10} onClick={() => setRows([...rows, { lang: '', text: '' }])}>
        Add language
      </button>
      {(local !== null || a.error != null) && (
        <p role="alert" className="mb-2 text-sm text-rose-700">
          {local ?? (a.error instanceof Error ? a.error.message : 'Saving failed.')}
        </p>
      )}
      <div className="flex gap-2">
        <SubmitButton busy={a.busy}>Save draft</SubmitButton>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Owner-approved AI disclosure templates. Applications can only publish agents that use an approved template. */
export function DisclosureTemplates() {
  const withStepUp = useStepUp();
  const list = useLoad<{ items: DisclosureTemplate[] }>('/ai/disclosure-templates');
  const settings = useLoad<DisclosureSettings>('/ai/disclosure-settings');
  const a = useAction();
  const [editing, setEditing] = useState<DisclosureTemplate | 'new' | null>(null);
  const reload = () => {
    void list.reload();
    void settings.reload();
  };
  return (
    <div data-testid="disclosure-templates">
      <Section title="Rule for application agents" hint="An application (for example Bizenly) can publish an AI agent only when it uses a template you approved here.">
        <Gate state={settings}>
          {(s) => (
            <Check
              label="Require an approved template for agents created through the application API"
              checked={s.requireTemplateForApps}
              onChange={(v) => void a.run(() => withStepUp(() => api('PUT', '/ai/disclosure-settings', { requireTemplateForApps: v }))).then(reload)}
              hint="Turning this off lets application agents publish with their own disclosure text. Changing it needs a fresh verification."
            />
          )}
        </Gate>
      </Section>
      <Section
        title="Disclosure templates"
        hint="The spoken notice that tells callers they are talking to an AI. Approving freezes a version; edit by creating a new version."
        actions={
          <button type="button" className="btn btn-primary" onClick={() => setEditing('new')}>
            New template
          </button>
        }
      >
        {a.error != null && (
          <p role="alert" className="mb-2 text-sm text-rose-700">
            {a.error instanceof Error ? a.error.message : 'The action failed.'}
          </p>
        )}
        {editing && (
          <Editor
            key={editing === 'new' ? 'new' : editing.id}
            initial={editing === 'new' ? null : editing}
            onCancel={() => setEditing(null)}
            onDone={() => {
              setEditing(null);
              reload();
            }}
          />
        )}
        <Gate state={list}>
          {(d) =>
            d.items.length === 0 ? (
              <EmptyState>No templates yet.</EmptyState>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500">
                    <th className="py-1 pr-3">Name</th>
                    <th className="pr-3">Version</th>
                    <th className="pr-3">State</th>
                    <th className="pr-3">Languages</th>
                    <th className="pr-3">Approved</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {d.items.map((t) => (
                    <tr key={t.id} className="border-t border-slate-100 align-top" data-testid={`disclosure-${t.name}`}>
                      <td className="py-1.5 pr-3 font-medium">{t.name}</td>
                      <td className="pr-3">v{t.version}</td>
                      <td className="pr-3">
                        <Badge tone={t.state === 'approved' ? 'green' : t.state === 'draft' ? 'amber' : 'gray'}>{t.state}</Badge>
                      </td>
                      <td className="pr-3 text-xs">{t.languages.join(', ')}</td>
                      <td className="pr-3 text-xs">{t.approvedAt ? fmtTime(t.approvedAt) : '—'}</td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {t.state === 'draft' && (
                            <>
                              <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setEditing(t)}>
                                Edit
                              </button>
                              <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={a.busy} onClick={() => void a.run(() => withStepUp(() => api('POST', `/ai/disclosure-templates/${t.id}/approve`, {}))).then(reload)}>
                                Approve
                              </button>
                            </>
                          )}
                          {t.state !== 'draft' && (
                            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={a.busy} onClick={() => void a.run(() => api('POST', `/ai/disclosure-templates/${t.id}/new-version`, {})).then(reload)}>
                              New version
                            </button>
                          )}
                          {t.state !== 'retired' && (
                            <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={a.busy} onClick={() => void a.run(() => withStepUp(() => api('POST', `/ai/disclosure-templates/${t.id}/retire`, {}))).then(reload)}>
                              Retire
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          }
        </Gate>
      </Section>
    </div>
  );
}
