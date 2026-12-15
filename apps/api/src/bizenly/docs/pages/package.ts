import { DEFAULT_SCOPES, WEBHOOK_EVENTS } from '../../../apps/catalog';
import { toYaml } from '../yaml';
import { toPostmanCollection, toPostmanEnvironment } from '../postman';
import { DOC_BASE_URL, PAGE_FILE, type Gen } from './gen';
import { buildPrompt } from './prompt';
import { PAGE_DEFS } from './registry';

type Json = Record<string, unknown>;

const FILE_TITLES: Record<string, string> = {
  'BIZENLY_MASTER_INTEGRATION.md': 'Bizenly master integration guide',
  'BIZENLY_APP_SETTINGS_SETUP.md': 'Bizenly app settings setup',
  'BIZENLY_IVR_APP_INTEGRATION.md': 'Bizenly IVR integration',
  'BIZENLY_WHATSAPP_SIP_INTEGRATION.md': 'Bizenly WhatsApp SIP integration',
  'BIZENLY_WORKSTATION_RESOURCE_MANAGEMENT.md': 'Bizenly workstation and resource management',
  'BIZENLY_DID_MANAGEMENT.md': 'Bizenly DID management',
  'BIZENLY_CHANNEL_MANAGEMENT.md': 'Bizenly channel and SIP endpoint management',
  'BIZENLY_INTERNAL_APP_COMMUNICATION.md': 'Bizenly internal application communication',
  'BIZENLY_AI_CALLING_INTEGRATION.md': 'Bizenly AI calling and translation',
  'BIZENLY_MOBILE_CALLING_INTEGRATION.md': 'Bizenly incoming calls, mobile calling and call control',
  'BIZENLY_WEBHOOK_INTEGRATION.md': 'Bizenly webhooks and synchronisation',
  'BIZENLY_SECURITY_REQUIREMENTS.md': 'Bizenly security requirements',
};

/** One markdown file assembled from the pages that PAGE_FILE assigns to it. */
export function buildGuideFile(g: Gen, file: string): string {
  const pages = PAGE_DEFS.filter((p) => PAGE_FILE[p.name] === file);
  if (!pages.length) throw new Error(`docs: no page for ${file}`);
  const head = `<!-- Generated from the SIP Controller API ${g.version.api}, integration version ${g.version.integration}. Do not edit by hand. Placeholders such as <CLIENT_ID> and <CLIENT_SECRET> are never real credentials. -->\n\n> **${FILE_TITLES[file]}**. API version \`${g.version.api}\`, integration version \`${g.version.integration}\`. Contract files: \`openapi.json\`, \`openapi.yaml\`, \`bizenly-postman-collection.json\`. This file was generated from the live controller contract.\n`;
  return `${head}\n${pages.map((p) => p.build(g)).join('\n\n---\n\n')}\n`;
}

export function buildConfigExample(g: Gen): Json {
  return {
    _comment: 'Placeholders only. Store real values in the encrypted global admin App Settings of Bizenly, never in the repository.',
    apiBaseUrl: DOC_BASE_URL,
    integrationVersion: g.version.integration,
    credentials: { clientId: '<CLIENT_ID>', clientSecret: '<CLIENT_SECRET>', scopes: DEFAULT_SCOPES.bizenly },
    webhook: {
      publicUrl: 'https://<BIZENLY_HOST>/hooks/sip-controller',
      signingSecret: '<WEBHOOK_SECRET>',
      previousSigningSecret: null,
      toleranceSeconds: 300,
      events: WEBHOOK_EVENTS.filter((e) => e.startsWith('call.') || e.startsWith('workstation.') || e.startsWith('did.') || e.startsWith('channel.') || e.startsWith('sip.') || e.startsWith('whatsapp.sip.') || e === 'integration.resync.requested' || e === 'recording.completed' || e === 'transcript.ready'),
    },
    features: { ivr: true, aiCalling: true, translation: true, whatsappSip: true, mobileCalling: true, internalCalls: true },
    sync: { snapshotPageSize: 100, changesPageSize: 200, reconcileEveryMinutes: 60 },
    retry: { maxRetries: 2, honourRetryAfter: true },
  };
}

export function buildPackage(g: Gen, openapi: Json): { name: string; content: string }[] {
  const files: { name: string; content: string }[] = [];
  const guide = Object.keys(FILE_TITLES);
  for (const f of guide.slice(0, 1)) files.push({ name: f, content: buildGuideFile(g, f) });
  for (const f of guide.slice(1)) files.push({ name: f, content: buildGuideFile(g, f) });
  files.push({ name: 'BIZENLY_CLAUDE_IMPLEMENTATION_PROMPT.md', content: buildPrompt(g) });
  files.push({ name: 'openapi.json', content: `${JSON.stringify(openapi, null, 2)}\n` });
  files.push({ name: 'openapi.yaml', content: toYaml(openapi) });
  files.push({ name: 'bizenly-postman-collection.json', content: `${JSON.stringify(toPostmanCollection(openapi, { name: 'BetaZen SIP Controller (Bizenly)' }), null, 2)}\n` });
  files.push({ name: 'bizenly-postman-environment.example.json', content: `${JSON.stringify(toPostmanEnvironment({ baseUrl: DOC_BASE_URL, name: 'Bizenly SIP Controller (example)' }), null, 2)}\n` });
  files.push({ name: 'bizenly-integration-config.example.json', content: `${JSON.stringify(buildConfigExample(g), null, 2)}\n` });
  return files;
}
