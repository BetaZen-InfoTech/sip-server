import type { ReactNode } from 'react';
import type { NetworkOverviewData, VpnState } from '../../api-network';
import { CodeBlock } from '../../ui';
import { useLoad } from '../ops-common';
import { ActorChip } from '../network/net-common';

/** Phase 5 guides: hardware connection, network, MikroTik and VPN. Kept consistent with docs/HARDWARE_SETUP.md, NETWORK_CONFIGURATION.md, MIKROTIK_SETUP.md and VPN_SETUP.md. */

export const NETWORK_GUIDES = [
  { id: 'net-hardware', title: 'Hardware connection (ONT, CRS326, CCR2004)' },
  { id: 'net-network', title: 'Network, IP addresses and firewall' },
  { id: 'net-mikrotik', title: 'MikroTik setup (RouterOS)' },
  { id: 'net-vpn', title: 'WireGuard VPN setup' },
] as const;
export type NetworkGuideId = (typeof NETWORK_GUIDES)[number]['id'];
export const isNetworkGuide = (id: string): id is NetworkGuideId => NETWORK_GUIDES.some((g) => g.id === id);

function H({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-6 font-medium first:mt-0">{children}</h3>;
}
function Steps({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">{children}</ol>;
}
function Note({ tone = 'info', children }: { tone?: 'info' | 'warn'; children: ReactNode }) {
  return <div className={`my-3 rounded-lg p-3 text-sm ${tone === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-sky-50 text-sky-900'}`}>{children}</div>;
}
function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="my-3 overflow-x-auto">
      <table className="w-full min-w-[28rem] text-left text-sm">
        <thead className="text-xs text-slate-500"><tr>{head.map((h) => <th key={h} className="py-1 pr-3">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-slate-100 align-top">{r.map((c, k) => <td key={k} className="py-1 pr-3">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** Wiring picture: operator ONT/CPE to the switch to the router to the internet and the VPS. */
function WiringFigure() {
  const box = (x: number, y: number, w: number, t: string, s: string, fill: string) => (
    <g>
      <rect x={x} y={y} width={w} height={54} rx={8} fill={fill} stroke="#334155" />
      <text x={x + w / 2} y={y + 22} textAnchor="middle" fontSize="12" fontWeight="600" fill="#0f172a">{t}</text>
      <text x={x + w / 2} y={y + 40} textAnchor="middle" fontSize="10" fill="#334155">{s}</text>
    </g>
  );
  return (
    <div className="my-3 overflow-x-auto">
      <svg viewBox="0 0 780 190" className="h-auto min-w-[640px] w-full" role="img" aria-label="Hardware connection diagram">
        {box(10, 20, 130, 'Operator ONT / CPE', 'Jio, Airtel, Vi, BSNL', '#fef3c7')}
        {box(210, 20, 150, 'MikroTik CRS326', 'switch: VLAN per carrier', '#dbeafe')}
        {box(430, 20, 150, 'MikroTik CCR2004', 'router: NAT, WireGuard', '#dcfce7')}
        {box(640, 20, 130, 'Internet', 'provider uplink', '#f1f5f9')}
        {box(430, 120, 150, 'This VPS', 'Asterisk, panel', '#ede9fe')}
        <path d="M140 47H210M360 47H430M580 47H640M505 74V120" stroke="#475569" strokeWidth="2" fill="none" />
        <text x="175" y="40" textAnchor="middle" fontSize="9">cable C01 (access VLAN)</text>
        <text x="395" y="40" textAnchor="middle" fontSize="9">trunk C02</text>
        <text x="610" y="40" textAnchor="middle" fontSize="9">uplink C03</text>
        <text x="520" y="104" fontSize="9">WireGuard tunnel (office VPN) over the internet</text>
      </svg>
    </div>
  );
}

function Hardware() {
  return (
    <>
      <H>What you are connecting</H>
      <p className="text-sm text-slate-700">Each operator hands over one connection (ONT, fibre, or an operator router). A CRS326 switch keeps each operator in its own VLAN, and a CCR2004 router moves signalling and media to this server through a WireGuard tunnel. Record everything on the <a className="text-sky-700 underline" href="#/hardware">Hardware Connection Center</a>; it draws the diagram and prints the labels.</p>
      <WiringFigure />
      <Table head={['Step', 'Who']} rows={[
        ['Mount devices, cables, SFP modules, power', <ActorChip key="a" actor="physical" />],
        ['Operator provisions the service and sends the handoff sheet', <ActorChip key="b" actor="carrier" />],
        ['Record devices, ports, cables; check conflicts; generate files', <ActorChip key="c" actor="automatic" />],
        ['Import files on the MikroTik; SwOS devices by hand', <ActorChip key="d" actor="manual" />],
      ]} />
      <H>Step by step</H>
      <Steps>
        <li>Add your switch, router and ONT on the Devices tab. Choose the exact model; confirm port names by pasting <code>/interface/print terse</code> output from the device.</li>
        <li>On the Ports tab, enter the switch's own <b>management VLAN, port, address and gateway</b> (for example VLAN 10, a laptop port, 192.168.10.2/24). Without them the generated files give the switch no management address, and stage 2 can lock you out.</li>
        <li>Decide a VLAN per operator (for example 101 Jio, 102 Airtel). Set the ONT-facing port as an access port with that VLAN, and the link to the CCR2004 as a trunk carrying those VLANs.</li>
        <li>Record each cable (it gets a code such as C01). Print the labels and stick them on both ends.</li>
        <li>Plug cables only after the labels are on. Connect the router uplink to the internet last.</li>
        <li>Ask each operator for its handoff sheet (use "Generate the sheet" in the Operator handoffs tab). Enter their values exactly; nothing is guessed.</li>
        <li>Generate the MikroTik files, import them (see the MikroTik guide), and verify.</li>
      </Steps>
      <Note tone="warn">Operator-side provisioning, written permission to carry the traffic over a VPN, and the physical work cannot be automated or sped up by this panel.</Note>
      <H>Troubleshooting</H>
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li><b>No link light:</b> wrong cable type or SFP; try another port, check the speed setting of the cable.</li>
        <li><b>Link but no traffic:</b> the VLAN on the port does not match the operator's tag; check the access/trunk mode on the Ports tab.</li>
        <li><b>Locked out of the switch:</b> use the console cable or the reset button; this is why VLAN filtering is a separate second file run in Safe Mode.</li>
      </ul>
    </>
  );
}

function Network() {
  const q = useLoad<NetworkOverviewData>('/network/overview');
  const a = q.data?.addresses ?? null;
  return (
    <>
      <H>Public and private addresses</H>
      <p className="text-sm text-slate-700">A <b>public</b> address is reachable from the internet (your provider's static IP). A <b>private</b> address (10.x, 172.16-31.x, 192.168.x) only works inside a network. SIP needs to know which address to advertise; carriers may require the customer address they gave you. The Network page shows each of these separately and marks what was measured.</p>
      <Table head={['Value on this server', 'Now']} rows={[
        ['Provider static public IP', <code key="1">{a?.providerPublicIp.value ?? 'not read yet: run "Discover now"'}</code>],
        ['Advertised SIP address', <code key="2">{a?.advertisedSip.value ?? 'not read yet'}</code>],
        ['Advertised media address', <code key="3">{a?.advertisedMedia.value ?? 'not read yet'}</code>],
        ['Management VPN range', <code key="4">{a?.vpnAddresses.map((v) => `${v.address}/${v.prefix}`).join(', ') || 'not configured'}</code>],
      ]} />
      <H>What this panel changes, and what it never touches</H>
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li>Changes: the WireGuard interfaces wg-bzmgmt and wg-bzoffice, routes through them, firewall rules this panel owns, and the optional admin access restriction. Each change is checked and undone automatically unless you confirm.</li>
        <li>Never changes: netplan, cloud-init, the default route, or the interface that carries SSH. Extra host IP addresses are a generated netplan file that you apply yourself with <code>netplan try</code>.</li>
      </ul>
      <H>Planning address ranges</H>
      <Steps>
        <li>Open Network Planner. Add the management VPN range (a /24 is plenty) and the office VPN range (a /30).</li>
        <li>Declare your office LAN and MikroTik management LAN so overlaps are detected.</li>
        <li>When an operator sends its networks, they are recorded as facts. If two operators overlap, activation is blocked: ask them for a different range or address mapping.</li>
      </Steps>
      <H>Firewall</H>
      <p className="text-sm text-slate-700">Open ports are managed by their own pages: SIP, WebRTC and VPN rules are not editable on the Firewall page. SSH always stays open; database, Redis, ARI and AMI ports can never be opened to the internet. Extra rules are applied with a rollback window.</p>
      <CodeBlock title="runs on the VPS over SSH: read-only check of what is open" code={'sudo ufw status numbered\nsudo ss -tulpn'} />
      <H>Break-glass: you locked yourself out</H>
      <p className="text-sm text-slate-700">The server undoes unconfirmed changes by itself. If you still cannot get in, use the provider console or SSH:</p>
      <CodeBlock title="runs on the VPS (provider console or SSH)" code={'# firewall problem\nsudo ufw disable\n# admin access restriction problem\nprintf \'# Managed by BetaZen SIP Controller\\n\' | sudo tee /etc/nginx/snippets/betazen-admin-access.conf && sudo nginx -t && sudo systemctl reload nginx\n# VPN problem (SSH is never routed through WireGuard by this product)\nsudo systemctl stop wg-quick@wg-bzmgmt'} />
      <H>Troubleshooting</H>
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li><b>NAT egress differs from the interface address:</b> a NAT sits in front of the server; use the provider static IP in Domains and treat media as NATed.</li>
        <li><b>A change rolled back unexpectedly:</b> you did not confirm in time, or a safety check failed. The banner and the change list say which.</li>
        <li><b>Overlap reported:</b> pick another range or change the conflicting network; never run two networks with the same addresses.</li>
      </ul>
    </>
  );
}

function Mikrotik() {
  return (
    <>
      <H>Supported</H>
      <p className="text-sm text-slate-700">RouterOS 7.12 or newer on CRS326 (switch) and CCR2004 (router). SwOS and other hardware get written manual instructions only. Generated files contain no private keys and re-importing them is safe (each object is checked first).</p>
      <FilesTable />
      <H>Import procedure</H>
      <Steps>
        <li>Connect with WinBox (or the local console). Press <b>Safe Mode</b>.</li>
        <li><ActorChip actor="manual" /> In Terminal: <code>/export file=pre-betazen</code> and <code>/system backup save name=pre-betazen</code>.</li>
        <li>Upload the generated <code>.rsc</code> with WinBox &gt; Files.</li>
        <li>In Terminal: <code>/import file-name=&lt;file&gt; verbose=yes</code>, with the exact file name the panel shows (profile, then the device label in lower case with dashes, for example <code>crs326-vlans-crs326-a.rsc</code>). It is also in the first lines of each file. Read the output.</li>
        <li>Press Safe Mode again to keep the changes. Run the CRS326 stage 2 file only from the management-VLAN port, and only when the switch has a management VLAN recorded (the panel warns when it has not).</li>
      </Steps>
      <CodeBlock title="RouterOS Terminal: import (example name: profile plus device label)" code="/import file-name=crs326-vlans-crs326-a.rsc verbose=yes" />
      <CodeBlock title="RouterOS Terminal: show the WireGuard public key to paste into the VPN Manager" code="/interface/wireguard/print" />
      <H>Verify</H>
      <p className="text-sm text-slate-700">On the MikroTik Manager, run the shown commands in Terminal and paste the output. The panel compares VLANs, PVIDs, addresses, routes and the WireGuard peer with what it generated, and checks the handshake from the VPS side. "I imported it" alone never counts as verified.</p>
      <H>Roll back</H>
      <CodeBlock title="RouterOS Terminal: undo this product's objects only" code="/import file-name=rollback-ccr2004-a.rsc verbose=yes" />
      <Note tone="warn">Rollback removes only objects commented <code>betazen:</code>. It never resets the device. A local console and a recent backup are your real safety net.</Note>
      <H>Troubleshooting</H>
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li><b>Import stops with an error:</b> note the line, fix the input on the panel, regenerate; files already imported are skipped safely.</li>
        <li><b>No WireGuard handshake:</b> router uplink or its default route is down, the VPS port is blocked, or the public key was not entered.</li>
        <li><b>Calls connect but no audio:</b> the RTP NAT rule or the carrier media network is missing; compare with the readiness list.</li>
      </ul>
    </>
  );
}

function FilesTable() {
  return (
    <Table head={['File', 'Device', 'What it does']} rows={[
      ['crs326-vlans', 'CRS326', 'Bridge, port VLANs, management VLAN (filtering still off)'],
      ['crs326-enable-filtering', 'CRS326', 'Turns VLAN filtering on (Safe Mode, from the management VLAN)'],
      ['ccr2004-base', 'CCR2004', 'Carrier VLAN interfaces, addresses, routes, NAT'],
      ['ccr2004-wireguard', 'CCR2004', 'Tunnel address and peer for this VPS; the router creates its own key (create the interface first, see the VPN guide)'],
      ['ccr2004-firewall', 'CCR2004', 'Carrier VLANs isolated from each other and from the router, tunnel and NATed carrier traffic accepted. No drop rule for the internet (WAN) side: protect that yourself'],
      ['rollback', 'either', 'Removes only objects this product created'],
    ]} />
  );
}

function Vpn() {
  const q = useLoad<VpnState>('/vpn');
  const d = q.data;
  return (
    <>
      <H>Two tunnels</H>
      <Table head={['Interface', 'For', 'Network', 'UDP port', 'State']} rows={(d?.interfaces ?? []).map((i) => [<code key="a">{i.ifname}</code>, i.kind === 'mgmt' ? 'You (laptop, phone)' : 'Office router CCR2004', <code key="b">{i.cidr ?? 'not allocated'}</code>, <code key="c">{i.listenPort}</code>, i.state.replace(/_/g, ' ')])} />
      {!d && <p className="text-xs text-slate-500">Live values appear here once the VPN Manager data has loaded.</p>}
      <H>Management VPN: connect your computer</H>
      <Steps>
        <li>VPN Manager &gt; Interfaces: enable the management VPN, save, then Apply (choose a rollback window and confirm).</li>
        <li>Prefer to create the key on your device: install WireGuard, create an empty tunnel, copy its public key, and paste it in "Add peer" (peer-generated).</li>
        <li>Otherwise choose "generate on the server", download once after verification, and import the file or scan the QR code on your phone.</li>
        <li>Apply again. Activate the tunnel. Within a minute the handshake appears; use Diagnose to confirm ping and route.</li>
      </Steps>
      <CodeBlock title="runs on your Linux computer" code={'sudo apt install wireguard-tools\nsudo install -m 600 betazen-mgmt.conf /etc/wireguard/wg-betazen.conf\nsudo wg-quick up wg-betazen\nsudo wg show'} />
      <CodeBlock title="runs in Windows PowerShell: check the tunnel address answers (after activating in the WireGuard app)" code="Test-NetConnection 10.240.10.1 -Port 443" />
      <H>Office VPN: the router</H>
      <Steps>
        <li>Enable the office VPN and Apply, so the server has its own public key.</li>
        <li><ActorChip actor="manual" /> On the router, create the interface: <code>/interface/wireguard add name=wg-betazen listen-port=13231</code>, then <code>/interface/wireguard print</code> and copy its public key. The private key stays on the router.</li>
        <li>Add the router as a peer ("Office router") in VPN Manager with that public key. Apply.</li>
        <li>Only now generate the "ccr2004-wireguard" file in the MikroTik Manager (it needs the peer) and import it. It finds the interface by name and adds the tunnel address and the server as peer.</li>
        <li>Diagnose the peer: handshake, route to the carrier networks, and an optional SIP OPTIONS probe.</li>
      </Steps>
      <H>Restrict the admin panel to the VPN (optional)</H>
      <p className="text-sm text-slate-700">On the Network page, "Admin panel access": add the management VPN range and your current address, preview, and apply with a rollback window. Connect through the VPN first so you can confirm. Applications and certificate issuance are not affected.</p>
      <H>Keys and backups</H>
      <p className="text-sm text-slate-700">The server's WireGuard private keys stay in root-only files and are not in backups. After restoring onto a new server, apply the VPN again and re-issue peer files.</p>
      <H>No handshake? Check in this order</H>
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li>Wrong key: the public key on the server is not your device key. Rotate.</li>
        <li>UDP blocked on the network you are in; try a phone hotspot.</li>
        <li>NAT without keepalive (the files set 25 s). Overlapping networks. MTU too high (set 1380). Missing return route on the far side.</li>
      </ul>
    </>
  );
}

export function NetworkGuide({ id }: { id: NetworkGuideId }) {
  if (id === 'net-hardware') return <Hardware />;
  if (id === 'net-network') return <Network />;
  if (id === 'net-mikrotik') return <Mikrotik />;
  return <Vpn />;
}
