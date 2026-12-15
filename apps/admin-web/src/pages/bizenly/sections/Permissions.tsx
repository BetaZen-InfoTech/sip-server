import { useMemo, useState } from 'react';
import { appsApi } from '../../../api-bizenly';
import { useStepUp } from '../../../StepUp';
import { DataTable, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, ErrorNote } from '../../../ui';
import { ConfirmPanel } from '../../ops-common';
import { useAction, useResource } from '../../applications/hooks';
import { LoadGate, SectionHeader } from '../common';
import type { SectionProps } from '../types';

type Row = { scope: string; description: string; granted: boolean; recommended: boolean; known: boolean };

/** Scopes of the application: what it may do now, and what exists but has not been granted. */
export default function Permissions({ appId, app, reloadApp }: SectionProps) {
  const withStepUp = useStepUp();
  const catalog = useResource(() => appsApi.catalog(), []);
  const act = useAction();
  const [pending, setPending] = useState<{ scope: string; grant: boolean } | null>(null);

  const rows: Row[] = useMemo(() => {
    const c = catalog.data;
    if (!c) return [];
    const recommended = new Set(c.kinds.find((k) => k.kind === app.kind)?.defaultScopes ?? []);
    const known = new Set(c.scopes.map((s) => s.scope));
    const out: Row[] = c.scopes.map((s) => ({ scope: s.scope, description: s.description, granted: app.scopes.includes(s.scope), recommended: recommended.has(s.scope), known: true }));
    for (const s of app.scopes) if (!known.has(s)) out.push({ scope: s, description: 'Not in this server\'s scope catalogue (legacy or removed).', granted: true, recommended: false, known: false });
    return out;
  }, [catalog.data, app.scopes, app.kind]);

  const granted = rows.filter((r) => r.granted);
  const available = rows.filter((r) => !r.granted);
  const missingRecommended = available.filter((r) => r.recommended);

  const gt = useClientTable<Row>(granted, { search: (r) => `${r.scope} ${r.description}`, pageSize: 15 });
  const av = useClientTable<Row>(available, { search: (r) => `${r.scope} ${r.description}`, filters: { rec: (r) => (r.recommended ? 'recommended' : 'other') }, pageSize: 15 });

  async function apply() {
    if (!pending) return;
    const p = pending;
    const next = p.grant ? [...app.scopes, p.scope] : app.scopes.filter((s) => s !== p.scope);
    const ok = await act.run(async () => {
      await withStepUp(() => appsApi.setScopes(appId, next));
      return true;
    });
    if (ok) {
      setPending(null);
      reloadApp();
    }
  }

  const cols = (grant: boolean): Column<Row>[] => [
    {
      id: 'scope',
      header: 'Scope',
      cell: (r) => (
        <span>
          <span className="font-mono text-xs">{r.scope}</span> {r.recommended && !grant && <Badge tone="blue">default for Bizenly</Badge>} {!r.known && <Badge tone="amber">unknown</Badge>}
        </span>
      ),
    },
    { id: 'description', header: 'What it allows', cell: (r) => <span className="text-slate-600">{r.description}</span>, hideBelow: 'sm' },
    {
      id: 'action',
      header: '',
      className: 'text-right',
      cell: (r) => (
        <button
          type="button"
          className={`btn px-2 py-1 text-xs ${grant ? 'btn-secondary' : 'btn-primary'}`}
          data-testid={`scope-${grant ? 'revoke' : 'grant'}-${r.scope.replace(/[^a-z0-9]/gi, '-')}`}
          disabled={act.busy}
          onClick={() => setPending({ scope: r.scope, grant: !grant })}
        >
          {grant ? 'Remove' : 'Grant'}
        </button>
      ),
    },
  ];

  return (
    <section className="card p-5" data-testid="bizenly-permissions">
      <SectionHeader
        title="Permissions"
        help={
          <>
            <p>
              A scope is a permission the Bizenly application may use on the public API. A request needing a scope that is not granted is refused with 403 <code>insufficient_scope</code>.
            </p>
            <p>
              Granting a scope needs a fresh identity check. Removing a scope immediately ends all access tokens of the application, so Bizenly fetches a new token that no longer carries it. Grant only what Bizenly needs.
            </p>
          </>
        }
      />
      <LoadGate state={catalog}>
        {() => (
          <div className="space-y-6">
            {missingRecommended.length > 0 && (
              <p className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900" data-testid="scopes-missing-defaults">
                {missingRecommended.length} scope(s) that new Bizenly applications get by default are not granted here:{' '}
                <span className="font-mono text-xs">{missingRecommended.map((r) => r.scope).join(', ')}</span>. Features that need them are unavailable to this application until you grant them.
              </p>
            )}
            {pending && (
              <ConfirmPanel
                title={pending.grant ? `Grant ${pending.scope}?` : `Remove ${pending.scope}?`}
                confirmLabel={pending.grant ? 'Grant scope' : 'Remove scope'}
                danger={!pending.grant}
                busy={act.busy}
                error={act.error}
                onConfirm={() => void apply()}
                onCancel={() => setPending(null)}
                testId="scope-confirm"
              >
                {pending.grant
                  ? 'The application can use this permission as soon as it requests a new token.'
                  : 'All access tokens of the application end now. Calls made with them fail until the application requests a new token; running calls are not hung up.'}
              </ConfirmPanel>
            )}
            {!pending && <ErrorNote error={act.error} />}

            <div>
              <div className="mb-2 flex flex-wrap items-center gap-3">
                <h3 className="font-medium">Granted ({granted.length})</h3>
                <SearchBox value={gt.query} onChange={gt.setQuery} placeholder="Search granted scopes" testId="scopes-granted-search" />
              </div>
              <DataTable rows={gt.rows} columns={cols(true)} rowKey={(r) => r.scope} testId="scopes-granted-table" empty="No scope is granted: the application can obtain tokens but cannot use any endpoint." />
              <Pagination page={gt.page} pageCount={gt.pageCount} onPage={gt.setPage} />
            </div>

            <div>
              <div className="mb-2 flex flex-wrap items-center gap-3">
                <h3 className="font-medium">Available but not granted ({available.length})</h3>
                <SearchBox value={av.query} onChange={av.setQuery} placeholder="Search available scopes" testId="scopes-available-search" />
                <select className="input w-auto" aria-label="Show" value={av.filters.rec ?? ''} onChange={(e) => av.setFilter('rec', e.target.value)}>
                  <option value="">Show: all</option>
                  <option value="recommended">Defaults for Bizenly only</option>
                  <option value="other">Others</option>
                </select>
              </div>
              <DataTable rows={av.rows} columns={cols(false)} rowKey={(r) => r.scope} testId="scopes-available-table" empty="Every scope that exists on this server is granted." />
              <Pagination page={av.page} pageCount={av.pageCount} onPage={av.setPage} />
            </div>
          </div>
        )}
      </LoadGate>
    </section>
  );
}
