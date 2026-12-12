import { api } from '../../api';
import type { ArtifactView, Topology } from '../../api-network';
import { EmptyState, ErrorNote, Spinner } from '../../ui';
import { Gate, Section, useAction, useLoad } from '../ops-common';
import { ArtifactActions } from './ArtifactActions';
import { useState } from 'react';

const FILL: Record<string, string> = { switch: '#dbeafe', router: '#dcfce7', ont: '#fef3c7', server: '#ede9fe', workstation: '#f1f5f9', other: '#f1f5f9' };

/** Wiring diagram drawn from the server-computed topology (positions are deterministic). No external library. */
export function WiringDiagram() {
  const q = useLoad<Topology>('/hardware/topology');
  const a = useAction();
  const [art, setArt] = useState<ArtifactView | null>(null);
  return (
    <Section
      title="Wiring diagram"
      hint="Drawn from the devices, ports and cables you entered. Carrier / ONT on the left, then switch, router, and the internet and VPS on the right."
      actions={<button className="btn btn-secondary" disabled={a.busy} onClick={() => void a.run(async () => setArt(await api<ArtifactView>('POST', '/hardware/wiring-diagram', {})))}>{a.busy && <Spinner />} Save as SVG file</button>}
      testId="wiring"
    >
      <ErrorNote error={a.error} />
      {art && <div className="mb-3"><ArtifactActions art={art} compact /></div>}
      <Gate state={q}>
        {(t) =>
          t.nodes.length === 0 ? (
            <EmptyState testId="no-topology">No devices yet. Add your ONT, switch and router on the Devices tab, then connect them on the Cables tab.</EmptyState>
          ) : (
            <div className="overflow-x-auto" data-testid="wiring-svg">
              <svg viewBox={`0 0 ${t.width} ${t.height}`} style={{ minWidth: Math.min(t.width, 900) }} className="h-auto w-full" role="img" aria-label="Wiring diagram">
                {t.edges.map((e) => {
                  const mx = (e.from.x + e.to.x) / 2;
                  return (
                    <g key={e.id}>
                      <path d={`M${e.from.x} ${e.from.y}H${mx}V${e.to.y}H${e.to.x}`} fill="none" stroke="#475569" strokeWidth="1.5" />
                      <text x={mx + 3} y={(e.from.y + e.to.y) / 2 - 3} fontSize="9" fill="#0f172a">{e.code} {e.label}</text>
                    </g>
                  );
                })}
                {t.nodes.map((n) => (
                  <g key={n.id}>
                    <rect x={n.x} y={n.y} width={n.width} height={n.height} rx={8} fill={FILL[n.kind] ?? '#f1f5f9'} stroke="#334155" />
                    <text x={n.x + 8} y={n.y + 14} fontSize="11" fontWeight="600" fill="#0f172a">{n.label}</text>
                    <text x={n.x + 8} y={n.y + 26} fontSize="9" fill="#475569">{n.model}</text>
                    {n.ports.filter((p) => p.used).map((p) => <text key={p.name} x={n.x + n.width - 6} y={p.y + 3} fontSize="8" textAnchor="end" fill="#0f172a">{p.name}</text>)}
                  </g>
                ))}
              </svg>
            </div>
          )
        }
      </Gate>
    </Section>
  );
}
