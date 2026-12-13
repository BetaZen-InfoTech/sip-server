import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { ArtifactView, FirewallState, FwTag, NetChangeView, NetPreview, ObservedRule, OwnerRuleView } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, PageHeader, Spinner, TableWrap, Tabs } from '../../ui';
import { Blocked, ConfirmPanel, Gate, Info, Section, fmtTime, useAction, useLoad } from '../ops-common';
import { ArtifactActions } from './ArtifactActions';
import { Help, Mono, NetStatus, PageNav, PreviewView, WindowInput, isCidr, isIpv4, validWindow } from './net-common';
import { PendingChangeBanner } from './PendingChangeBanner';

const TAG_LABEL: Record<FwTag, string> = {
  'betazen-owner': 'Your rules (this page)', 'betazen-wg': 'VPN (VPN Manager)', 'betazen-sip': 'SIP (SIP page)', 'betazen-turn': 'WebRTC / TURN (WebRTC page)', installer: 'Installer base rules', other: 'Other',
};

function portOk(p: string): boolean {
  const m = /^(\d{1,5})(?::(\d{1,5}))?$/.exec(p);
  if (!m) return false;
  const lo = Number(m[1]);
  const hi = m[2] ? Number(m[2]) : lo;
  return lo >= 1 && hi <= 65535 && lo <= hi;
}
function portsOverlap(p: string, q: number): boolean {
  const m = /^(\d+)(?::(\d+))?$/.exec(p);
  if (!m) return false;
  return Number(m[1]) <= q && q <= Number(m[2] ?? m[1]);
}

function RuleForm({ fw, onDone }: { fw: FirewallState; onDone: () => void }) {
  const a = useAction();
  const [action, setAction] = useState<'allow' | 'deny'>('allow');
  const [proto, setProto] = useState<'tcp' | 'udp' | 'any'>('tcp');
  const [port, setPort] = useState('');
  const [from, setFrom] = useState('');
  const [iface, setIface] = useState('');
  const [note, setNote] = useState('');
  const [local, setLocal] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const f = from.trim() || 'any';
    const p = port.trim();
    if (proto !== 'any' && !p) return setLocal('Enter a port or a range such as 5000:5010.');
    if (p && !portOk(p)) return setLocal('Ports are 1 to 65535, or a range low:high.');
    if (proto === 'any' && p) return setLocal('A port needs the TCP or UDP protocol.');
    if (f !== 'any' && !(isCidr(f) || isIpv4(f))) return setLocal('"From" must be "any", an IPv4 address or a network such as 203.0.113.0/24.');
    if (action === 'deny' && f === 'any') return setLocal('A deny rule needs a source address or network: denying everyone would lock you out.');
    if (p && f === 'any') {
      const never = fw.protected.neverPublic.find((n) => portsOverlap(p, n));
      if (never) return setLocal(`Port ${never} (database, Redis, ARI, AMI or an internal service) is never opened to the internet.`);
    }
    const ssh = fw.protected.sshPorts.find((n) => p && portsOverlap(p, n));
    if (action === 'deny' && ssh) return setLocal(`Port ${ssh} is your SSH port: it cannot be denied here.`);
    const mgd = fw.protected.managedElsewhere.find((m) => p && m.proto === proto && p === m.port);
    if (mgd) return setLocal(`Port ${mgd.port}/${mgd.proto} is managed by the ${mgd.page} page.`);
    setLocal(null);
    const r = await a.run(() => api<OwnerRuleView>('POST', '/firewall/rules', { action, proto, port: p || null, from: isIpv4(f) ? `${f}/32` : f, ...(iface ? { iface } : {}), note: note.trim() }));
    if (r) { setPort(''); setFrom(''); setNote(''); onDone(); }
  }
  return (
    <form onSubmit={submit} aria-label="Add firewall rule" className="max-w-xl">
      <div className="grid grid-cols-2 gap-x-3 sm:grid-cols-3">
        <Field label="Action"><select className="input" value={action} onChange={(e) => setAction(e.target.value as 'allow' | 'deny')}><option value="allow">Allow</option><option value="deny">Deny (block)</option></select></Field>
        <Field label="Protocol"><select className="input" value={proto} onChange={(e) => setProto(e.target.value as 'tcp' | 'udp' | 'any')}><option value="tcp">TCP</option><option value="udp">UDP</option><option value="any">Any</option></select></Field>
        <Field label="Port or range"><input className="input font-mono" value={port} onChange={(e) => setPort(e.target.value)} placeholder="9 or 5000:5010" spellCheck={false} /></Field>
      </div>
      <Field label="From" hint="Empty or 'any' means everyone. Use a network to restrict."><input className="input font-mono" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="any or 203.0.113.0/24" spellCheck={false} /></Field>
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <Field label="Only on interface (optional)"><select className="input" value={iface} onChange={(e) => setIface(e.target.value)}><option value="">Any interface</option><option value="wg-bzmgmt">wg-bzmgmt</option><option value="wg-bzoffice">wg-bzoffice</option></select></Field>
        <Field label="Note"><input className="input" value={note} maxLength={120} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700" data-testid="rule-error">{local}</p>}
      <ErrorNote error={a.error} />
      <button className="btn btn-primary" type="submit" disabled={a.busy}>{a.busy && <Spinner />} Add rule</button>
      <p className="mt-2 text-xs text-slate-500">Adding a rule only saves it. Nothing changes on the server until you preview and apply.</p>
    </form>
  );
}

function OwnerRules({ fw, onChanged }: { fw: FirewallState; onChanged: () => void }) {
  const a = useAction();
  const [del, setDel] = useState<OwnerRuleView | null>(null);
  if (fw.ownerRules.length === 0) return <EmptyState testId="no-owner-rules">You have no custom rules. The installer and the other pages manage every rule listed under "Current server rules".</EmptyState>;
  return (
    <>
      <ErrorNote error={a.error} />
      <TableWrap>
        <table className="w-full min-w-[36rem] text-left text-sm" data-testid="owner-rules">
          <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Action</th><th className="pr-3">Port</th><th className="pr-3">From</th><th className="pr-3">Interface</th><th className="pr-3">Note</th><th className="pr-3">On</th><th /></tr></thead>
          <tbody>
            {fw.ownerRules.map((r) => (
              <tr key={r.id} className="border-t border-slate-100">
                <td className="py-1 pr-3"><Badge tone={r.action === 'allow' ? 'green' : 'red'}>{r.action}</Badge></td>
                <td className="pr-3 font-mono text-xs">{r.port ? `${r.port}/${r.proto}` : r.proto}</td>
                <td className="pr-3 font-mono text-xs">{r.from}</td>
                <td className="pr-3 text-xs">{r.iface ?? 'any'}</td>
                <td className="pr-3 text-xs">{r.note}</td>
                <td className="pr-3"><input type="checkbox" checked={r.enabled} aria-label={`Rule enabled ${r.port ?? r.proto} ${r.from}`} onChange={(e) => void a.run(() => api('PATCH', `/firewall/rules/${r.id}`, { enabled: e.target.checked })).then(onChanged)} /></td>
                <td><button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setDel(r)}>Delete</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {del && (
        <ConfirmPanel title="Delete rule" confirmLabel="Delete" danger busy={a.busy} error={null} onCancel={() => setDel(null)}
          onConfirm={() => void a.run(() => api('DELETE', `/firewall/rules/${del.id}`)).then(() => { setDel(null); onChanged(); })}>
          Removes the saved rule. If it is already applied on the server it stays there until you apply again.
        </ConfirmPanel>
      )}
    </>
  );
}

function Observed({ rules }: { rules: ObservedRule[] }) {
  const [tag, setTag] = useState('');
  const [q, setQ] = useState('');
  const shown = rules.filter((r) => (!tag || r.tag === tag) && (!q.trim() || `${r.to} ${r.from} ${r.comment} ${r.iface}`.toLowerCase().includes(q.trim().toLowerCase())));
  return (
    <>
      <div className="mb-2 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search" aria-label="Search rules" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input w-auto" aria-label="Filter by owner" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">All</option>
          {(Object.keys(TAG_LABEL) as FwTag[]).map((t) => <option key={t} value={t}>{TAG_LABEL[t]}</option>)}
        </select>
      </div>
      {shown.length === 0 ? <EmptyState>No rule matches.</EmptyState> : (
        <TableWrap>
          <table className="w-full min-w-[40rem] text-left text-xs" data-testid="observed-rules">
            <thead className="text-slate-500"><tr><th className="py-1 pr-3">#</th><th className="pr-3">To</th><th className="pr-3">Action</th><th className="pr-3">From</th><th className="pr-3">Interface</th><th className="pr-3">Managed by</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={`${r.num}${r.v6}`} className="border-t border-slate-100">
                  <td className="py-1 pr-3">{r.num}{r.v6 ? ' (v6)' : ''}</td><td className="pr-3 font-mono">{r.to}</td><td className="pr-3">{r.action}</td>
                  <td className="pr-3 font-mono">{r.from}</td><td className="pr-3">{r.iface ?? ''}</td><td className="pr-3">{TAG_LABEL[r.tag]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
    </>
  );
}

function ApplyPanel({ onApplied }: { onApplied: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [preview, setPreview] = useState<NetPreview | null>(null);
  const [seconds, setSeconds] = useState(300);
  const [confirm, setConfirm] = useState(false);
  const [local, setLocal] = useState<string | null>(null);
  const [diff, setDiff] = useState<ArtifactView | null>(null);
  return (
    <Section title="Preview and apply" hint="The server compares your saved rules with its real ufw state, checks that SSH and the default route survive, and undoes the change unless you confirm." testId="fw-apply">
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-secondary" disabled={a.busy} onClick={() => void a.run(async () => setPreview((await api<{ preview: NetPreview }>('POST', '/firewall/preview', {})).preview))}>{a.busy && <Spinner />} Preview changes</button>
        <button className="btn btn-secondary" disabled={a.busy} onClick={() => void a.run(async () => setDiff(await api<ArtifactView>('POST', '/artifacts/firewall-diff', {})))}>Save diff as a file</button>
      </div>
      <div className="mt-2"><ErrorNote error={a.error} /></div>
      {diff && <div className="mt-3"><ArtifactActions art={diff} compact /></div>}
      {preview && (
        <div className="mt-3">
          <PreviewView preview={preview} />
          {preview.blocks.length === 0 && preview.lines.length > 0 && <button className="btn btn-primary mt-3" onClick={() => setConfirm(true)}>Apply with rollback window</button>}
        </div>
      )}
      {confirm && (
        <ConfirmPanel title="Apply firewall rules" confirmLabel="Apply" busy={a.busy} error={a.error} onCancel={() => setConfirm(false)}
          onConfirm={() => {
            const m = validWindow(seconds);
            setLocal(m);
            if (m) return;
            void a.run(() => withStepUp(() => api<NetChangeView>('POST', '/firewall/apply', { rollbackSeconds: seconds }))).then((r) => { if (r) { setConfirm(false); setPreview(null); onApplied(); } });
          }}>
          <WindowInput value={seconds} onChange={setSeconds} />
          {local && <p className="mt-1 text-sm text-rose-700">{local}</p>}
          <p className="mt-2 text-xs">Confirm from the banner at the top once you can still reach this panel. Otherwise the previous rules return automatically.</p>
        </ConfirmPanel>
      )}
    </Section>
  );
}

export function Firewall() {
  const q = useLoad<FirewallState>('/firewall');
  const a = useAction();
  const [tab, setTab] = useState<'state' | 'rules' | 'blocked'>('state');
  return (
    <>
      <PageHeader title="Firewall" description="The server firewall (ufw): what is open, who owns each rule, and your own allow and deny rules." actions={<button className="btn btn-secondary" disabled={a.busy} onClick={() => void a.run(async () => { await api('POST', '/firewall/inspect', {}); setTimeout(() => void q.refresh(), 3000); })}>{a.busy && <Spinner />} Inspect server</button>} />
      <PageNav current="firewall" />
      <PendingChangeBanner onSettled={() => void q.refresh()} />
      <ErrorNote error={a.error} />
      <Gate state={q}>
        {(fw) => (
          <>
            <Help title="What can and cannot be changed here">
              <p>You can add your own allow and deny rules. Rules for SIP, WebRTC and the VPN are owned by their pages and are shown read-only. SSH is always kept open, and database, Redis, ARI, AMI and internal ports are never opened to the internet. You cannot turn the firewall off from here.</p>
              <p>Break-glass if you ever lock yourself out (provider console, runs on the VPS): <Mono>sudo ufw disable</Mono>, fix the cause, then <Mono>sudo ufw enable</Mono>.</p>
            </Help>
            <div className="mb-4 flex flex-wrap items-center gap-3 text-sm" data-testid="fw-status">
              {fw.inspectedAt === null ? <NetStatus status="not_configured" /> : fw.active ? <Badge tone="green">firewall active</Badge> : <Badge tone="red">firewall inactive</Badge>}
              <span>{fw.inspectedAt ? `Read at ${fmtTime(fw.inspectedAt)}` : 'Not read yet'}</span>
              {fw.defaults && <span className="text-xs text-slate-500">defaults: in {fw.defaults.incoming}, out {fw.defaults.outgoing}, routed {fw.defaults.routed}</span>}
              {fw.ipv6 !== null && <span className="text-xs text-slate-500">IPv6 {fw.ipv6 ? 'on' : 'off'}</span>}
            </div>
            {fw.inspectedAt === null && <Blocked title="Server rules not read yet">Press "Inspect server". Previews and applying need the real rule list.</Blocked>}
            <Tabs label="Firewall" value={tab} onChange={setTab} tabs={[{ id: 'state', label: `Current server rules (${fw.rules.length})` }, { id: 'rules', label: `Your rules (${fw.ownerRules.length})` }, { id: 'blocked', label: 'Blocked addresses' }]} />
            {tab === 'state' && (
              <>
                <div className="mb-4 flex flex-wrap gap-2">{fw.groups.map((g) => <Badge key={g.tag} tone="gray">{TAG_LABEL[g.tag]}: {g.count}</Badge>)}</div>
                <Observed rules={fw.rules} />
                <Section title="Protected ports" hint="These cannot be opened or changed from this page." testId="protected-ports">
                  <p className="text-sm">Never public: <Mono>{fw.protected.neverPublic.join(', ')}</Mono>. SSH: <Mono>{fw.protected.sshPorts.join(', ') || 'unknown'}</Mono>.</p>
                  <ul className="mt-1 list-disc pl-5 text-xs text-slate-600">{fw.protected.managedElsewhere.map((m) => <li key={`${m.port}${m.proto}`}>{m.port}/{m.proto}: managed on the {m.page} page</li>)}</ul>
                </Section>
              </>
            )}
            {tab === 'rules' && (
              <>
                <Section title="Add a rule"><RuleForm fw={fw} onDone={() => void q.refresh()} /></Section>
                <Section title="Saved rules"><OwnerRules fw={fw} onChanged={() => void q.refresh()} /></Section>
                <ApplyPanel onApplied={() => void q.refresh()} />
              </>
            )}
            {tab === 'blocked' && (
              <Section title="Blocked addresses" hint="Your deny rules. Automatic blocking of SIP scanners is a separate feature and is not part of this page.">
                {fw.ownerRules.filter((r) => r.action === 'deny').length === 0 ? <EmptyState testId="no-blocked">No addresses are blocked by you. Add a deny rule with a source network on the "Your rules" tab.</EmptyState> : (
                  <ul className="space-y-1 text-sm" data-testid="blocked-list">{fw.ownerRules.filter((r) => r.action === 'deny').map((r) => <li key={r.id}><Mono>{r.from}</Mono> {r.port ? `to ${r.port}/${r.proto}` : 'everything'} {r.enabled ? '' : '(disabled)'} {r.note}</li>)}</ul>
                )}
              </Section>
            )}
          </>
        )}
      </Gate>
      <Info>A deny rule can never cover your own address, a current SSH client or the gateway: the server refuses it.</Info>
    </>
  );
}
