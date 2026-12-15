import { useState, type FormEvent } from 'react';
import { appsApi } from '../../../api-bizenly';
import type { Credential } from '../../../api';
import { useStepUp } from '../../../StepUp';
import { usePublicEndpoint } from '../../../public-endpoint';
import { DataTable, FilterSelect, Pagination, SearchBox, useClientTable, type Column } from '../../../table';
import { Badge, CodeBlock, ErrorNote, Field, SecretOnce, SubmitButton, formatTime } from '../../../ui';
import { ConfirmPanel } from '../../ops-common';
import { useAction } from '../../applications/hooks';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

const MAX_ACTIVE = 5;

/** API credentials (OAuth 2.0 client credentials) of the Bizenly application: list, create, revoke. */
export default function Credentials({ appId, app, reloadApp }: SectionProps) {
  const withStepUp = useStepUp();
  const endpoint = usePublicEndpoint();
  const create = useAction();
  const revoke = useAction();
  const [label, setLabel] = useState('');
  const [secret, setSecret] = useState<{ items: { label: string; value: string }[]; notice: string } | null>(null);
  const [revoking, setRevoking] = useState<Credential | null>(null);

  const active = app.credentials.filter((c) => !c.revokedAt).length;
  const table = useClientTable<Credential>(app.credentials, {
    search: (c) => `${c.clientId} ${c.label ?? ''}`,
    filters: { state: (c) => (c.revokedAt ? 'revoked' : 'active') },
    pageSize: 10,
    initialSort: { id: 'created', dir: 'desc' },
    sorters: { created: (c) => c.createdAt, used: (c) => c.lastUsedAt ?? '' },
  });

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    await create.run(async () => {
      const r = await withStepUp(() => appsApi.createCredential(appId, label.trim() || undefined));
      setSecret({ notice: r.notice, items: [{ label: 'client_id', value: r.clientId }, { label: 'client_secret', value: r.clientSecret }] });
      setLabel('');
      reloadApp();
    });
  }

  async function onRevoke() {
    if (!revoking) return;
    const target = revoking;
    const ok = await revoke.run(async () => {
      await withStepUp(() => appsApi.revokeCredential(appId, target.id));
      return true;
    });
    if (ok) {
      setRevoking(null);
      reloadApp();
    }
  }

  const columns: Column<Credential>[] = [
    { id: 'clientId', header: 'Client ID', cell: (c) => <span className="break-all font-mono text-xs">{c.clientId}</span> },
    { id: 'label', header: 'Label', cell: (c) => c.label ?? <span className="text-slate-400">-</span>, hideBelow: 'sm' },
    { id: 'state', header: 'State', cell: (c) => (c.revokedAt ? <Badge tone="gray">revoked</Badge> : <Badge tone="green">active</Badge>) },
    { id: 'created', header: 'Created', cell: (c) => <span className="text-xs">{formatTime(c.createdAt)}</span>, sort: (c) => c.createdAt, hideBelow: 'md' },
    {
      id: 'used',
      header: 'Last used',
      cell: (c) => <span className="text-xs">{c.revokedAt ? `revoked ${formatTime(c.revokedAt)}` : c.lastUsedAt ? formatTime(c.lastUsedAt) : 'never used'}</span>,
      sort: (c) => c.lastUsedAt ?? '',
    },
    {
      id: 'actions',
      header: '',
      className: 'text-right',
      cell: (c) =>
        c.revokedAt ? null : (
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" data-testid={`credential-revoke-${c.id}`} onClick={() => setRevoking(c)}>
            Revoke
          </button>
        ),
    },
  ];

  return (
    <section className="card p-5" data-testid="bizenly-credentials">
      <SectionHeader
        title="API credentials"
        help={
          <>
            <p>
              The Bizenly backend authenticates with an OAuth 2.0 client ID and secret and receives access tokens that last one hour. The secret is shown once, when it is created; only a keyed hash is stored here. The credential
              belongs to the Bizenly <strong>backend</strong>: never put it in a browser or mobile app.
            </p>
            <p>
              To replace a credential without downtime: create the new one, deploy it in the Bizenly backend, check that its "last used" time moves, then revoke the old one. Revoking ends every access token issued with that credential at
              once. At most {MAX_ACTIVE} credentials can be active at the same time.
            </p>
          </>
        }
      />
      {app.status !== 'active' && (
        <p className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900" data-testid="credentials-inactive">
          The application is <strong>{app.status}</strong>. Credentials work only while it is active; activate it under <a className="underline" href="#/applications">Connected applications</a> once a credential exists.
        </p>
      )}
      {secret && (
        <div className="mb-4" data-testid="app-secret">
          <SecretOnce items={secret.items} notice={secret.notice} onDone={() => setSecret(null)} />
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-end gap-3">
        <SearchBox value={table.query} onChange={table.setQuery} placeholder="Search client ID or label" testId="credentials-search" />
        <FilterSelect
          label="State"
          value={table.filters.state ?? ''}
          options={[
            { value: 'active', label: 'Active' },
            { value: 'revoked', label: 'Revoked' },
          ]}
          onChange={(v) => table.setFilter('state', v)}
        />
        <span className="text-xs text-slate-500">
          {active} of {MAX_ACTIVE} active
        </span>
      </div>
      <DataTable
        rows={table.rows}
        columns={columns}
        rowKey={(c) => c.id}
        testId="bizenly-credentials-table"
        sort={table.sort}
        onSort={table.setSort}
        empty={app.credentials.length === 0 ? 'No credential yet. Create one below; the secret is displayed only once.' : 'No credential matches the search or filter.'}
      />
      <Pagination page={table.page} pageCount={table.pageCount} onPage={table.setPage} />

      {revoking && (
        <ConfirmPanel
          title={`Revoke ${revoking.clientId}?`}
          confirmLabel="Revoke credential"
          danger
          busy={revoke.busy}
          error={revoke.error}
          onConfirm={() => void onRevoke()}
          onCancel={() => setRevoking(null)}
          testId="credential-revoke-confirm"
        >
          The Bizenly backend loses access immediately: every access token issued with this credential stops working and cannot be restored. Make sure the replacement credential is already deployed.
        </ConfirmPanel>
      )}

      <form onSubmit={onCreate} className="mt-5 border-t border-slate-100 pt-4" data-testid="credential-create">
        <h3 className="font-medium">Create a credential</h3>
        <ErrorNote error={create.error} />
        <div className="mt-2 flex flex-wrap items-end gap-3">
          <div className="min-w-[14rem] flex-1">
            <Field label="Label (optional)" hint="For your own reference, for example production or staging.">
              <input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} placeholder="production" />
            </Field>
          </div>
          <div className="pb-5">
            <SubmitButton busy={create.busy} className="btn btn-primary">
              Create credential
            </SubmitButton>
          </div>
        </div>
        {active >= MAX_ACTIVE && <p className="text-sm text-amber-800">The limit of {MAX_ACTIVE} active credentials is reached. Revoke one first; the server refuses a sixth.</p>}
      </form>

      <CodeBlock
        title="Get a token (replace the placeholders)"
        code={`curl -s ${endpoint.url}/auth/token \\\n  -u 'CLIENT_ID:CLIENT_SECRET' \\\n  -d grant_type=client_credentials\n\ncurl -s ${endpoint.url}/me -H 'Authorization: Bearer ACCESS_TOKEN'`}
      />
    </section>
  );
}
