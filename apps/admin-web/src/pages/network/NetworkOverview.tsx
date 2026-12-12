import { useEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { netApi, type AddressClassification, type AdminAccessView, type NetChangeView, type NetPreview, type NetworkOverviewData, type RouteLookup, type PingResult, type VpnState } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, ErrorNote, PageHeader, Spinner, TableWrap, Tabs } from '../../ui';
import { ConfirmPanel, Gate, Info, Section, Stat, useAction, useLoad, fmtTime } from '../ops-common';
import { Help, Mono, NetStatus, PageNav, PreviewView, WindowInput, isCidr, isIpv4, validWindow } from './net-common';
import { PendingChangeBanner } from './PendingChangeBanner';

const KIND_TONE = { public: 'amber', private: 'gray', cgnat: 'blue', loopback: 'gray', link_local: 'gray', other: 'gray' } as const;

function Addresses({ a }: { a: AddressClassification }) {
  return (
    <>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" data-testid="address-tiles">
        <Stat label="Provider static public IP" value={<Mono>{a.providerPublicIp.value ?? 'not known'}</Mono>} sub={a.providerPublicIp.source === 'owner_confirmed' ? 'confirmed on Domains & SSL' : a.providerPublicIp.source === 'interface' ? 'read from a server interface' : 'set it on Domains & SSL'} tone={a.providerPublicIp.value ? 'ok' : 'warning'} />
        <Stat label="NAT egress IP (seen from outside)" value={<Mono>{a.natEgressIp.value ?? 'not measured'}</Mono>} sub={a.natEgressIp.error ?? (a.natEgressIp.matchesInterface === false ? 'differs from the interface address: NAT in front of this server' : a.natEgressIp.matchesInterface ? 'same as the interface address' : '')} tone={a.natEgressIp.matchesInterface === false ? 'warning' : 'unknown'} />
        <Stat label="Advertised SIP address" value={<Mono>{a.advertisedSip.value ?? 'none'}</Mono>} sub={a.advertisedSip.note} />
        <Stat label="Advertised media (RTP) address" value={<Mono>{a.advertisedMedia.value ?? 'none'}</Mono>} sub={a.advertisedMedia.note} />
      </div>
      {a.warnings.length > 0 && (
        <Info tone="warn" testId="discovery-warnings">
          <ul className="list-disc pl-5">{a.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </Info>
      )}
      <h3 className="mb-2 mt-4 text-sm font-medium">Interface addresses (VPS)</h3>
      <TableWrap>
        <table className="w-full min-w-[32rem] text-left text-sm">
          <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Interface</th><th className="pr-3">Address</th><th className="pr-3">Kind</th><th>Notes</th></tr></thead>
          <tbody>
            {a.interfaceAddresses.map((x, i) => {
              const ifc = a.interfaces.find((f) => f.ifname === x.ifname);
              return (
                <tr key={i} className="border-t border-slate-100">
                  <td className="py-1 pr-3 font-mono text-xs">{x.ifname}</td>
                  <td className="pr-3 font-mono text-xs">{x.address}/{x.prefix}</td>
                  <td className="pr-3"><Badge tone={KIND_TONE[x.kind]}>{x.kind.replace('_', ' ')}</Badge></td>
                  <td className="text-xs text-slate-600">{[ifc?.isDefaultRoute && 'default route', ifc?.carriesSsh && 'carries SSH', ifc?.kind === 'wireguard' && 'WireGuard'].filter(Boolean).join(', ')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
      {a.ipv6Global.length > 0 && <p className="mt-2 text-xs text-slate-600">Global IPv6 present: <Mono>{a.ipv6Global.join(', ')}</Mono>. Planning and owner firewall rules are IPv4 only in this release.</p>}
      {a.carriers.length > 0 && (
        <>
          <h3 className="mb-2 mt-4 text-sm font-medium">Operator (carrier) addresses</h3>
          <TableWrap>
            <table className="w-full min-w-[32rem] text-left text-sm">
              <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Operator</th><th className="pr-3">Our address at the carrier</th><th className="pr-3">SIP transport</th><th>State</th></tr></thead>
              <tbody>
                {a.carriers.map((c) => (
                  <tr key={c.handoffId} className="border-t border-slate-100">
                    <td className="py-1 pr-3">{c.label} <span className="text-xs text-slate-500">({c.operator})</span></td>
                    <td className="pr-3 font-mono text-xs">{c.customerIp ?? 'not supplied yet'}</td>
                    <td className="pr-3 font-mono text-xs">{c.transport ? `${c.transport.name} ${c.transport.bind}` : 'none'}</td>
                    <td><NetStatus status={c.active ? 'active' : 'not_configured'} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </>
      )}
      {a.operatorNetworks.length > 0 && <p className="mt-2 text-xs text-slate-600">Carrier networks recorded: <Mono>{a.operatorNetworks.map((n) => n.cidr).join(', ')}</Mono></p>}
      <p className="mt-3 text-xs text-slate-500">
        SSH on port{a.ssh.ports.length === 1 ? '' : 's'} {a.ssh.ports.join(', ') || 'unknown'}; current SSH clients: {a.ssh.clients.join(', ') || 'none seen'}. Provider network configuration
        {a.cloudInit.present ? ' (cloud-init/netplan) is left untouched.' : ' is left untouched.'} Docker networks: {a.dockerNetworks.join(', ') || 'none'}.
      </p>
    </>
  );
}

function SearchTable<T>({ rows, cols, filter, testId }: { rows: T[]; cols: { head: string; cell: (r: T) => string }[]; filter: (r: T, q: string) => boolean; testId: string }) {
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(50);
  const shown = rows.filter((r) => !q.trim() || filter(r, q.trim().toLowerCase()));
  return (
    <div data-testid={testId}>
      <input className="input mb-2 max-w-xs" placeholder="Search" aria-label={`Search ${testId}`} value={q} onChange={(e) => setQ(e.target.value)} />
      {shown.length === 0 ? (
        <EmptyState>Nothing matches.</EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full min-w-[32rem] text-left text-xs">
            <thead className="text-slate-500"><tr>{cols.map((c) => <th key={c.head} className="py-1 pr-3">{c.head}</th>)}</tr></thead>
            <tbody>
              {shown.slice(0, limit).map((r, i) => (
                <tr key={i} className="border-t border-slate-100">{cols.map((c) => <td key={c.head} className="py-1 pr-3 font-mono">{c.cell(r)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {shown.length > limit && <button className="btn btn-secondary mt-2" onClick={() => setLimit(limit + 100)}>Show more ({shown.length - limit} left)</button>}
    </div>
  );
}

function Tools() {
  const a = useAction();
  const [ip, setIp] = useState('');
  const [route, setRoute] = useState<RouteLookup | null>(null);
  const [ping, setPing] = useState<PingResult | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const ok = () => (isIpv4(ip.trim()) ? true : (setLocal('Enter an IPv4 address such as 10.240.20.2.'), false));
  return (
    <Section title="Route lookup and ping" hint="Runs on the VPS through the privileged agent. Useful to prove that a carrier network is reached through the office tunnel." testId="net-tools">
      <div className="flex flex-wrap items-end gap-2">
        <label className="block">
          <span className="label">IPv4 address</span>
          <input className="input w-48 font-mono" value={ip} onChange={(e) => { setIp(e.target.value); setLocal(null); }} aria-label="Target IPv4 address" />
        </label>
        <button className="btn btn-secondary" disabled={a.busy} onClick={() => ok() && void a.run(async () => { setPing(null); setRoute(await api<RouteLookup>('POST', '/network/route-lookup', { ip: ip.trim() })); })}>Route lookup</button>
        <button className="btn btn-secondary" disabled={a.busy} onClick={() => ok() && void a.run(async () => { setRoute(null); setPing(await api<PingResult>('POST', '/network/ping', { ip: ip.trim(), count: 3 })); })}>
          {a.busy && <Spinner />} Ping (3)
        </button>
      </div>
      {local && <p className="mt-2 text-sm text-rose-700">{local}</p>}
      <div className="mt-2"><ErrorNote error={a.error} /></div>
      {route && (
        <p className="mt-2 text-sm" data-testid="route-result">
          {route.ip} goes out through <Mono>{route.dev ?? 'unknown'}</Mono>{route.gateway ? <> via <Mono>{route.gateway}</Mono></> : ''}, source <Mono>{route.src ?? 'n/a'}</Mono>.{' '}
          {route.viaWireguard ? <Badge tone="green">through WireGuard</Badge> : <Badge tone="gray">not through WireGuard</Badge>}
        </p>
      )}
      {ping && <p className="mt-2 text-sm" data-testid="ping-result">{ping.received}/{ping.sent} replies{ping.rttAvgMs !== null ? `, average ${ping.rttAvgMs} ms` : ''}. {ping.received === 0 && 'No reply does not always mean a fault: the target may block ICMP.'}</p>}
    </Section>
  );
}

function AdminAccess({ view, onChanged }: { view: AdminAccessView; onChanged: () => void }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [mode, setMode] = useState<'open' | 'restricted'>(view.mode);
  const [allow, setAllow] = useState(view.allow.join('\n'));
  const [seconds, setSeconds] = useState(300);
  const [preview, setPreview] = useState<NetPreview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const list = allow.split(/[\s,]+/).filter(Boolean);
  const bad = list.filter((c) => !isCidr(c) && !isIpv4(c));
  const body = () => ({ mode, allow: list.map((c) => (c.includes('/') ? c : `${c}/32`)), rollbackSeconds: seconds });
  function check(): string | null {
    if (bad.length) return `Not a valid IPv4 network: ${bad.join(', ')}.`;
    if (mode === 'restricted' && list.length === 0) return 'Add at least one allowed network, or keep access open.';
    return validWindow(seconds);
  }
  const [local, setLocal] = useState<string | null>(null);
  return (
    <Section title="Admin panel access" hint="Optionally restrict this panel and /admin/v1 to your VPN and chosen addresses. Applications (/v1), WebRTC and certificate issuance are never affected." testId="admin-access">
      <p className="mb-2 text-sm">
        Current mode: <Badge tone={view.mode === 'open' ? 'amber' : 'green'}>{view.mode}</Badge> Your address as the server sees it: <Mono>{view.requesterIp ?? 'unknown'}</Mono>
        {view.mode === 'restricted' && (view.requesterAllowed ? ' (allowed)' : ' (not in the list)')}
      </p>
      {view.pending && <Info tone="warn">A change is waiting for confirmation above.</Info>}
      <div className="mb-3 flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="radio" name="aa-mode" checked={mode === 'open'} onChange={() => setMode('open')} /> Open (password, OTP and authenticator only)</label>
        <label className="flex items-center gap-2"><input type="radio" name="aa-mode" checked={mode === 'restricted'} onChange={() => setMode('restricted')} /> Restricted to the networks below</label>
      </div>
      {mode === 'restricted' && (
        <label className="mb-3 block">
          <span className="label">Allowed IPv4 networks (one per line)</span>
          <textarea className="input h-24 font-mono" value={allow} onChange={(e) => setAllow(e.target.value)} aria-label="Allowed networks" spellCheck={false} />
          {view.suggested.length > 0 && (
            <span className="mt-1 block text-xs text-slate-500">
              Suggested: {view.suggested.map((s) => <button key={s} type="button" className="mr-2 text-sky-700 underline" onClick={() => setAllow((x) => (x.split(/\s+/).includes(s) ? x : `${x}${x && !x.endsWith('\n') ? '\n' : ''}${s}`))}>{s}</button>)}
            </span>
          )}
        </label>
      )}
      <WindowInput value={seconds} onChange={setSeconds} />
      <div className="mt-3 flex flex-wrap gap-2">
        <button className="btn btn-secondary" disabled={a.busy} onClick={() => {
          const m = check();
          setLocal(m);
          if (m) return;
          void a.run(async () => setPreview((await api<{ preview: NetPreview }>('POST', '/network/admin-access/preview', { mode, allow: body().allow })).preview));
        }}>Preview</button>
        {preview && preview.blocks.length === 0 && <button className="btn btn-primary" onClick={() => setConfirming(true)}>Apply with rollback window</button>}
      </div>
      {local && <p className="mt-2 text-sm text-rose-700">{local}</p>}
      <div className="mt-2"><ErrorNote error={a.error} /></div>
      {preview && <div className="mt-3"><PreviewView preview={preview} /></div>}
      {confirming && (
        <ConfirmPanel title="Apply admin access change" confirmLabel="Apply" busy={a.busy} error={a.error} onCancel={() => setConfirming(false)}
          onConfirm={() => void a.run(() => withStepUp(() => api<NetChangeView>('POST', '/network/admin-access/apply', body()))).then((r) => { if (r) { setConfirming(false); setPreview(null); onChanged(); } })}>
          The panel is changed first and then undone automatically after {seconds} s unless you confirm from an address that is inside the list. Keep a second session open.
          Break-glass if you are ever locked out (VPS console or SSH): see the Troubleshooting guide in the docs.
        </ConfirmPanel>
      )}
    </Section>
  );
}

function VpnSummary() {
  const q = useLoad<VpnState>('/vpn', 15000);
  return (
    <Section title="VPN summary" hint="Management VPN for the owner, office VPN for the MikroTik CCR2004." actions={<a className="btn btn-secondary" href="#/vpn">Open VPN Manager</a>} testId="vpn-summary">
      <Gate state={q}>
        {(v) => (
          <TableWrap>
            <table className="w-full min-w-[28rem] text-left text-sm">
              <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Interface</th><th className="pr-3">Address</th><th className="pr-3">Port</th><th className="pr-3">State</th><th>Peers</th></tr></thead>
              <tbody>
                {v.interfaces.map((i) => (
                  <tr key={i.kind} className="border-t border-slate-100">
                    <td className="py-1 pr-3 font-mono text-xs">{i.ifname}</td>
                    <td className="pr-3 font-mono text-xs">{i.address ?? 'not allocated'}</td>
                    <td className="pr-3 font-mono text-xs">{i.listenPort}/udp</td>
                    <td className="pr-3"><NetStatus status={i.state} /></td>
                    <td className="text-xs">{v.peers.filter((p) => p.interface === i.kind && p.state !== 'revoked').length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Gate>
    </Section>
  );
}

export function NetworkOverview() {
  const q = useLoad<NetworkOverviewData>('/network/overview');
  const a = useAction();
  const [tab, setTab] = useState<'addresses' | 'routes' | 'rules' | 'sockets'>('addresses');
  const [waiting, setWaiting] = useState(false);
  const before = useRef<string | null>(null);

  // After "Discover now" poll the overview until a newer snapshot appears (the job runs in the privileged agent).
  useEffect(() => {
    if (!waiting) return;
    let tries = 0;
    const t = setInterval(() => {
      tries++;
      void q.refresh();
      if (tries > 30) {
        setWaiting(false);
        clearInterval(t);
      }
    }, 2000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting]);
  useEffect(() => {
    if (waiting && q.data?.discovery && q.data.discovery.id !== before.current) setWaiting(false);
  }, [q.data, waiting]);

  async function discover() {
    before.current = q.data?.discovery?.id ?? null;
    const r = await a.run(() => netApi.startDiscovery());
    if (r) setWaiting(true);
  }

  return (
    <>
      <PageHeader title="Network & VPN" description="What this server's network really looks like, who reaches it and how, and the safe changes you can make from here." />
      <PageNav current="network" />
      <PendingChangeBanner onSettled={() => void q.refresh()} />
      <Gate state={q}>
        {(d) => (
          <>
            <Help title="How this page works">
              <p><b>Automatic:</b> reading the server network (read-only), WireGuard interfaces <Mono>wg-bzmgmt</Mono> and <Mono>wg-bzoffice</Mono>, firewall rules this panel owns, and the optional admin access restriction. Every change is staged and undone by the server itself unless you confirm it.</p>
              <p><b>Never automatic:</b> the provider network (netplan, cloud-init, the default route and the SSH interface), extra host IP addresses (see Downloads Center for a generated netplan file), physical cabling, operator provisioning and anything on the MikroTik devices.</p>
            </Help>
            <Section
              title="Server addresses"
              hint={d.discovery ? `Read from the server at ${fmtTime(d.discovery.at)}.` : 'Not read yet. Press "Discover now" to read the interfaces, routes, listeners and SSH details.'}
              actions={<button className="btn btn-primary" onClick={() => void discover()} disabled={a.busy || waiting}>{(a.busy || waiting) && <Spinner />} Discover now</button>}
              testId="addresses"
            >
              <ErrorNote error={a.error} />
              {waiting && <Info>Reading the server through the privileged agent. This takes a few seconds.</Info>}
              {!d.addresses ? (
                <EmptyState testId="no-discovery">No discovery has run yet. Nothing is shown rather than guessed values.</EmptyState>
              ) : (
                <>
                  <Tabs label="Discovery views" value={tab} onChange={setTab} tabs={[{ id: 'addresses', label: 'Addresses' }, { id: 'routes', label: `Routes (${d.addresses.routes.length})` }, { id: 'rules', label: `Policy rules (${d.addresses.rules.length})` }, { id: 'sockets', label: `Listeners (${d.addresses.sockets.length})` }]} />
                  {tab === 'addresses' && <Addresses a={d.addresses} />}
                  {tab === 'routes' && <SearchTable testId="routes" rows={d.addresses.routes} filter={(r, s) => `${r.dst} ${r.dev} ${r.gateway} ${r.table}`.toLowerCase().includes(s)} cols={[{ head: 'Destination', cell: (r) => r.dst }, { head: 'Device', cell: (r) => r.dev ?? '' }, { head: 'Gateway', cell: (r) => r.gateway ?? '' }, { head: 'Table', cell: (r) => r.table }, { head: 'Protocol', cell: (r) => r.protocol ?? '' }]} />}
                  {tab === 'rules' && <SearchTable testId="rules" rows={d.addresses.rules} filter={(r, s) => `${r.selector} ${r.table}`.toLowerCase().includes(s)} cols={[{ head: 'Priority', cell: (r) => String(r.priority) }, { head: 'Selector', cell: (r) => r.selector }, { head: 'Table', cell: (r) => r.table }]} />}
                  {tab === 'sockets' && <SearchTable testId="sockets" rows={d.addresses.sockets} filter={(r, s) => `${r.address} ${r.port} ${r.process}`.toLowerCase().includes(s)} cols={[{ head: 'Proto', cell: (r) => r.proto }, { head: 'Address', cell: (r) => `${r.address}:${r.port}` }, { head: 'Exposure', cell: (r) => r.exposure }, { head: 'Process', cell: (r) => r.process ?? '' }]} />}
                </>
              )}
            </Section>
            <Tools />
            <VpnSummary />
            <AdminAccess key={`${d.adminAccess.mode}-${d.adminAccess.allow.join(',')}`} view={d.adminAccess} onChanged={() => void q.refresh()} />
            <Section title="Planner" hint={d.conflicts > 0 ? `${d.conflicts} address conflict(s) need attention.` : 'No address conflicts recorded.'} actions={<a className="btn btn-secondary" href="#/network-planner">Open Network Planner</a>}>
              <p className="text-sm text-slate-600">Address pool <Mono>{d.settings.poolCidr}</Mono>; default rollback window {d.settings.rollbackSeconds} s.</p>
            </Section>
          </>
        )}
      </Gate>
    </>
  );
}
