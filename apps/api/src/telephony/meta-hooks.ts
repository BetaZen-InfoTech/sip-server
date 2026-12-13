import type { RouteDecision } from '../voice/contracts';
import type { EndReason } from './call-model';

/**
 * Seam between the call runtime and the WhatsApp (Meta) module (Phase 11, ADR-52). The runtime knows
 * nothing about Meta's API: it asks these hooks whether a call on a Meta trunk may proceed and for
 * whom it is. Without the hook the runtime is unchanged.
 */

export interface WaCallInfo {
  connection_id: string;
  phone_number_id: string;
  wacid: string | null;
}

export interface MetaOwner {
  appId: string;
  tenantId: string | null;
  voiceAccountId: string | null;
  metadata: Record<string, string> | null;
}

export interface MetaInboundQuery {
  sessionId: string;
  trunk: string;
  /** The WhatsApp business number (E.164) the dialplan matched. */
  business: string;
  caller: string;
  /** Value of X-WA-Meta-Phone-Number-Id when Asterisk could read it (identification already happened in PJSIP). */
  pnidHeader: string | null;
  /** SIP Call-ID of the INVITE, when readable. */
  callId: string | null;
}

/** A refusal may carry the connection's ownership so the refused call is still recorded under its application. */
export type MetaRefusal = { ok: false; reason: EndReason; cause: number; why: string; wa?: WaCallInfo; owner?: { appId: string; tenantId: string | null; voiceAccountId?: string | null; metadata?: Record<string, string> | null } };

export type MetaInboundPlan =
  | MetaRefusal
  | {
      ok: true;
      wa: WaCallInfo;
      owner: MetaOwner;
      route: { kind: 'voice_account'; endpointUsername: string } | RouteDecision;
    };

export type MetaOutboundPlan =
  | MetaRefusal
  | {
      ok: true;
      wa: WaCallInfo;
      owner: MetaOwner;
      /** The digits dialled at Meta ("+<wa id>"), and the caller id presented (the business number). */
      dialNumber: string;
      callerId: string;
      endpointUsername: string;
    };

export interface MetaCallHooks {
  /** Synchronous (cached): is this the name of a WhatsApp trunk? */
  isMetaTrunk(name: string): boolean;
  planInbound(q: MetaInboundQuery): Promise<MetaInboundPlan>;
  planOutbound(q: { sessionId: string; trunk: string; destination: string }): Promise<MetaOutboundPlan>;
}
