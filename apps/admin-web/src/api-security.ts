/** Phase 13 admin API shapes: SIP fraud protection, SIP bans, orphan endpoints, WebSocket tickets and TURN quotas. */
export interface FraudPolicy {
  homeCountryCode: string;
  international: 'block' | 'allow_listed';
  internationalAllow: string[];
  blockedPrefixes: string[];
  endpointDefaults: { cps: number; maxConcurrent: number };
  appDefaults: { maxConcurrent: number | null };
  trunkInboundCps: number;
  spend: { globalDailyMicros: number | null; appDailyMicros: number | null; endpointDailyMicros: number | null; refuseUnrated: boolean; cutActiveCalls: boolean };
}

export interface FraudLimit {
  key: string;
  kind: 'endpoint' | 'app' | 'trunk';
  cps: number | null;
  maxConcurrent: number | null;
  dailySpendMicros: number | null;
  inboundCps: number | null;
  updatedAt: string;
  updatedBy: string;
}

export interface FraudEvent {
  id: string;
  at: string;
  kind: 'refused' | 'cut' | 'alert';
  reason: string;
  path: string | null;
  appId: string | null;
  endpoint: string | null;
  trunk: string | null;
  sessionId: string | null;
  numberPrefix: string | null;
  numberHmac: string | null;
  details: Record<string, unknown> | null;
}

export interface JailView {
  on: boolean;
  failed: number;
  banned: string[];
  at: string;
}

export interface WsAuthCounters {
  ok: number;
  denied401: number;
  denied403: number;
  unticketed: number;
  lockedIps: number;
}

export interface SipSecurityOverview {
  fraud: { international: 'block' | 'allow_listed'; homeCountryCode: string; blockedPrefixes: number; refusalsToday: Record<string, number> };
  bans: { active: number; jail: JailView | null };
  orphans: number;
  suspendedEndpoints: number;
  wsAuth: WsAuthCounters;
}

export interface SpendView {
  day: string;
  at: string | null;
  currency: string;
  globalMicros: number;
  apps: { appId: string; micros: number; capMicros: number | null }[];
  endpoints: { endpoint: string; micros: number; capMicros: number | null }[];
  caps: { globalMicros: number | null; appMicros: number | null; endpointMicros: number | null };
  currencyMismatch: number;
  unratedTrunks: string[];
}

export interface BanRow {
  id: string;
  ip: string;
  source: 'fail2ban' | 'manual' | 'ws_auth';
  state: 'active' | 'released';
  bannedAt: string;
  until: string | null;
  releasedAt: string | null;
  reason: string;
  by: string;
}

export interface BanSettings {
  maxRetry: number;
  findTimeMin: number;
  banTimeMin: number;
  ignoreCidrs: string[];
  effectiveIgnore: string[];
}

export interface OrphanRow {
  endpointId: string;
  username: string;
  extension: string;
  appId: string | null;
  reason: 'app_missing' | 'account_missing';
  detectedAt: string;
  enabled: boolean;
}
export interface OrphanList {
  endpoints: OrphanRow[];
  accountsWithoutEndpoint: { voiceAccountId: string; appId: string; endpointId: string; reason: 'endpoint_missing' }[];
  lastRunAt: string | null;
}

export interface WsTicketSettings {
  mode: 'enforce' | 'monitor';
  monitorUntil: string | null;
  ttlSeconds: number;
  perAppPerHour: number;
  ownerPerHour: number;
  effectiveMode: 'enforce' | 'monitor';
  counters: WsAuthCounters;
}

export interface WsTicket {
  ticket: string;
  url: string;
  expiresAt: string;
  ttlSeconds: number;
}

export interface RtcQuotas {
  perAppPerHour: number;
  perVoiceAccountPerHour: number;
  ownerPerHour: number;
  maxActivePerApp: number | null;
  serverBandwidthMbps: number;
  perAllocationKbps: number;
  allocationsPerCredential: number;
}
export interface RtcQuotaView {
  settings: RtcQuotas;
  usage: { appId: string | null; name: string; lastHour: number; active: number }[];
}

export interface Paged<T> {
  items: T[];
  nextCursor: string | null;
}
