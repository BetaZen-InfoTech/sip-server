import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { ArtifactView, NetChangeView, VpnDiagnostic, VpnInterfaceView, VpnPeerView, VpnState } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, CodeBlock, EmptyState, ErrorNote, Field, PageHeader, Spinner, TableWrap, Tabs } from '../../ui';
import { Blocked, ConfirmPanel, Gate, Info, Section, useAction, useLoad } from '../ops-common';
import { ArtifactActions } from './ArtifactActions';
import { Help, Mono, NetStatus, PageNav, WindowInput, fmtAge, isCidr, isIpv4, validWindow } from './net-common';
import { PendingChangeBanner } from './PendingChangeBanner';

const WG_KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$/;

export const OS_STEPS: { os: string; steps: string[] }[] = [
  { os: 'Windows', steps: ['Install the WireGuard app from wireguard.com/install.', 'Add Tunnel > Import tunnel(s) from file, choose the .conf you saved.', 'Press Activate. The status shows a latest handshake after the first packet.'] },
  { os: 'macOS', steps: ['Install WireGuard from the Mac App Store.', 'Import tunnel(s) from file, choose the .conf.', 'Activate the tunnel.'] },
  { os: 'Linux', steps: ['sudo apt install wireguard-tools resolvconf (or your distribution equivalent).', 'sudo install -m 600 betazen-mgmt.conf /etc/wireguard/wg-betazen.conf', 'sudo wg-quick up wg-betazen   (stop with: sudo wg-quick down wg-betazen)'] },
  { os: 'Android', steps: ['Install WireGuard from Google Play.', 'Tap + > Scan from QR code, scan the QR shown once in the download window (or import the file).', 'Switch the tunnel on.'] },
  { os: 'iOS', steps: ['Install WireGuard from the App Store.', 'Add a tunnel > Create from QR code, scan the QR shown once.', 'Switch the tunnel on.'] },
];

const NO_HANDSHAKE: [string, string][] = [
  ['Wrong key', 'The public key the server holds is not the one in your file. Rotate the peer and re-import the new file.'],
  ['UDP blocked', 'A network in between drops UDP. Try another network (phone hotspot). The server must be reachable on the interface UDP port; check Firewall.'],
  ['NAT or no keepalive', 'Behind NAT the peer must send keepalives (25 s). The generated files already set this.'],
  ['Overlapping addresses', 'The tunnel network equals a network the client already uses. Check the Network Planner.'],
  ['Wrong VLAN or cable (office router)', 'The CCR2004 cannot reach the VPS public IP: check its uplink, default route and the MikroTik Manager verification.'],
  ['Missing return route', 'A handshake works but ping fails: the other side has no route back to the tunnel network, or AllowedIPs do not include it.'],
  ['MTU', 'Small packets work but large ones stall: set the interface MTU to 1380 and apply.'],
];

function IfaceCard({ i, onSaved }: { i: VpnInterfaceView; onSaved: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [enabled, setEnabled] = useState(i.enabled);
  const [prefix, setPrefix] = useState(i.kind === 'mgmt' ? 24 : 30);
  const [port, setPort] = useState(String(i.listenPort));
  const [mtu, setMtu] = useState(i.mtu ? String(i.mtu) : '');
  const [host, setHost] = useState(i.endpointHost ?? '');
  const [local, setLocal] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    const p = Number(port);
    if (!Number.isInteger(p) || p < 1024 || p > 65535) return setLocal('The UDP port must be between 1024 and 65535.');
    if (mtu && (Number(mtu) < 1280 || Number(mtu) > 1500)) return setLocal('MTU must be between 1280 and 1500 (or empty for the default).');
    if (!i.cidr && enabled && (prefix < 16 || prefix > 30)) return setLocal('The prefix length must be between 16 and 30.');
    setLocal(null);
    const body = { enabled, listenPort: p, mtu: mtu ? Number(mtu) : null, endpointHost: host.trim() || null, ...(i.cidr ? {} : { prefixLength: prefix }) };
    const r = await a.run(() => withStepUp(() => api<VpnInterfaceView>('PUT', `/vpn/interfaces/${i.kind}`, body)), 'Saved. Press "Apply" to configure the server.');
    if (r) onSaved();
  }
  return (
    <form onSubmit={save} className="card p-4" aria-label={`${i.ifname} settings`} data-testid={`iface-${i.kind}`}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{i.kind === 'mgmt' ? 'Management VPN' : 'Office VPN (CCR2004)'}</h3>
        <Mono>{i.ifname}</Mono> <NetStatus status={i.state} />
      </div>
      <p className="mb-2 text-xs text-slate-600">{i.kind === 'mgmt' ? 'For your own laptop and phone. Gives access to the admin panel when you restrict it.' : 'Carries signalling and media between this server and the office router. One router peer only.'}</p>
      <dl className="mb-3 grid grid-cols-2 gap-2 text-xs">
        <div><dt className="text-slate-500">Network</dt><dd className="font-mono">{i.cidr ?? 'allocated on first enable'}</dd></div>
        <div><dt className="text-slate-500">Server tunnel address</dt><dd className="font-mono">{i.address ?? '-'}</dd></div>
        <div className="col-span-2"><dt className="text-slate-500">Server public key</dt><dd className="break-all font-mono">{i.publicKey ?? 'created when first applied'}</dd></div>
        <div><dt className="text-slate-500">Revision</dt><dd>{i.revision} (applied {i.appliedRevision ?? 'never'})</dd></div>
      </dl>
      <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enabled</label>
      {!i.cidr && <Field label="Prefix length of the tunnel network" hint="A free block is taken from the planner pool."><input className="input w-28" type="number" value={prefix} onChange={(e) => setPrefix(Number(e.target.value))} /></Field>}
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <Field label="UDP listen port"><input className="input font-mono" value={port} onChange={(e) => setPort(e.target.value)} inputMode="numeric" /></Field>
        <Field label="MTU (optional)"><input className="input font-mono" value={mtu} onChange={(e) => setMtu(e.target.value)} inputMode="numeric" placeholder="default" /></Field>
      </div>
      <Field label="Endpoint host in client files" hint="The public name or IP that peers connect to. Default: the server public IP from Domains & SSL."><input className="input font-mono" value={host} onChange={(e) => setHost(e.target.value)} spellCheck={false} /></Field>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      {a.done && <Info>{a.done}</Info>}
      <button className="btn btn-primary" type="submit" disabled={a.busy}>{a.busy && <Spinner />} Save</button>
    </form>
  );
}

function AddPeer({ interfaces, onDone, onCreated }: { interfaces: VpnInterfaceView[]; onDone: () => void; onCreated: (peer: VpnPeerView, arts: ArtifactView[]) => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [iface, setIface] = useState<'mgmt' | 'office'>('mgmt');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'owner_device' | 'office_router' | 'other'>('owner_device');
  const [keyMode, setKeyMode] = useState<'peer_generated' | 'server_generated'>('peer_generated');
  const [pub, setPub] = useState('');
  const [psk, setPsk] = useState(false);
  const [extra, setExtra] = useState('');
  const [endpoint, setEndpoint] = useState('');
  const [keepalive, setKeepalive] = useState('25');
  const [local, setLocal] = useState<string | null>(null);
  const router = kind === 'office_router';
  const target = interfaces.find((x) => x.kind === iface);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const extras = extra.split(/[\s,]+/).filter(Boolean);
    if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,59}$/.test(name.trim())) return setLocal('Name: 1 to 60 letters, digits, spaces, dot, dash or underscore.');
    if (keyMode === 'peer_generated' && !WG_KEY.test(pub.trim())) return setLocal('Paste the peer public key: 44 characters ending in "=" (WireGuard shows it as "Public key").');
    if (extras.some((c) => !isCidr(c))) return setLocal('Extra allowed networks must be CIDRs such as 192.168.88.0/24.');
    if (endpoint.trim() && !/^[A-Za-z0-9.-]+:\d{1,5}$/.test(endpoint.trim())) return setLocal('Endpoint must look like host:port.');
    if (keepalive && (Number(keepalive) < 0 || Number(keepalive) > 120)) return setLocal('Keepalive is 0 to 120 seconds.');
    if (!target?.cidr) return setLocal('Save and enable this interface first so it has a tunnel network.');
    setLocal(null);
    const body = { interface: iface, name: name.trim(), kind, keyMode: router ? 'peer_generated' : keyMode, ...(keyMode === 'peer_generated' || router ? { publicKey: pub.trim() } : {}), psk, extraAllowedIps: extras, ...(endpoint.trim() ? { endpoint: endpoint.trim() } : {}), ...(keepalive ? { keepalive: Number(keepalive) } : {}) };
    const r = await a.run(() => withStepUp(() => api<{ peer: VpnPeerView; artifacts: ArtifactView[] }>('POST', '/vpn/peers', body)));
    if (r) { onCreated(r.peer, r.artifacts); onDone(); }
  }
  return (
    <form onSubmit={submit} aria-label="Add peer" className="max-w-2xl" data-testid="add-peer">
      <Help title="Which key option should I use?">
        <p><b>Peer-generated (preferred):</b> the device creates its own private key and you paste only the public key here. The private key never reaches this server. Required for the MikroTik router.</p>
        <p><b>Server-generated (owner devices only):</b> convenient for a phone. The private key is created on the server, kept for 15 minutes and can be downloaded exactly once after verification. Treat the file as a password.</p>
      </Help>
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <Field label="Interface"><select className="input" value={iface} onChange={(e) => { const v = e.target.value as 'mgmt' | 'office'; setIface(v); setKind(v === 'office' ? 'office_router' : 'owner_device'); }}><option value="mgmt">Management VPN</option><option value="office">Office VPN</option></select></Field>
        <Field label="Kind"><select className="input" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}><option value="owner_device">Owner device</option><option value="office_router">Office router (CCR2004)</option><option value="other">Other</option></select></Field>
      </div>
      <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} /></Field>
      {!router && (
        <div className="mb-3 flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2"><input type="radio" name="key-mode" checked={keyMode === 'peer_generated'} onChange={() => setKeyMode('peer_generated')} /> I paste the device public key</label>
          <label className="flex items-center gap-2"><input type="radio" name="key-mode" checked={keyMode === 'server_generated'} onChange={() => setKeyMode('server_generated')} /> Generate the key pair on the server</label>
        </div>
      )}
      {(keyMode === 'peer_generated' || router) && (
        <Field label="Peer public key" hint={router ? 'Order: (1) on the CCR2004 create the interface: /interface/wireguard add name=wg-betazen listen-port=13231, (2) run /interface/wireguard print and copy its public-key, (3) add the router here and apply, (4) only then generate the Router WireGuard file in MikroTik Manager and import it. The file needs this peer, so it cannot be generated first.' : undefined}><input className="input font-mono" value={pub} onChange={(e) => setPub(e.target.value)} spellCheck={false} autoComplete="off" /></Field>
      )}
      <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={psk} onChange={(e) => setPsk(e.target.checked)} /> Add a pre-shared key (the files then contain a secret and download once)</label>
      <Field label="Extra networks behind this peer (optional)" hint={router ? 'Office LAN or management LAN reached through the router. Carrier networks are added automatically when a handoff is activated.' : 'Normally empty.'}><input className="input font-mono" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="192.168.88.0/24" spellCheck={false} /></Field>
      <div className="grid grid-cols-1 gap-x-3 sm:grid-cols-2">
        <Field label="Peer endpoint (optional)" hint="Only when the peer has a fixed public address."><input className="input font-mono" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder="host:port" spellCheck={false} /></Field>
        <Field label="Keepalive (seconds)"><input className="input w-28 font-mono" value={keepalive} onChange={(e) => setKeepalive(e.target.value)} inputMode="numeric" /></Field>
      </div>
      {local && <p role="alert" className="mb-2 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <button className="btn btn-primary" type="submit" disabled={a.busy}>{a.busy && <Spinner />} Add peer</button>
    </form>
  );
}

function Diagnose({ peer, onClose }: { peer: VpnPeerView; onClose: () => void }) {
  const a = useAction();
  const [d, setD] = useState<VpnDiagnostic | null>(peer.lastDiagnostic);
  const [sip, setSip] = useState('');
  const [local, setLocal] = useState<string | null>(null);
  async function run() {
    if (sip.trim() && !isIpv4(sip.trim())) return setLocal('The SIP target must be an IPv4 address inside an activated carrier signalling network.');
    setLocal(null);
    const r = await a.run(() => api<VpnDiagnostic>('POST', `/vpn/peers/${peer.id}/diagnose`, sip.trim() ? { sipTarget: { ip: sip.trim() } } : {}));
    if (r) setD(r);
  }
  return (
    <div className="my-3 rounded-lg border border-slate-300 bg-slate-50 p-4" data-testid="diagnostics" role="region" aria-label={`Diagnostics for ${peer.name}`}>
      <div className="flex items-center justify-between"><h3 className="font-medium">Diagnostics: {peer.name}</h3><button className="btn btn-secondary px-2 py-1 text-xs" onClick={onClose}>Close</button></div>
      {peer.interface === 'office' && (
        <label className="mt-2 block">
          <span className="label">SIP OPTIONS target (optional, carrier signalling address)</span>
          <input className="input w-56 font-mono" value={sip} onChange={(e) => setSip(e.target.value)} />
        </label>
      )}
      {local && <p className="mt-1 text-sm text-rose-700">{local}</p>}
      <ErrorNote error={a.error} />
      <button className="btn btn-primary mt-2" onClick={() => void run()} disabled={a.busy}>{a.busy && <Spinner />} Run checks</button>
      {d && (
        <div className="mt-3 text-sm">
          <ul className="space-y-1">
            <li>Handshake: <b>{fmtAge(d.handshakeAgeS)}</b> {d.handshakeAgeS !== null && d.handshakeAgeS < 180 ? <Badge tone="green">ok</Badge> : <Badge tone="red">no recent handshake</Badge>}</li>
            <li>Traffic: received {d.rxBytes} B, sent {d.txBytes} B. Endpoint seen: <Mono>{d.endpoint ?? 'none'}</Mono></li>
            <li>Route to the tunnel address: <Mono>{d.route.dev ?? 'none'}</Mono> {d.route.viaWireguard ? <Badge tone="green">through WireGuard</Badge> : <Badge tone="amber">not through WireGuard</Badge>}</li>
            <li>Ping: {d.ping.received}/{d.ping.sent}{d.ping.rttAvgMs !== null ? `, ${d.ping.rttAvgMs} ms` : ''}</li>
            {d.sip && <li>SIP OPTIONS to <Mono>{d.sip.target}</Mono>: {d.sip.status !== null ? `${d.sip.status} ${d.sip.reason} in ${d.sip.rttMs} ms` : 'no answer'}. {d.sip.note}</li>}
          </ul>
          {d.explanations.length > 0 && <Info testId="diag-explanations"><ul className="list-disc pl-5">{d.explanations.map((x, i) => <li key={i}>{x}</li>)}</ul></Info>}
        </div>
      )}
      <details className="mt-3 text-sm"><summary className="cursor-pointer font-medium">If there is no handshake or traffic</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-700">{NO_HANDSHAKE.map(([t, x]) => <li key={t}><b>{t}.</b> {x}</li>)}</ul>
      </details>
    </div>
  );
}

function Peers({ v, onChanged, onCreated }: { v: VpnState; onChanged: () => void; onCreated: (peer: VpnPeerView, arts: ArtifactView[]) => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [q, setQ] = useState('');
  const [fi, setFi] = useState('');
  const [diag, setDiag] = useState<VpnPeerView | null>(null);
  const [revoke, setRevoke] = useState<VpnPeerView | null>(null);
  const [rotate, setRotate] = useState<VpnPeerView | null>(null);
  const [arts, setArts] = useState<{ peer: string; items: ArtifactView[] } | null>(null);
  const rows = v.peers.filter((p) => (!fi || p.interface === fi) && (!q.trim() || `${p.name} ${p.address} ${p.publicKey}`.toLowerCase().includes(q.trim().toLowerCase())));
  return (
    <Section title="Peers" testId="peers">
      <div className="mb-3 flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Search name, address or key" aria-label="Search peers" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input w-auto" aria-label="Filter by interface" value={fi} onChange={(e) => setFi(e.target.value)}><option value="">All interfaces</option><option value="mgmt">Management</option><option value="office">Office</option></select>
      </div>
      <ErrorNote error={a.error} />
      {rows.length === 0 ? <EmptyState testId="no-peers">No peers yet. Use "Add peer" to connect your laptop or the office router.</EmptyState> : (
        <TableWrap>
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Name</th><th className="pr-3">Interface</th><th className="pr-3">Tunnel address</th><th className="pr-3">State</th><th className="pr-3">Handshake</th><th>Actions</th></tr></thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.id} className="border-t border-slate-100 align-top">
                  <td className="py-1 pr-3">{p.name}<div className="text-xs text-slate-500">{p.kind.replace('_', ' ')}, {p.keyOrigin.replace('_', ' ')}{p.psk ? ', PSK' : ''}</div></td>
                  <td className="pr-3 text-xs">{p.interface}</td>
                  <td className="pr-3 font-mono text-xs">{p.address}</td>
                  <td className="pr-3"><NetStatus status={p.state} /></td>
                  <td className="pr-3 text-xs">{fmtAge(p.lastHandshakeAgeS)}</td>
                  <td className="space-x-1 whitespace-nowrap">
                    <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setDiag(p)} disabled={p.state === 'revoked'}>Diagnose</button>
                    <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => void a.run(async () => setArts({ peer: p.id, items: (await Promise.all((p.kind === 'office_router' ? (['routeros_peer'] as const) : p.keyOrigin === 'peer_generated' ? (['client_snippet', 'linux_setup_sh'] as const) : (['client_conf'] as const)).map((kind) => withStepUp(() => api<ArtifactView>('POST', `/vpn/peers/${p.id}/artifacts`, { kind }))))) }))} disabled={p.state === 'revoked' || a.busy}>Files</button>
                    <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setRotate(p)} disabled={p.state === 'revoked'}>Rotate key</button>
                    <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setRevoke(p)} disabled={p.state === 'revoked' || p.state === 'pending_revoke'}>Revoke</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {diag && <Diagnose key={diag.id} peer={diag} onClose={() => setDiag(null)} />}
      {arts && <div className="mt-3 space-y-3 rounded-lg border border-slate-200 p-3">{arts.items.map((x) => <ArtifactActions key={x.id} art={x} onChanged={onChanged} />)}<button className="btn btn-secondary" onClick={() => setArts(null)}>Close</button></div>}
      {revoke && (
        <ConfirmPanel title={`Revoke ${revoke.name}`} confirmLabel="Revoke peer" danger busy={a.busy} error={null} onCancel={() => setRevoke(null)}
          onConfirm={() => void a.run(() => withStepUp(() => api('POST', `/vpn/peers/${revoke.id}/revoke`, {}))).then((r) => { setRevoke(null); if (r !== undefined) onChanged(); })}>
          The peer is removed from the server on the next Apply and can no longer connect. Refused while this very browser is using that tunnel, so you cannot cut your own session.
        </ConfirmPanel>
      )}
      {rotate && (
        <ConfirmPanel title={`Rotate the key of ${rotate.name}`} confirmLabel="Rotate" busy={a.busy} error={null} onCancel={() => setRotate(null)}
          onConfirm={() => void a.run(() => withStepUp(() => api<{ peer: VpnPeerView; artifacts: ArtifactView[] }>('POST', `/vpn/peers/${rotate.id}/rotate`, { keyMode: 'server_generated' }))).then((r) => { setRotate(null); if (r) { onCreated(r.peer, r.artifacts); onChanged(); } })}>
          A new key pair is generated on the server for this owner device. The old key keeps working until you Apply. You must import the new file on the device.
          For the office router, paste a new public key by removing and re-adding the peer instead.
        </ConfirmPanel>
      )}
    </Section>
  );
}

export function VpnManager() {
  const q = useLoad<VpnState>('/vpn', 10000);
  const withStepUp = useStepUp();
  const a = useAction();
  const [tab, setTab] = useState<'overview' | 'add' | 'help'>('overview');
  const [created, setCreated] = useState<{ peer: VpnPeerView; arts: ArtifactView[] } | null>(null);
  const [applying, setApplying] = useState(false);
  const [seconds, setSeconds] = useState(300);
  const [local, setLocal] = useState<string | null>(null);

  return (
    <>
      <PageHeader title="VPN Manager" description="WireGuard tunnels for you (management) and for the office router. Keys of this server never leave it." actions={<button className="btn btn-secondary" onClick={() => void a.run(async () => { await api('POST', '/vpn/status/refresh', {}); await q.refresh(); })} disabled={a.busy}>{a.busy && <Spinner />} Refresh status</button>} />
      <PageNav current="vpn" />
      <PendingChangeBanner onSettled={() => void q.refresh()} />
      <ErrorNote error={a.error} />
      <Gate state={q}>
        {(v) => (
          <>
            {v.dirty && !v.pendingChange && (
              <Info tone="warn" testId="vpn-dirty">
                The saved VPN settings are not applied on the server yet.
                <button className="btn btn-primary ml-3" onClick={() => setApplying(true)}>Apply</button>
              </Info>
            )}
            {applying && (
              <ConfirmPanel title="Apply VPN configuration" confirmLabel="Apply" busy={a.busy} error={a.error} onCancel={() => setApplying(false)}
                onConfirm={() => {
                  const m = validWindow(seconds, true);
                  setLocal(m);
                  if (m) return;
                  void a.run(() => withStepUp(() => api<NetChangeView>('POST', '/vpn/apply', { rollbackSeconds: seconds }))).then((r) => { if (r) { setApplying(false); void q.refresh(); } });
                }}>
                <p>The server writes the WireGuard files, opens the UDP ports and starts the interfaces. SSH and the default route are checked before and after; the change is undone automatically if you do not confirm.</p>
                <div className="mt-2"><WindowInput value={seconds} onChange={setSeconds} allowZero /></div>
                {local && <p className="mt-1 text-sm text-rose-700">{local}</p>}
              </ConfirmPanel>
            )}
            <Tabs label="VPN" value={tab} onChange={setTab} tabs={[{ id: 'overview', label: 'Interfaces and peers' }, { id: 'add', label: 'Add peer' }, { id: 'help', label: 'Install on a device' }]} />
            {tab === 'overview' && (
              <>
                <div className="mb-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {v.interfaces.map((i) => <IfaceCard key={`${i.kind}-${i.revision}-${i.state}`} i={i} onSaved={() => void q.refresh()} />)}
                </div>
                {v.status === null && <Blocked title="Live status not read yet">Press "Refresh status" to read handshakes and traffic from the server. Nothing is guessed.</Blocked>}
                <Peers v={v} onChanged={() => void q.refresh()} onCreated={(peer, arts) => setCreated({ peer, arts })} />
              </>
            )}
            {tab === 'add' && <Section title="Add a peer"><AddPeer interfaces={v.interfaces} onDone={() => { setTab('overview'); void q.refresh(); }} onCreated={(peer, arts) => setCreated({ peer, arts })} /></Section>}
            {tab === 'help' && (
              <Section title="Install a tunnel on your device" hint="Runs on your device, not on the server.">
                {OS_STEPS.map((o) => (
                  <div key={o.os} className="mb-3">
                    <h3 className="text-sm font-medium">{o.os}</h3>
                    <ol className="list-decimal pl-5 text-sm text-slate-700">{o.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
                  </div>
                ))}
                <CodeBlock title="Linux: bring the tunnel up (runs on your Linux machine)" code={'sudo wg-quick up wg-betazen\nsudo wg show'} />
                <p className="text-sm text-slate-600">After connecting, "latest handshake" should appear within a minute. Then open Diagnose on the peer.</p>
              </Section>
            )}
            {created && (
              <Section title={`Files for ${created.peer.name}`} hint="Download once; secret-bearing files need a fresh verification and cannot be fetched again." testId="created-artifacts">
                <div className="space-y-4">{created.arts.length === 0 ? <EmptyState>No files were produced. Use "Files" on the peer.</EmptyState> : created.arts.map((x) => <ArtifactActions key={x.id} art={x} onChanged={() => void q.refresh()} />)}</div>
                <button className="btn btn-secondary mt-3" onClick={() => setCreated(null)}>Done</button>
              </Section>
            )}
          </>
        )}
      </Gate>
    </>
  );
}
