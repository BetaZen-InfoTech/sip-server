import { isIPv4 } from 'node:net';
import { z } from 'zod';
import { validTurnRange } from '../agent/ops';
import { readEnvFile } from '../config';

/** Owner-adjustable WebRTC settings (server_settings 'rtc.settings'). */
export const TTL_MIN = 900;
export const TTL_MAX = 86_400;
export const DEFAULT_RTC_SETTINGS: RtcSettings = { enabled: true, credentialTtlSeconds: 14_400, forceRelay: false };

export const RtcSettingsInput = z
  .object({
    enabled: z.boolean().optional(),
    credentialTtlSeconds: z.number().int().min(TTL_MIN).max(TTL_MAX).optional(),
    forceRelay: z.boolean().optional(),
  })
  .strict();

export const RtcApplyInput = z
  .object({
    enabled: z.boolean(),
    relayMin: z.number().int(),
    relayMax: z.number().int(),
    // Phase 13 (ADR-61): coturn limits, all three or none (none = the saved quotas are used).
    userQuota: z.number().int().min(1).max(8).optional(),
    maxKbps: z.number().int().min(32).max(512).optional(),
    capacityMbps: z.number().int().min(1).max(10_000).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const given = [v.userQuota, v.maxKbps, v.capacityMbps].filter((x) => x !== undefined).length;
    if (given !== 0 && given !== 3) ctx.addIssue({ code: 'custom', path: ['userQuota'], message: 'userQuota, maxKbps and capacityMbps are given together or not at all' });
    if (!validTurnRange(v.relayMin, v.relayMax)) {
      ctx.addIssue({ code: 'custom', path: ['relayMin'], message: 'relay ports: 1024-65535, 100-16384 ports, not overlapping the RTP range 10000-20000 or a service port of this server' });
    }
  });

export const IceEndpointInput = z.object({ endpointId: z.string().uuid() }).strict();

export type ProbeResult = { ok: boolean | null; detail: string; ms: number | null };
export interface RtcSettings {
  enabled: boolean;
  credentialTtlSeconds: number;
  forceRelay: boolean;
}

export interface RtcStatusView {
  installed: boolean;
  enabled: boolean;
  natUnsupported: boolean;
  publicIpv4: string | null;
  turn: {
    host: string | null;
    tlsHost: string | null;
    ports: { udp: number; tcp: number; tls: number | null };
    relayRange: { min: number; max: number } | null;
    applied: { enabled: boolean; relayMin: number; relayMax: number; at: string; jobId: string } | null;
  };
  wss: { url: string | null; certificateTrusted: boolean };
  probes: { at: string | null; stun: ProbeResult; turnAllocate: ProbeResult; asteriskWs: ProbeResult; nginxWss: ProbeResult };
  asterisk: { webrtcEndpoints: number; wsTransportRendered: boolean };
  settings: RtcSettings;
}

export const NOT_RUN: ProbeResult = { ok: null, detail: 'not run yet', ms: null };

/** What the installer (s118/s145) and `bz-helper turn-apply` keep in runtime.env. */
export interface RtcEnv {
  /** The installer prepared WebRTC on this server (public IPv4 and TURN secret present, not NAT-unsupported). */
  installed: boolean;
  natUnsupported: boolean;
  turnEnabled: boolean;
  publicIpv4: string | null;
  turnSecret: string | null;
  turnPort: number;
  turnTlsPort: number;
  relayMin: number | null;
  relayMax: number | null;
  tlsHost: string | null;
}

const SECRET_RE = /^[0-9a-f]{32,128}$/;
const FQDN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function port(v: string | undefined, dflt: number): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : dflt;
}

export function loadRtcEnv(file: string): RtcEnv {
  const e = readEnvFile(file);
  const ip = e.RTC_PUBLIC_IPV4 && isIPv4(e.RTC_PUBLIC_IPV4) ? e.RTC_PUBLIC_IPV4 : null;
  const secret = e.TURN_SECRET && SECRET_RE.test(e.TURN_SECRET) ? e.TURN_SECRET : null;
  const nat = e.RTC_NAT_UNSUPPORTED === '1';
  const min = Number(e.TURN_RELAY_MIN);
  const max = Number(e.TURN_RELAY_MAX);
  return {
    installed: !!ip && !!secret && !nat,
    natUnsupported: nat,
    turnEnabled: e.TURN_ENABLED === '1',
    publicIpv4: ip,
    turnSecret: secret,
    turnPort: port(e.TURN_PORT, 3478),
    turnTlsPort: port(e.TURN_TLS_PORT, 5349),
    relayMin: Number.isInteger(min) && min > 0 ? min : null,
    relayMax: Number.isInteger(max) && max > 0 ? max : null,
    tlsHost: e.TURN_TLS_HOST && FQDN.test(e.TURN_TLS_HOST) ? e.TURN_TLS_HOST : null,
  };
}
