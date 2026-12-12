import { NetError } from '../contracts';
import type { DeviceDoc } from '../hardware/hardware-model';
import { Rsc, q } from './rsc-builder';

export interface RollbackInput {
  device: DeviceDoc;
  revision: number;
  filename?: string;
  /** Router only: also remove the wg-betazen interface (default: keep it). */
  removeWireguard?: boolean;
}

/**
 * Removes only the objects whose comment starts with "betazen:". It never resets the configuration.
 * Settings that existing objects had before (for example the PVID of a default bridge port) are not
 * restored: use the backup you took before the import for that.
 */
export function generateRollback(i: RollbackInput): string {
  const d = i.device;
  if (d.kind !== 'switch' && d.kind !== 'router') throw new NetError('routeros_unsupported', 'only switches and routers have a rollback file');
  const r = new Rsc({
    profile: 'rollback',
    title: `Remove what the BetaZen scripts created on this ${d.kind}`,
    device: `${q.label(d.label)} (${d.model})`,
    revision: i.revision,
    filename: i.filename ?? `rollback-${q.label(d.label).replace(/ /g, '_')}.rsc`,
    extraNotes: ['Removes only objects with a comment starting betazen: . Never resets the configuration.', 'To undo changes to objects that existed before, restore the backup you took before the import.'],
  });
  if (d.kind === 'switch') {
    r.section('Switch');
    r.set('/interface/bridge', `name=${q.s(d.bridge_name ?? 'bridge')}`, 'vlan-filtering=no');
    for (const p of ['/ip/address', '/interface/vlan', '/interface/bridge/vlan', '/interface/bridge/port']) r.removeTagged(p);
    r.comment('The bridge itself is kept if you had it before; remove it by hand only if BetaZen created it and nothing else uses it.');
  } else {
    r.section('Router');
    for (const p of ['/ip/firewall/filter', '/ip/firewall/nat', '/ip/route', '/ip/firewall/address-list', '/interface/list/member', '/interface/list', '/ip/address', '/interface/wireguard/peers', '/interface/vlan']) r.removeTagged(p);
    if (i.removeWireguard) r.removeTagged('/interface/wireguard');
    else r.comment('The wg-betazen interface is kept (its private key stays on the router).');
  }
  return r.render();
}
