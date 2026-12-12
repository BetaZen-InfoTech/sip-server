/** Phase 11: Bizenly / WAapi application profiles, mapping and the binding tester (admin API `applications/:id/...`). */
import { api } from './api';

export interface BizenlyProfile {
  requireBinding: 'none' | 'workstation';
  allowTenantProvisioning: boolean;
  defaultIncomingMode: 'sip' | 'claim';
  maxVoiceAccountsPerWorkstation: number | null;
}

export interface WaapiProfileStatus {
  connectionType: 'qr_session' | 'official_cloud_api';
  whatsappCalling: 'available' | 'not_configured' | 'not_supported_for_qr_sessions';
  metaConnectionId: string | null;
  notice: string;
}

export interface AppProfileView {
  kind: 'bizenly' | 'waapi' | 'meta_whatsapp' | 'custom';
  bizenly: BizenlyProfile | null;
  waapi: WaapiProfileStatus | null;
}

export interface BizenlyWorkstationView {
  workstationId: string;
  agencyId: string | null;
  tenantId: string | null;
  tenantStatus: 'active' | 'disabled' | null;
  voiceAccounts: number;
  storefronts: string[];
  tenantName: string | null;
}

export interface TokenBindingView {
  agencyId: string | null;
  tenantId: string | null;
  workstationId: string | null;
  voiceAccountId: string | null;
  storefrontHost: string | null;
}

export interface BindingTestResult {
  ok: boolean;
  binding: TokenBindingView | null;
  error: { code: string; message: string } | null;
  tenantIds: string[];
}

const enc = encodeURIComponent;

export const profilesApi = {
  get: (appId: string) => api<AppProfileView>('GET', `/applications/${enc(appId)}/profile`),
  save: (appId: string, bizenly: Partial<BizenlyProfile>) => api<AppProfileView>('PUT', `/applications/${enc(appId)}/profile`, { bizenly }),
  workstations: (appId: string) => api<{ items: BizenlyWorkstationView[] }>('GET', `/applications/${enc(appId)}/bizenly/workstations`),
  bindingTest: (appId: string, body: { workstationId?: string; agencyId?: string; storefrontHost?: string; voiceAccountId?: string }) =>
    api<BindingTestResult>('POST', `/applications/${enc(appId)}/bizenly/binding-test`, body),
};

/** The fixed notice for QR-linked WAapi sessions (the same text the server answers with). */
export const QR_NOTICE =
  'QR-linked WhatsApp sessions cannot place or receive WhatsApp calls through this server. WhatsApp calling needs a number on the official WhatsApp Business Platform (Cloud API).';
