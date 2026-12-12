import type { CableDoc, DeviceDoc } from './hardware-model';
import { handoffVlan, type HandoffDoc } from './handoff-model';

export interface LabelRow {
  code: string;
  text: string;
  vlan: string;
  operator: string;
}

/** `C01 | CRS326 ether1 <-> JIO-ONT LAN1 | VLAN 101 untagged | Jio` rows for the printable label sheet. */
export function labelRows(devices: DeviceDoc[], cables: CableDoc[], handoffs: HandoffDoc[]): LabelRow[] {
  const dev = new Map(devices.map((d) => [d._id, d]));
  const OPERATOR = new Map([['jio', 'Jio'], ['airtel', 'Airtel'], ['vi', 'Vi'], ['bsnl', 'BSNL'], ['other', 'Other']]);
  return [...cables]
    .sort((a, b) => a.code.localeCompare(b.code))
    .map((c) => {
      const a = dev.get(c.a.device_id);
      const b = dev.get(c.b.device_id);
      const h = handoffs.find((x) => (x.switch && c.ends.includes(`${x.switch.device_id}:${x.switch.port}`)) || (x.router && c.ends.includes(`${x.router.device_id}:${x.router.port}`)));
      const v = h ? handoffVlan(h) : null;
      const op = h ? (OPERATOR.get(h.operator) ?? h.operator) : (a?.operator && OPERATOR.get(a.operator)) || (b?.operator && OPERATOR.get(b.operator)) || '';
      return {
        code: c.code,
        text: `${a?.label ?? '?'} ${c.a.port} <-> ${b?.label ?? '?'} ${c.b.port}`,
        vlan: v ? `VLAN ${v} ${h!.handoff_type === 'ethernet_tagged' ? 'tagged' : 'untagged'}` : '',
        operator: op,
      };
    });
}

export const portLabel = (d: Pick<DeviceDoc, 'label'>, port: string) => `${d.label.toUpperCase()}/${port}`;
