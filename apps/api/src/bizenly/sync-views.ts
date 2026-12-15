import type { EndpointDoc } from '../telephony/sip.service';
import type { MetaConnectionDoc } from '../integrations/meta/model';
import type { VoiceAccountDoc } from '../apps/tenancy.service';
import type { BzSipEndpointView, BzWhatsappSipAccountView } from '../public-api/bizenly-int-contract';
import { ApiError } from '../http/http-support';

/**
 * Helpers of the D12 snapshot: the opaque page cursor and the two app-facing views the change feed does not carry yet
 * (SIP endpoint and WhatsApp account), built from the same collections the resource routes read.
 */

/** Page cursor of `sync/snapshot`: `s` = the change-feed seq read before the FIRST page (kept on every page), `k` = position. */
export interface SnapshotCursor {
  s: number;
  k: string | null;
}

export function encodeSnapshotCursor(c: SnapshotCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

/** 400 validation_failed for anything this server did not issue. */
export function decodeSnapshotCursor(raw: string | undefined): SnapshotCursor | null {
  if (!raw) return null;
  const bad = () => new ApiError(400, 'validation_failed', 'cursor: not a cursor this server issued');
  if (!/^[A-Za-z0-9_-]{8,400}$/.test(raw)) throw bad();
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { s?: unknown; k?: unknown };
    if (typeof v.s !== 'number' || !Number.isInteger(v.s) || v.s < 0) throw bad();
    if (v.k !== null && typeof v.k !== 'string') throw bad();
    return { s: v.s, k: v.k };
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw bad();
  }
}

/** The SIP endpoint of a voice account as the application sees it (no trunk, no secret). `registered` is not read here. */
export function sipEndpointView(va: VoiceAccountDoc, ep: EndpointDoc | null, callerIdDidId: string | null): BzSipEndpointView {
  const outbound = ep && (ep.outbound_did || ep.outbound_trunk_id || ep.allowed_prefixes.length) ? { callerIdDidId, callerId: ep.outbound_did, allowedPrefixes: ep.allowed_prefixes } : null;
  return {
    id: va._id,
    workstationId: va.workstation_id ?? null,
    tenantId: va.tenant_id,
    displayName: va.display_name,
    externalRef: va.external_ref,
    state: va.state,
    enabled: va.desired_enabled && !!ep?.enabled && va.state !== 'disabled',
    credentialsPending: va.credentials_pending,
    registered: null,
    sip: { username: ep?.username ?? '', extension: ep?.extension ?? '' },
    webrtc: !!ep?.webrtc,
    incomingMode: va.incoming_mode ?? 'sip',
    outbound,
    createdAt: va.created_at.toISOString(),
    updatedAt: va.updated_at.toISOString(),
  };
}

/** The WhatsApp calling account (Meta connection) of a tenant; `routingActive` is false while it is disabled/errored or its workstation is not active. */
export function whatsappAccountView(c: MetaConnectionDoc, workstationId: string | null, workstationActive: boolean): BzWhatsappSipAccountView {
  return {
    id: c._id,
    workstationId,
    tenantId: c.tenant_id,
    phoneNumberId: c.phone_number_id,
    wabaId: c.waba_id,
    businessNumber: c.business_number,
    state: c.state,
    blockers: c.blockers.map(String),
    callingDirection: c.calling_direction,
    routingActive: c.state !== 'disabled' && c.state !== 'error' && workstationActive,
    version: c.version,
  };
}
