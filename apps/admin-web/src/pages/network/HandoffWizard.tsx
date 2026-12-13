import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import { CARRIER_INPUT, type ArtifactView, CarrierFields, DeviceView, FieldMeta, HandoffType, HandoffView, OperatorPreset, Readiness } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, Field, Spinner } from '../../ui';
import { Blocked, ConfirmPanel, Gate, Info, Section, useAction, useLoad } from '../ops-common';
import { ArtifactActions } from './ArtifactActions';
import { ActorChip, Help, NetStatus, isIpv4 } from './net-common';

export interface Catalog {
  operators: OperatorPreset[];
  carrierFields: FieldMeta[];
}

const TYPES: { id: HandoffType; label: string; hint: string }[] = [
  { id: 'ethernet_untagged', label: 'Ethernet, untagged', hint: 'One cable from the operator device into a switch port of its own VLAN.' },
  { id: 'ethernet_tagged', label: 'Ethernet, VLAN tagged', hint: 'The operator tags traffic with a VLAN ID that they tell you.' },
  { id: 'managed_cpe', label: 'Operator-managed router (CPE)', hint: 'The operator router stays in place; you connect behind it.' },
  { id: 'direct_router', label: 'Direct into our router', hint: 'The operator cable goes straight into a CCR2004 port.' },
  { id: 'carrier_cloud_sip', label: 'Carrier cloud SIP (no local handoff)', hint: 'The operator terminates SIP in their cloud: no cable; use the Meta/SIP trunk pages.' },
];

function parseList(s: string): string[] {
  return s.split(/[\s,]+/).filter(Boolean);
}

function CreateForm({ cat, onDone }: { cat: Catalog; onDone: () => void }) {
  const a = useAction();
  const [operator, setOperator] = useState<'jio' | 'airtel' | 'vi' | 'bsnl' | 'other'>('jio');
  const [label, setLabel] = useState('');
  const [type, setType] = useState<HandoffType>('ethernet_untagged');
  const [vlan, setVlan] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const preset = cat.operators.find((o) => o.id === operator);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/.test(label.trim())) return setLocal('Name: 1 to 40 letters, digits, spaces, dot, dash or underscore, starting with a letter or digit.');
    if (vlan && (!Number.isInteger(Number(vlan)) || Number(vlan) < 2 || Number(vlan) > 4094)) return setLocal('VLAN is 2 to 4094.');
    setLocal(null);
    const r = await a.run(() => api<HandoffView>('POST', '/hardware/handoffs', { operator, label: label.trim(), handoffType: type, ...(vlan && type === 'ethernet_untagged' ? { localVlan: Number(vlan) } : {}) }));
    if (r) { setLabel(''); setVlan(''); onDone(); }
  }
  return (
    <form onSubmit={submit} aria-label="Add operator handoff" className="max-w-xl">
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <Field label="Operator" hint={preset?.hint}><select className="input" value={operator} onChange={(e) => setOperator(e.target.value as typeof operator)}>{cat.operators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>
        <Field label="Name"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} placeholder="Jio SIP 1" /></Field>
      </div>
      <Field label="How the operator connects" hint={TYPES.find((t) => t.id === type)?.hint}><select className="input" value={type} onChange={(e) => setType(e.target.value as HandoffType)}>{TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></Field>
      {type === 'ethernet_untagged' && <Field label="Local VLAN for this handoff (you choose)" hint="A VLAN ID of your own that isolates this carrier on the switch."><input className="input w-32 font-mono" value={vlan} onChange={(e) => setVlan(e.target.value)} inputMode="numeric" /></Field>}
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <button type="submit" className="btn btn-primary" disabled={a.busy}>{a.busy && <Spinner />} Add handoff</button>
      <p className="mt-2 text-xs text-slate-500">No value is prefilled for any operator. Everything the operator decides is entered by you after they send their handoff sheet.</p>
    </form>
  );
}

function CarrierForm({ h, fields: allFields, onSaved }: { h: HandoffView; fields: FieldMeta[]; onSaved: () => void }) {
  const a = useAction();
  // Owner-side fields (local VLAN, switch and router port) are edited in the wiring step, not here.
  const fields = allFields.filter((f) => f.suppliedBy === 'carrier' && CARRIER_INPUT[f.field]).map((f) => ({ ...f, ...CARRIER_INPUT[f.field]! }));
  const toText = (v: CarrierFields[string] | undefined) => (Array.isArray(v) ? v.join('\n') : v === null || v === undefined ? '' : String(v));
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.field, toText(h.carrier[f.field])])));
  const [local, setLocal] = useState<string | null>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    const out: CarrierFields = {};
    for (const f of fields) {
      const raw = (vals[f.field] ?? '').trim();
      if (raw === '') { out[f.field] = f.type === 'list' ? [] : null; continue; }
      if (f.type === 'int') {
        if (!/^\d+$/.test(raw)) return setLocal(`${f.label}: enter a whole number.`);
        out[f.field] = Number(raw);
      } else if (f.type === 'ipv4') {
        if (!isIpv4(raw)) return setLocal(`${f.label}: enter an IPv4 address.`);
        out[f.field] = raw;
      } else if (f.type === 'list') out[f.field] = parseList(raw);
      else out[f.field] = raw;
    }
    setLocal(null);
    const r = await a.run(() => api<HandoffView>('PATCH', `/hardware/handoffs/${h.id}`, { carrier: out }), 'Saved.');
    if (r) onSaved();
  }
  return (
    <form onSubmit={save} aria-label="Carrier values" data-testid="carrier-form">
      <Info>Every value below comes from the operator's handoff sheet or their written confirmation. They are empty until you enter them: this product never guesses carrier parameters.</Info>
      <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
        {fields.map((f) => (
          <div key={f.field} className="mb-3" data-testid={`cf-${f.field}`}>
            <label className="block">
              <span className="label">{f.label} <span className="ml-1 rounded bg-sky-50 px-1 text-[10px] font-normal text-sky-700">From the carrier</span>{f.required && <span className="ml-1 text-[10px] font-normal text-rose-700">needed to activate</span>}</span>
              {f.type === 'enum' ? (
                <select className="input" value={vals[f.field] ?? ''} onChange={(e) => setVals({ ...vals, [f.field]: e.target.value })}><option value="">Not supplied</option>{f.options?.map((o) => <option key={o} value={o}>{o}</option>)}</select>
              ) : f.type === 'list' ? (
                <textarea className="input h-16 font-mono text-xs" value={vals[f.field] ?? ''} onChange={(e) => setVals({ ...vals, [f.field]: e.target.value })} spellCheck={false} />
              ) : (
                <input className="input font-mono" value={vals[f.field] ?? ''} onChange={(e) => setVals({ ...vals, [f.field]: e.target.value })} spellCheck={false} placeholder="not supplied" />
              )}
            </label>
            <div className="mt-1 text-xs text-slate-500">{f.hint}</div>
          </div>
        ))}
      </div>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      {a.done && <p className="mb-2 text-sm text-emerald-700">{a.done}</p>}
      <button className="btn btn-primary" type="submit" disabled={a.busy}>{a.busy && <Spinner />} Save carrier values</button>
    </form>
  );
}

function Placement({ h, devices, onSaved }: { h: HandoffView; devices: DeviceView[]; onSaved: () => void }) {
  const a = useAction();
  const [sw, setSw] = useState(h.switch?.deviceId ?? '');
  const [swPort, setSwPort] = useState(h.switch?.port ?? '');
  const [rt, setRt] = useState(h.router?.deviceId ?? '');
  const [rtPort, setRtPort] = useState(h.router?.port ?? '');
  const [vlan, setVlan] = useState(h.localVlan ? String(h.localVlan) : '');
  const [local, setLocal] = useState<string | null>(null);
  const switches = devices.filter((d) => d.kind === 'switch');
  const routers = devices.filter((d) => d.kind === 'router');
  async function save(e: FormEvent) {
    e.preventDefault();
    if (vlan && (!Number.isInteger(Number(vlan)) || Number(vlan) < 2 || Number(vlan) > 4094)) return setLocal('VLAN is 2 to 4094.');
    if ((sw && !swPort) || (rt && !rtPort)) return setLocal('Choose the port for the selected device.');
    setLocal(null);
    const r = await a.run(() => api<HandoffView>('PATCH', `/hardware/handoffs/${h.id}`, { switch: sw ? { deviceId: sw, port: swPort } : null, router: rt ? { deviceId: rt, port: rtPort } : null, localVlan: vlan ? Number(vlan) : null }), 'Saved.');
    if (r) onSaved();
  }
  const portsOf = (id: string) => devices.find((d) => d.id === id)?.ports ?? [];
  return (
    <form onSubmit={save} aria-label="Where it connects" className="max-w-2xl">
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <Field label="Switch (CRS326)"><select className="input" value={sw} onChange={(e) => { setSw(e.target.value); setSwPort(''); }}><option value="">None</option>{switches.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select></Field>
        <Field label="Switch port"><select className="input" value={swPort} disabled={!sw} onChange={(e) => setSwPort(e.target.value)}><option value="">Choose</option>{portsOf(sw).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select></Field>
        <Field label="Router (CCR2004)"><select className="input" value={rt} onChange={(e) => { setRt(e.target.value); setRtPort(''); }}><option value="">None</option>{routers.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select></Field>
        <Field label="Router port"><select className="input" value={rtPort} disabled={!rt} onChange={(e) => setRtPort(e.target.value)}><option value="">Choose</option>{portsOf(rt).map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}</select></Field>
      </div>
      <Field label="Local VLAN (your choice, untagged handoffs)"><input className="input w-32 font-mono" value={vlan} onChange={(e) => setVlan(e.target.value)} inputMode="numeric" /></Field>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      {a.done && <p className="mb-2 text-sm text-emerald-700">{a.done}</p>}
      <button className="btn btn-primary" type="submit" disabled={a.busy}>Save placement</button>
    </form>
  );
}

function Activation({ h, onChanged }: { h: HandoffView; onChanged: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const r = useLoad<Readiness>(`/hardware/handoffs/${h.id}/readiness`);
  const [confirm, setConfirm] = useState<'activate' | 'deactivate' | null>(null);
  const [steps, setSteps] = useState<string[] | null>(null);
  const [sheet, setSheet] = useState<ArtifactView | null>(null);
  return (
    <div data-testid="readiness">
      <Gate state={r}>
        {(x) => (
          <>
            <p className="mb-2 flex flex-wrap items-center gap-2 text-sm">Status <NetStatus status={x.status} /> {x.permission && <span className="text-xs text-slate-600">{x.permission}</span>}</p>
            {x.status === 'blocked_permission' && <Blocked title="Carrier has not approved VPN carriage">Without written permission, this handoff cannot be carried over the office VPN. Ask for carrier-approved local termination or use the carrier's cloud SIP.</Blocked>}
            {x.missing.length > 0 && (
              <div className="mb-3 text-sm"><div className="font-medium">Still missing</div>
                <ul className="mt-1 space-y-1">{x.missing.map((m) => <li key={m.field}><Badge tone={m.suppliedBy === 'carrier' ? 'blue' : 'gray'}>{m.suppliedBy === 'carrier' ? 'from the carrier' : 'you decide'}</Badge> {m.field}</li>)}</ul>
              </div>
            )}
            {x.conflicts.length > 0 && <Info tone="warn"><ul className="list-disc pl-5">{x.conflicts.map((c, i) => <li key={i}>{c.reason}</li>)}</ul></Info>}
            {x.nextSteps.length > 0 && <ol className="mb-3 list-decimal pl-5 text-sm text-slate-700">{x.nextSteps.map((s, i) => <li key={i}>{s}</li>)}</ol>}
          </>
        )}
      </Gate>
      <ErrorNote error={a.error} />
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-secondary" disabled={a.busy} onClick={() => void a.run(async () => setSheet(await api<ArtifactView>('POST', `/hardware/handoffs/${h.id}/handoff-sheet`, {})))}>Generate the sheet to send to the operator</button>
        {!h.activated && <button className="btn btn-primary" disabled={!r.data || r.data.status !== 'ready'} onClick={() => setConfirm('activate')}>Activate</button>}
        {h.activated && <button className="btn btn-secondary" onClick={() => setConfirm('deactivate')}>Deactivate</button>}
      </div>
      {sheet && <div className="mt-3"><ArtifactActions art={sheet} compact /></div>}
      {confirm && (
        <ConfirmPanel title={confirm === 'activate' ? `Activate ${h.label}` : `Deactivate ${h.label}`} confirmLabel={confirm === 'activate' ? 'Activate' : 'Deactivate'} danger={confirm === 'deactivate'} busy={a.busy} error={null} onCancel={() => setConfirm(null)}
          onConfirm={() => void a.run(() => withStepUp(() => api<{ nextSteps?: string[] } & Partial<HandoffView>>('POST', `/hardware/handoffs/${h.id}/${confirm}`, {}))).then((res) => { setConfirm(null); if (res) { setSteps(res.nextSteps ?? null); onChanged(); void r.reload(); } })}>
          {confirm === 'activate'
            ? 'Reserves an SIP transport port, adds the carrier networks to the office VPN and marks the handoff active. Nothing reaches the carrier until you apply the VPN and SIP configuration and import the router files.'
            : 'The carrier networks are removed from the office VPN on the next apply and the SIP transport is dropped on the next SIP apply.'}
        </ConfirmPanel>
      )}
      {steps && steps.length > 0 && <Info testId="next-steps"><div className="font-medium">Next steps</div><ol className="list-decimal pl-5">{steps.map((s, i) => <li key={i}>{s}</li>)}</ol></Info>}
    </div>
  );
}

export function HandoffWizard() {
  const cat = useLoad<Catalog>('/hardware/catalog');
  const list = useLoad<{ items: HandoffView[] }>('/hardware/handoffs');
  const devices = useLoad<{ items: DeviceView[] }>('/hardware/devices');
  const a = useAction();
  const [sel, setSel] = useState<string | null>(null);
  const [del, setDel] = useState<HandoffView | null>(null);
  return (
    <Gate state={cat}>
      {(c) => (
        <>
          <Help title="Who does what for an operator handoff">
            <p><ActorChip actor="carrier" /> The operator provisions the service and sends the handoff sheet (customer IP, gateway, signalling and media networks, authentication, codecs, VLAN). You cannot speed this up from here.</p>
            <p><ActorChip actor="physical" /> You plug the cable into the switch or router port you choose below.</p>
            <p><ActorChip actor="automatic" /> This panel records the values, checks overlaps, plans the VPN and SIP transport and generates the router files. <ActorChip actor="manual" /> You import the files on the MikroTik.</p>
          </Help>
          <Section title="Add an operator handoff"><CreateForm cat={c} onDone={() => void list.reload()} /></Section>
          <Section title="Operator handoffs" testId="handoffs">
            <ErrorNote error={a.error} />
            <Gate state={list}>
              {(l) => l.items.length === 0 ? <EmptyState testId="no-handoffs">No operator handoffs yet. Add one above when your operator confirms the order.</EmptyState> : (
                <ul className="space-y-3">
                  {l.items.map((h) => (
                    <li key={h.id} className="rounded-lg border border-slate-200 p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{h.label}</span><Badge tone="gray">{h.operator}</Badge><NetStatus status={h.status} />
                        {h.transportPort && <span className="font-mono text-xs">SIP transport {h.transportPort}/udp</span>}
                        <span className="ml-auto flex gap-2">
                          <button className="btn btn-secondary px-3 py-1 text-xs" onClick={() => setSel(sel === h.id ? null : h.id)} aria-expanded={sel === h.id}>{sel === h.id ? 'Close' : 'Open wizard'}</button>
                          <button className="btn btn-secondary px-3 py-1 text-xs" onClick={() => setDel(h)}>Delete</button>
                        </span>
                      </div>
                      {sel === h.id && (
                        <div className="mt-3 space-y-6">
                          <div><h3 className="mb-2 text-sm font-semibold">1. Where it connects <ActorChip actor="physical" /></h3>
                            <Gate state={devices}>{(d) => <Placement h={h} devices={d.items} onSaved={() => void list.reload()} />}</Gate></div>
                          <div><h3 className="mb-2 text-sm font-semibold">2. Values from the operator <ActorChip actor="carrier" /></h3><CarrierForm h={h} fields={c.carrierFields} onSaved={() => void list.reload()} /></div>
                          <div><h3 className="mb-2 text-sm font-semibold">3. Readiness and activation <ActorChip actor="automatic" /></h3><Activation h={h} onChanged={() => void list.reload()} /></div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Gate>
            {del && (
              <ConfirmPanel title={`Delete ${del.label}`} confirmLabel="Delete handoff" danger busy={a.busy} error={null} onCancel={() => setDel(null)}
                onConfirm={() => void a.run(() => api('DELETE', `/hardware/handoffs/${del.id}`)).then((r) => { setDel(null); if (r !== undefined) void list.reload(); })}>
                An active handoff cannot be deleted: deactivate it first. Its recorded carrier values are removed.
              </ConfirmPanel>
            )}
          </Section>
        </>
      )}
    </Gate>
  );
}
