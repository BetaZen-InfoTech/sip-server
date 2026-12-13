import { api } from '../../api';

export type ProviderKind = 'manual' | 'cloudflare' | 'powerdns';

export interface ProviderHistoryEntry {
  id: string;
  at: string;
  actor: string;
  kind: 'config' | 'apply';
  summary: string;
  changes?: Array<{ fqdn: string; type: string; op: string; from: string[]; to: string; ok: boolean }>;
}

export interface ProviderView {
  provider: ProviderKind;
  configured: boolean;
  zone: string | null;
  zoneIsDefault: boolean;
  baseUrl: string | null;
  serverId: string;
  tokenConfigured: boolean;
  lastTest: { at: string; ok: boolean; message: string } | null;
  lastApply: { at: string; ok: boolean; changed: number; planned: number } | null;
  history: ProviderHistoryEntry[];
}

export interface PlanOp {
  op: 'create' | 'update';
  role: string;
  fqdn: string;
  type: 'A' | 'AAAA';
  from: string[];
  to: string;
  ttl: number;
}

export interface HostPlan {
  role: string;
  fqdn: string;
  current: Array<{ type: string; content: string; ttl?: number; proxied?: boolean }>;
  wanted: Array<{ type: string; content: string; ttl: number }>;
  action: 'create' | 'update' | 'none' | 'blocked';
  problems: string[];
  notes: string[];
  ops: PlanOp[];
}

export interface DnsPlan {
  provider: ProviderKind;
  zone: string;
  expectedIpv4: string;
  generatedAt: string;
  hosts: HostPlan[];
  hash: string;
}

export interface ApplyResult {
  hash: string;
  changed: number;
  failed: number;
  results: Array<{ fqdn: string; type: string; op: string; from: string[]; to: string; ok: boolean; error?: string }>;
}

export interface TlsTestResult {
  host: string;
  port: number;
  address: string | null;
  ok: boolean;
  reachable: boolean;
  nameMatches: boolean;
  trusted: boolean;
  trustError: string | null;
  issuer: string | null;
  subject: string | null;
  names: string[];
  validFrom: string | null;
  validTo: string | null;
  daysLeft: number | null;
  protocol: string | null;
  error: string | null;
}

export const providerApi = {
  get: () => api<ProviderView>('GET', '/domains/provider'),
  put: (body: { provider: ProviderKind; zone?: string | null; baseUrl?: string | null; serverId?: string; token?: string; clearToken?: boolean }) => api<ProviderView>('PUT', '/domains/provider', body),
  test: () => api<{ ok: boolean; message: string; at: string }>('POST', '/domains/provider/test'),
  plan: () => api<DnsPlan>('POST', '/domains/provider/plan'),
  apply: (hash: string) => api<ApplyResult>('POST', '/domains/provider/apply', { hash }),
  tlsTest: (host: string) => api<TlsTestResult>('POST', '/domains/tls-test', { host }),
};

/** Service port of each role hostname's TLS listener (mirrors the server's TLS_PORT_BY_ROLE). */
export const TLS_PORTS: Record<string, number> = { 'sip-admin': 443, 'sip-api': 443, rtc: 443, 'sip-events': 443, 'sip-media': 443, sip: 5061, 'sip-meta': 5061, turn: 5349 };
