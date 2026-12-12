import { useState } from 'react';
import { metaApi, type MetaIpProposal } from '../../api-meta';
import { useStepUp } from '../../StepUp';
import { Badge, CodeBlock, EmptyState, ErrorNote, Loading, LoadFailed, Spinner, formatTime } from '../../ui';
import { useAction, useResource } from '../applications/hooks';

/** Meta's IPv4 prefixes (RADB AS32934): fetch, review the exact diff, confirm with step-up. Nothing is used before confirmation. */
export function IpRanges({ onChanged }: { onChanged?: () => void }) {
  const withStepUp = useStepUp();
  const { data, error, loading, reload } = useResource(() => metaApi.ipRanges(), []);
  const fetchAction = useAction();
  const confirmAction = useAction();
  const [proposal, setProposal] = useState<MetaIpProposal | null>(null);
  const [manual, setManual] = useState(false);
  const [manualText, setManualText] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  if (loading && !data) return <Loading label="Loading Meta IP ranges…" />;
  if (error && !data) return <LoadFailed error={error} onRetry={() => void reload()} />;
  const confirmed = data?.confirmed ?? null;

  async function doFetch() {
    setDone(null);
    const r = await fetchAction.run(() => metaApi.fetchIpRanges());
    if (r) setProposal(r);
  }

  async function confirmProposal() {
    if (!proposal) return;
    const msg = `Allow ${proposal.cidrs.length} Meta network(s) to reach SIP port 5061 and the media ports on this server? The firewall changes at the next SIP apply.`;
    if (!window.confirm(msg)) return;
    const r = await confirmAction.run(() => withStepUp(() => metaApi.confirmIpRanges({ cidrs: proposal.cidrs, source: 'radb', proposalSha256: proposal.sha256 })));
    if (r) {
      setProposal(null);
      setDone('Meta IP ranges confirmed. Apply the SIP configuration to open them in the firewall.');
      await reload(true);
      onChanged?.();
    }
  }

  async function confirmManual() {
    const cidrs = manualText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (cidrs.length === 0) return setManualError('Enter at least one IPv4 network such as 31.13.24.0/21.');
    if (cidrs.length > 64) return setManualError('At most 64 networks are allowed.');
    const bad = cidrs.find((c) => !/^(\d{1,3})(\.\d{1,3}){3}\/(\d|[12]\d|3[0-2])$/.test(c) || Number(c.split('/')[1]) < 8 || c.split('/')[0]!.split('.').some((o) => Number(o) > 255));
    if (bad) return setManualError(`"${bad}" is not an IPv4 network with a prefix length of 8 to 32.`);
    setManualError(null);
    if (!window.confirm(`Use this manual list of ${cidrs.length} network(s) instead of the RADB data? Only these may reach the WhatsApp SIP ports.`)) return;
    const r = await confirmAction.run(() => withStepUp(() => metaApi.confirmIpRanges({ cidrs, source: 'manual' })));
    if (r) {
      setManual(false);
      setManualText('');
      setDone('Manual Meta IP ranges confirmed. Apply the SIP configuration to open them in the firewall.');
      await reload(true);
      onChanged?.();
    }
  }

  return (
    <div className="space-y-4" data-testid="meta-ip-ranges">
      <p className="text-sm text-slate-600">
        Meta documents that SIP signalling and media come from the same address ranges as its Cloud API webhooks (autonomous system AS32934), and that they change
        from time to time. This server reads them from the public routing registry (RADB), you review the exact list, and only then they are used: for the
        firewall (TCP 5061 and the RTP range) and as a fallback way to recognise Meta calls.
      </p>
      <ErrorNote error={error} />
      <div className="rounded-lg border border-slate-200 p-3 text-sm" data-testid="meta-ip-confirmed">
        {confirmed ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="green">confirmed</Badge>
              <span>
                {confirmed.cidrs.length} network(s), source {confirmed.source}, confirmed {formatTime(confirmed.confirmedAt)}
              </span>
            </div>
            <p className="mt-1 break-all font-mono text-[11px] text-slate-500">sha256 {confirmed.sha256}</p>
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-slate-600">Show the confirmed networks</summary>
              <CodeBlock code={confirmed.cidrs.join('\n')} title="Allowed Meta networks" />
            </details>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2" data-testid="meta-ip-blocked">
            <Badge tone="red">BLOCKED</Badge>
            <span>No Meta IP ranges confirmed yet. WhatsApp calls cannot be allowed through the firewall until you confirm a list.</span>
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary" disabled={fetchAction.busy} onClick={() => void doFetch()}>
          {fetchAction.busy && <Spinner />}Fetch current ranges from RADB
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setManual(!manual)}>
          Enter a list manually
        </button>
      </div>
      <ErrorNote error={fetchAction.error} />
      {done && (
        <p className="text-sm text-emerald-700" role="status">
          {done}
        </p>
      )}

      {proposal && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm" data-testid="meta-ip-proposal">
          <p className="font-medium">
            RADB returned {proposal.rawRouteCount} route(s), merged into {proposal.cidrs.length} network(s).
          </p>
          <p className="mt-1 text-xs text-slate-600">
            Compared with the confirmed list: {proposal.added.length} added, {proposal.removed.length} removed. Review before you confirm.
          </p>
          {(proposal.added.length > 0 || proposal.removed.length > 0) && (
            <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <div className="text-xs font-medium text-emerald-800">Added</div>
                <pre className="max-h-40 overflow-auto rounded bg-white p-2 font-mono text-xs">{proposal.added.join('\n') || '—'}</pre>
              </div>
              <div>
                <div className="text-xs font-medium text-rose-800">Removed</div>
                <pre className="max-h-40 overflow-auto rounded bg-white p-2 font-mono text-xs">{proposal.removed.join('\n') || '—'}</pre>
              </div>
            </div>
          )}
          <CodeBlock code={proposal.cidrs.join('\n')} title={`Proposed list (sha256 ${proposal.sha256.slice(0, 16)}…)`} />
          <ErrorNote error={confirmAction.error} />
          <button type="button" className="btn btn-primary" disabled={confirmAction.busy} onClick={() => void confirmProposal()}>
            {confirmAction.busy && <Spinner />}Confirm this list
          </button>
        </div>
      )}

      {manual && (
        <div className="rounded-lg border border-slate-200 p-3">
          <label className="block">
            <span className="label">Networks (IPv4 CIDR, one per line or comma separated)</span>
            <textarea className="input font-mono" rows={5} value={manualText} onChange={(e) => setManualText(e.target.value)} placeholder="31.13.24.0/21" />
          </label>
          {manualError && (
            <div role="alert" className="mt-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
              {manualError}
            </div>
          )}
          <ErrorNote error={confirmAction.error} />
          <button type="button" className="btn btn-primary mt-3" disabled={confirmAction.busy} onClick={() => void confirmManual()}>
            Confirm manual list
          </button>
        </div>
      )}

      {data?.proposal && !proposal && (
        <EmptyState>
          Last fetch: {formatTime(data.proposal.fetchedAt)}, {data.proposal.cidrs.length} network(s). Fetch again to compare it with the confirmed list.
        </EmptyState>
      )}
    </div>
  );
}
