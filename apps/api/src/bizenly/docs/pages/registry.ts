import { pageCallControl, pageAiCalling, pageIncoming, pageIvr, pageMobile, pageTranslation } from './calling';
import { pageAppSettings, pageAuthentication, pageChangelog, pageErrors, pageIndex, pageMigration, pageQuickStart, pageSecurity, pageTroubleshooting } from './core';
import type { Gen } from './gen';
import { pageBilling, pageChannels, pageDidManagement, pageInternal, pageSipEndpoints, pageSync, pageWhatsappSip, pageWorkstations } from './resources';
import { pageWebhooks } from './webhooks';

export interface PageDef {
  name: string;
  title: string;
  group: string;
  build: (g: Gen) => string;
}

/** Order of the portal navigation (design D15). */
export const PAGE_DEFS: readonly PageDef[] = [
  { name: 'index', title: 'Overview', group: 'Start', build: pageIndex },
  { name: 'quick-start', title: 'Quick start', group: 'Start', build: pageQuickStart },
  { name: 'authentication', title: 'Authentication, limits, idempotency', group: 'Start', build: pageAuthentication },
  { name: 'app-settings', title: 'App settings', group: 'Start', build: pageAppSettings },
  { name: 'workstations', title: 'Workstations', group: 'Resources', build: pageWorkstations },
  { name: 'did-management', title: 'DID management', group: 'Resources', build: pageDidManagement },
  { name: 'channels', title: 'Channels', group: 'Resources', build: pageChannels },
  { name: 'sip-endpoints', title: 'SIP endpoints', group: 'Resources', build: pageSipEndpoints },
  { name: 'ivr', title: 'IVR', group: 'Voice features', build: pageIvr },
  { name: 'ai-calling', title: 'AI calling', group: 'Voice features', build: pageAiCalling },
  { name: 'translation', title: 'Translation', group: 'Voice features', build: pageTranslation },
  { name: 'whatsapp-sip', title: 'WhatsApp SIP', group: 'Voice features', build: pageWhatsappSip },
  { name: 'incoming-calls', title: 'Incoming calls', group: 'Calling', build: pageIncoming },
  { name: 'mobile-calling', title: 'Mobile calling', group: 'Calling', build: pageMobile },
  { name: 'call-control', title: 'Call control', group: 'Calling', build: pageCallControl },
  { name: 'webhooks', title: 'Webhooks', group: 'Events and data', build: pageWebhooks },
  { name: 'sync', title: 'Synchronisation', group: 'Events and data', build: pageSync },
  { name: 'internal-app-communication', title: 'Internal app communication', group: 'Events and data', build: pageInternal },
  { name: 'billing-usage', title: 'Billing and usage', group: 'Events and data', build: pageBilling },
  { name: 'security', title: 'Security', group: 'Reference', build: pageSecurity },
  { name: 'errors', title: 'Error codes', group: 'Reference', build: pageErrors },
  { name: 'troubleshooting', title: 'Troubleshooting', group: 'Reference', build: pageTroubleshooting },
  { name: 'changelog', title: 'Version history', group: 'Reference', build: pageChangelog },
  { name: 'migration', title: 'Migration', group: 'Reference', build: pageMigration },
];
