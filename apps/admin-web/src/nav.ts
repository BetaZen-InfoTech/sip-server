/** Navigation entries of the owner panel (shared so pages can check whether a page exists). */
export const PAGES = [
  { id: 'overview', label: 'Overview' },
  { id: 'setup', label: 'Setup Center' },
  { id: 'server', label: 'Server' },
  { id: 'ssh', label: 'SSH & root' },
  { id: 'config', label: 'Configuration Center' },
  { id: 'diagnostics', label: 'Diagnostics' },
  { id: 'domains', label: 'Domains & SSL' },
  { id: 'network', label: 'Network & VPN' },
  { id: 'network-planner', label: 'Network Planner' },
  { id: 'vpn', label: 'VPN Manager' },
  { id: 'firewall', label: 'Firewall' },
  { id: 'hardware', label: 'Hardware Connection Center' },
  { id: 'mikrotik', label: 'MikroTik Manager' },
  { id: 'downloads', label: 'Downloads Center' },
  { id: 'sip', label: 'SIP' },
  { id: 'sip-security', label: 'SIP security' },
  { id: 'calls', label: 'Calls' },
  { id: 'ivr', label: 'IVR' },
  { id: 'ai-providers', label: 'AI providers' },
  { id: 'ai-agents', label: 'AI agents' },
  { id: 'translation', label: 'Translation' },
  { id: 'ai-sessions', label: 'AI sessions & usage' },
  { id: 'monitoring', label: 'Monitoring' },
  { id: 'alerts', label: 'Alerts' },
  { id: 'billing', label: 'Billing' },
  { id: 'backups', label: 'Backups' },
  { id: 'updates', label: 'Update Center' },
  { id: 'recovery', label: 'Recovery Center' },
  { id: 'compliance', label: 'Compliance' },
  { id: 'applications', label: 'Applications' },
  { id: 'integrations-bizenly', label: 'Bizenly integration' },
  { id: 'integrations-waapi', label: 'WAapi integration' },
  { id: 'integrations-other', label: 'Other applications' },
  { id: 'webrtc', label: 'WebRTC & Devices' },
  { id: 'whatsapp', label: 'WhatsApp calling' }, // Phase 11
  { id: 'api', label: 'API reference' },
  { id: 'guides', label: 'Integration guides' },
  { id: 'docs', label: 'Documentation' },
  { id: 'jobs', label: 'Jobs' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'audit', label: 'Audit log' },
  { id: 'security', label: 'Security' },
] as const;

/** Pages whose route is not simply `#/<id>`: the Integrations group lives under `#/integrations/...`. */
const PAGE_HREF: Partial<Record<string, string>> = {
  'integrations-bizenly': '#/integrations/bizenly',
  'integrations-waapi': '#/integrations/waapi',
  'integrations-other': '#/integrations/other',
};
export const pageHref = (id: string): string => PAGE_HREF[id] ?? `#/${id}`;

/** `#/integrations/<kind>/...` selects one of the integration pages; every other hash is `#/<pageId>/...`. */
export function pageIdFromHash(hash: string): string {
  const parts = hash.replace(/^#\/?/, '').split('/');
  if (parts[0] === 'integrations') return `integrations-${parts[1] ?? ''}`;
  return parts[0] ?? '';
}

export const pageExists = (id: string): boolean => PAGES.some((p) => p.id === id);

export type PageId = (typeof PAGES)[number]['id'];

/** Sidebar sections. Visual headers only; every page appears in exactly one group. */
export const NAV_GROUPS: { title: string; ids: readonly PageId[] }[] = [
  { title: 'Overview', ids: ['overview'] },
  { title: 'Setup & Server', ids: ['setup', 'server', 'ssh', 'config', 'diagnostics'] },
  { title: 'Network', ids: ['domains', 'network', 'network-planner', 'vpn', 'firewall', 'hardware', 'mikrotik', 'downloads'] },
  { title: 'Telephony', ids: ['sip', 'sip-security', 'calls', 'ivr'] },
  { title: 'AI & Voice', ids: ['ai-providers', 'ai-agents', 'translation', 'ai-sessions'] },
  { title: 'Operations', ids: ['monitoring', 'alerts', 'billing', 'backups', 'updates', 'recovery', 'compliance'] },
  { title: 'Integrations', ids: ['applications', 'integrations-bizenly', 'integrations-waapi', 'integrations-other', 'webrtc', 'whatsapp', 'api', 'guides'] },
  { title: 'System', ids: ['docs', 'jobs', 'sessions', 'audit', 'security'] },
];
