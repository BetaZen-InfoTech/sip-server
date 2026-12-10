import { useMemo, useState, type FormEvent } from 'react';
import { api, listOf, type ApplicationDetail, type Tenant } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Loading, LoadFailed, SubmitButton, TableWrap } from '../../ui';
import { useAction, useResource } from './hooks';

export function Tenants({ app }: { app: ApplicationDetail }) {
  const withStepUp = useStepUp();
  const { data, error, loading, reload } = useResource(async () => listOf<Tenant>(await api('GET', `/applications/${app.id}/tenants`), 'tenants'), [app.id]);
  const { busy, error: actionError, run } = useAction();
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [externalRef, setExternalRef] = useState('');
  const [agencyId, setAgencyId] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const workstations = useMemo(() => (Array.isArray(app.mapping.workstationIds) ? (app.mapping.workstationIds as string[]) : []), [app.mapping]);
  const refLabel =
    app.kind === 'bizenly' ? 'Workstation ID' : app.kind === 'waapi' ? 'WAapi account ID or phone number ID' : app.kind === 'meta_whatsapp' ? 'Phone number ID' : 'External reference';
  const refHint =
    app.kind === 'bizenly'
      ? 'Must be one of the workstation IDs in the application mapping.'
      : app.kind === 'custom'
        ? 'Letters, digits and . _ : - only (up to 128 characters).'
        : 'Must equal the value in the application mapping.';

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data ?? []).filter((t) => !q || t.name.toLowerCase().includes(q) || t.externalRef.toLowerCase().includes(q));
  }, [data, search]);

  async function create(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await withStepUp(() =>
        api('POST', `/applications/${app.id}/tenants`, { name: name.trim(), externalRef: externalRef.trim(), ...(agencyId.trim() ? { agencyId: agencyId.trim() } : {}) }),
      );
      setName('');
      setExternalRef('');
      setAgencyId('');
      setNotice(null);
      await reload(true);
    });
  }

  async function importMapping() {
    await run(async () => {
      const r = await withStepUp(() => api<unknown>('POST', `/applications/${app.id}/tenants/import-mapping`));
      const n = listOf<Tenant>(r, 'tenants', 'created').length;
      setNotice(n > 0 ? `Imported ${n} tenant(s) from the mapping.` : 'Nothing to import: every mapped entry already has a tenant.');
      await reload(true);
    });
  }

  return (
    <section className="card p-5" data-testid="app-tenants">
      <h3 className="font-medium">Tenants</h3>
      <p className="mt-1 text-sm text-slate-600">
        A tenant is the application's business unit
        {app.kind === 'bizenly' ? ' (one Bizenly workstation)' : ''}. Voice accounts and numbers belong to a tenant, and the application can only see its own tenants. Only you create them
        here.
      </p>
      <ErrorNote error={actionError} />
      {notice && <p className="mb-3 text-sm text-emerald-700">{notice}</p>}
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <input className="input max-w-xs" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name or reference" aria-label="Search tenants" />
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void importMapping()}>
          Import from mapping
        </button>
      </div>

      {loading && !data ? (
        <Loading />
      ) : error && !data ? (
        <LoadFailed error={error} onRetry={() => void reload()} />
      ) : rows.length === 0 ? (
        <div className="mt-3">
          <EmptyState testId="tenants-empty">
            {(data ?? []).length === 0
              ? 'No tenants yet. Create one below, or import the entries of the application mapping.'
              : 'No tenant matches the search.'}
          </EmptyState>
        </div>
      ) : (
        <TableWrap>
          <table className="mt-3 w-full text-sm" data-testid="tenant-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Name</th>
                <th className="pr-3">Reference</th>
                <th className="pr-3">Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id} className="border-t border-slate-100 align-top" data-testid={`tenant-${t.externalRef}`}>
                  <td className="py-1.5 pr-3">{t.name}</td>
                  <td className="pr-3 font-mono text-xs">{t.externalRef}</td>
                  <td className="pr-3">
                    <div className="flex flex-wrap gap-1">
                      <Badge tone={t.status === 'active' ? 'green' : 'gray'}>{t.status}</Badge>
                      <Badge tone={t.usable ? 'green' : 'red'}>{t.usable ? 'usable' : 'not mapped'}</Badge>
                    </div>
                  </td>
                  <td className="whitespace-nowrap text-right">
                    {t.status === 'active' ? (
                      <button
                        className="btn btn-secondary px-2 py-1 text-xs"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`Disable tenant ${t.name}? Its voice accounts stop working for the application.`))
                            void run(async () => {
                              await api('PATCH', `/applications/${app.id}/tenants/${t.id}`, { status: 'disabled' });
                              await reload(true);
                            });
                        }}
                      >
                        Disable
                      </button>
                    ) : (
                      <button
                        className="btn btn-secondary px-2 py-1 text-xs"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await withStepUp(() => api('PATCH', `/applications/${app.id}/tenants/${t.id}`, { status: 'active' }));
                            await reload(true);
                          })
                        }
                      >
                        Enable
                      </button>
                    )}{' '}
                    <button
                      className="btn btn-danger px-2 py-1 text-xs"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`Delete tenant ${t.name}? This is refused while it still has voice accounts.`))
                          void run(async () => {
                            await withStepUp(() => api('DELETE', `/applications/${app.id}/tenants/${t.id}`));
                            await reload(true);
                          });
                      }}
                    >
                      Delete
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}

      <form onSubmit={create} className="mt-4 border-t border-slate-100 pt-4">
        <h4 className="mb-3 text-sm font-medium">New tenant</h4>
        <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
          <Field label="Tenant name">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} />
          </Field>
          <Field label={refLabel} hint={refHint}>
            {app.kind === 'bizenly' && workstations.length > 0 ? (
              <select className="input" value={externalRef} onChange={(e) => setExternalRef(e.target.value)} required>
                <option value="">Choose a workstation…</option>
                {workstations.map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            ) : (
              <input className="input font-mono" value={externalRef} onChange={(e) => setExternalRef(e.target.value)} required pattern="[A-Za-z0-9_.:\-]{1,128}" />
            )}
          </Field>
          {app.kind === 'bizenly' && (
            <Field label="Agency ID (optional)" hint="Must equal the agency in the mapping when the mapping has one.">
              <input className="input font-mono" value={agencyId} onChange={(e) => setAgencyId(e.target.value)} />
            </Field>
          )}
        </div>
        <SubmitButton busy={busy} className="btn btn-primary">
          Create tenant
        </SubmitButton>
      </form>
    </section>
  );
}
