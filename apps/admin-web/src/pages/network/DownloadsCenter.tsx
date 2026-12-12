import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { ArtifactView } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, PageHeader, Spinner, TableWrap } from '../../ui';
import { ConfirmPanel, Info, LoadMore, Section, fmtTime, useAction, usePaged } from '../ops-common';
import { ArtifactActions } from './ArtifactActions';
import { Help, PageNav, isCidr, isIpv4 } from './net-common';
import { PendingChangeBanner } from './PendingChangeBanner';

const KINDS = ['routeros_rsc', 'swos_instructions', 'wireguard_conf', 'wireguard_snippet', 'setup_script', 'route_manifest', 'firewall_diff', 'wiring_svg', 'port_labels', 'handoff_sheet', 'network_plan', 'netplan_secondary', 'diagnostic_report'];

function NetplanForm({ onDone }: { onDone: (a: ArtifactView) => void }) {
  const a = useAction();
  const [ifname, setIfname] = useState('');
  const [addrs, setAddrs] = useState('');
  const [routes, setRoutes] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const list = addrs.split(/[\s,]+/).filter(Boolean);
    if (!/^[a-zA-Z0-9._-]{1,15}$/.test(ifname)) return setLocal('Interface name such as eth0 or ens3 (from the Network page).');
    if (list.length === 0 || list.some((x) => !isCidr(x))) return setLocal('Enter one or more addresses with prefix, such as 203.0.113.10/24.');
    const rs: { to: string; via: string }[] = [];
    for (const line of routes.split('\n').map((l) => l.trim()).filter(Boolean)) {
      const [to, via] = line.split(/\s+via\s+/);
      if (!to || !via || !isCidr(to) || !isIpv4(via)) return setLocal(`Route "${line}": write it as "10.0.0.0/8 via 192.0.2.1".`);
      rs.push({ to, via });
    }
    setLocal(null);
    const r = await a.run(() => api<ArtifactView>('POST', '/artifacts/netplan-secondary', { ifname, addresses: list, ...(rs.length ? { routes: rs } : {}) }));
    if (r) onDone(r);
  }
  return (
    <Section title="Secondary host IP address (netplan)" hint="This panel never edits the server's own network configuration. It generates a file and the commands; you apply them yourself over SSH." testId="netplan">
      <Info tone="warn">Manual step: run the generated commands on the VPS. <code>netplan try</code> rolls back by itself after 120 seconds unless you press Enter, so a mistake does not lock you out.</Info>
      <form onSubmit={submit} aria-label="Generate netplan file" className="max-w-xl">
        <Field label="Interface name"><input className="input font-mono" value={ifname} onChange={(e) => setIfname(e.target.value)} placeholder="eth0" /></Field>
        <Field label="Additional addresses (CIDR)"><input className="input font-mono" value={addrs} onChange={(e) => setAddrs(e.target.value)} placeholder="203.0.113.10/24" /></Field>
        <Field label="Extra routes (optional, one per line)"><textarea className="input h-16 font-mono text-xs" value={routes} onChange={(e) => setRoutes(e.target.value)} placeholder="10.0.0.0/8 via 192.0.2.1" /></Field>
        {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
        <ErrorNote error={a.error} />
        <button className="btn btn-primary" type="submit" disabled={a.busy}>{a.busy && <Spinner />} Generate file</button>
      </form>
    </Section>
  );
}

export function DownloadsCenter() {
  const withStepUp = useStepUp();
  const [kind, setKind] = useState('');
  const [text, setText] = useState('');
  const list = usePaged<ArtifactView>('/artifacts', { kind, limit: 25 });
  const a = useAction();
  const [del, setDel] = useState<ArtifactView | null>(null);
  const [fresh, setFresh] = useState<ArtifactView | null>(null);
  const items = (list.items as ArtifactView[]).filter((x) => !text.trim() || `${x.title} ${x.filename} ${x.target.label ?? ''}`.toLowerCase().includes(text.trim().toLowerCase()));
  return (
    <>
      <PageHeader title="Downloads Center" description="Every file this panel generated for your devices: RouterOS scripts, WireGuard files, plans, diagrams and reports." />
      <PageNav current="downloads" />
      <PendingChangeBanner />
      <Help title="About these files">
        <p>Files are generated from your validated settings and expire after 7 days (files with a secret after 15 minutes). Each shows its SHA-256 so you can verify it on the machine that receives it. Downloads are audited.</p>
        <p>A file with a private key can be taken exactly once and needs a fresh verification. If you miss it, rotate the key to get a new one.</p>
      </Help>
      <Section title="Files" testId="artifact-list">
        <div className="mb-3 flex flex-wrap gap-2">
          <input className="input max-w-xs" placeholder="Search title, file or device" aria-label="Search files" value={text} onChange={(e) => setText(e.target.value)} />
          <select className="input w-auto" aria-label="Filter by kind" value={kind} onChange={(e) => setKind(e.target.value)}><option value="">All kinds</option>{KINDS.map((k) => <option key={k} value={k}>{k.replace(/_/g, ' ')}</option>)}</select>
        </div>
        <ErrorNote error={a.error} />
        {list.error && !list.data ? (
          <div><ErrorNote error={list.error} /><button className="btn btn-secondary" onClick={() => void list.reload()}>Retry</button></div>
        ) : !list.data ? (
          <div className="flex items-center gap-2 p-4 text-sm text-slate-500" role="status"><Spinner /> Loading…</div>
        ) : items.length === 0 ? (
          <EmptyState testId="no-artifacts">No files yet. Files appear here after you generate router files, VPN files, a wiring diagram or a plan export.</EmptyState>
        ) : (
          <TableWrap>
            <table className="w-full min-w-[44rem] text-left text-sm" data-testid="artifacts">
              <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">File</th><th className="pr-3">For</th><th className="pr-3">SHA-256</th><th className="pr-3">Expires</th><th className="pr-3">Downloads</th><th /></tr></thead>
              <tbody>
                {items.map((x) => (
                  <tr key={x.id} className="border-t border-slate-100 align-top">
                    <td className="max-w-xs py-2 pr-3"><ArtifactActions art={x} compact onChanged={() => void list.refresh()} /></td>
                    <td className="pr-3 text-xs">{x.target.label ?? x.target.kind}</td>
                    <td className="pr-3 font-mono text-[11px]">{x.sha256 ? `${x.sha256.slice(0, 12)}…` : <Badge tone="amber">secret</Badge>}</td>
                    <td className="pr-3 text-xs">{fmtTime(x.expiresAt)}</td>
                    <td className="pr-3 text-xs">{x.downloadCount}</td>
                    <td><button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setDel(x)} aria-label={`Delete ${x.filename}`}>Delete</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <LoadMore hasMore={Boolean(list.hasMore)} onMore={() => void list.loadMore()} busy={list.more.busy} error={list.more.error} />
        {del && (
          <ConfirmPanel title={`Delete ${del.filename}`} confirmLabel="Delete" danger busy={a.busy} error={null} onCancel={() => setDel(null)}
            onConfirm={() => void a.run(() => withStepUp(() => api('DELETE', `/artifacts/${del.id}`))).then(() => { setDel(null); void list.reload(); })}>
            The file and any secret kept for it are deleted. You can generate it again.
          </ConfirmPanel>
        )}
      </Section>
      <NetplanForm onDone={(x) => { setFresh(x); void list.reload(); }} />
      {fresh && <Section title="Generated file"><ArtifactActions art={fresh} /></Section>}
    </>
  );
}
