import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import { downloadArtifact, saveBlob, type AllocationView, type ArtifactView, type CheckResult, type ConflictGroup, type PlanImportPreview, type PlannedPurpose, type VpnState } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, PageHeader, Spinner, TableWrap, Tabs } from '../../ui';
import { ConfirmPanel, Gate, Info, Section, useAction, useLoad } from '../ops-common';
import { Help, Mono, NetStatus, PageNav, isCidr } from './net-common';
import { PendingChangeBanner } from './PendingChangeBanner';

/** Client-side calculator for the live preview only; the server remains the authority (planner.check). */
function calc(cidr: string) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr.trim());
  if (!m) return null;
  const o = m.slice(1, 5).map(Number);
  const prefix = Number(m[5]);
  if (o.some((x) => x > 255) || prefix > 32) return null;
  const ip = (((o[0]! << 24) | (o[1]! << 16) | (o[2]! << 8) | o[3]!) >>> 0);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const net = (ip & mask) >>> 0;
  const bc = (net | (~mask >>> 0)) >>> 0;
  const f = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
  const size = 2 ** (32 - prefix);
  const usable = prefix >= 31 ? size : size - 2;
  return { network: f(net), mask: f(mask), broadcast: f(bc), first: prefix >= 31 ? f(net) : f(net + 1), last: prefix >= 31 ? f(bc) : f(bc - 1), usable, hostBits: net !== ip };
}

const PURPOSES: { id: PlannedPurpose; label: string; hint: string }[] = [
  { id: 'mgmt_vpn', label: 'Management VPN', hint: 'Tunnel network of wg-bzmgmt (your laptop and phone).' },
  { id: 'office_vpn', label: 'Office VPN', hint: 'Tunnel network of wg-bzoffice (the CCR2004). A /30 is enough.' },
  { id: 'vps_private', label: 'VPS private', hint: 'Private addresses used on this server.' },
  { id: 'office_lan', label: 'Office LAN', hint: 'A network you already have in the office (declared, not created).' },
  { id: 'mgmt_lan', label: 'Management LAN', hint: 'The MikroTik management network (declared, not created).' },
  { id: 'reserved', label: 'Reserved', hint: 'Keep this range free for later.' },
];

function Findings({ r }: { r: CheckResult }) {
  if (r.error) return <p className="text-sm text-rose-700">{r.error}</p>;
  if (r.findings.length === 0) return <p className="text-sm text-emerald-700">No overlap with any known network.</p>;
  return (
    <ul className="space-y-1 text-sm" data-testid="findings">
      {r.findings.map((f, i) => (
        <li key={i}><Badge tone={f.severity === 'block' ? 'red' : 'amber'}>{f.severity === 'block' ? 'blocks' : 'warning'}</Badge> {f.reason} <span className="text-xs text-slate-500">({f.relation} {f.other.cidr}, {f.other.label})</span></li>
      ))}
    </ul>
  );
}

function AddForm({ onDone }: { onDone: () => void }) {
  const a = useAction();
  const [purpose, setPurpose] = useState<PlannedPurpose>('mgmt_vpn');
  const [mode, setMode] = useState<'auto' | 'manual'>('auto');
  const [cidr, setCidr] = useState('');
  const [prefix, setPrefix] = useState(24);
  const [label, setLabel] = useState('');
  const [result, setResult] = useState<CheckResult | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const live = mode === 'manual' ? calc(cidr) : null;
  const declared = purpose === 'office_lan' || purpose === 'mgmt_lan';
  const meta = PURPOSES.find((p) => p.id === purpose)!;

  async function check() {
    if (!isCidr(cidr.trim())) return setLocal('Enter a network such as 192.168.88.0/24.');
    setLocal(null);
    const r = await a.run(async () => (await api<{ results: CheckResult[] }>('POST', '/network/check', { cidrs: [cidr.trim()] })).results[0] ?? null);
    if (r) setResult(r);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!label.trim()) return setLocal('Give the range a name so you can find it later.');
    if (mode === 'manual' && !isCidr(cidr.trim())) return setLocal('Enter a network such as 192.168.88.0/24.');
    if (mode === 'manual' && live?.hostBits) return setLocal(`Host bits are set: did you mean ${live.network}/${cidr.split('/')[1]}?`);
    if (mode === 'auto' && (prefix < 8 || prefix > 30)) return setLocal('The prefix length must be between 8 and 30.');
    if (declared && mode === 'auto') return setLocal('A declared LAN is a range you already own: enter it manually.');
    setLocal(null);
    const r = await a.run(() => api<AllocationView>('POST', '/network/allocations', { purpose, label: label.trim(), ...(mode === 'manual' ? { cidr: cidr.trim() } : { prefixLength: prefix }) }));
    if (r) { setLabel(''); setCidr(''); setResult(null); onDone(); }
  }
  return (
    <form onSubmit={submit} aria-label="Add network range" className="max-w-xl">
      <Field label="Purpose" hint={meta.hint}>
        <select className="input" value={purpose} onChange={(e) => { setPurpose(e.target.value as PlannedPurpose); if (e.target.value === 'office_lan' || e.target.value === 'mgmt_lan') setMode('manual'); }}>
          {PURPOSES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </Field>
      <Field label="Name"><input className="input" value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} /></Field>
      <div className="mb-3 flex gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="radio" name="alloc-mode" checked={mode === 'auto'} disabled={declared} onChange={() => setMode('auto')} /> Pick a free block for me</label>
        <label className="flex items-center gap-2"><input type="radio" name="alloc-mode" checked={mode === 'manual'} onChange={() => setMode('manual')} /> I choose the range</label>
      </div>
      {mode === 'auto' ? (
        <Field label="Prefix length" hint="/24 holds 254 hosts, /30 holds 2."><input className="input w-28" type="number" min={8} max={30} value={prefix} onChange={(e) => setPrefix(Number(e.target.value))} /></Field>
      ) : (
        <Field label="Network (CIDR)"><input className="input font-mono" value={cidr} onChange={(e) => { setCidr(e.target.value); setResult(null); }} placeholder="192.168.88.0/24" spellCheck={false} /></Field>
      )}
      {live && (
        <dl className="mb-3 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 text-xs sm:grid-cols-3" data-testid="calc">
          <div><dt className="text-slate-500">Network</dt><dd className="font-mono">{live.network}</dd></div>
          <div><dt className="text-slate-500">Mask</dt><dd className="font-mono">{live.mask}</dd></div>
          <div><dt className="text-slate-500">Usable hosts</dt><dd>{live.usable}</dd></div>
          <div><dt className="text-slate-500">First</dt><dd className="font-mono">{live.first}</dd></div>
          <div><dt className="text-slate-500">Last</dt><dd className="font-mono">{live.last}</dd></div>
          <div><dt className="text-slate-500">Broadcast</dt><dd className="font-mono">{live.broadcast}</dd></div>
        </dl>
      )}
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      {result && <div className="mb-3"><Findings r={result} /></div>}
      <div className="flex flex-wrap gap-2">
        {mode === 'manual' && <button type="button" className="btn btn-secondary" onClick={() => void check()} disabled={a.busy}>Check overlaps</button>}
        <button type="submit" className="btn btn-primary" disabled={a.busy}>{a.busy && <Spinner />} {declared ? 'Declare range' : 'Allocate'}</button>
      </div>
    </form>
  );
}

function Allocations() {
  const withStepUp = useStepUp();
  const [purpose, setPurpose] = useState('');
  const [state, setState] = useState('active');
  const [search, setSearch] = useState('');
  const q = useLoad<{ items: AllocationView[] }>(`/network/allocations?state=${state}${purpose ? `&purpose=${purpose}` : ''}`);
  const a = useAction();
  const [del, setDel] = useState<AllocationView | null>(null);
  return (
    <Section title="Address ranges" hint="Planned ranges are disjoint by construction. Observed and carrier-supplied ranges are facts: when they overlap something, a conflict is recorded.">
      <div className="mb-3 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search name or network" aria-label="Search ranges" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="input w-auto" aria-label="Filter by purpose" value={purpose} onChange={(e) => setPurpose(e.target.value)}>
          <option value="">All purposes</option>
          {[...PURPOSES.map((p) => p.id), 'carrier', 'observed'].map((p) => <option key={p} value={p}>{p.replace('_', ' ')}</option>)}
        </select>
        <select className="input w-auto" aria-label="Filter by state" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="active">Active</option><option value="released">Released</option>
        </select>
      </div>
      <Gate state={q}>
        {(d) => {
          const items = d.items.filter((i) => !search.trim() || `${i.cidr} ${i.label}`.toLowerCase().includes(search.trim().toLowerCase()));
          if (items.length === 0) return <EmptyState testId="no-allocations">No ranges yet. Add the management VPN range first (Add range tab).</EmptyState>;
          return (
            <>
              <ErrorNote error={a.error} />
              <TableWrap>
                <table className="w-full min-w-[40rem] text-left text-sm" data-testid="allocations">
                  <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Network</th><th className="pr-3">Name</th><th className="pr-3">Purpose</th><th className="pr-3">Source</th><th className="pr-3">Usable range</th><th /></tr></thead>
                  <tbody>
                    {items.map((i) => (
                      <tr key={i.id} className="border-t border-slate-100">
                        <td className="py-1 pr-3 font-mono text-xs">{i.cidr}</td>
                        <td className="pr-3">{i.label}</td>
                        <td className="pr-3"><Badge tone="gray">{i.purpose.replace('_', ' ')}</Badge></td>
                        <td className="pr-3 text-xs">{i.source.replace('_', ' ')}</td>
                        <td className="pr-3 font-mono text-xs">{i.firstHost ? `${i.firstHost} - ${i.lastHost} (${i.usable})` : '-'}</td>
                        <td>{i.state === 'active' && i.source !== 'observed' && i.source !== 'carrier_supplied' && <button className="btn btn-secondary px-2 py-1 text-xs" aria-label={`Release ${i.cidr}`} onClick={() => setDel(i)}>Release</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              {del && (
                <ConfirmPanel title={`Release ${del.cidr}`} confirmLabel="Release" danger busy={a.busy} error={null} onCancel={() => setDel(null)}
                  onConfirm={() => void a.run(() => withStepUp(() => api('DELETE', `/network/allocations/${del.id}`))).then(() => { setDel(null); void q.reload(); })}>
                  The range becomes free for other uses. A range used by an enabled VPN interface cannot be released: disable the interface first.
                </ConfirmPanel>
              )}
            </>
          );
        }}
      </Gate>
    </Section>
  );
}

function Conflicts() {
  const q = useLoad<{ groups: ConflictGroup[] }>('/network/conflicts');
  return (
    <Section title="Conflicts" hint="Two carriers with overlapping networks, or a carrier overlapping the VPS, office or VPN ranges, block activation. Isolation (VRF/netns/netmap) is not automated in this release.">
      <Gate state={q}>
        {(d) => d.groups.length === 0 ? <EmptyState testId="no-conflicts">No conflicts.</EmptyState> : (
          <ul className="space-y-3" data-testid="conflicts">
            {d.groups.map((g, i) => (
              <li key={i} className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm">
                <div className="font-medium">{g.label}</div>
                <ul className="mt-1 list-disc pl-5">{g.findings.map((f, k) => <li key={k}>{f.reason} ({f.cidr} vs {f.other.cidr} {f.other.label})</li>)}</ul>
              </li>
            ))}
          </ul>
        )}
      </Gate>
    </Section>
  );
}

/** A logical topology drawn from real data: boxes only for objects that exist. */
function Topology() {
  const vpn = useLoad<VpnState>('/vpn');
  const al = useLoad<{ items: AllocationView[] }>('/network/allocations?state=active');
  return (
    <Section title="Logical topology" hint="Built from the VPN interfaces and ranges above. Physical cabling is on the Hardware page.">
      <Gate state={vpn}>
        {(v) => (
          <Gate state={al}>
            {(a) => {
              const mgmt = v.interfaces.find((i) => i.kind === 'mgmt');
              const office = v.interfaces.find((i) => i.kind === 'office');
              const lans = a.items.filter((i) => i.purpose === 'office_lan' || i.purpose === 'mgmt_lan');
              const carriers = a.items.filter((i) => i.purpose === 'carrier');
              const box = (x: number, y: number, w: number, t: string, s: string, tone = '#e2e8f0') => (
                <g key={`${x}${y}${t}`}>
                  <rect x={x} y={y} width={w} height={48} rx={8} fill={tone} stroke="#64748b" />
                  <text x={x + w / 2} y={y + 20} textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">{t}</text>
                  <text x={x + w / 2} y={y + 37} textAnchor="middle" fontSize="10" fill="#334155">{s}</text>
                </g>
              );
              return (
                <div className="overflow-x-auto" data-testid="logical-topology">
                  <svg viewBox="0 0 760 260" className="h-auto min-w-[640px] w-full" role="img" aria-label="Logical topology">
                    {box(10, 106, 120, 'Owner devices', mgmt?.cidr ?? 'no VPN range')}
                    {box(190, 106, 150, 'This VPS', mgmt?.address ?? office?.address ?? 'address pending', '#dbeafe')}
                    {box(400, 106, 140, 'MikroTik CCR2004', office?.cidr ?? 'no VPN range')}
                    {box(600, 40, 150, 'Carrier handoffs', carriers.length ? `${carriers.length} network(s)` : 'none recorded', '#fef3c7')}
                    {box(600, 172, 150, 'Office LANs', lans.length ? lans.map((l) => l.cidr).join(' ').slice(0, 24) : 'none declared')}
                    <path d="M130 130H190M340 130H400M540 120L600 64M540 140L600 196" stroke="#475569" strokeWidth="2" fill="none" />
                    <text x="160" y="122" textAnchor="middle" fontSize="9" fill="#475569">{mgmt?.ifname ?? 'wg-bzmgmt'}</text>
                    <text x="370" y="122" textAnchor="middle" fontSize="9" fill="#475569">{office?.ifname ?? 'wg-bzoffice'}</text>
                  </svg>
                </div>
              );
            }}
          </Gate>
        )}
      </Gate>
    </Section>
  );
}

function ImportExport() {
  const withStepUp = useStepUp();
  const a = useAction();
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<PlanImportPreview | null>(null);
  const [doc, setDoc] = useState<unknown>(null);
  const [local, setLocal] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [ok, setOk] = useState<string | null>(null);

  async function exportPlan(format: 'json' | 'yaml') {
    const file = await a.run(async () => downloadArtifact((await api<ArtifactView>('POST', '/artifacts/export-plan', { format })).id));
    if (file) saveBlob(file);
  }
  async function doPreview() {
    setLocal(null); setOk(null);
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return setLocal('This is not valid JSON. Import accepts the JSON plan export only (YAML is export-only).'); }
    const r = await a.run(() => api<PlanImportPreview>('POST', '/artifacts/import-plan/preview', { document: parsed }));
    if (r) { setPreview(r); setDoc(parsed); }
  }
  return (
    <Section title="Plan export and import" hint="The plan holds ranges, VPN interfaces and peers (public keys only), devices, ports, cables and handoffs. It never contains keys or passwords." testId="plan-io">
      <div className="mb-4 flex flex-wrap gap-2">
        <button className="btn btn-secondary" disabled={a.busy} onClick={() => void exportPlan('json')}>Download plan (JSON)</button>
        <button className="btn btn-secondary" disabled={a.busy} onClick={() => void exportPlan('yaml')}>Download plan (YAML)</button>
      </div>
      <label className="block">
        <span className="label">Import a plan (JSON)</span>
        <textarea className="input h-28 font-mono text-xs" value={text} onChange={(e) => { setText(e.target.value); setPreview(null); }} aria-label="Plan JSON" spellCheck={false} />
      </label>
      {local && <p className="mt-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      {ok && <Info>{ok}</Info>}
      <button className="btn btn-secondary mt-2" onClick={() => void doPreview()} disabled={a.busy || !text.trim()}>Preview import</button>
      {preview && (
        <div className="mt-3 text-sm" data-testid="import-preview">
          <p>Will create {preview.create.length} object(s); skip {preview.skip.length} existing. Nothing is overwritten.</p>
          {preview.blocks.length > 0 && <Info tone="warn"><ul className="list-disc pl-5">{preview.blocks.map((b, i) => <li key={i}>{b}</li>)}</ul></Info>}
          <TableWrap>
            <table className="mt-2 w-full min-w-[24rem] text-left text-xs">
              <tbody>
                {preview.create.map((c, i) => <tr key={`c${i}`}><td className="pr-3"><Badge tone="green">create</Badge></td><td className="pr-3">{c.kind}</td><td>{c.label}</td></tr>)}
                {preview.skip.map((c, i) => <tr key={`s${i}`}><td className="pr-3"><Badge tone="gray">skip</Badge></td><td className="pr-3">{c.kind}</td><td>{c.label}: {c.reason}</td></tr>)}
              </tbody>
            </table>
          </TableWrap>
          {preview.blocks.length === 0 && preview.create.length > 0 && <button className="btn btn-primary mt-2" onClick={() => setConfirm(true)}>Apply import</button>}
          {confirm && (
            <ConfirmPanel title="Apply plan import" confirmLabel="Import" busy={a.busy} error={null} onCancel={() => setConfirm(false)}
              onConfirm={() => void a.run(() => withStepUp(() => api<{ created: number }>('POST', '/artifacts/import-plan/apply', { document: doc }))).then((r) => { if (r) { setOk(`Created ${r.created} object(s).`); setConfirm(false); setPreview(null); } })}>
              Creates {preview.create.length} object(s). Existing objects are never changed.
            </ConfirmPanel>
          )}
        </div>
      )}
    </Section>
  );
}

export function NetworkPlanner() {
  const [tab, setTab] = useState<'ranges' | 'add' | 'conflicts' | 'topology' | 'plan'>('ranges');
  const [seq, setSeq] = useState(0);
  return (
    <>
      <PageHeader title="Network Planner" description="Reserve address ranges without overlaps. Allocation is transactional: two requests can never receive the same block." />
      <PageNav current="network-planner" />
      <PendingChangeBanner />
      <Help title="Why overlaps matter">
        <p>Two networks that share addresses cannot both be reached. This page checks every new range against the server, office, VPN, Docker and carrier ranges before it is stored. The default pool is <Mono>10.240.0.0/16</Mono>.</p>
        <p>Carrier networks come from the operator handoff sheet: the carrier decides them, you only record them. If two carriers overlap, activation stays blocked.</p>
      </Help>
      <Tabs label="Planner" value={tab} onChange={setTab} tabs={[{ id: 'ranges', label: 'Ranges' }, { id: 'add', label: 'Add range' }, { id: 'conflicts', label: 'Conflicts' }, { id: 'topology', label: 'Topology' }, { id: 'plan', label: 'Export / import' }]} />
      {tab === 'ranges' && <Allocations key={seq} />}
      {tab === 'add' && <Section title="Add a range"><AddForm onDone={() => { setSeq(seq + 1); setTab('ranges'); }} /></Section>}
      {tab === 'conflicts' && <Conflicts />}
      {tab === 'topology' && <Topology />}
      {tab === 'plan' && <ImportExport />}
      <p className="mt-2 text-xs text-slate-500">Status words used on these pages: <NetStatus status="not_configured" /> <NetStatus status="awaiting_external" /> <NetStatus status="ready" /> <NetStatus status="active" /> <NetStatus status="degraded" /> <NetStatus status="failed" /> <NetStatus status="rolled_back" /></p>
    </>
  );
}
