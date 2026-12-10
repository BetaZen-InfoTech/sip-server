import { useMemo } from 'react';
import type { IvrGraph, ValidationIssue } from '../../api-voice';
import { edgesOf, layersOf } from './graph';

const W = 132;
const H = 40;
const GX = 40;
const GY = 28;

/** Read-only layered diagram of the flow. Layers are BFS depth from the entry. Pure SVG, no library. */
export function FlowPreview({ graph, issues, selected, onSelect }: { graph: IvrGraph; issues: ValidationIssue[]; selected: string | null; onSelect: (id: string) => void }) {
  const model = useMemo(() => {
    const layers = layersOf(graph);
    const pos = new Map<string, { x: number; y: number }>();
    let maxRows = 1;
    layers.forEach((layer, c) => {
      maxRows = Math.max(maxRows, layer.length);
      layer.forEach((id, r) => pos.set(id, { x: 8 + c * (W + GX), y: 8 + r * (H + GY) }));
    });
    return { layers, pos, width: 16 + layers.length * (W + GX) - GX, height: 16 + maxRows * (H + GY) - GY };
  }, [graph]);

  const errors = new Set(issues.filter((i) => i.severity === 'error' && i.nodeId).map((i) => i.nodeId!));
  const warns = new Set(issues.filter((i) => i.severity === 'warning' && i.nodeId).map((i) => i.nodeId!));

  const lines: { key: string; d: string; dashed: boolean }[] = [];
  for (const [id, n] of Object.entries(graph.nodes)) {
    const a = model.pos.get(id);
    if (!a) continue;
    edgesOf(n).forEach((e, i) => {
      const b = model.pos.get(e.to);
      if (!b) return;
      const back = b.x <= a.x;
      const x1 = a.x + W;
      const y1 = a.y + H / 2;
      const x2 = b.x;
      const y2 = b.y + H / 2;
      const d = back ? `M ${a.x + W / 2} ${a.y + H} C ${a.x + W / 2} ${a.y + H + 24}, ${b.x + W / 2} ${b.y + H + 24}, ${b.x + W / 2} ${b.y + H}` : `M ${x1} ${y1} C ${x1 + 20} ${y1}, ${x2 - 20} ${y2}, ${x2} ${y2}`;
      lines.push({ key: `${id}-${i}`, d, dashed: e.label === 'failure' });
    });
  }

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-2" data-testid="flow-preview">
      <svg width={model.width} height={model.height + 30} role="img" aria-label="Flow diagram" className="block">
        <defs>
          <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M0 0 L8 4 L0 8 z" fill="#64748b" />
          </marker>
        </defs>
        {lines.map((l) => (
          <path key={l.key} d={l.d} fill="none" stroke="#94a3b8" strokeWidth="1.4" strokeDasharray={l.dashed ? '4 3' : undefined} markerEnd="url(#arrow)" />
        ))}
        {Object.entries(graph.nodes).map(([id, n]) => {
          const p = model.pos.get(id);
          if (!p) return null;
          const bad = errors.has(id);
          return (
            <g key={id} transform={`translate(${p.x},${p.y})`} className="cursor-pointer" onClick={() => onSelect(id)} data-testid={`preview-node-${id}`}>
              <rect width={W} height={H} rx="8" fill="#fff" stroke={bad ? '#e11d48' : selected === id ? '#0ea5e9' : '#cbd5e1'} strokeWidth={bad || selected === id ? 2.2 : 1.2} />
              <text x="8" y="16" fontSize="11" fontWeight="600" fill="#0f172a">
                {id.length > 17 ? `${id.slice(0, 16)}…` : id}
              </text>
              <text x="8" y="31" fontSize="10" fill="#64748b">
                {n.type}
                {id === graph.entry ? ' · start' : ''}
                {id === graph.fallback ? ' · fallback' : ''}
              </text>
              {bad && (
                <circle cx={W - 10} cy="10" r="6" fill="#e11d48">
                  <title>Has errors</title>
                </circle>
              )}
              {!bad && warns.has(id) && (
                <circle cx={W - 10} cy="10" r="6" fill="#f59e0b">
                  <title>Has warnings</title>
                </circle>
              )}
            </g>
          );
        })}
      </svg>
      <p className="mt-1 text-xs text-slate-500">Dashed lines are failure paths. A red dot marks a node with errors, amber a warning.</p>
    </div>
  );
}
