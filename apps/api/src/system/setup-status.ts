import type { AppContext } from '../app-context';
import { ariStatus, managedServices, serviceStates, servedCertInfo, sshHardening, tlsCertInfo } from './system-info';

/**
 * Setup Center checklist (UI-04). Every item is derived from evidence the API can observe right
 * now; nothing is marked done from a stored flag alone.
 */
/** `optional`: a module the owner has not set up and does not need for the controller to work. */
export type SetupItemStatus = 'done' | 'action_required' | 'warning' | 'not_available' | 'optional';

export interface SetupItem {
  id: string;
  group: 'security' | 'platform' | 'telephony' | 'integrations';
  title: string;
  status: SetupItemStatus;
  evidence: string;
  /** What the owner should do next (shown when not done). */
  action?: string;
}

export async function setupStatus(ctx: AppContext, ownerId: string): Promise<SetupItem[]> {
  const items: SetupItem[] = [];
  const owner = await ctx.auth.ownerProfile();
  const enrolledAt = owner && owner.id === ownerId ? owner.totpEnrolledAt : null;
  const recovery = await ctx.auth.remainingRecoveryCodes(ownerId);
  const emailOtp = await ctx.auth.isEmailOtpActive();

  items.push({
    id: 'owner.mfa',
    group: 'security',
    title: 'Owner account with authenticator (TOTP)',
    status: enrolledAt ? 'done' : 'action_required',
    evidence: enrolledAt ? `enrolled ${new Date(enrolledAt).toISOString()}` : 'no authenticator enrolled',
  });
  items.push({
    id: 'owner.recovery_codes',
    group: 'security',
    title: 'Offline recovery codes',
    status: recovery >= 3 ? 'done' : 'warning',
    evidence: `${recovery} unused recovery codes`,
    action: recovery >= 3 ? undefined : 'Regenerate recovery codes and store them offline.',
  });
  items.push({
    id: 'smtp.email_otp',
    group: 'security',
    title: 'Email OTP (SMTP) for login',
    status: emailOtp ? 'done' : 'action_required',
    evidence: emailOtp ? 'email OTP active' : 'SMTP not configured; sign-in uses a one-time console token instead',
    action: emailOtp ? undefined : 'Configure SMTP (Alerts page), send a test email, then activate email OTP on the Security page.',
  });

  // The certificate that is actually served. With an active domain, Let's Encrypt replaces the installer's self-signed
  // file for the hostname, so the file would keep reporting "self-signed" although browsers see a trusted certificate.
  const activeDomains = await ctx.store.col<{ _id: string; value: { adminHost?: string; staging?: boolean } }>('server_settings').findOne({ _id: 'domains.active' });
  const activeHost = activeDomains?.value?.adminHost;
  let tls = tlsCertInfo(ctx.config.BETAZEN_TLS_CERT_FILE, ctx.now());
  let tlsSource = 'installer certificate file';
  if (activeHost) {
    const served = await servedCertInfo(activeHost, ctx.now());
    if (served.present && !served.error) {
      tls = served;
      tlsSource = `served for ${activeHost}`;
    }
  }
  items.push({
    id: 'tls.certificate',
    group: 'security',
    title: 'Trusted HTTPS certificate',
    status: !tls.present || tls.error ? 'action_required' : tls.selfSigned ? 'warning' : (tls.daysLeft ?? 0) < 14 ? 'warning' : 'done',
    evidence: !tls.present
      ? 'no certificate file found'
      : tls.error
        ? tls.error
        : `${tls.selfSigned ? 'self-signed' : `issued by ${tls.issuer}`}, expires in ${tls.daysLeft} days (${tlsSource})`,
    action: tls.selfSigned ? 'Point a domain at this server; a trusted certificate is issued once DNS is verified.' : undefined,
  });

  const ssh = sshHardening();
  const sshDone = ssh.readable && ssh.passwordAuthentication === 'no' && ssh.permitRootLogin !== 'yes';
  items.push({
    id: 'ssh.hardening',
    group: 'security',
    title: 'SSH: key-only login',
    status: !ssh.readable ? 'not_available' : sshDone ? 'done' : ssh.unreadableFiles ? 'warning' : 'action_required',
    evidence: !ssh.readable
      ? 'sshd configuration not readable on this host'
      : ssh.unreadableFiles
        ? `cannot be verified: ${ssh.unreadableFiles.join(', ')} is readable by root only and may allow password login`
        : `PasswordAuthentication ${ssh.passwordAuthentication}, PermitRootLogin ${ssh.permitRootLogin}`,
    action: sshDone ? undefined : 'Add your SSH public key, then disable password login.',
  });

  // WebRTC sign-in tickets: after an upgrade they start in monitor mode and switch to enforce by themselves when the window ends.
  const ws = await ctx.wsTickets.view();
  items.push({
    id: 'security.ws_tickets',
    group: 'security',
    title: 'WebRTC WebSocket tickets enforced',
    status: ws.effectiveMode === 'enforce' ? 'done' : 'warning',
    evidence:
      ws.effectiveMode === 'enforce'
        ? 'every WebSocket connection needs a valid ticket'
        : `monitor mode until ${ws.monitorUntil}: connections without a ticket are let through and counted (${ws.counters.unticketed} since the API started)`,
    action:
      ws.effectiveMode === 'enforce'
        ? undefined
        : 'Update your apps to request a ticket before they connect. Enforcement starts by itself at the end of the window; switch to Enforce under SIP security > WebSocket access once no connection arrives without one.',
  });

  const audit = await ctx.audit.verifyChain();
  items.push({
    id: 'audit.chain',
    group: 'security',
    title: 'Tamper-evident audit log',
    status: audit.ok ? 'done' : 'action_required',
    evidence: audit.ok ? `${audit.checked} entries, hash chain intact` : `chain broken at entry ${audit.brokenAtId}`,
  });

  const db = await ctx.store.info().catch(() => null);
  items.push({
    id: 'platform.database',
    group: 'platform',
    title: `MongoDB (${ctx.config.BETAZEN_MONGODB_MODE === 'local' ? 'local, loopback only' : 'remote'})`,
    status: !db ? 'action_required' : db.transactions ? 'done' : 'action_required',
    evidence: !db
      ? 'database not reachable'
      : `MongoDB ${db.version}, ${db.replicaSet ? `replica set ${db.replicaSet}` : db.sharded ? 'sharded cluster' : 'standalone (no transactions)'}${ctx.config.BETAZEN_MONGODB_MODE === 'remote' ? `, ${db.tls ? 'TLS' : 'no TLS'}` : ''}`,
    action: db && !db.transactions ? 'MongoDB must be a replica set (transactions are required).' : undefined,
  });

  const services = await serviceStates(managedServices(ctx.config));
  const down = Object.entries(services).filter(([, s]) => s !== 'active');
  items.push({
    id: 'platform.services',
    group: 'platform',
    title: 'Core services running',
    status: down.length === 0 ? 'done' : down.every(([, s]) => s === 'unknown') ? 'not_available' : 'action_required',
    evidence: Object.entries(services)
      .map(([n, s]) => `${n}: ${s}`)
      .join(', '),
  });

  const ari = await ariStatus(ctx.config.BETAZEN_RUNTIME_ENV_FILE);
  items.push({
    id: 'telephony.asterisk',
    group: 'telephony',
    title: 'Asterisk call engine (ARI)',
    status: ari.reachable ? 'done' : 'action_required',
    evidence: ari.reachable ? `Asterisk ${ari.version ?? ''} reachable, ${ari.activeChannels ?? 0} active channels` : (ari.error ?? 'unreachable'),
  });

  const domains = await ctx.domains.overview();
  const enabledHosts = domains.hosts.filter((h) => h.enabled && h.configured);
  const okHosts = enabledHosts.filter((h) => h.dnsStatus === 'ok');
  items.push({
    id: 'platform.domains',
    group: 'platform',
    title: 'Domains & DNS (DNS only, no proxy)',
    status: !domains.baseDomain ? 'action_required' : okHosts.length === enabledHosts.length ? 'done' : 'warning',
    evidence: !domains.baseDomain
      ? 'no base domain saved'
      : `${domains.baseDomain}: ${okHosts.length}/${enabledHosts.length} hostnames point here${domains.lastCheckedAt ? ` (checked ${domains.lastCheckedAt})` : ' (not checked yet)'}`,
    action: !domains.baseDomain
      ? 'Open Domains & SSL, enter your domain and create the A records shown there.'
      : okHosts.length === enabledHosts.length
        ? undefined
        : 'Create the missing A records (grey cloud on Cloudflare) and run the DNS check again.',
  });

  const apps = await ctx.apps.list();
  const live = apps.filter((a) => a.status === 'active');
  items.push({
    id: 'integrations.applications',
    group: 'integrations',
    title: 'Applications (Bizenly, WAapi, custom) with API credentials',
    status: live.length ? 'done' : apps.length ? 'warning' : 'action_required',
    evidence: apps.length ? apps.map((a) => `${a.name} (${a.kind}): ${a.status}`).join(', ') : 'no applications registered',
    action: live.length ? undefined : 'Open Applications, register your app, create a credential, test the webhook and activate it.',
  });

  // WebRTC (WSS signalling + TURN): done only when installed, enabled and every real probe passed.
  const rtc = await ctx.rtc.status();
  const probes = [rtc.probes.stun, rtc.probes.turnAllocate, rtc.probes.asteriskWs, rtc.probes.nginxWss];
  const probed = rtc.probes.at !== null;
  const failedProbes = probes.filter((p) => p.ok === false).length;
  const allOk = probed && probes.every((p) => p.ok === true);
  items.push({
    id: 'telephony.webrtc',
    group: 'telephony',
    title: 'WebRTC calling (WSS + TURN)',
    status: rtc.natUnsupported ? 'not_available' : !rtc.installed ? 'action_required' : !rtc.enabled ? 'warning' : allOk ? 'done' : 'warning',
    evidence: rtc.natUnsupported
      ? 'not supported on this server: its public IPv4 address is not on a network interface (1:1 NAT)'
      : !rtc.installed
        ? 'WebRTC is not installed (re-run the installer)'
        : !rtc.enabled
          ? 'installed but disabled'
          : !probed
            ? `installed; checks have not been run (${rtc.asterisk.webrtcEndpoints} WebRTC endpoint(s))`
            : allOk
              ? `all 4 checks passed (${rtc.probes.at}); ${rtc.asterisk.webrtcEndpoints} WebRTC endpoint(s)`
              : `${failedProbes} of 4 checks failed (${rtc.probes.at})`,
    action: rtc.natUnsupported ? undefined : !rtc.installed ? 'Re-run the installer: it installs coturn and the WSS route.' : !rtc.enabled ? 'Enable WebRTC under WebRTC & Devices.' : allOk ? undefined : 'Open WebRTC & Devices and run the checks.',
  });

  // Operator trunks, the site VPN, WhatsApp calling and AI: what is configured right now. Configured is not the same as
  // carrying calls, so the evidence says where the live state is shown.
  const trunks = await ctx.store
    .col<{ _id: string; operator: string; enabled: boolean }>('sip_trunks')
    .find({ operator: { $ne: 'meta' } }, { projection: { operator: 1, enabled: 1 } })
    .toArray();
  const trunksOn = trunks.filter((t) => t.enabled).length;
  items.push({
    id: 'telephony.trunks',
    group: 'telephony',
    title: 'Operator SIP trunks (Jio / Airtel / Vi / BSNL)',
    status: trunksOn ? 'done' : trunks.length ? 'warning' : 'action_required',
    evidence: trunks.length ? `${trunks.length} trunk(s) configured, ${trunksOn} enabled (registration and reachability: SIP > Trunks)` : 'no operator trunk configured',
    action: trunksOn ? undefined : trunks.length ? 'Enable a trunk under SIP > Trunks and apply the configuration.' : 'Add the trunk from your operator handoff sheet under SIP > Trunks. The operator must provision their side first.',
  });

  const wg = await ctx.store.col<{ _id: string; state: string }>('vpn_interfaces' as never).find({}, { projection: { state: 1 } }).toArray();
  const wgActiveIds = wg.filter((i) => i.state === 'active').map((i) => i._id);
  const wgActive = wgActiveIds.length;
  // Only peers of an active interface carry traffic; a disabled interface is the owner's choice, not a half-done setup.
  const peers = wgActive ? await ctx.store.col<{ _id: string; state: string; interface_id: string }>('vpn_peers' as never).countDocuments({ state: 'active', interface_id: { $in: wgActiveIds } }) : 0;
  const wgSaved = wg.some((i) => i.state !== 'not_configured' && i.state !== 'disabled');
  items.push({
    id: 'telephony.vpn',
    group: 'telephony',
    title: 'MikroTik / WireGuard site link',
    status: wgActive && peers ? 'done' : wgSaved ? 'warning' : 'optional',
    evidence: wgActive ? `${wgActive} WireGuard interface(s) active, ${peers} active peer(s)` : wgSaved ? 'a WireGuard interface is saved but not active' : wg.length ? 'the WireGuard interface is disabled' : 'no WireGuard interface configured',
    action: wgActive && peers ? undefined : 'Open Network & VPN: create the interface, add a peer for your router or device, then apply and confirm.',
  });

  const wa = await ctx.store.col<{ _id: string; state: string }>('meta_connections' as never).find({}, { projection: { state: 1 } }).toArray();
  const waActive = wa.filter((c) => c.state === 'active').length;
  items.push({
    id: 'integrations.whatsapp',
    group: 'integrations',
    title: 'WhatsApp Business calling (Meta SIP media)',
    status: waActive ? 'done' : wa.length ? 'warning' : 'optional',
    evidence: wa.length ? `${wa.length} connection(s), ${waActive} active` : 'no WhatsApp connection configured',
    action: waActive ? undefined : 'Open WhatsApp calling and follow the wizard. It needs a Meta business account that is eligible for calling.',
  });

  const ai = await ctx.store.col<{ _id: string; status: string; enabled: boolean }>('ai_providers' as never).find({}, { projection: { status: 1, enabled: 1 } }).toArray();
  const aiOk = ai.filter((p) => p.enabled && p.status === 'ok').length;
  items.push({
    id: 'integrations.ai',
    group: 'integrations',
    title: 'AI voice agent (provider keys)',
    status: aiOk ? 'done' : ai.some((p) => p.enabled) ? 'warning' : 'optional',
    evidence: ai.length ? `${ai.length} provider(s) saved, ${aiOk} tested and working` : 'no AI provider configured',
    action: aiOk ? undefined : 'Open AI & IVR > Providers, store a provider key and run its test.',
  });
  return items;
}
