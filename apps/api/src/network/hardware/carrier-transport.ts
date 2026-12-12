import type { RenderCarrierTransport } from '../../telephony/asterisk-render';
import { parseCidr, relation } from '../core/cidr';
import type { HandoffDoc } from './handoff-model';

export interface TrunkRef {
  name: string;
  match_cidrs: string[];
  enabled: boolean;
}

/** A trunk uses a carrier transport when every one of its match networks lies inside the handoff's signalling networks. */
export function trunksFor(h: Pick<HandoffDoc, 'carrier'>, trunks: TrunkRef[]): string[] {
  const sig = h.carrier.signallingCidrs.map((c) => parseCidr(c)).filter((c): c is NonNullable<typeof c> => c !== null);
  if (!sig.length) return [];
  return trunks
    .filter((t) => t.enabled && t.match_cidrs.length > 0)
    .filter((t) =>
      t.match_cidrs.every((m) => {
        const p = parseCidr(m, { allowHost: true });
        return p !== null && sig.some((s) => ['equal', 'inside'].includes(relation(p, s)));
      }),
    )
    .map((t) => t.name)
    .sort();
}

export function transportName(h: Pick<HandoffDoc, 'operator' | 'transport_port'>, duplicate: boolean): string {
  return duplicate ? `transport-carrier-${h.operator}-${h.transport_port}` : `transport-carrier-${h.operator}`;
}

/** Transports for the Asterisk renderer: activated handoffs only, bound to the VPS tunnel address. */
export function buildCarrierTransports(input: { handoffs: HandoffDoc[]; vpsTunnelIp: string; localNets: string[]; trunks: TrunkRef[] }): RenderCarrierTransport[] {
  const active = input.handoffs.filter((h) => h.activated && h.transport_port !== null && h.carrier.customerIp).sort((a, b) => a.transport_port! - b.transport_port!);
  const counts = new Map<string, number>();
  for (const h of active) counts.set(h.operator, (counts.get(h.operator) ?? 0) + 1);
  return active.map((h) => ({
    name: transportName(h, (counts.get(h.operator) ?? 0) > 1),
    bind: `${input.vpsTunnelIp}:${h.transport_port}`,
    externalAddress: h.carrier.customerIp!,
    localNets: input.localNets,
    trunkIds: trunksFor(h, input.trunks),
  }));
}
