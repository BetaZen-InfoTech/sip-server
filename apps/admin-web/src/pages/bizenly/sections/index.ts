import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import type { SectionProps } from '../types';

/**
 * Registry of the Bizenly integration sections (spec section 30).
 *
 * - `ALL_SECTIONS` is the canonical list of the 25 spec sections in spec order, plus one intentional addition: `operations` (the status page of an asynchronous operation, linked from workstation and DID screens, so those links have a target). The shell draws the sub-navigation from it.
 * - `SECTIONS` registers only the sections that really exist. A section listed in `ALL_SECTIONS` but missing here is shown
 *   in the sub-navigation as "not available yet" and is never faked.
 *
 * To add a section: create `sections/<Name>.tsx` with a default export taking `SectionProps`, then add ONE line to `SECTIONS`.
 */
export type SectionGroup = 'Set up' | 'Resources' | 'Voice features' | 'Operations' | 'Help';

export interface SectionMeta {
  key: string;
  title: string;
  group: SectionGroup;
}

export const ALL_SECTIONS: readonly SectionMeta[] = [
  { key: 'overview', title: 'Overview', group: 'Set up' },
  { key: 'wizard', title: 'Setup Wizard', group: 'Set up' },
  { key: 'credentials', title: 'API Credentials', group: 'Set up' },
  { key: 'permissions', title: 'Permissions', group: 'Set up' },
  { key: 'webhooks', title: 'Webhooks', group: 'Set up' },
  { key: 'agencies', title: 'Agencies', group: 'Resources' },
  { key: 'workstations', title: 'Workstations', group: 'Resources' },
  { key: 'voice-accounts', title: 'Voice Accounts', group: 'Resources' },
  { key: 'did-inventory', title: 'DID Inventory', group: 'Resources' },
  { key: 'did-assignments', title: 'DID Assignments', group: 'Resources' },
  { key: 'invalid-dids', title: 'Invalid DIDs', group: 'Resources' },
  { key: 'released-dids', title: 'Released DIDs', group: 'Resources' },
  { key: 'channels', title: 'Channel Allocations', group: 'Resources' },
  { key: 'sip-endpoints', title: 'SIP Endpoints', group: 'Resources' },
  { key: 'ivr', title: 'IVR Integration', group: 'Voice features' },
  { key: 'ai', title: 'AI Integration', group: 'Voice features' },
  { key: 'whatsapp-sip', title: 'WhatsApp SIP', group: 'Voice features' },
  { key: 'live-calls', title: 'Live Calls', group: 'Voice features' },
  { key: 'usage', title: 'Usage & Billing', group: 'Operations' },
  { key: 'sync', title: 'Synchronization', group: 'Operations' },
  { key: 'api-logs', title: 'API Logs', group: 'Operations' },
  { key: 'webhook-logs', title: 'Webhook Logs', group: 'Operations' },
  { key: 'operations', title: 'Operations', group: 'Operations' },
  { key: 'docs', title: 'Documentation', group: 'Help' },
  { key: 'package', title: 'Download Integration Package', group: 'Help' },
  { key: 'prompt', title: 'Generate Bizenly Integration Prompt', group: 'Help' },
];

type SectionComponent = LazyExoticComponent<ComponentType<SectionProps>>;

/** key -> lazily loaded component. Add one line per implemented section. */
export const SECTIONS: Record<string, SectionComponent> = {
  overview: lazy(() => import('./Overview')),
  wizard: lazy(() => import('./Wizard')),
  sync: lazy(() => import('./Synchronization')),
  'api-logs': lazy(() => import('./ApiLogs')),
  docs: lazy(() => import('./Docs')),
  package: lazy(() => import('./Package')),
  prompt: lazy(() => import('./Prompt')),
  credentials: lazy(() => import('./Credentials')),
  permissions: lazy(() => import('./Permissions')),
  webhooks: lazy(() => import('./Webhooks')),
  'voice-accounts': lazy(() => import('./VoiceAccountsSection')),
  'sip-endpoints': lazy(() => import('./SipEndpoints')),
  ivr: lazy(() => import('./IvrIntegration')),
  ai: lazy(() => import('./AiIntegration')),
  'whatsapp-sip': lazy(() => import('./WhatsAppSip')),
  'live-calls': lazy(() => import('./LiveCalls')),
  'webhook-logs': lazy(() => import('./WebhookLogs')),
  agencies: lazy(() => import('./Agencies')),
  workstations: lazy(() => import('./Workstations')),
  channels: lazy(() => import('./Channels')),
  usage: lazy(() => import('./Usage')),
  operations: lazy(() => import('./Operations')),
  'did-inventory': lazy(() => import('./DidInventory')),
  'did-assignments': lazy(() => import('./DidAssignments')),
  'invalid-dids': lazy(() => import('./InvalidDids')),
  'released-dids': lazy(() => import('./ReleasedDids')),
};

export const sectionMeta = (key: string): SectionMeta | undefined => ALL_SECTIONS.find((s) => s.key === key);
