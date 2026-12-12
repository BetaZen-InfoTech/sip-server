import { NetError } from '../contracts';
import type { DeviceDoc } from '../hardware/hardware-model';
import { MIN_ROS } from './rsc-builder';

export function parseRosVersion(v: string | null | undefined): number[] | null {
  if (!v) return null;
  const m = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{1,2}))?/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function rosAtLeast(v: string | null | undefined, min = MIN_ROS): boolean {
  const a = parseRosVersion(v);
  const b = parseRosVersion(min)!;
  if (!a) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return true;
}

export interface Compatibility {
  ok: boolean;
  reasons: string[];
}

export function deviceCompatibility(d: Pick<DeviceDoc, 'os' | 'ros_version' | 'kind'>): Compatibility {
  const reasons: string[] = [];
  if (d.kind !== 'switch' && d.kind !== 'router') reasons.push('Only switches and routers can get a RouterOS script.');
  if (d.os === 'swos') reasons.push('SwOS cannot be scripted. Use the manual SwOS steps (no automatic configuration).');
  else if (d.os !== 'routeros') reasons.push('Confirm that the device runs RouterOS (device settings).');
  else if (!d.ros_version) reasons.push(`Enter the RouterOS version (needs ${MIN_ROS} or newer) or paste /system/resource/print.`);
  else if (!rosAtLeast(d.ros_version)) reasons.push(`RouterOS ${d.ros_version} is older than ${MIN_ROS}. Upgrade the router first.`);
  return { ok: reasons.length === 0, reasons };
}

export function assertScriptable(d: DeviceDoc): void {
  const c = deviceCompatibility(d);
  if (!c.ok) throw new NetError('routeros_unsupported', c.reasons.join(' '));
}
