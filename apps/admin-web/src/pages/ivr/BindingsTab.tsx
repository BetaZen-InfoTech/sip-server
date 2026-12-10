import { useState } from 'react';
import { api, listOf } from '../../api';
import type { DidRouteView, IvrFlowDetail } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, Loading, LoadFailed, TableWrap } from '../../ui';
import { useAction, useResource } from '../applications/hooks';
import { ConfirmDialog, VoiceError } from '../voice/common';

const EFFECTIVE: Record<DidRouteView['effective'], { tone: 'green' | 'amber' | 'gray' | 'blue'; text: string }> = {
  endpoint: { tone: 'blue', text: 'Goes to an extension' },
  managed: { tone: 'green', text: 'Active' },
  apply_required: { tone: 'amber', text: 'Apply required' },
  inactive_direct_mode: { tone: 'amber', text: 'Inactive: direct mode' },
  unrouted: { tone: 'gray', text: 'Not routed' },
};

/** Which numbers reach this flow. Setting a route needs no SIP apply when the number already rings an extension. */
export function BindingsTab({ flow }: { flow: IvrFlowDetail }) {
  const withStepUp = useStepUp();
  const routes = useResource(async () => listOf<DidRouteView>(await api('GET', '/did-routes'), 'routes', 'didRoutes'), []);
  const { busy, error, run } = useAction();
  const [confirm, setConfirm] = useState<{ did: string; action: 'set' | 'clear' } | null>(null);
  const notLive = flow.publishedVersion == null;

  async function apply(did: string, action: 'set' | 'clear') {
    setConfirm(null);
    await run(async () => {
      if (action === 'set') await withStepUp(() => api('PUT', `/did-routes/${encodeURIComponent(did)}`, { target: { kind: 'ivr', flowId: flow.id } }));
      else await withStepUp(() => api('DELETE', `/did-routes/${encodeURIComponent(did)}`));
      await routes.reload(true);
    });
  }

  return (
    <div data-testid="ivr-bindings">
      <p className="mb-3 text-sm text-slate-600">
        A number routed to this flow is answered by the IVR instead of ringing its extension. A number that has no extension needs one SIP configuration apply before the route is active.
      </p>
      {notLive && <div className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">This flow has no published version. A route to it is not used until you publish (calls then use the normal routing).</div>}
      <VoiceError error={error} />
      {routes.loading && !routes.data ? (
        <Loading />
      ) : routes.error && !routes.data ? (
        <LoadFailed error={routes.error} onRetry={() => void routes.reload()} />
      ) : (routes.data ?? []).length === 0 ? (
        <EmptyState testId="bindings-empty">No numbers exist yet. Add a number on the SIP page, then route it here.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-sm" data-testid="bindings-table">
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Number</th>
                <th className="pr-3">Trunk</th>
                <th className="pr-3">Goes to</th>
                <th className="pr-3">State</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {routes.data!.map((r) => {
                const mine = r.target?.kind === 'ivr' && r.target.flowId === flow.id;
                const e = EFFECTIVE[r.effective];
                return (
                  <tr key={r.did} className="border-t border-slate-100 align-top" data-testid={`binding-${r.did}`}>
                    <td className="py-1.5 pr-3 font-mono">
                      {r.did}
                      {r.label && <div className="font-sans text-xs text-slate-500">{r.label}</div>}
                    </td>
                    <td className="pr-3">{r.trunk}</td>
                    <td className="pr-3">
                      {r.target ? (
                        <>
                          {r.target.kind === 'ivr' ? `IVR: ${r.target.flowName}` : `AI agent: ${r.target.agentName}`} {mine && <Badge tone="blue">this flow</Badge>}
                        </>
                      ) : r.endpoint ? (
                        `Extension ${r.endpoint}`
                      ) : (
                        <span className="text-slate-500">nowhere</span>
                      )}
                    </td>
                    <td className="pr-3">
                      <Badge tone={e.tone}>{e.text}</Badge>
                      {r.effective === 'apply_required' && (
                        <div className="mt-1 text-xs">
                          <a className="text-sky-700 underline" href="#/sip">
                            Apply SIP configuration
                          </a>
                        </div>
                      )}
                      {r.effective === 'inactive_direct_mode' && <div className="mt-1 text-xs text-slate-500">Switch the SIP configuration to controlled mode.</div>}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      {!mine && (
                        <button className="btn btn-secondary mr-2 px-2 py-1 text-xs" disabled={busy || flow.archived} onClick={() => setConfirm({ did: r.did, action: 'set' })}>
                          Route to this flow
                        </button>
                      )}
                      {r.target && (
                        <button className="btn btn-secondary px-2 py-1 text-xs" disabled={busy} onClick={() => setConfirm({ did: r.did, action: 'clear' })}>
                          Clear route
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm.action === 'set' ? `Route ${confirm.did} to this flow?` : `Clear the route of ${confirm.did}?`}
          confirmLabel={confirm.action === 'set' ? 'Route' : 'Clear route'}
          busy={busy}
          onConfirm={() => void apply(confirm.did, confirm.action)}
          onCancel={() => setConfirm(null)}
        >
          {confirm.action === 'set' ? 'New calls to this number are answered by the IVR. Calls in progress are not affected.' : 'New calls to this number use the normal routing again.'}
        </ConfirmDialog>
      )}
    </div>
  );
}
