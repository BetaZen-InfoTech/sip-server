import type { Tx } from '../database/mongo';

/** Phase 9 contracts shared by Builder A (media/infrastructure) and Builder B (ring sessions/devices). Change only with both. */
export const JOIN_EXTENSION = 'bzjoin';
export const JOIN_HEADER = 'X-BZ-Join';
export const JOIN_STASIS_ARG = 'join';
/** bzj_ + 32 random bytes base64url (43 chars). Stored only as sha256 hex. */
export const JOIN_TOKEN_RE = /^bzj_[A-Za-z0-9_-]{43}$/;
export const WEBRTC_RTP_TIMEOUT_S = 15;
export const RTC_WS_PATH = '/rtc/ws';

export interface IceServer { urls: string[]; username?: string; credential?: string }
export interface IceGrant { iceServers: IceServer[]; iceTransportPolicy: 'all' | 'relay'; expiresAt: string; ttlSeconds: number }
export interface WssInfo { url: string; domain: string; certificateTrusted: boolean }
export type IceSubject = { kind: 'voice_account'; id: string } | { kind: 'owner_endpoint'; id: string };

export type RtcErrorCode = 'webrtc_unavailable' | 'validation_failed' | 'rate_limited' | 'not_found' | 'push_not_configured' | 'push_failed';
export class RtcError extends Error {
  override readonly name = 'RtcError';
  constructor(readonly status: number, readonly code: RtcErrorCode, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/** Implemented by IceService (A); used by RingService (B) and the /v1 webrtc route. */
export interface RtcProvider {
  /** false when TURN is not installed, NAT-unsupported, or disabled by the owner. */
  enabled(): Promise<boolean>;
  /** Throws RtcError(503, 'webrtc_unavailable') when !enabled(). */
  issue(subject: IceSubject, ctx?: { appId: string | null }): Promise<IceGrant>;
  /** null when no public address or hostname is known. */
  wss(): Promise<WssInfo | null>;
}

export type PushKind = 'fcm' | 'apns_voip';
export interface PushTarget { deviceId: string; platform: 'android' | 'ios'; kind: PushKind; token: string; environment: 'sandbox' | 'production' | null; topic: string | null }
export type PushMessage =
  | { type: 'bz.incoming_call'; callId: string; applicationId: string; tenantId: string | null; voiceAccountId: string | null; from: string; did: string | null; expiresAt: string }
  | { type: 'bz.call_cancelled'; callId: string; applicationId: string; reason: string }
  | { type: 'bz.test'; applicationId: string; sentAt: string };
export interface PushResult { deviceId: string; ok: boolean; status: number | null; error: string | null; tokenInvalid: boolean }

/** Implemented by PushService (A); used by RingService/DeviceService (B). */
export interface PushSender {
  configured(appId: string): Promise<{ fcm: boolean; apns: boolean }>;
  /** Per-device failures are results, never exceptions. APNs targets are skipped for 'bz.call_cancelled' (ok=false, error='skipped_voip_cancel'). */
  send(appId: string, targets: PushTarget[], msg: PushMessage, ttlSeconds: number): Promise<PushResult[]>;
  /** Deletes the application's push credentials (application removal). */
  removeForApp(appId: string, tx: Tx): Promise<void>;
}
