import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { CableView, CatalogModel, DeviceKind, DeviceView, HwPort } from '../../api-network';
import { Badge, EmptyState, ErrorNote, Field, PageHeader, Spinner, TableWrap, Tabs } from '../../ui';
import { ConfirmPanel, Gate, Info, Section, useAction, useLoad } from '../ops-common';
import { HandoffWizard } from './HandoffWizard';
import { ActorChip, Help, Mono, NetStatus, PageNav, isCidr, isIpv4 } from './net-common';
import { PendingChangeBanner } from './PendingChangeBanner';
import { PortLabels } from './PortLabels';
import { WiringDiagram } from './WiringDiagram';

type Tab = 'devices' | 'ports' | 'cables' | 'diagram' | 'labels' | 'handoffs';
interface Cat { models: CatalogModel[] }

interface MgmtForm { vlan: string; port: string; address: string; gateway: string }
const NO_MGMT: MgmtForm = { vlan: '', port: '', address: '', gateway: '' };
const mgmtOf = (m: DeviceView['mgmt']): MgmtForm => (m ? { vlan: m.vlanId === null ? '' : String(m.vlanId), port: m.port ?? '', address: m.address ?? '', gateway: m.gateway ?? '' } : NO_MGMT);
const mgmtEmpty = (f: MgmtForm) => !f.vlan.trim() && !f.port && !f.address.trim() && !f.gateway.trim();

/** Null when valid (all four empty means "no management VLAN recorded"). */
function mgmtProblem(f: MgmtForm): string | null {
  if (mgmtEmpty(f)) return null;
  if (!/^\d+$/.test(f.vlan.trim()) || Number(f.vlan) < 1 || Number(f.vlan) > 4094) return 'Management VLAN: a number from 1 to 4094.';
  if (!isCidr(f.address.trim())) return 'Management address: IPv4 with prefix, for example 192.168.10.2/24.';
  if (f.gateway.trim() && !isIpv4(f.gateway.trim())) return 'Management gateway: an IPv4 address such as 192.168.10.1, or leave it empty.';
  return null;
}
const mgmtBody = (f: MgmtForm) => (mgmtEmpty(f) ? null : { vlanId: Number(f.vlan), port: f.port || null, address: f.address.trim(), gateway: f.gateway.trim() || null });

function MgmtFields({ value, onChange, ports }: { value: MgmtForm; onChange: (v: MgmtForm) => void; ports: HwPort[] }) {
  const set = (patch: Partial<MgmtForm>) => onChange({ ...value, ...patch });
  const chosen = ports.find((p) => p.name === value.port);
  return (
    <fieldset className="mb-3 rounded-lg border border-slate-200 p-3" data-testid="mgmt-fields">
      <legend className="px-1 text-sm font-medium">Management VLAN and address of the device</legend>
      <p className="mb-2 text-xs text-slate-600">The address you use to reach the switch itself, on its own VLAN. Without it the generated files give the switch no management address, and turning on VLAN filtering (stage 2) can lock you out. Leave all four empty only if you reach the device on the local console. Use a VLAN that no carrier uses.</p>
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-4">
        <Field label="Management VLAN"><input className="input font-mono" aria-label="Management VLAN" value={value.vlan} onChange={(e) => set({ vlan: e.target.value })} inputMode="numeric" placeholder="10" /></Field>
        <Field label="Management port" hint="The port you plug your laptop into."><select className="input" aria-label="Management port" value={value.port} onChange={(e) => set({ port: e.target.value })}><option value="">None</option>{ports.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select></Field>
        <Field label="Address (CIDR)"><input className="input font-mono" aria-label="Management address" value={value.address} onChange={(e) => set({ address: e.target.value })} placeholder="192.168.10.2/24" spellCheck={false} /></Field>
        <Field label="Gateway (optional)"><input className="input font-mono" aria-label="Management gateway" value={value.gateway} onChange={(e) => set({ gateway: e.target.value })} placeholder="192.168.10.1" spellCheck={false} /></Field>
      </div>
      {chosen && chosen.role !== 'mgmt' && <p className="text-xs text-amber-800">The role of port {chosen.name} is "{chosen.role.replace('_', ' ')}". Set it to "mgmt" on the Ports tab, otherwise the management VLAN is not put on that port.</p>}
    </fieldset>
  );
}

function MgmtEditor({ device, onSaved }: { device: DeviceView; onSaved: () => void }) {
  const a = useAction();
  const [f, setF] = useState<MgmtForm>(mgmtOf(device.mgmt));
  const [local, setLocal] = useState<string | null>(null);
  async function save() {
    const bad = mgmtProblem(f);
    if (bad) return setLocal(bad);
    setLocal(null);
    const r = await a.run(() => api<DeviceView>('PATCH', `/hardware/devices/${device.id}`, { mgmt: mgmtBody(f) }), 'Management settings saved. Generate the files again.');
    if (r) onSaved();
  }
  return (
    <div data-testid="mgmt-editor">
      {!device.mgmt && <Info tone="warn" testId="mgmt-missing">No management VLAN and address are recorded for {device.label}. Its files will not configure a management address, and stage 2 (VLAN filtering) can cut you off.</Info>}
      <MgmtFields value={f} onChange={setF} ports={device.ports} />
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      {a.done && <p className="mb-2 text-sm text-emerald-700">{a.done}</p>}
      <button className="btn btn-primary" onClick={() => void save()} disabled={a.busy}>{a.busy && <Spinner />} Save management settings</button>
    </div>
  );
}

function AddDevice({ models, onDone }: { models: CatalogModel[]; onDone: () => void }) {
  const a = useAction();
  const [model, setModel] = useState(models[0]?.id ?? 'other');
  const [label, setLabel] = useState('');
  const [os, setOs] = useState('unknown');
  const [ros, setRos] = useState('');
  const [bridge, setBridge] = useState('bridge');
  const [mgmt, setMgmt] = useState<MgmtForm>(NO_MGMT);
  const [local, setLocal] = useState<string | null>(null);
  const m = models.find((x) => x.id === model);
  const isNet = m?.kind === 'switch';
  const isRos = isNet || m?.kind === 'router';
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(label.trim())) return setLocal('Label: 1 to 40 letters, digits, spaces, dot, dash or underscore.');
    if (ros && !/^\d+\.\d+(\.\d+)?$/.test(ros.trim())) return setLocal('RouterOS version looks like 7.15.2.');
    const bad = isNet ? mgmtProblem(mgmt) : null;
    if (bad) return setLocal(bad);
    setLocal(null);
    const mb = isNet ? mgmtBody(mgmt) : null;
    const r = await a.run(() => api<DeviceView>('POST', '/hardware/devices', { kind: (m?.kind ?? 'other') as DeviceKind, model, label: label.trim(), vendor: m?.vendor, os, ...(ros ? { rosVersion: ros.trim() } : {}), ...(isRos ? { bridgeName: bridge.trim() || 'bridge' } : {}), ...(mb ? { mgmt: mb } : {}) }));
    if (r) { setLabel(''); setRos(''); setMgmt(NO_MGMT); onDone(); }
  }
  return (
    <form onSubmit={submit} aria-label="Add device" className="max-w-xl">
      <Field label="Model" hint={m?.notes ?? 'Ports are pre-filled from the catalogue. Confirm the real names with "Paste interface list" on the Ports tab.'}>
        <select className="input" value={model} onChange={(e) => { setModel(e.target.value); setOs('unknown'); }}>{models.map((x) => <option key={x.id} value={x.id}>{x.vendor} {x.name}</option>)}</select>
      </Field>
      <Field label="Your label for it"><input className="input" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} placeholder="CRS326-A" /></Field>
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
        <Field label="Operating system"><select className="input" value={os} onChange={(e) => setOs(e.target.value)}><option value="unknown">I do not know yet</option>{(m?.os?.filter((o) => o !== 'none') ?? ['routeros', 'swos']).map((o) => <option key={o} value={o}>{o}</option>)}</select></Field>
        <Field label="RouterOS version" hint="7.12 or newer."><input className="input font-mono" value={ros} onChange={(e) => setRos(e.target.value)} placeholder="7.15.2" /></Field>
        <Field label="Bridge name"><input className="input font-mono" value={bridge} onChange={(e) => setBridge(e.target.value)} /></Field>
      </div>
      {isNet && <MgmtFields value={mgmt} onChange={setMgmt} ports={m?.ports ?? []} />}
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <button className="btn btn-primary" type="submit" disabled={a.busy}>{a.busy && <Spinner />} Add device</button>
    </form>
  );
}

function Devices({ cat }: { cat: Cat }) {
  const q = useLoad<{ items: DeviceView[] }>('/hardware/devices');
  const a = useAction();
  const [del, setDel] = useState<DeviceView | null>(null);
  return (
    <>
      <Section title="Add a device" hint="Switch, router, operator ONT, your server or workstation."><AddDevice models={cat.models} onDone={() => void q.reload()} /></Section>
      <Section title="Devices" testId="devices">
        <ErrorNote error={a.error} />
        <Gate state={q}>
          {(d) => d.items.length === 0 ? <EmptyState testId="no-devices">No devices yet. Start with the MikroTik CRS326 switch and CCR2004 router, then the operator ONT.</EmptyState> : (
            <TableWrap>
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Label</th><th className="pr-3">Kind</th><th className="pr-3">Model</th><th className="pr-3">OS</th><th className="pr-3">Ports</th><th className="pr-3">Verification</th><th /></tr></thead>
                <tbody>
                  {d.items.map((x) => (
                    <tr key={x.id} className="border-t border-slate-100">
                      <td className="py-1 pr-3 font-medium">{x.label}</td><td className="pr-3">{x.kind}</td><td className="pr-3 font-mono text-xs">{x.model}</td>
                      <td className="pr-3">{x.os}{x.rosVersion ? ` ${x.rosVersion}` : ''}</td><td className="pr-3">{x.ports.length}</td>
                      <td className="pr-3">{x.verification ? <NetStatus status={x.verification.status} /> : <NetStatus status="not_configured" />}</td>
                      <td><button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setDel(x)}>Delete</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Gate>
        {del && (
          <ConfirmPanel title={`Delete ${del.label}`} confirmLabel="Delete device" danger busy={a.busy} error={null} onCancel={() => setDel(null)}
            onConfirm={() => void a.run(() => api('DELETE', `/hardware/devices/${del.id}`)).then(() => { setDel(null); void q.reload(); })}>
            A device that is cabled or used by an operator handoff cannot be deleted: remove the cable or handoff first.
          </ConfirmPanel>
        )}
      </Section>
    </>
  );
}

const ROLES: HwPort['role'][] = ['unused', 'carrier_access', 'carrier_tagged', 'trunk', 'uplink_internet', 'mgmt', 'lan'];

function PortEditor({ device, onSaved }: { device: DeviceView; onSaved: () => void }) {
  const a = useAction();
  const [ports, setPorts] = useState<HwPort[]>(device.ports);
  const [paste, setPaste] = useState('');
  const [proposal, setProposal] = useState<{ ports: HwPort[]; version?: string; board?: string } | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const set = (i: number, patch: Partial<HwPort>) => setPorts(ports.map((p, k) => (k === i ? { ...p, ...patch } : p)));
  async function save() {
    for (const p of ports) {
      if (p.vlan.mode === 'access' && (p.vlan.pvid === null || p.vlan.pvid < 1 || p.vlan.pvid > 4094)) return setLocal(`Port ${p.name}: an access port needs a VLAN (PVID) from 1 to 4094.`);
      if (p.vlan.tagged.some((v) => !Number.isInteger(v) || v < 1 || v > 4094)) return setLocal(`Port ${p.name}: tagged VLANs are 1 to 4094.`);
    }
    setLocal(null);
    const r = await a.run(() => api<DeviceView>('PUT', `/hardware/devices/${device.id}/ports`, { ports }), 'Ports saved.');
    if (r) onSaved();
  }
  return (
    <div data-testid="port-editor">
      {device.kind === 'switch' && <MgmtEditor device={device} onSaved={onSaved} />}
      <h3 className="mb-2 mt-5 text-sm font-semibold">Ports</h3>
      <details className="mb-4 rounded-lg border border-slate-200 p-3 text-sm">
        <summary className="cursor-pointer font-medium">Confirm real port names: paste the interface list from the device</summary>
        <p className="mt-2 text-xs text-slate-600">On the MikroTik, in <b>Terminal</b>, run <Mono>/interface/print terse</Mono> and paste the output. It is parsed here and not stored.</p>
        <textarea className="input mt-2 h-24 font-mono text-xs" value={paste} onChange={(e) => setPaste(e.target.value)} aria-label="Interface list" spellCheck={false} />
        <button className="btn btn-secondary mt-2" disabled={a.busy || !paste.trim()} onClick={() => void a.run(async () => setProposal(await api('POST', `/hardware/devices/${device.id}/interfaces-paste`, { text: paste })))}>Read ports</button>
        {proposal && (
          <div className="mt-2">
            <p>Found {proposal.ports.length} port(s){proposal.version ? `, RouterOS ${proposal.version}` : ''}{proposal.board ? `, ${proposal.board}` : ''}.</p>
            <button className="btn btn-primary mt-1" onClick={() => { setPorts(proposal.ports); setProposal(null); }}>Use these port names</button>
          </div>
        )}
      </details>
      <TableWrap>
        <table className="w-full min-w-[40rem] text-left text-sm">
          <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Port</th><th className="pr-3">Role</th><th className="pr-3">VLAN mode</th><th className="pr-3">PVID</th><th>Tagged VLANs</th></tr></thead>
          <tbody>
            {ports.map((p, i) => (
              <tr key={p.name} className="border-t border-slate-100">
                <td className="py-1 pr-3 font-mono text-xs">{p.name}</td>
                <td className="pr-3"><select className="input py-1 text-xs" aria-label={`Role of ${p.name}`} value={p.role} onChange={(e) => set(i, { role: e.target.value as HwPort['role'] })}>{ROLES.map((r) => <option key={r} value={r}>{r.replace('_', ' ')}</option>)}</select></td>
                <td className="pr-3"><select className="input py-1 text-xs" aria-label={`VLAN mode of ${p.name}`} value={p.vlan.mode} onChange={(e) => set(i, { vlan: { ...p.vlan, mode: e.target.value as HwPort['vlan']['mode'] } })}><option value="none">none</option><option value="access">access</option><option value="trunk">trunk</option></select></td>
                <td className="pr-3"><input className="input w-20 py-1 font-mono text-xs" aria-label={`PVID of ${p.name}`} value={p.vlan.pvid ?? ''} onChange={(e) => set(i, { vlan: { ...p.vlan, pvid: e.target.value === '' ? null : Number(e.target.value) } })} inputMode="numeric" /></td>
                <td><input className="input w-32 py-1 font-mono text-xs" aria-label={`Tagged VLANs of ${p.name}`} value={p.vlan.tagged.join(',')} onChange={(e) => set(i, { vlan: { ...p.vlan, tagged: e.target.value.split(/[,\s]+/).filter(Boolean).map(Number) } })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {local && <p role="alert" className="mt-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      {a.done && <p className="mt-2 text-sm text-emerald-700">{a.done}</p>}
      <button className="btn btn-primary mt-3" onClick={() => void save()} disabled={a.busy}>{a.busy && <Spinner />} Save ports</button>
    </div>
  );
}

function Ports() {
  const q = useLoad<{ items: DeviceView[] }>('/hardware/devices');
  const [sel, setSel] = useState('');
  return (
    <Section title="Ports and VLANs" hint="Port names come from the catalogue and must be confirmed on the real device before you generate router files.">
      <Gate state={q}>
        {(d) => d.items.length === 0 ? <EmptyState>Add a device first.</EmptyState> : (
          <>
            <Field label="Device"><select className="input max-w-xs" aria-label="Device" value={sel} onChange={(e) => setSel(e.target.value)}><option value="">Choose</option>{d.items.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>
            {sel && d.items.find((x) => x.id === sel) && <PortEditor key={sel + JSON.stringify(d.items.find((x) => x.id === sel)!.ports)} device={d.items.find((x) => x.id === sel)!} onSaved={() => void q.reload()} />}
          </>
        )}
      </Gate>
    </Section>
  );
}

function Cables() {
  const cables = useLoad<{ items: CableView[] }>('/hardware/cables');
  const devices = useLoad<{ items: DeviceView[] }>('/hardware/devices');
  const a = useAction();
  const [da, setDa] = useState('');
  const [pa, setPa] = useState('');
  const [db, setDb] = useState('');
  const [pb, setPb] = useState('');
  const [type, setType] = useState('cat6');
  const [speed, setSpeed] = useState('');
  const [color, setColor] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const [del, setDel] = useState<CableView | null>(null);
  async function add(e: FormEvent) {
    e.preventDefault();
    if (!da || !pa || !db || !pb) return setLocal('Choose a device and a port for both ends.');
    if (da === db && pa === pb) return setLocal('Both ends are the same port.');
    setLocal(null);
    const r = await a.run(() => api<CableView>('POST', '/hardware/cables', { a: { deviceId: da, port: pa }, b: { deviceId: db, port: pb }, cable: type, ...(speed ? { speed } : {}), ...(color.trim() ? { color: color.trim() } : {}) }));
    if (r) { setPa(''); setPb(''); void cables.reload(); }
  }
  return (
    <Gate state={devices}>
      {(d) => {
        const name = (id: string) => d.items.find((x) => x.id === id)?.label ?? 'deleted device';
        const portsOf = (id: string) => d.items.find((x) => x.id === id)?.ports ?? [];
        const dev = (v: string, set: (s: string) => void, resetPort: () => void, label: string) => (
          <Field label={label}><select className="input" value={v} onChange={(e) => { set(e.target.value); resetPort(); }}><option value="">Choose</option>{d.items.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>
        );
        const port = (id: string, v: string, set: (s: string) => void, label: string) => (
          <Field label={label}><select className="input" value={v} disabled={!id} onChange={(e) => set(e.target.value)}><option value="">Choose</option>{portsOf(id).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select></Field>
        );
        return (
          <>
            <Section title="Record a cable" hint="Each port can have one cable. Codes C01, C02... are assigned automatically and are used on the labels.">
              <form onSubmit={add} aria-label="Add cable" className="max-w-2xl">
                <div className="grid grid-cols-2 gap-x-3">{dev(da, setDa, () => setPa(''), 'End A device')}{port(da, pa, setPa, 'End A port')}{dev(db, setDb, () => setPb(''), 'End B device')}{port(db, pb, setPb, 'End B port')}</div>
                <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-3">
                  <Field label="Cable"><select className="input" value={type} onChange={(e) => setType(e.target.value)}>{['cat6', 'cat5e', 'cat6a', 'fiber_sm', 'fiber_mm', 'dac', 'sfp_rj45', 'other'].map((c) => <option key={c} value={c}>{c.replace('_', ' ')}</option>)}</select></Field>
                  <Field label="Speed"><select className="input" value={speed} onChange={(e) => setSpeed(e.target.value)}><option value="">Auto</option>{['100M', '1G', '2.5G', '10G', '25G'].map((s) => <option key={s} value={s}>{s}</option>)}</select></Field>
                  <Field label="Colour (optional)"><input className="input" value={color} maxLength={20} onChange={(e) => setColor(e.target.value)} /></Field>
                </div>
                {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
                <ErrorNote error={a.error} />
                <button className="btn btn-primary" type="submit" disabled={a.busy}>Add cable</button>
              </form>
            </Section>
            <Section title="Cables" testId="cables">
              <Gate state={cables}>
                {(c) => c.items.length === 0 ? <EmptyState testId="no-cables">No cables recorded.</EmptyState> : (
                  <TableWrap>
                    <table className="w-full min-w-[34rem] text-left text-sm">
                      <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Code</th><th className="pr-3">End A</th><th className="pr-3">End B</th><th className="pr-3">Cable</th><th /></tr></thead>
                      <tbody>{c.items.map((x) => <tr key={x.id} className="border-t border-slate-100"><td className="py-1 pr-3 font-mono font-bold">{x.code}</td><td className="pr-3">{name(x.a.deviceId)} / {x.a.port}</td><td className="pr-3">{name(x.b.deviceId)} / {x.b.port}</td><td className="pr-3 text-xs">{x.cable}{x.speed ? ` ${x.speed}` : ''}</td><td><button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setDel(x)}>Remove</button></td></tr>)}</tbody>
                    </table>
                  </TableWrap>
                )}
              </Gate>
              {del && (
                <ConfirmPanel title={`Remove cable ${del.code}`} confirmLabel="Remove" danger busy={a.busy} error={null} onCancel={() => setDel(null)}
                  onConfirm={() => void a.run(() => api('DELETE', `/hardware/cables/${del.id}`)).then(() => { setDel(null); void cables.reload(); })}>
                  Only the record is removed. Unplugging the real cable is a physical step.
                </ConfirmPanel>
              )}
            </Section>
          </>
        );
      }}
    </Gate>
  );
}

export function HardwareCenter() {
  const cat = useLoad<Cat>('/hardware/catalog');
  const [tab, setTab] = useState<Tab>('devices');
  return (
    <>
      <PageHeader title="Hardware Connection Center" description="Your ONT, MikroTik CRS326 switch, CCR2004 router and cables: what plugs where, and what the operator must provide." />
      <PageNav current="hardware" />
      <PendingChangeBanner />
      <Help title="Automatic, physical, operator and manual steps">
        <p><ActorChip actor="automatic" /> recording devices, checking VLAN and address conflicts, drawing the wiring diagram, generating RouterOS files and checking the result.</p>
        <p><ActorChip actor="physical" /> mounting, cabling, SFP modules and power. <ActorChip actor="carrier" /> the operator's provisioning, handoff sheet and VPN permission. <ActorChip actor="manual" /> importing files on a MikroTik (RouterOS Terminal or WinBox) and everything on SwOS.</p>
        <p>Typical wiring: operator ONT or cable into a CRS326 access port (its own VLAN), a trunk from the CRS326 to the CCR2004, and the CCR2004 uplink to the internet. Details are in the guide "Hardware connection".</p>
      </Help>
      <Tabs label="Hardware" value={tab} onChange={setTab} tabs={[{ id: 'devices', label: 'Devices' }, { id: 'ports', label: 'Ports' }, { id: 'cables', label: 'Cables' }, { id: 'diagram', label: 'Diagram' }, { id: 'labels', label: 'Labels' }, { id: 'handoffs', label: 'Operator handoffs' }]} />
      <Gate state={cat}>
        {(c) => (
          <>
            {tab === 'devices' && <Devices cat={c} />}
            {tab === 'ports' && <Ports />}
            {tab === 'cables' && <Cables />}
            {tab === 'diagram' && <WiringDiagram />}
            {tab === 'labels' && <PortLabels />}
            {tab === 'handoffs' && <HandoffWizard />}
          </>
        )}
      </Gate>
      <Info>The catalogue lists port names for CRS326-24G-2S+, CRS326-24S+2Q+, CCR2004-16G-2S+ and CCR2004-1G-12S+2XS. They are shown as "to be confirmed": paste the interface list from your own device on the Ports tab. Other hardware is entered by hand and is never configured automatically.</Info>
      <Badge tone="gray">SwOS devices: manual instructions only</Badge>
    </>
  );
}
