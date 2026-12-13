import { z } from 'zod';
import type { HandoffDoc } from '../network/hardware/handoff-model';
import { CODECS, NUMBER_FORMATS, type Codec, type NumberFormat, type OperatorId } from './sip-model';

/**
 * Trunk values taken from a carrier handoff (Network > Hardware). Nothing is invented: a value the
 * carrier did not supply is a refusal, never a default (blueprint: "do not fabricate carrier data").
 * Pure functions, no database access.
 */

export interface HandoffRefusal {
  /** Handoff field (carrier.sipProxy, ...) or trunk field the owner must supply. */
  path: string;
  message: string;
}

export interface HandoffPrefill {
  operator: OperatorId;
  authMode: 'ip' | 'register';
  host: string;
  port: number;
  matchCidrs: string[];
  codecs: Codec[];
  dtmfMode: 'rfc4733' | 'inband' | 'info';
  maxChannels: number;
  maxCps: number | null;
}

const OPERATOR_OF: Record<string, OperatorId> = { jio: 'jio', airtel: 'airtel', vi: 'vi', bsnl: 'bsnl', other: 'generic' };
const SUPPORTED = new Set<string>(CODECS);

export interface HandoffPrefillResult {
  ok: boolean;
  prefill: HandoffPrefill | null;
  refusals: HandoffRefusal[];
  /** Carrier values that could not be carried over (e.g. codecs this server does not support). */
  notes: string[];
}

export function prefillFromHandoff(h: Pick<HandoffDoc, 'operator' | 'carrier'>): HandoffPrefillResult {
  const c = h.carrier;
  const refusals: HandoffRefusal[] = [];
  const notes: string[] = [];
  if (c.vpnPermission === 'forbidden') {
    refusals.push({ path: 'carrier.vpnPermission', message: 'the carrier forbids carrying the trunk over a VPN; a trunk cannot be created from this handoff' });
  }

  let host = '';
  let port = 5060;
  if (!c.sipProxy) refusals.push({ path: 'carrier.sipProxy', message: 'the carrier SIP proxy address is not recorded in the handoff' });
  else {
    const m = /^(.*?)(?::(\d{1,5}))?$/.exec(c.sipProxy);
    host = (m?.[1] ?? '').toLowerCase();
    if (m?.[2]) port = Number(m[2]);
    else notes.push('the carrier SIP proxy has no port: the SIP standard port 5060 is used; set the port if the carrier says otherwise (required for TLS, usually 5061)');
    if (!host || port < 1 || port > 65535) refusals.push({ path: 'carrier.sipProxy', message: 'the SIP proxy address in the handoff is not a valid host and port' });
  }

  let authMode: 'ip' | 'register' = 'ip';
  if (!c.authType) refusals.push({ path: 'carrier.authType', message: 'the carrier authentication type is not recorded in the handoff' });
  else authMode = c.authType === 'ip' ? 'ip' : 'register';

  if (authMode === 'ip' && c.signallingCidrs.length === 0) refusals.push({ path: 'carrier.signallingCidrs', message: 'an IP-authenticated trunk needs the carrier signalling networks' });

  const codecs = c.codecs.filter((x): x is Codec => SUPPORTED.has(x));
  const dropped = c.codecs.filter((x) => !SUPPORTED.has(x));
  if (dropped.length) notes.push(`codec(s) not supported by this server were left out: ${dropped.join(', ')}`);
  if (codecs.length > 4) notes.push(`only the first 4 supported codecs are used; left out: ${codecs.slice(4).join(', ')}`);
  if (codecs.length === 0) refusals.push({ path: 'carrier.codecs', message: c.codecs.length ? 'none of the carrier codecs is supported here (supported: alaw, ulaw, g722, opus)' : 'the carrier codec list is not recorded in the handoff' });

  if (c.channels === null) refusals.push({ path: 'carrier.channels', message: 'the carrier channel limit is not recorded in the handoff' });
  if (c.dtmf === null) notes.push('DTMF mode was not given by the carrier: rfc4733 (the standard) is used; change it if the carrier says otherwise');

  if (refusals.length) return { ok: false, prefill: null, refusals, notes };
  return {
    ok: true,
    refusals,
    notes,
    prefill: {
      operator: OPERATOR_OF[h.operator] ?? 'generic',
      authMode,
      host,
      port,
      matchCidrs: c.signallingCidrs,
      codecs: codecs.slice(0, 4),
      dtmfMode: c.dtmf ?? 'rfc4733',
      maxChannels: c.channels!,
      maxCps: c.cps,
    },
  };
}

/** Body of POST /sip/trunks/from-handoff/:id. Only what the handoff cannot supply, plus optional overrides of owner-side choices. */
export const TrunkFromHandoffInput = z
  .object({
    name: z.string(),
    enabled: z.boolean().default(false),
    transport: z.enum(['udp', 'tcp', 'tls']).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    numberFormat: z.enum(Object.keys(NUMBER_FORMATS) as [NumberFormat, ...NumberFormat[]]).optional(),
    username: z.string().optional(),
    password: z.string().optional(),
    fromDomain: z.string().nullable().optional(),
    maxChannels: z.number().int().optional(),
    maxCps: z.number().int().nullable().optional(),
  })
  .strict();
export type TrunkFromHandoffInput = z.infer<typeof TrunkFromHandoffInput>;
