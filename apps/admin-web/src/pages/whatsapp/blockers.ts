import type { MetaBlocker } from '../../api-meta';

/**
 * What a blocker means and who has to act. `owner` = you can fix it in this panel, `meta` = it has to be done or approved at
 * Meta, `physical` = server or network side outside the panel. `warning` blockers do not stop calls but need attention.
 */
export interface BlockerInfo {
  title: string;
  fix: string;
  kind: 'owner' | 'meta' | 'physical';
  warning?: boolean;
}

export const BLOCKERS: Record<MetaBlocker, BlockerInfo> = {
  app_not_eligible: { title: 'Application kind not eligible', fix: 'Use an application of kind WhatsApp Business Calling (Meta), a WAapi application on the official Cloud API, or a Bizenly application with a workstation tenant.', kind: 'owner' },
  qr_session_not_supported: { title: 'QR-linked WhatsApp session', fix: 'WhatsApp calling needs a number on the official WhatsApp Business Platform. QR-linked sessions cannot make or receive WhatsApp calls; there is no workaround.', kind: 'meta' },
  credentials_missing: { title: 'Access token missing', fix: 'Enter the system-user access token on the Credentials step. It is stored encrypted and never shown again.', kind: 'owner' },
  app_secret_missing: { title: 'Meta app secret missing', fix: 'Enter the app secret of the Meta app. Without it Meta webhooks cannot be verified and Graph requests are not signed.', kind: 'owner' },
  graph_unreachable: { title: 'Meta Graph API unreachable', fix: 'This server could not reach graph.facebook.com. Check outbound HTTPS from the server and try again.', kind: 'physical' },
  token_invalid: { title: 'Access token rejected by Meta', fix: 'Meta refused the token (expired, revoked or wrong app). Create a new system-user token in Meta Business settings and enter it again.', kind: 'meta' },
  permission_missing: { title: 'Token lacks a permission', fix: 'The token needs whatsapp_business_management and whatsapp_business_messaging for this WABA. Business apps need Advanced access, which Meta must approve.', kind: 'meta' },
  number_mismatch: { title: 'Phone number does not match', fix: 'The business number you entered is not the number Meta returns for this phone number ID. Correct the number or the ID.', kind: 'owner' },
  waba_mismatch: { title: 'WABA does not match', fix: 'The phone number ID does not belong to the WhatsApp Business Account ID you entered. Correct the WABA ID.', kind: 'owner' },
  not_cloud_api: { title: 'Number is not on the Cloud API', fix: 'Calling over SIP needs a number registered on the WhatsApp Business Platform Cloud API (not the WhatsApp Business app). Migrate the number at Meta first.', kind: 'meta' },
  sip_host_missing: { title: 'sip-meta hostname not ready', fix: 'Add and verify the sip-meta hostname under Domains & SSL (an A record to this server, not proxied), then re-run the checks.', kind: 'owner' },
  api_host_missing: { title: 'Public API hostname missing', fix: 'Meta webhooks need a public HTTPS address with a valid certificate. Activate the domains and certificate under Domains & SSL.', kind: 'owner' },
  tls_not_ready: { title: 'SIP TLS certificate not installed', fix: 'Use "Install TLS certificate" on the TLS tab so Asterisk can serve the sip-meta certificate on port 5061.', kind: 'owner' },
  meta_ip_ranges_missing: { title: 'Meta IP ranges not confirmed', fix: 'Fetch Meta\'s address ranges on the Meta IP ranges tab, review them and confirm. Only these ranges are allowed to reach port 5061 and the media ports.', kind: 'owner' },
  runtime_direct_mode: { title: 'Call runtime is in direct mode', fix: 'WhatsApp calls are controlled by the call runtime. Switch the runtime to controlled mode under Calls.', kind: 'owner' },
  sip_settings_missing: { title: 'SIP is not enabled at Meta for this number', fix: 'Use "Configure SIP at Meta" on the SIP step. It tells Meta to send calls to your sip-meta hostname.', kind: 'owner' },
  sip_password_missing: { title: 'SIP password not available', fix: 'Meta did not return a SIP password. Use "Reset SIP password" (it briefly disables SIP for this number) and apply the configuration.', kind: 'owner' },
  sip_server_owned_by_other_app: { title: 'Another app owns the SIP server', fix: 'The number already has a SIP server for a different Meta app or host. Replacing it is possible with a typed confirmation, but it stops that other system receiving WhatsApp calls.', kind: 'meta' },
  sip_apply_pending: { title: 'SIP configuration not applied yet', fix: 'Apply the SIP configuration (SIP page or the button here) so Asterisk loads the WhatsApp trunk.', kind: 'owner' },
  calling_disabled_at_meta: { title: 'Calling is off at Meta', fix: 'Use "Enable calling" on the last steps. WhatsApp clients can take up to 7 days to show the call button.', kind: 'owner' },
  can_receive_call_sip_blocked: { title: 'Meta reports SIP calls blocked', fix: 'Meta\'s health status says this number or app cannot receive SIP calls. Read the Meta error codes in the checks (138024: SIP not enabled, 138025: app has no SIP server for the number) and fix them.', kind: 'meta' },
  webhook_not_verified: { title: 'Webhook not verified yet', fix: 'In the Meta App Dashboard (WhatsApp → Configuration) set the callback URL and verify token shown on the Webhook step, then subscribe to the "calls" and "messages" fields.', kind: 'meta', warning: true },
  route_missing: { title: 'No routing for incoming WhatsApp calls', fix: 'Choose where WhatsApp calls go (voice account, IVR flow or AI agent) on the Routing step. Until then incoming calls are refused.', kind: 'owner', warning: true },
};

export const KIND_LABEL: Record<BlockerInfo['kind'], string> = {
  owner: 'You can fix this in the panel',
  meta: 'Needs action or approval at Meta',
  physical: 'Server or network side',
};

export function blockerInfo(code: string): BlockerInfo {
  return (BLOCKERS as Record<string, BlockerInfo>)[code] ?? { title: code, fix: 'See the check results and the troubleshooting guide.', kind: 'owner' };
}
