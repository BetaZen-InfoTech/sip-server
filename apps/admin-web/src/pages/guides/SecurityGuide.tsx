import type { ReactNode } from 'react';
import { Badge } from '../../ui';

function H({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-6 font-medium first:mt-0">{children}</h3>;
}
function Steps({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">{children}</ol>;
}
function Note({ tone = 'info', children }: { tone?: 'info' | 'warn'; children: ReactNode }) {
  return <div className={`my-3 rounded-lg p-3 text-sm ${tone === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-sky-50 text-sky-900'}`}>{children}</div>;
}
function Item({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="mb-2 rounded-lg border border-slate-200 p-3 text-sm">
      <summary className="cursor-pointer font-medium">{title}</summary>
      <div className="mt-2 text-slate-700">{children}</div>
    </details>
  );
}

/**
 * Owner guide for the Phase 13 hardening: what is protected, what only the owner can decide, and how to test the server.
 * Text only, no server data. Kept consistent with docs/SECURITY.md (sections 10 to 15) and docs/TESTING.md.
 */
export function SecurityGuide() {
  return (
    <div data-testid="guide-security">
      <H>What is protected for you</H>
      <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li>
          <strong>WebRTC sign-in</strong>: the secure WebSocket (<span className="font-mono">/rtc/ws</span>) only accepts a visitor who holds a one-time ticket that your own panel or an authorised application requested seconds earlier.
          Strangers can no longer try SIP passwords there. Desk phones cannot be used over that path at all.
        </li>
        <li>
          <strong>TURN relay</strong>: every application and voice account has an hourly limit for relay credentials, and each credential has a bandwidth cap. The relay can only reach the RTP ports Asterisk really uses.
        </li>
        <li>
          <strong>SIP fraud</strong>: premium and satellite number ranges are refused, international calls are blocked unless you allow the country, every phone has a calls-per-second and a concurrent-call limit, and an address that keeps failing to register is banned on the SIP ports.
        </li>
        <li>
          <strong>Applications</strong>: disabling an application also switches off its SIP accounts and ends its calls. Enabling it restores exactly those. Accounts without an owner are flagged and switched off, never deleted.
        </li>
        <li>
          <strong>Backups and AI</strong>: backups carry a signature that proves they are yours, are held until they are copied off-site, and include the IVR prompt audio. AI services have circuit breakers, and AI agents can only speak a disclosure that you approved.
        </li>
      </ul>

      <H>What only you can do</H>
      <Steps>
        <li>
          <strong>Approve an AI disclosure text.</strong> Open <a className="text-sky-700 underline" href="#/ai-agents">AI agents</a> &gt; Disclosure templates. The installed template is a draft: read it, adapt it to your law and your languages, then approve it. Applications cannot use their own wording.
          This is not legal advice.
        </li>
        <li>
          <strong>Set spend caps.</strong> In SIP security &gt; Spend, enter a daily cap in your billing currency. Caps need a cost rate card for the trunk (<a className="text-sky-700 underline" href="#/billing">Billing</a>); without one the page shows BLOCKED and the cap stays off.
          A destination without a cost rule is refused while a cap is on (you can change that).
        </li>
        <li>
          <strong>Choose the destination policy.</strong> SIP security &gt; Destinations: your home country, whether other countries are blocked or allow-listed, and your own blocked prefixes. An upgrade keeps the countries your phones could already call.
        </li>
        <li>
          <strong>Add your carrier to the ban ignore list</strong> if the carrier registers or sends calls from addresses the page does not already list (trunk addresses are added automatically). SIP security &gt; Bans.
        </li>
        <li>
          <strong>Review bans and orphan accounts</strong> now and then: unban a phone that was typed wrongly, delete an orphan after you checked it (it needs a typed phrase).
        </li>
        <li>
          <strong>Run the checks on your development server</strong> (never on a production server of another product): the security test suite, the dependency audit and the load scripts. See the steps below.
        </li>
      </Steps>
      <Note tone="warn">
        If you run <strong>direct dialplan mode</strong> (call runtime off), the premium blocking, call rate and spend caps are <strong>not</strong> enforced. Only the dialplan concurrent-call limit and the removal of blocked prefixes apply. The SIP security page says so.
      </Note>

      <H>If something stops working</H>
      <Item title="WebRTC phone says the secure WebSocket refused the connection">
        The ticket is valid for 60 seconds and works once. Press Reconnect in the softphone, or let your application request a new ticket. Ten wrong tickets from one address lock that address out for 15 minutes.
      </Item>
      <Item title="A desk phone cannot register">
        Check SIP security &gt; Bans for its address and remove the ban. If it registers over WebSocket it is not allowed: only endpoints marked WebRTC may use that path.
      </Item>
      <Item title="A call is refused with fraud_blocked or spend_cap">
        The destination, the call rate or a daily cap was reached. SIP security shows the reason, the phone and the time (never the full number). Raise the limit if the use is legitimate.
      </Item>
      <Item title="Backups are growing">
        A backup that is not yet copied off-site is held and not pruned. Enter off-site storage on the Backups page, or release the hold yourself after downloading it.
      </Item>
      <Item title="An AI agent will not start">
        Its disclosure is not approved, or a provider circuit is open after repeated failures. The AI pages show which. It closes again by itself after a short cool-down.
      </Item>

      <H>Testing your server</H>
      <p className="text-sm text-slate-700">
        These are run by you or your administrator, on a terminal of a <strong>development</strong> server. Results are noted in TESTING.md; nothing is called verified until it has been measured.
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-700">
        <li>
          Security tests (code): <span className="font-mono">npm test -w @betazen/api -- test/security</span>. They fail when a new route is not guarded.
        </li>
        <li>
          Dependency audit (needs internet): <span className="font-mono">bash scripts/security/npm-audit.sh</span>. Accepted advisories are listed with a reason and an expiry date in docs/security/npm-audit-exceptions.json.
        </li>
        <li>
          Load tests: <span className="font-mono">scripts/perf/api-load.mjs</span>, <span className="font-mono">scripts/perf/ws-upgrade-load.mjs</span> and the SIPp scenarios in <span className="font-mono">scripts/perf/sipp</span>. They refuse any target that
          is not confirmed with <span className="font-mono">BZ_PERF_ACK=dev-server-only</span>. Add the load machine to the SIP firewall and to the ban ignore list for the run, and remove both afterwards.
        </li>
      </ul>

      <H>Status</H>
      <div className="flex flex-wrap gap-2 text-sm">
        <Badge tone="green">Implemented</Badge>
        <span className="text-slate-600">tickets, quotas, fraud checks, bans, suspension, backup signatures, AI breakers</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2 text-sm">
        <Badge tone="amber">Needs you</Badge>
        <span className="text-slate-600">disclosure approval, spend caps and cost rate cards, carrier ignore list, load test results</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2 text-sm">
        <Badge tone="gray">Not verified</Badge>
        <span className="text-slate-600">the live server checks listed in TESTING.md have not been run yet</span>
      </div>
    </div>
  );
}
