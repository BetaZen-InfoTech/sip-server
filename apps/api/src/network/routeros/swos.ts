import type { DeviceDoc } from '../hardware/hardware-model';
import { handoffVlan, type HandoffDoc } from '../hardware/handoff-model';

/** SwOS has no script import: these are manual steps, never applied automatically. */
export function swosInstructions(d: DeviceDoc, handoffs: HandoffDoc[]): string {
  const rows = d.ports
    .filter((p) => p.role !== 'unused')
    .map((p) => {
      const h = handoffs.find((x) => x.switch?.port === p.name);
      const v = h ? handoffVlan(h) : null;
      return `| ${p.name} | ${p.role} | ${p.vlan.mode} | ${v ?? p.vlan.pvid ?? ''} | ${p.vlan.tagged.join(', ')} |`;
    });
  return [
    `# SwOS setup for ${d.label} (${d.model}) - MANUAL`,
    '',
    'BetaZen cannot configure SwOS devices. Nothing here is applied automatically. Open the switch web page (default address 192.168.88.1) and enter the values below by hand.',
    '',
    '1. **VLAN tab**: add one row per VLAN, tick the member ports, set "VLAN Mode" to "enabled" and "VLAN Receive" to "only tagged" on trunk ports.',
    '2. **VLANs tab** (older SwOS: VLAN): for access ports set "Default VLAN ID" to the PVID and "VLAN Receive" to "only untagged".',
    '3. Do the management VLAN last and keep a cable on a port that stays in VLAN 1 until you have checked access.',
    '4. Save, then check each port with a laptop before connecting the operator link.',
    '',
    '| Port | Role | Mode | VLAN / PVID | Tagged VLANs |',
    '|---|---|---|---|---|',
    ...rows,
    '',
    'For automatic configuration use RouterOS on the switch (System > Routerboard > Boot OS, or netinstall).',
    '',
  ].join('\n');
}
