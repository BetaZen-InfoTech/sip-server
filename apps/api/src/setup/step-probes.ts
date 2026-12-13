import type { Evidence, ProbeContext, ProbeResult, StepFix, StepId, StepProbe, StepStatus } from './wizard-model';
import { registerStepProbe } from './wizard-model';

/**
 * One probe per wizard step. A probe looks at real state (database, host facts, snapshots) and
 * returns a status with evidence rows; it never records anything and never claims success from an
 * owner statement. Modules of other phases replace the probes of their steps with registerStepProbe().
 */

type Ev = Omit<Evidence, 'at'>;
const ev = (id: string, label: string, ok: boolean | null, detail: string, source: Ev['source'] = 'check'): Ev => ({ id, label, ok, detail: detail.slice(0, 300), source });
const fix = (text: string, page: string | null, runbook: string | null = null): StepFix => ({ text, page, runbook });
const GIB = 1024 ** 3;
const DAY_MS = 86_400_000;

function fmtGiB(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

/** The first matching rule wins; later rules are fall-backs. */
function pick(rows: { when: boolean; status: ProbeResult['status']; summary: string; fix: StepFix | null }[], ready: string): Pick<ProbeResult, 'status' | 'summary' | 'fix'> {
  for (const r of rows) if (r.when) return { status: r.status, summary: r.summary, fix: r.fix };
  return { status: 'ready', summary: ready, fix: null };
}

// ---------------------------------------------------------------------- 1 server readiness
export const probeServerReadiness: StepProbe = async (ctx) => {
  const [snap, root, ntp, states] = await Promise.all([ctx.snapshot(), ctx.disk('/'), ctx.ntpSynchronized(), ctx.serviceStates(ctx.managedServices())]);
  const facts = ctx.hostFacts();
  const evidence: Ev[] = [];
  const os = snap?.data.os.prettyName ?? facts.os;
  const ubuntu = /Ubuntu 24\.04/.test(os);
  evidence.push(ev('os', 'Operating system is Ubuntu 24.04 LTS', ubuntu, os, snap ? 'snapshot' : 'check'));
  evidence.push(ev('cpu', 'At least 2 CPU cores', facts.cpuCount >= 2, `${facts.cpuCount} CPU thread(s)`));
  // A "4 GB" VPS reports about 3.8 GiB, so the threshold leaves room for the kernel reservation.
  evidence.push(ev('ram', 'At least 4 GB memory', facts.memory.totalBytes >= 3.5 * GIB, `${fmtGiB(facts.memory.totalBytes)} total, ${fmtGiB(facts.memory.freeBytes)} available`));
  if (root) {
    const pct = root.totalBytes > 0 ? (root.freeBytes / root.totalBytes) * 100 : 0;
    evidence.push(ev('disk', 'Root disk has at least 10 GiB and 15 % free', root.freeBytes >= 10 * GIB && pct >= 15, `${fmtGiB(root.freeBytes)} free (${pct.toFixed(0)} %)`));
  } else evidence.push(ev('disk', 'Root disk has at least 10 GiB and 15 % free', null, 'disk usage could not be read'));
  evidence.push(ev('ntp', 'Clock is synchronised (NTP)', ntp, ntp === null ? 'time synchronisation state is not readable here' : ntp ? 'synchronised' : 'not synchronised: SIP registrations and TLS depend on the clock'));
  const inactive = Object.entries(states).filter(([, s]) => s !== 'active').map(([n, s]) => `${n} ${s}`);
  evidence.push(ev('services', 'Core services are running', inactive.length === 0, inactive.length ? inactive.join(', ') : `${Object.keys(states).length} services active`));
  const ageMs = snap ? ctx.now().getTime() - Date.parse(snap.at) : null;
  const fresh = ageMs !== null && ageMs <= DAY_MS;
  evidence.push(ev('snapshot', 'Discovery snapshot is less than 24 hours old', fresh, snap ? `taken ${snap.at}` : 'no snapshot yet', 'snapshot'));
  const hard = evidence.filter((e) => ['cpu', 'ram', 'disk', 'ntp', 'services'].includes(e.id) && e.ok === false);
  const r = pick(
    [
      { when: hard.length > 0, status: 'failed', summary: `${hard.map((h) => h.label).join('; ')}`, fix: fix('Fix the failing items on the Server page (resize the VPS, start the services, enable time sync).', '#/server', 'runbooks/vps-bootstrap') },
      { when: !ubuntu, status: 'degraded', summary: `${os} is not the tested Ubuntu 24.04 LTS`, fix: fix('Use Ubuntu 24.04 LTS for a supported installation.', null, 'runbooks/vps-bootstrap') },
      { when: !fresh, status: 'validating', summary: 'Refresh the discovery snapshot to confirm the server facts', fix: fix('Press "Refresh (privileged)" on the Server page.', '#/server', 'runbooks/server-discovery-and-services') },
    ],
    'The server meets the requirements',
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 2 owner enrollment
export const probeOwnerEnrollment: StepProbe = async (ctx) => {
  const owner = await ctx.owner();
  if (!owner) {
    return { status: 'not_configured', summary: 'No owner account exists yet', evidence: [ev('owner', 'Owner account exists', false, 'not created')], fix: fix('Finish the first-run enrollment.', null, 'runbooks/owner-enrollment') };
  }
  const [codes, otp, keys] = await Promise.all([ctx.recoveryCodes(owner.id), ctx.sources.emailOtp(), ctx.sources.securityKeys()]);
  const totp = owner.totpEnrolledAt !== null;
  const evidence: Ev[] = [
    ev('owner', 'Owner account exists', true, 'created'),
    ev('totp', 'Authenticator (TOTP) is enrolled', totp, totp ? `enrolled ${owner.totpEnrolledAt!.toISOString()}` : 'not enrolled'),
    ev('recovery', 'At least 3 unused recovery codes', codes >= 3, `${codes} unused`),
    ev('smtp', 'SMTP is configured and a test email was sent', otp.smtpConfigured && otp.smtpVerifiedAt !== null, otp.smtpConfigured ? (otp.smtpVerifiedAt ? `verified ${otp.smtpVerifiedAt}` : 'saved but not verified: send the test email') : 'not configured'),
    ev('email_otp', 'Email one-time codes are active for every new sign-in', otp.active, otp.active ? 'active' : 'not active'),
    ev('keys', 'Security keys registered (optional)', null, `${keys} registered`),
  ];
  const r = pick(
    [
      { when: !totp, status: 'not_configured', summary: 'The authenticator is not enrolled', fix: fix('Enroll the authenticator on the Security page.', '#/security', 'runbooks/owner-enrollment') },
      { when: !otp.smtpConfigured || otp.smtpVerifiedAt === null, status: 'awaiting_external', summary: 'An SMTP account is needed for email one-time codes', fix: fix('Enter the SMTP details and send the test email, then activate email OTP.', '#/alerts', 'runbooks/email-otp') },
      { when: !otp.active, status: 'not_configured', summary: 'SMTP works but email OTP is not active yet', fix: fix('Activate email OTP on the Security page.', '#/security', 'runbooks/email-otp') },
      { when: codes < 3, status: 'degraded', summary: 'Fewer than 3 recovery codes are left', fix: fix('Regenerate and store new recovery codes.', '#/security', 'runbooks/owner-enrollment') },
    ],
    'Owner, authenticator, recovery codes and email OTP are in place',
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 3 public network
export const probePublicNetwork: StepProbe = async (ctx) => {
  const [ip, dom] = await Promise.all([ctx.publicIp(), ctx.domains()]);
  const active = await ctx.store.col<{ _id: string; value: { staging?: boolean; adminHost?: string } }>('server_settings').findOne({ _id: 'domains.active' });
  const evidence: Ev[] = [];
  const haveIp = Boolean(ip.effective);
  evidence.push(ev('public_ip', 'A public IPv4 address is known', haveIp, ip.effective ?? 'no candidate found; enter it on the Domains page'));
  const onIface = haveIp && ctx.interfaceIps().includes(ip.effective!);
  evidence.push(ev('iface', 'The address is configured on a network interface', haveIp ? onIface : null, haveIp ? (onIface ? 'present on an interface' : 'not on an interface: the VPS provider uses NAT (1:1); this is normal on many clouds') : 'unknown'));
  const okHosts = dom.hosts.filter((h) => h.enabled && h.dnsStatus === 'ok');
  evidence.push(ev('dns', 'A verified DNS name resolves to the address', okHosts.length > 0, okHosts.length ? `${okHosts.length} hostname(s) verified` : 'no verified hostname yet'));
  const prod = active?.value && active.value.staging === false;
  evidence.push(ev('inbound', 'A production certificate was issued (proves ports 80 and 443 are reachable)', Boolean(prod), prod ? `issued for ${active!.value.adminHost}` : 'no production certificate yet'));
  const r = pick(
    [
      { when: !haveIp, status: 'not_configured', summary: 'The public IPv4 address is not known', fix: fix('Enter or confirm the public IPv4 address.', '#/domains', 'runbooks/dns') },
      { when: okHosts.length === 0, status: 'validating', summary: 'The address is known; DNS is not verified yet', fix: fix('Add the DNS records and press "Check DNS".', '#/domains', 'runbooks/dns') },
      { when: !prod, status: 'validating', summary: 'DNS works; issue the production certificate to prove inbound web access', fix: fix('Issue the production certificate.', '#/domains', 'runbooks/tls') },
    ],
    'The server is reachable on its public address',
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 4 domain
export const probeDomain: StepProbe = async (ctx) => {
  const dom = await ctx.domains();
  const enabled = dom.hosts.filter((h) => h.enabled && h.fqdn);
  const ok = enabled.filter((h) => h.dnsStatus === 'ok');
  const evidence: Ev[] = [
    ev('base', 'A base domain is saved', Boolean(dom.baseDomain), dom.baseDomain ?? 'not saved'),
    ev('hosts', 'Enabled hostnames resolve correctly', enabled.length > 0 && ok.length === enabled.length, `${ok.length} of ${enabled.length} verified`),
    ...enabled.slice(0, 20).map((h) => ev(`host_${h.role}`, h.fqdn!, h.dnsStatus === 'ok', h.dnsStatus)),
  ];
  const r = pick(
    [
      { when: !dom.baseDomain || enabled.length === 0, status: 'not_configured', summary: 'No domain is planned yet', fix: fix('Save the base domain and the hostnames.', '#/domains', 'runbooks/dns') },
      { when: ok.length === 0, status: 'not_configured', summary: 'No hostname resolves to this server yet', fix: fix('Add the A records and run the DNS check.', '#/domains', 'runbooks/dns') },
      { when: ok.length < enabled.length, status: 'degraded', summary: `${ok.length} of ${enabled.length} hostnames are verified`, fix: fix('Fix the failing hostnames.', '#/domains', 'runbooks/dns') },
    ],
    'All enabled hostnames are verified',
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 5 tls
export const probeTls: StepProbe = async (ctx) => {
  const active = await ctx.store.col<{ _id: string; value: { staging?: boolean; adminHost?: string } }>('server_settings').findOne({ _id: 'domains.active' });
  const host = active?.value?.adminHost;
  if (!host) {
    return { status: 'not_configured', summary: 'No domain certificate is active', evidence: [ev('active', 'A hostname certificate is active', false, 'not activated')], fix: fix('Verify DNS, then issue the certificate.', '#/domains', 'runbooks/tls') };
  }
  const [cert, timer] = await Promise.all([ctx.servedCert(host), ctx.serviceStates(['certbot.timer'])]);
  const production = active.value.staging === false;
  const evidence: Ev[] = [
    ev('production', 'The certificate is a production Let\'s Encrypt certificate', production, production ? 'production' : 'staging (not trusted by browsers)'),
    ev('served', 'nginx serves a trusted certificate for the admin hostname', cert.present && !cert.error && cert.selfSigned === false, cert.present ? (cert.selfSigned ? 'self-signed' : `issuer ${cert.issuer ?? 'unknown'}`) : (cert.error ?? 'no certificate')),
    ev('expiry', 'At least 14 days until expiry', (cert.daysLeft ?? 0) >= 14, cert.daysLeft === undefined ? 'unknown' : `${cert.daysLeft} day(s) left`),
    ev('renewal', 'The renewal timer is active', timer['certbot.timer'] === 'active', `certbot.timer ${timer['certbot.timer'] ?? 'unknown'}`),
  ];
  const served = evidence[1]!.ok === true;
  const r = pick(
    [
      { when: !cert.present || Boolean(cert.error), status: 'failed', summary: cert.error ?? 'nginx does not serve a certificate for the admin hostname', fix: fix('Check nginx and re-issue the certificate.', '#/domains', 'runbooks/tls') },
      { when: !production, status: 'degraded', summary: 'A staging certificate is active; issue the production one', fix: fix('Issue the production certificate.', '#/domains', 'runbooks/tls') },
      { when: !served, status: 'degraded', summary: 'The served certificate is self-signed', fix: fix('Re-issue and activate the certificate.', '#/domains', 'runbooks/tls') },
      { when: (cert.daysLeft ?? 0) < 14 || timer['certbot.timer'] !== 'active', status: 'degraded', summary: 'The certificate is close to expiry or the renewal timer is not running', fix: fix('Start certbot.timer or renew now.', '#/domains', 'runbooks/tls') },
    ],
    'A trusted certificate is served and renews automatically',
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 6-8 other phases (default: module presence)
function modulePresenceProbe(collection: string, label: string, page: string, filter?: Record<string, unknown>): StepProbe {
  return async (ctx) => {
    if (!(await ctx.hasCollection(collection))) {
      return {
        status: 'not_installed',
        summary: `${label} arrives with the Network & VPN module`,
        evidence: [ev('module', `${label} module is installed`, false, 'not installed in this release')],
        fix: null,
      };
    }
    const n = await ctx.countCollection(collection, filter);
    return {
      status: n === 0 ? 'not_configured' : 'validating',
      summary: n === 0 ? `Nothing is configured in ${label}` : `${n} record(s) found; open the module to verify them`,
      evidence: [ev('records', `${label} records`, n > 0, `${n} record(s)`)],
      fix: fix(`Open ${label}.`, page),
    };
  };
}
export const probeManagementVpn = modulePresenceProbe('vpn_peers', 'Management VPN', '#/vpn', { interface_id: 'mgmt', live: true });
export const probeHardware = modulePresenceProbe('hardware_devices', 'Hardware connection', '#/hardware');
export const probeOperatorVpn = modulePresenceProbe('vpn_peers', 'Operator VPN', '#/vpn', { interface_id: 'office', live: true });

// ---------------------------------------------------------------------- 9 sip runtime
export const probeSipRuntime: StepProbe = async (ctx) => {
  const [states, ari, rt, applied] = await Promise.all([
    ctx.serviceStates(['asterisk']),
    ctx.ari(),
    ctx.runtime(),
    ctx.store.col<{ status: string; revision: number }>('config_versions').findOne({ kind: 'asterisk', status: 'applied' } as never, { sort: { revision: -1 } }),
  ]);
  const evidence: Ev[] = [
    ev('asterisk', 'Asterisk service is active', states.asterisk === 'active', states.asterisk ?? 'unknown'),
    ev('ari', 'ARI answers on loopback', ari.reachable, ari.reachable ? `Asterisk ${ari.version ?? ''}`.trim() : (ari.error ?? 'unreachable')),
    ev('runtime', 'The call runtime is connected', rt?.connected ?? false, rt ? (rt.connected ? 'connected' : (rt.lastError ?? 'not connected')) : 'call runtime is off in this process'),
    ev('revision', 'A configuration revision is applied', Boolean(applied), applied ? `revision ${applied.revision}` : 'none applied yet'),
  ];
  const r = pick(
    [
      { when: states.asterisk !== 'active' || !ari.reachable, status: 'failed', summary: 'Asterisk is not running or ARI is unreachable', fix: fix('Start Asterisk on the Server page and check the logs.', '#/server', 'runbooks/server-discovery-and-services') },
      { when: !(rt?.connected ?? false), status: 'degraded', summary: 'Asterisk runs but the call runtime is not connected', fix: fix('Check the Calls page for the runtime error.', '#/calls') },
      { when: !applied, status: 'not_configured', summary: 'No configuration revision has been applied', fix: fix('Create an endpoint or trunk and apply the configuration.', '#/sip', 'runbooks/sip-first-trunk-and-test-call') },
    ],
    'Asterisk runs, the runtime is connected and a revision is applied',
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 10 trunk and DID
export const probeTrunkDid: StepProbe = async (ctx) => {
  const trunks = await ctx.store.col<{ name: string; enabled: boolean }>('sip_trunks').find({ enabled: true }).limit(50).toArray();
  const dids = await ctx.store.col('did_numbers').countDocuments({ enabled: true });
  const evidence: Ev[] = [ev('trunk', 'At least one enabled trunk', trunks.length > 0, `${trunks.length} enabled`), ev('did', 'At least one enabled DID', dids > 0, `${dids} enabled`)];
  if (trunks.length === 0 || dids === 0) {
    return { status: 'not_configured', summary: trunks.length === 0 ? 'No trunk is configured' : 'A trunk exists but no DID is configured', evidence, fix: fix('Add the trunk and DID data you received from the operator.', '#/sip', 'runbooks/sip-first-trunk-and-test-call') };
  }
  const live = await ctx.liveEndpoints();
  const online = trunks.filter((t) => live.endpoints.some((e) => e.resource === `trunk-${t.name}` && /online|not_in_use|in_use|ringing/i.test(e.state) && !/unavailable|offline/i.test(e.state)));
  evidence.push(ev('online', 'A trunk answers (ARI endpoint state)', online.length > 0, live.reachable ? `${online.length} of ${trunks.length} online` : `ARI unreachable: ${live.error ?? ''}`));
  const r = pick(
    [{ when: online.length === 0, status: 'awaiting_external', summary: 'The trunk is configured but not online: the operator activation is pending', fix: fix('Wait for the operator activation or check the trunk data and the firewall.', '#/sip', 'runbooks/sip-first-trunk-and-test-call') }],
    `${online.length} trunk(s) online`,
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 11 applications
export const probeApplications: StepProbe = async (ctx) => {
  const apps = await ctx.store.col('applications').countDocuments({ status: 'active' });
  const endpoints = await ctx.store.col('webhook_endpoints').countDocuments({});
  const since = new Date(ctx.now().getTime() - 30 * DAY_MS);
  const delivered = await ctx.store.col('webhook_dispatches').countDocuments({ state: 'delivered', created_at: { $gte: since } }).catch(() => 0);
  const evidence: Ev[] = [
    ev('apps', 'At least one active application', apps > 0, `${apps} active`),
    ev('endpoints', 'A webhook endpoint is registered', endpoints > 0, `${endpoints} endpoint(s)`),
    ev('delivered', 'A webhook was delivered in the last 30 days', delivered > 0, `${delivered} delivered`),
  ];
  const r = pick(
    [
      { when: apps === 0, status: 'not_configured', summary: 'No application is active', fix: fix('Register an application.', '#/applications', 'runbooks/applications') },
      { when: delivered === 0, status: 'validating', summary: 'An application exists; no webhook delivery was seen yet', fix: fix('Register a webhook endpoint and send a test event.', '#/applications', 'runbooks/applications') },
    ],
    'An application receives signed webhooks',
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 12 ai and meta
export const probeAiMeta: StepProbe = async (ctx) => {
  const aiKeys = await ctx.store.col('ai_providers').countDocuments({ enabled: true, secret_id: { $type: 'string' } });
  const evidence: Ev[] = [ev('ai', 'An AI provider has an API key', aiKeys > 0, `${aiKeys} provider(s) with a key`)];
  const metaPresent = await ctx.hasCollection('meta_accounts');
  let metaReady = true;
  if (!metaPresent) evidence.push(ev('meta', 'Official Meta WhatsApp Business Calling', null, 'not installed in this release (arrives with the Meta module)'));
  else {
    const n = await ctx.countCollection('meta_accounts');
    metaReady = n > 0;
    evidence.push(ev('meta', 'Official Meta WhatsApp Business Calling account', n > 0, `${n} account(s)`));
  }
  const r = pick(
    [
      { when: aiKeys === 0, status: 'not_configured', summary: 'No AI provider key is stored', fix: fix('Enter a provider key; the system tests it with a real request.', '#/ai-providers', 'runbooks/ai-ivr') },
      { when: !metaReady, status: 'degraded', summary: 'AI is ready; the Meta account is not configured', fix: fix('Configure the Meta account when you use WhatsApp calling.', '#/whatsapp', 'runbooks/meta-whatsapp') },
    ],
    'AI provider keys are stored',
  );
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 13 mobile
export const probeMobile: StepProbe = async (ctx) => {
  const devices = await ctx.store.col('devices').countDocuments({ state: 'active' });
  const evidence: Ev[] = [
    ev('devices', 'At least one active device is registered', devices > 0, `${devices} active`),
    ev('push', 'Push delivery', null, 'Applications that own their push credentials (ADR-33) cannot be verified from here; use a real phone test.'),
  ];
  const r = pick([{ when: devices === 0, status: 'not_configured', summary: 'No mobile device is registered', fix: fix('Register a device from the mobile app or the WebRTC page.', '#/webrtc', 'runbooks/mobile-calling') }], `${devices} device(s) registered`);
  return { ...r, evidence };
};

// ---------------------------------------------------------------------- 14 production gate
export const probeProductionGate: StepProbe = async (ctx) => {
  const evidence: Ev[] = [];
  const statuses = ctx.stepStatuses;
  const required: StepId[] = ['server_readiness', 'owner_enrollment', 'public_network', 'domain', 'tls', 'sip_runtime', 'trunk_did'];
  for (const id of required) {
    const s: StepStatus | undefined = statuses[id];
    evidence.push(ev(`step_${id}`, `Required step "${id}" is ready`, s === 'ready', s ?? 'not checked'));
  }
  const diag = await ctx.sources.latestDiagnostics();
  const diagFresh = diag?.finishedAt ? ctx.now().getTime() - Date.parse(diag.finishedAt) <= DAY_MS : false;
  evidence.push(ev('diagnostics', 'A diagnostics run finished in the last 24 hours without critical failures', diagFresh && diag!.criticalFailures === 0, diag ? `${diag.criticalFailures} critical failure(s)${diagFresh ? '' : ', older than 24 hours'}` : 'no run yet'));
  const lastBackup = await ctx.store.col<{ finished_at: Date | null }>('backup_jobs').findOne({ state: 'local_ok' }, { sort: { finished_at: -1 } });
  const backupFresh = lastBackup?.finished_at ? ctx.now().getTime() - lastBackup.finished_at.getTime() <= DAY_MS : false;
  evidence.push(ev('backup', 'A backup succeeded in the last 24 hours', backupFresh, lastBackup?.finished_at ? `last ${lastBackup.finished_at.toISOString()}` : 'no backup yet'));
  const ssh = await ctx.sshEffective();
  evidence.push(ev('ssh', 'SSH password login is off', ssh.passwordAuthentication === 'no', `PasswordAuthentication ${ssh.passwordAuthentication} (${ssh.source})`));
  const otp = await ctx.sources.emailOtp();
  evidence.push(ev('email_otp', 'Email OTP is active', otp.active, otp.active ? 'active' : 'not active'));
  const drift = await ctx.sources.driftSummary();
  const driftStale = drift?.scannedAt ? ctx.now().getTime() - Date.parse(drift.scannedAt) > DAY_MS : true;
  evidence.push(ev('drift', 'No open configuration drift', drift ? !driftStale && drift.drifted + drift.missing === 0 : null, drift ? `${drift.drifted} drifted, ${drift.missing} missing${driftStale ? ' (scan older than 24 hours)' : ''}` : 'no scan yet'));
  const failing = evidence.filter((e) => e.ok === false);
  const unknown = evidence.filter((e) => e.ok === null);
  const r = pick(
    [
      { when: failing.length > 0, status: 'not_configured', summary: `${failing.length} gate item(s) are open: ${failing.map((f) => f.label).slice(0, 3).join('; ')}`, fix: fix('Work through the open items; each row names the page.', '#/diagnostics', 'runbooks/setup-wizard') },
      { when: unknown.length > 0, status: 'validating', summary: 'Some gate items have no data yet (run diagnostics and a drift scan)', fix: fix('Run the diagnostics and the drift scan.', '#/diagnostics', 'runbooks/diagnostics') },
    ],
    'Every gate item is satisfied',
  );
  return { ...r, evidence };
};

registerStepProbe('server_readiness', probeServerReadiness);
registerStepProbe('owner_enrollment', probeOwnerEnrollment);
registerStepProbe('public_network', probePublicNetwork);
registerStepProbe('domain', probeDomain);
registerStepProbe('tls', probeTls);
registerStepProbe('management_vpn', probeManagementVpn);
registerStepProbe('hardware', probeHardware);
registerStepProbe('operator_vpn', probeOperatorVpn);
registerStepProbe('sip_runtime', probeSipRuntime);
registerStepProbe('trunk_did', probeTrunkDid);
registerStepProbe('applications', probeApplications);
registerStepProbe('ai_meta', probeAiMeta);
registerStepProbe('mobile', probeMobile);
registerStepProbe('production_gate', probeProductionGate);

export type { ProbeContext };
