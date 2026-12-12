import type { CableDoc, DeviceDoc, HwPort } from './hardware-model';
import type { HandoffDoc } from './handoff-model';

export interface TopoPort {
  name: string;
  y: number;
  role: HwPort['role'];
  vlan: string | null;
}
export interface TopoNode {
  id: string;
  label: string;
  kind: DeviceDoc['kind'];
  model: string;
  column: number;
  x: number;
  y: number;
  w: number;
  h: number;
  ports: TopoPort[];
}
export interface TopoEdge {
  id: string;
  code: string;
  from: { nodeId: string; port: string; x: number; y: number };
  to: { nodeId: string; port: string; x: number; y: number };
  label: string;
  path: string;
  cable: string;
}
export interface Topology {
  nodes: TopoNode[];
  edges: TopoEdge[];
  width: number;
  height: number;
}

export const PORT_ROW = 18;
const HEAD = 28;
const COL_W = 190;
const COL_GAP = 130;
const GAP = 28;
const PAD = 20;

const COLUMN: Record<DeviceDoc['kind'], number> = { ont: 0, switch: 1, router: 2, server: 3, other: 3, workstation: 2 };

function vlanText(p: HwPort | undefined, h: HandoffDoc | undefined): string | null {
  if (h) {
    const v = h.handoff_type === 'ethernet_tagged' ? h.carrier.vlanTag : h.local_vlan;
    if (v) return `VLAN ${v}${h.handoff_type === 'ethernet_tagged' ? ' tagged' : ' untagged'}`;
  }
  if (!p) return null;
  if (p.vlan.mode === 'access' && p.vlan.pvid) return `VLAN ${p.vlan.pvid} untagged`;
  if (p.vlan.mode === 'trunk' && p.vlan.tagged.length) return `VLAN ${p.vlan.tagged.join(',')} tagged`;
  return null;
}

/** Deterministic layout: ONT/CPE -> switch -> router -> internet/VPS; workstations below the router. */
export function buildTopology(devices: DeviceDoc[], cables: CableDoc[], handoffs: HandoffDoc[]): Topology {
  const cabled = new Set<string>();
  for (const c of cables) for (const e of c.ends) cabled.add(e);
  const sorted = [...devices].sort((a, b) => COLUMN[a.kind] - COLUMN[b.kind] || a.label.localeCompare(b.label));
  const colY = new Map<string, number>();
  const nodes: TopoNode[] = [];
  const byId = new Map<string, TopoNode>();
  for (const d of sorted) {
    const col = COLUMN[d.kind];
    const key = d.kind === 'workstation' ? `${col}w` : String(col);
    const used = [...d.ports].filter((p) => p.role !== 'unused' || cabled.has(`${d._id}:${p.name}`)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const h = HEAD + Math.max(1, used.length) * PORT_ROW + 8;
    const y = colY.get(key) ?? PAD + (d.kind === 'workstation' ? 0 : 0);
    const x = PAD + col * (COL_W + COL_GAP);
    colY.set(key, y + h + GAP);
    const node: TopoNode = {
      id: d._id,
      label: d.label,
      kind: d.kind,
      model: d.model,
      column: col,
      x,
      y,
      w: COL_W,
      h,
      ports: used.map((p, i) => ({
        name: p.name,
        y: y + HEAD + i * PORT_ROW + PORT_ROW / 2,
        role: p.role,
        vlan: vlanText(p, handoffs.find((hh) => hh.switch?.device_id === d._id && hh.switch.port === p.name) ?? handoffs.find((hh) => hh.router?.device_id === d._id && hh.router.port === p.name)),
      })),
    };
    nodes.push(node);
    byId.set(d._id, node);
  }
  // Workstations sit below the router column: shift them under the lowest router.
  const routerBottom = Math.max(PAD, ...nodes.filter((n) => n.kind === 'router').map((n) => n.y + n.h + GAP));
  let wy = routerBottom;
  for (const n of nodes.filter((x) => x.kind === 'workstation')) {
    const dy = wy - n.y;
    n.y += dy;
    n.ports.forEach((p) => (p.y += dy));
    wy += n.h + GAP;
  }

  const edges: TopoEdge[] = [];
  for (const c of [...cables].sort((a, b) => a.code.localeCompare(b.code))) {
    const a = byId.get(c.a.device_id);
    const b = byId.get(c.b.device_id);
    if (!a || !b) continue;
    const pa = a.ports.find((p) => p.name === c.a.port);
    const pb = b.ports.find((p) => p.name === c.b.port);
    if (!pa || !pb) continue;
    const [l, r, pl, pr, lp, rp] = a.x <= b.x ? [a, b, pa, pb, c.a.port, c.b.port] : [b, a, pb, pa, c.b.port, c.a.port];
    const sameCol = l.x === r.x;
    const x1 = sameCol ? l.x + l.w : l.x + l.w;
    const x2 = sameCol ? r.x + r.w : r.x;
    const mid = sameCol ? x1 + 40 + (edges.length % 5) * 8 : Math.round((x1 + x2) / 2) + ((edges.length % 5) - 2) * 8;
    const path = sameCol ? `M ${x1} ${pl.y} H ${mid} V ${pr.y} H ${x2}` : `M ${x1} ${pl.y} H ${mid} V ${pr.y} H ${x2}`;
    const vlan = pl.vlan ?? pr.vlan;
    edges.push({
      id: c._id,
      code: c.code,
      from: { nodeId: l.id, port: lp, x: x1, y: pl.y },
      to: { nodeId: r.id, port: rp, x: x2, y: pr.y },
      label: vlan ? `${c.code} ${vlan}` : c.code,
      path,
      cable: c.cable,
    });
  }
  const width = Math.max(PAD * 2 + 4 * COL_W + 3 * COL_GAP, ...nodes.map((n) => n.x + n.w + PAD));
  const height = Math.max(120, ...nodes.map((n) => n.y + n.h + PAD));
  return { nodes, edges, width, height };
}
