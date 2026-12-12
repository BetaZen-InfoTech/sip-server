import { useState } from 'react';
import { api } from '../../api';
import type { ArtifactView, CableView, DeviceView } from '../../api-network';
import { EmptyState, ErrorNote, Spinner, TableWrap } from '../../ui';
import { Gate, Section, useAction, useLoad } from '../ops-common';
import { ArtifactActions } from './ArtifactActions';

function vlanText(d: DeviceView | undefined, port: string): string {
  const p = d?.ports.find((x) => x.name === port);
  if (!p || p.vlan.mode === 'none') return '-';
  if (p.vlan.mode === 'access') return `VLAN ${p.vlan.pvid ?? '?'} untagged`;
  return `trunk ${p.vlan.tagged.join(',') || '?'}`;
}

/** Printable cable and port label sheet (print: variants hide everything but the sheet). */
export function PortLabels() {
  const cables = useLoad<{ items: CableView[] }>('/hardware/cables');
  const devices = useLoad<{ items: DeviceView[] }>('/hardware/devices');
  const a = useAction();
  const [art, setArt] = useState<ArtifactView | null>(null);
  return (
    <Section
      title="Cable and port labels"
      hint="Print this sheet, cut it, and stick each label on both ends of the cable before you plug anything in."
      actions={
        <div className="flex gap-2 print:hidden">
          <button className="btn btn-primary" onClick={() => window.print()}>Print</button>
          <button className="btn btn-secondary" disabled={a.busy} onClick={() => void a.run(async () => setArt(await api<ArtifactView>('POST', '/hardware/labels', {})))}>{a.busy && <Spinner />} Save as HTML file</button>
        </div>
      }
      testId="labels"
    >
      <div className="print:hidden"><ErrorNote error={a.error} />{art && <div className="mb-3"><ArtifactActions art={art} compact /></div>}</div>
      <Gate state={cables}>
        {(c) => (
          <Gate state={devices}>
            {(d) => {
              const name = (id: string) => d.items.find((x) => x.id === id)?.label ?? 'unknown';
              if (c.items.length === 0) return <EmptyState testId="no-labels">No cables recorded. Add cables on the Cables tab and the labels appear here.</EmptyState>;
              return (
                <TableWrap>
                  <table className="w-full min-w-[34rem] text-left text-sm" data-testid="label-table">
                    <thead className="text-xs text-slate-500"><tr><th className="py-1 pr-3">Code</th><th className="pr-3">From</th><th className="pr-3">To</th><th className="pr-3">VLAN</th><th>Cable</th></tr></thead>
                    <tbody>
                      {c.items.map((x) => (
                        <tr key={x.id} className="border-t border-slate-200">
                          <td className="py-2 pr-3 font-mono text-base font-bold">{x.code}</td>
                          <td className="pr-3">{name(x.a.deviceId)} / {x.a.port}</td>
                          <td className="pr-3">{name(x.b.deviceId)} / {x.b.port}</td>
                          <td className="pr-3 text-xs">{vlanText(d.items.find((y) => y.id === x.a.deviceId), x.a.port)}</td>
                          <td className="text-xs">{x.cable}{x.color ? `, ${x.color}` : ''}{x.speed ? `, ${x.speed}` : ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              );
            }}
          </Gate>
        )}
      </Gate>
    </Section>
  );
}
