import type { ReactNode } from 'react';
import { CodeBlock } from '../ui';

/** Phase 12 integration guides (backups, updates, disaster recovery, monitoring, billing). Kept consistent with docs/BACKUP_RESTORE.md, DEPLOYMENT.md and MONITORING.md. */

export const OPS_GUIDES = [
  { id: 'backups', title: 'Backups and restore' },
  { id: 'updates', title: 'Updates' },
  { id: 'recovery', title: 'Disaster recovery' },
  { id: 'monitoring', title: 'Monitoring and alerts' },
  { id: 'billing', title: 'Billing' },
] as const;
export type OpsGuideId = (typeof OPS_GUIDES)[number]['id'];
export const isOpsGuide = (id: string): id is OpsGuideId => OPS_GUIDES.some((g) => g.id === id);

function Steps({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">{children}</ol>;
}
function H({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 mt-6 font-medium first:mt-0">{children}</h3>;
}
function Note({ tone = 'info', children }: { tone?: 'info' | 'warn'; children: ReactNode }) {
  return <div className={`my-3 rounded-lg p-3 text-sm ${tone === 'warn' ? 'bg-amber-50 text-amber-900' : 'bg-sky-50 text-sky-900'}`}>{children}</div>;
}

export function OpsGuide({ id }: { id: OpsGuideId }) {
  switch (id) {
    case 'backups':
      return (
        <>
          <H>What a backup contains</H>
          <p className="text-sm text-slate-700">The MongoDB database, the controller's keys and environment files, the generated Asterisk configuration with its kept revisions and, if you tick it, the recordings. It never contains root-only secrets (database root credentials, TLS private keys, SSH and WireGuard keys): the installer creates them again on a new server.</p>
          <H>Set it up once</H>
          <Steps>
            <li>Backups &gt; Encryption keys: set an owner passphrase (16 or more characters). Without it a lost server means unreadable backups. The passphrase is never stored; download the recovery kit and keep both away from the server.</li>
            <li>Backups &gt; Off-site: enter an S3-compatible bucket and keys. Until you do, this is shown as BLOCKED and backups exist only on this server.</li>
            <li>Backups &gt; Schedule and retention: choose a daily time (UTC) and how many backups to keep.</li>
            <li>Press "Back up now", then "Verify" on the result. A verification restores into a scratch database, compares the counts and drops it.</li>
          </Steps>
          <H>Restoring</H>
          <Steps>
            <li>Backups &gt; Restore on a backup. Pick what to restore (database first), set how long to wait for calls to end, type the confirmation and verify again.</li>
            <li>The API stops, a pre-restore snapshot is taken, data is replaced, migrations run and the API starts. If any step fails the snapshot is put back automatically.</li>
          </Steps>
          <Note tone="warn">Recovery time and recovery point are not claimed: measure them by running a restore drill on your own data volume.</Note>
          <CodeBlock title="open a backup by hand on any machine with age (after rebuilding your key from the recovery kit)" code={'node scripts/recovery/derive-backup-identity.mjs recovery-kit.json > key.txt\nage -d -i key.txt bk-YYYYMMDDTHHMMSSZ-xxxxxx.tar.age | tar -tv'} />
        </>
      );
    case 'updates':
      return (
        <>
          <H>How updates are protected</H>
          <p className="text-sm text-slate-700">Releases are signed with an Ed25519 key that you hold. The server only trusts one public key, which is pinned from the server console (never from this panel). The controller verifies the signature, and the privileged helper verifies it again before anything is applied.</p>
          <Steps>
            <li>On the server run <code>sudo bash install.sh --release-key=/path/to/release-signing.pub</code> once. Until then the Update Center shows BLOCKED.</li>
            <li>Update Center &gt; set the release address (https) or copy the signed files into the server inbox, then "Check".</li>
            <li>Read the changelog, the migrations and the rollback notes. Press "Upgrade", type the confirmation and verify.</li>
            <li>The controller takes a pre-upgrade backup, drains calls, applies the release, checks health and, if the check fails, switches back by itself.</li>
          </Steps>
          <Note>Rolling back the code alone is allowed only when the newer release applied no database migration that the old code does not know. Otherwise the rollback restores the pre-upgrade backup, and data created after the upgrade is lost.</Note>
          <H>Upgrade from the server console with one command</H>
          <p className="text-sm text-slate-700">Releases are also published on GitHub. The command below, run as root on the server, downloads the newest release, checks it (signature when the release is signed, size and SHA-256 always) and runs its installer. Data is kept, and an older release than the installed one is refused. A server with a pinned release key refuses a release that is not signed.</p>
          <CodeBlock title="VPS SSH (root): install or upgrade" code={'curl -fsSL https://raw.githubusercontent.com/BetaZen-InfoTech/sip-server/main/install.sh | sudo bash'} />
          <Note>The Update Center on this page does not read GitHub Releases yet: it needs a release address in its own layout (DEPLOYMENT.md, section 13). Add <code>-s -- --detach</code> after <code>bash</code> to keep the upgrade running when the SSH session drops.</Note>
        </>
      );
    case 'recovery':
      return (
        <>
          <H>If the server is lost</H>
          <Steps>
            <li>Order a fresh Ubuntu 24.04 VPS and run the installer.</li>
            <li>Put your encrypted backup on the new server (fetch it from off-site storage, or copy the .tar.age and .meta.json files into /var/lib/betazen-backups/).</li>
            <li>Restore with your owner passphrase; include the master key scope for a backup made on another server.</li>
            <li>Re-issue the TLS certificates, re-enter SMTP and off-site secrets if the master key was not restored, then repeat the test calls.</li>
          </Steps>
          <Note tone="warn">Network and VPN changes cannot be rolled back from the panel until the Network Planner exists. Use the provider console.</Note>
          <p className="mt-3 text-sm text-slate-700">The Recovery Center lists what is ready today, with a runbook for each item.</p>
        </>
      );
    case 'monitoring':
      return (
        <>
          <H>What is measured</H>
          <p className="text-sm text-slate-700">The controller samples host load, memory, disks, services, Asterisk, trunks, call counts, media quality (RTCP jitter, loss, round trip), webhooks, certificates and backups every 15 seconds. A source it cannot read is shown as "not measured", never as zero.</p>
          <H>Alerts by email</H>
          <Steps>
            <li>Alerts &gt; Notifications &gt; SMTP account: host, port 465 or 587 (TLS is required), user, password, sender. Send a test email.</li>
            <li>Set the recipient, quiet hours and the hourly cap. Critical alerts may bypass quiet hours.</li>
            <li>Adjust rule thresholds under Alerts &gt; Rules. Rules are built in; only thresholds and timing change.</li>
          </Steps>
          <CodeBlock title="Prometheus metrics (loopback only, on the server)" code="curl http://127.0.0.1:9464/metrics" />
          <Note>Until SMTP is configured, alerts are recorded as "blocked smtp" and still listed in the panel.</Note>
        </>
      );
    case 'billing':
      return (
        <>
          <H>How billing works</H>
          <p className="text-sm text-slate-700">Every call leg, DID and recording day becomes a usage record. Trunk legs are confirmed by the operator CDR. Records are rated against rate cards that you enter; no rate is pre-filled, and usage without a matching card stays "unrated".</p>
          <Steps>
            <li>Billing &gt; Rate cards: create a cost card per trunk (the operator's tariff) and a price card per application (your tariff). Activate each; active cards are frozen and never apply to the past.</li>
            <li>Check Billing &gt; Usage and Ledger after some calls. Unrated or provisional records show what is missing.</li>
            <li>After a month ends, preview and issue a usage statement per application. Statements are not tax invoices.</li>
            <li>Reconciliation compares the computed cost with the operator's statement you enter.</li>
          </Steps>
        </>
      );
  }
}
