import { useState, type FormEvent } from 'react';
import { api, ApiFailure } from '../../api';
import type { ApiStatus, ArtifactView, GenerateResult, MikrotikDevice, PasteKind, ProfileName, ProfileStatus, VerifyResult } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, CodeBlock, EmptyState, ErrorNote, Field, PageHeader, Spinner, TableWrap } from '../../ui';
import { Blocked, ConfirmPanel, Gate, Info, Section, fmtTime, useAction, useLoad } from '../ops-common';
import { ArtifactActions } from './ArtifactActions';
import { ActorChip, Help, Mono, NetStatus, PageNav, isIpv4 } from './net-common';
import { PendingChangeBanner } from './PendingChangeBanner';

const PROFILE_INFO: Record<ProfileName, { title: string; for: 'switch' | 'router' | 'both'; text: string }> = {
  'crs326-vlans': { title: 'Switch VLANs (stage 1)', for: 'switch', text: 'Creates the bridge if missing, bridge ports with PVID and frame types, VLAN table, management VLAN. VLAN filtering stays off.' },
  'crs326-enable-filtering': { title: 'Enable VLAN filtering (stage 2)', for: 'switch', text: 'One command. Needs the switch management VLAN and address (Hardware, Ports tab). Run it in Safe Mode from a port in the management VLAN, otherwise you can lock yourself out of the switch.' },
  'ccr2004-base': { title: 'Router base', for: 'router', text: 'VLAN interfaces per carrier, customer IP addresses, routes to carrier networks, NAT for SIP and RTP towards the tunnel.' },
  'ccr2004-wireguard': { title: 'Router WireGuard', for: 'router', text: 'Sets the tunnel address and the peer (this VPS). The router makes its own private key. Order: create the interface on the router, copy its public key into the VPN Manager and apply, then generate this file.' },
  'ccr2004-firewall': { title: 'Router firewall', for: 'router', text: 'Keeps the carrier VLANs apart from each other and from the router itself, and accepts the tunnel and the NATed carrier traffic between the tunnel and those VLANs. It adds no drop rule for the internet (WAN) side: protect that interface yourself.' },
  rollback: { title: 'Rollback file', for: 'both', text: 'Removes only objects whose comment starts with "betazen:". Never resets the device.' },
};

function profilesFor(d: MikrotikDevice): ProfileName[] {
  const k = d.device.kind;
  return (Object.keys(PROFILE_INFO) as ProfileName[]).filter((p) => PROFILE_INFO[p].for === 'both' || PROFILE_INFO[p].for === (k === 'switch' ? 'switch' : 'router'));
}

function Generate({ dev, onDone }: { dev: MikrotikDevice; onDone: () => void }) {
  const a = useAction();
  const options = profilesFor(dev);
  const defaults = options.filter((p) => p !== 'rollback' && p !== 'crs326-enable-filtering');
  const [sel, setSel] = useState<ProfileName[]>(defaults);
  // Untouched selection = "default generation": the server makes every file it can and lists the rest as skipped.
  const [touched, setTouched] = useState(false);
  const [ack, setAck] = useState(false);
  const [port, setPort] = useState('13231');
  const [rmWg, setRmWg] = useState(false);
  const [result, setResult] = useState<GenerateResult | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const wg = sel.includes('ccr2004-wireguard');
  const stage2NoMgmt = sel.includes('crs326-enable-filtering') && !dev.device.mgmt;
  async function go() {
    if (sel.length === 0) return setLocal('Select at least one file to generate.');
    if (stage2NoMgmt && !ack) return setLocal('Confirm that you understand the lock-out risk of stage 2, or add the management VLAN first.');
    if (wg && (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)) return setLocal('The router WireGuard port is 1024 to 65535.');
    setLocal(null);
    const r = await a.run(() => api<GenerateResult>('POST', `/mikrotik/devices/${dev.device.id}/generate`, { ...(touched ? { profiles: sel } : {}), ...(wg ? { wireguardListenPort: Number(port) } : {}), ...(sel.includes('rollback') ? { removeWireguardOnRollback: rmWg } : {}) }));
    if (r) { setResult(r); onDone(); }
  }
  return (
    <div data-testid="generate">
      {dev.device.kind === 'router' && (
        <Info testId="wg-order">
          <b>Order for the router tunnel</b> (the router creates its own key; this server never sees it):
          <ol className="mt-1 list-decimal space-y-1 pl-5">
            <li>VPN Manager: enable the office interface and apply it, so the server has its public key.</li>
            <li>On the router, in Terminal, create the interface and show its key: <Mono>/interface/wireguard add name=wg-betazen listen-port=13231</Mono> then <Mono>/interface/wireguard print</Mono>. Copy the <b>public-key</b>.</li>
            <li>VPN Manager: add the router as the office router peer with that public key, and apply.</li>
            <li>Here: generate the files and import them. The file finds the interface by name and adds the address and the peer.</li>
          </ol>
        </Info>
      )}
      {dev.device.kind === 'switch' && !dev.device.mgmt && (
        <Info tone="warn" testId="no-mgmt-warning">
          This switch has <b>no management VLAN and address</b>. Stage 1 then creates no management address on the switch, and stage 2 (VLAN filtering) can cut you off from it. Add them on the <a className="underline" href="#/hardware">Hardware Connection Center</a>, Ports tab, before you generate stage 2.
        </Info>
      )}
      <div className="mb-3 space-y-2">
        {options.map((p) => (
          <label key={p} className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={sel.includes(p)} onChange={(e) => { setTouched(true); setSel(e.target.checked ? [...sel, p] : sel.filter((x) => x !== p)); }} />
            <span><span className="font-medium">{PROFILE_INFO[p].title}</span><span className="block text-xs text-slate-600">{PROFILE_INFO[p].text}</span></span>
          </label>
        ))}
      </div>
      {wg && <Field label="Router WireGuard listen port"><input className="input w-32 font-mono" value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" /></Field>}
      {sel.includes('rollback') && <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={rmWg} onChange={(e) => setRmWg(e.target.checked)} /> The rollback file also removes the WireGuard interface</label>}
      {stage2NoMgmt && (
        <label className="mb-3 flex items-start gap-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-900" data-testid="stage2-ack">
          <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>I understand that this switch has no management VLAN or address recorded, so stage 2 can lock me out. I will run it in Safe Mode from the local console.</span>
        </label>
      )}
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <button className="btn btn-primary" onClick={() => void go()} disabled={a.busy}>{a.busy && <Spinner />} Generate files</button>
      {result && (
        <div className="mt-4 space-y-4" data-testid="generated">
          {(result.skipped?.length ?? 0) > 0 && (
            <Info tone="warn" testId="skipped">
              <b>Not generated:</b>
              <ul className="mt-1 list-disc pl-5">{result.skipped!.map((x) => <li key={x.profile}><span className="font-medium">{PROFILE_INFO[x.profile as ProfileName]?.title ?? x.profile}</span>: {x.reason}</li>)}</ul>
              <p className="mt-1 text-xs">The other files were generated. Fix the reason, then generate again.</p>
            </Info>
          )}
          {(result.warnings ?? []).map((w) => <Info key={w.profile} tone="warn" testId="gen-warning">{w.message}</Info>)}
          {result.diffs.map((d) => (
            <details key={d.profile} className="rounded-lg border border-slate-200 p-3 text-sm">
              <summary className="cursor-pointer font-medium">Changes since the previous file: {PROFILE_INFO[d.profile as ProfileName]?.title ?? d.profile} ({d.lines.filter((l) => l.op !== '=').length})</summary>
              {d.lines.length === 0 ? <p className="mt-2 text-xs text-slate-600">First version: no earlier file to compare.</p> : <pre className="mt-2 max-h-56 overflow-auto rounded bg-slate-900 p-2 text-xs text-slate-100">{d.lines.map((l) => `${l.op} ${l.text}`).join('\n')}</pre>}
            </details>
          ))}
          {result.artifacts.map((x) => <ArtifactActions key={x.id} art={x} onChanged={onDone} />)}
          <ImportHelp filenames={result.artifacts.map((x) => x.filename)} />
        </div>
      )}
    </div>
  );
}

function ImportHelp({ filenames }: { filenames: string[] }) {
  return (
    <div className="rounded-lg bg-slate-50 p-3 text-sm" data-testid="import-help">
      <h4 className="font-medium">How to import (you do this on the MikroTik) <ActorChip actor="manual" /></h4>
      <ol className="mt-1 list-decimal space-y-1 pl-5 text-slate-700">
        <li>Be at the device (console or a port in the management VLAN). Open <b>WinBox</b>, press <b>Safe Mode</b>.</li>
        <li>Make a backup first, typing your own password in Terminal.</li>
        <li>Upload the file with WinBox → Files (drag and drop).</li>
        <li>Open <b>Terminal</b> and import it.</li>
      </ol>
      <CodeBlock title="RouterOS Terminal: backup first" code={'/export file=pre-betazen\n/system backup save name=pre-betazen'} />
      <CodeBlock title="RouterOS Terminal: import (in the order listed, stage 1 before stage 2)" code={filenames.map((f) => `/import file-name=${f} verbose=yes`).join('\n')} />
      <p className="text-xs text-slate-600">Then press Safe Mode again to keep the changes. Importing twice is safe: every object is checked before it is added.</p>
    </div>
  );
}

/** What the owner runs in the router Terminal for each kind the API accepts. Record<PasteKind, ...> makes a missing or unknown kind a compile error. */
const PASTE_COMMANDS: Record<PasteKind, string> = {
  resource: '/system/resource/print',
  bridges: '/interface/bridge/print terse',
  bridge_ports: '/interface/bridge/port/print terse',
  bridge_vlans: '/interface/bridge/vlan/print terse',
  wg_peers: '/interface/wireguard/peers/print terse',
  addresses: '/ip/address/print terse',
  routes: '/ip/route/print terse',
};
const PASTE_KINDS_FOR: Record<'switch' | 'router', PasteKind[]> = {
  switch: ['bridge_vlans', 'bridge_ports', 'bridges', 'addresses', 'resource'],
  router: ['addresses', 'routes', 'wg_peers', 'resource'],
};

function ReportAndVerify({ dev, onDone }: { dev: MikrotikDevice; onDone: () => void }) {
  const a = useAction();
  const v = useAction();
  const cfg = useLoad<{ items: ArtifactView[]; profiles: ProfileStatus[] }>(`/mikrotik/devices/${dev.device.id}/configurations`);
  const kinds = PASTE_KINDS_FOR[dev.device.kind === 'switch' ? 'switch' : 'router'];
  const [kind, setKind] = useState<PasteKind>(kinds[0]!);
  const [text, setText] = useState('');
  const [res, setRes] = useState<VerifyResult | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  async function verifyPaste() {
    if (!text.trim()) return setLocal('Paste the output of the command first.');
    if (new Blob([text]).size > 64 * 1024) return setLocal('The paste is larger than 64 KB.');
    setLocal(null);
    const r = await v.run(() => api<VerifyResult>('POST', `/mikrotik/devices/${dev.device.id}/verify`, { source: 'paste', pastes: [{ kind, text }] }));
    if (r) { setRes(r); setText(''); onDone(); }
  }
  return (
    <>
      <Gate state={cfg}>
        {(c) => c.items.length === 0 ? <EmptyState>No files generated for this device yet.</EmptyState> : (
          <TableWrap>
            <table className="mb-3 w-full min-w-[32rem] text-left text-sm" data-testid="profiles">
              <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">File</th><th className="pr-3">State</th><th className="pr-3">Generated</th><th>Report</th></tr></thead>
              <tbody>
                {c.profiles.map((p) => (
                  <tr key={p.profile} className="border-t border-slate-100">
                    <td className="py-1 pr-3">{PROFILE_INFO[p.profile]?.title ?? p.profile}{p.outdated && <Badge tone="amber">outdated</Badge>}</td>
                    <td className="pr-3"><NetStatus status={p.state} /></td>
                    <td className="pr-3 text-xs">{fmtTime(p.generatedAt)}</td>
                    <td>{p.artifactId && p.state !== 'verified' && (
                      <span className="space-x-1">
                        <button className="btn btn-secondary px-2 py-1 text-xs" disabled={a.busy} onClick={() => void a.run(() => api('POST', `/mikrotik/devices/${dev.device.id}/import-report`, { artifactId: p.artifactId, outcome: 'imported' })).then(() => { void cfg.reload(); onDone(); })}>I imported it</button>
                        <button className="btn btn-secondary px-2 py-1 text-xs" disabled={a.busy} onClick={() => void a.run(() => api('POST', `/mikrotik/devices/${dev.device.id}/import-report`, { artifactId: p.artifactId, outcome: 'failed' })).then(() => { void cfg.reload(); onDone(); })}>It failed</button>
                      </span>
                    )}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Gate>
      <ErrorNote error={a.error} />
      <Info>"I imported it" is only your report. A file counts as <b>verified</b> only when the device's real state is checked below.</Info>
      <h4 className="mt-3 text-sm font-medium">Verify from the device state</h4>
      <p className="text-xs text-slate-600">Run the command on the MikroTik in <b>Terminal</b> and paste the result. Keys in the paste are discarded before parsing; the paste itself is not stored.</p>
      <div className="mt-2 grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <Field label="Which command"><select className="input" value={kind} onChange={(e) => setKind(e.target.value as PasteKind)}>{kinds.map((k) => <option key={k} value={k}>{PASTE_COMMANDS[k]}</option>)}</select></Field>
      </div>
      <textarea className="input h-28 font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} aria-label="Pasted device output" spellCheck={false} />
      {local && <p role="alert" className="mt-1 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={v.error} />
      <button className="btn btn-primary mt-2" disabled={v.busy} onClick={() => void verifyPaste()}>{v.busy && <Spinner />} Verify</button>
      {res && (
        <div className="mt-3" data-testid="verify-result">
          <p className="mb-1 text-sm">Result: <NetStatus status={res.status} /></p>
          <TableWrap><table className="w-full min-w-[30rem] text-left text-xs"><thead className="text-slate-500"><tr><th className="py-1 pr-3">Check</th><th className="pr-3">Expected</th><th className="pr-3">Observed</th><th /></tr></thead>
            <tbody>{res.checks.map((c, i) => <tr key={i} className="border-t border-slate-100"><td className="py-1 pr-3">{c.name}</td><td className="pr-3 font-mono">{c.expected}</td><td className="pr-3 font-mono">{c.observed}</td><td>{c.ok ? <Badge tone="green">ok</Badge> : <Badge tone="red">differs</Badge>}</td></tr>)}</tbody></table></TableWrap>
        </div>
      )}
    </>
  );
}

function ApiCard({ dev, onDone }: { dev: MikrotikDevice; onDone: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const api0 = dev.api;
  const [host, setHost] = useState(api0.host ?? '');
  const [port, setPort] = useState(String(api0.port ?? 8729));
  const [user, setUser] = useState(api0.username ?? '');
  const [pw, setPw] = useState('');
  const [pin, setPin] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  const [test, setTest] = useState<{ ok: boolean; fingerprint: string | null; identity?: string; version?: string; error?: string } | null>(null);
  const [rm, setRm] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!isIpv4(host.trim())) return setLocal('The host is the router address inside the VPN, for example 10.240.20.2.');
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return setLocal('Port is 1 to 65535 (default 8729).');
    if (!/^[A-Za-z0-9._-]{1,32}$/.test(user)) return setLocal('Enter the dedicated read-only user name.');
    if (!pw && api0.state === 'blocked') return setLocal('Enter the password of that user. It is stored encrypted and never shown again.');
    if (pin && !/^[A-Fa-f0-9:]{64,95}$/.test(pin.trim())) return setLocal('The certificate fingerprint is the SHA-256 hex shown by the connection test.');
    setLocal(null);
    const r = await a.run(() => withStepUp(() => api<ApiStatus>('PUT', `/mikrotik/devices/${dev.device.id}/api`, { enabled: true, host: host.trim(), port: Number(port), username: user.trim(), ...(pw ? { password: pw } : {}), ...(pin ? { certSha256: pin.trim() } : {}) })), 'Saved.');
    if (r) { setPw(''); onDone(); }
  }
  return (
    <div data-testid="api-card">
      <p className="mb-2 text-sm">Status: <NetStatus status={api0.state} /> {api0.lastCheck && <span className="text-xs text-slate-500">last check {fmtTime(api0.lastCheck)}</span>}</p>
      {api0.state === 'blocked' && <Blocked title="Needs dedicated read-only router credentials" testId="api-blocked">Create a user with only the <b>read</b> policy on the router, enable the <b>api-ssl</b> service limited to the VPN, then enter the details here. Until then verification works by pasting command output (above). Writing to the router is never done remotely in this release.</Blocked>}
      <form onSubmit={save} aria-label="Router API" className="max-w-xl">
        <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
          <Field label="Router address inside the VPN"><input className="input font-mono" value={host} onChange={(e) => setHost(e.target.value)} /></Field>
          <Field label="API-SSL port"><input className="input w-28 font-mono" value={port} onChange={(e) => setPort(e.target.value)} /></Field>
          <Field label="Read-only user"><input className="input" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" /></Field>
          <Field label="Password (write-only)"><input className="input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" /></Field>
        </div>
        <Field label="Pinned certificate SHA-256" hint="Run the connection test once to see the router fingerprint, compare it with /certificate/print on the router, then paste it here."><input className="input font-mono text-xs" value={pin} onChange={(e) => setPin(e.target.value)} placeholder={api0.certSha256 ?? ''} spellCheck={false} /></Field>
        {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
        <ErrorNote error={a.error} />
        {a.done && <p className="mb-2 text-sm text-emerald-700">{a.done}</p>}
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-primary" type="submit" disabled={a.busy}>Save</button>
          <button type="button" className="btn btn-secondary" disabled={a.busy || api0.state === 'blocked'} onClick={() => void a.run(async () => setTest(await api('POST', `/mikrotik/devices/${dev.device.id}/api/test`, {})))}>Test connection</button>
          {api0.state !== 'blocked' && <button type="button" className="btn btn-secondary" onClick={() => setRm(true)}>Remove credentials</button>}
        </div>
      </form>
      {test && <Info tone={test.ok ? 'info' : 'warn'} testId="api-test">{test.ok ? `Connected: ${test.identity ?? ''} RouterOS ${test.version ?? ''}.` : `Not connected: ${test.error ?? 'unknown error'}.`} Certificate SHA-256 <span className="break-all font-mono text-xs">{test.fingerprint ?? 'unknown'}</span></Info>}
      {rm && (
        <ConfirmPanel title="Remove router credentials" confirmLabel="Remove" danger busy={a.busy} error={null} onCancel={() => setRm(false)}
          onConfirm={() => void a.run(() => withStepUp(() => api('DELETE', `/mikrotik/devices/${dev.device.id}/api`))).then(() => { setRm(false); onDone(); })}>
          The stored password is deleted. You can still verify by pasting command output.
        </ConfirmPanel>
      )}
    </div>
  );
}

function Device({ dev, onDone }: { dev: MikrotikDevice; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const d = dev.device;
  const swos = d.os === 'swos';
  return (
    <Section title={`${d.label} (${d.model})`} testId={`mt-${d.label}`}
      actions={<button className="btn btn-secondary" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? 'Close' : 'Open'}</button>}
      hint={<>OS: {d.os}{d.rosVersion ? ` ${d.rosVersion}` : ''} · {dev.compatibility.ok ? 'compatible with generated files' : 'not compatible'} </>}>
      {!dev.compatibility.ok && (
        <Info tone="warn" testId="compat">
          <ul className="list-disc pl-5">{dev.compatibility.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
        </Info>
      )}
      {swos && <Blocked title="SwOS: manual only" testId="swos-note">SwOS cannot import RouterOS scripts. This panel generates written instructions for the SwOS VLAN pages instead; every step is done by you in the SwOS web page. Switch to RouterOS (Winbox: System → Routerboard, boot OS) if you want generated files.</Blocked>}
      {open && (
        <>
          {!swos && dev.compatibility.ok && <Generate dev={dev} onDone={onDone} />}
          {swos && <SwosGen dev={dev} onDone={onDone} />}
          <div className="mt-6"><ReportAndVerify dev={dev} onDone={onDone} /></div>
          <h3 className="mt-6 text-sm font-semibold">Remote read-only check (RouterOS API-SSL)</h3>
          <ApiCard dev={dev} onDone={onDone} />
        </>
      )}
    </Section>
  );
}

function SwosGen({ dev, onDone }: { dev: MikrotikDevice; onDone: () => void }) {
  const a = useAction();
  const [art, setArt] = useState<ArtifactView | null>(null);
  // The server answers routeros_unsupported for SwOS and attaches the written instructions as a markdown artifact.
  async function go() {
    try {
      const r = await api<{ artifacts?: ArtifactView[] }>('POST', `/mikrotik/devices/${dev.device.id}/generate`, { profiles: ['crs326-vlans'] });
      setArt(r.artifacts?.[0] ?? null);
    } catch (e) {
      if (e instanceof ApiFailure && e.code === 'routeros_unsupported') {
        const x = (e.body.artifact ?? (e.body.artifacts as unknown[] | undefined)?.[0]) as ArtifactView | undefined;
        if (x) setArt(x);
        else throw e;
      } else throw e;
    }
    onDone();
  }
  return (
    <div>
      <button className="btn btn-primary" disabled={a.busy} onClick={() => void a.run(go)}>{a.busy && <Spinner />} Generate SwOS instructions</button>
      <ErrorNote error={a.error} />
      {art && <div className="mt-3"><ArtifactActions art={art} /></div>}
    </div>
  );
}

export function MikrotikManager() {
  const q = useLoad<{ items: MikrotikDevice[] }>('/mikrotik/devices');
  return (
    <>
      <PageHeader title="MikroTik Manager" description="Generate RouterOS files from your real settings, import them yourself, and check the result from the device's actual state." />
      <PageNav current="mikrotik" />
      <PendingChangeBanner />
      <Help title="What is automatic and what is not">
        <p><ActorChip actor="automatic" /> generating validated RouterOS 7.12+ files, comparing them with the previous version, checking the VPS side (handshake, route).</p>
        <p><ActorChip actor="manual" /> uploading and importing the files on the device, Safe Mode, the local console. This panel never writes to a router remotely. Hardware that is not a CRS326 or CCR2004 running RouterOS is not configured automatically.</p>
        <p>Files contain no private keys. The router creates its own WireGuard key.</p>
      </Help>
      <Gate state={q}>
        {(d) => d.items.length === 0 ? (
          <EmptyState testId="no-mikrotik">No MikroTik device is recorded. Add your CRS326 and CCR2004 on the <a className="text-sky-700 underline" href="#/hardware">Hardware Connection Center</a> first.</EmptyState>
        ) : (
          <>{d.items.map((x) => <Device key={x.device.id} dev={x} onDone={() => void q.refresh()} />)}</>
        )}
      </Gate>
    </>
  );
}
