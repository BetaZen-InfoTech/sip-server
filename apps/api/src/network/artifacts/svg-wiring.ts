import type { Topology } from '../hardware/topology';
import { PORT_ROW } from '../hardware/topology';

export const xml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

const FILL: Record<string, string> = { ont: '#fff3e0', switch: '#e3f2fd', router: '#e8f5e9', server: '#ede7f6', workstation: '#f5f5f5', other: '#f5f5f5' };

/** Static SVG wiring diagram (no scripts, no external references). */
export function renderWiringSvg(t: Topology, title = 'BetaZen wiring diagram'): string {
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${t.width}" height="${t.height + 30}" viewBox="0 0 ${t.width} ${t.height + 30}" font-family="Arial, Helvetica, sans-serif" font-size="11">`,
    `<title>${xml(title)}</title>`,
    `<rect width="100%" height="100%" fill="#ffffff"/>`,
  ];
  for (const n of t.nodes) {
    out.push(`<g><rect x="${n.x}" y="${n.y}" width="${n.w}" height="${n.h}" rx="6" fill="${FILL[n.kind] ?? '#f5f5f5'}" stroke="#455a64"/>`);
    out.push(`<text x="${n.x + 8}" y="${n.y + 18}" font-weight="bold" font-size="12">${xml(n.label)}</text>`);
    out.push(`<text x="${n.x + n.w - 8}" y="${n.y + 18}" text-anchor="end" fill="#607d8b">${xml(n.model)}</text>`);
    for (const p of n.ports) {
      out.push(`<text x="${n.x + 8}" y="${p.y + 4}">${xml(p.name)}${p.vlan ? ` (${xml(p.vlan)})` : ''}</text>`);
      out.push(`<line x1="${n.x}" x2="${n.x + n.w}" y1="${p.y + PORT_ROW / 2}" y2="${p.y + PORT_ROW / 2}" stroke="#eceff1"/>`);
    }
    out.push('</g>');
  }
  for (const e of t.edges) {
    out.push(`<path d="${xml(e.path)}" fill="none" stroke="#d84315" stroke-width="2"/>`);
    out.push(`<text x="${Math.round((e.from.x + e.to.x) / 2) + 4}" y="${Math.min(e.from.y, e.to.y) - 3}" fill="#bf360c" font-weight="bold">${xml(e.label)}</text>`);
  }
  out.push(`<text x="${PORT_ROW}" y="${t.height + 20}" fill="#607d8b">Generated from the cables recorded in the BetaZen panel. Verify against the physical cabling.</text>`);
  out.push('</svg>', '');
  return out.join('\n');
}
