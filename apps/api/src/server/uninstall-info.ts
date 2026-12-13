import type { Store } from '../database/mongo';

/** What `install.sh --uninstall` does, shown in the panel with the exact console commands (ADR-76: no web-triggered uninstall). */
export interface UninstallPlan {
  command: string;
  dryRun: string;
  purge: string;
  where: 'VPS SSH (root)';
  removed: string[];
  kept: string[];
  warnings: string[];
  latestBackup: { id: string; finishedAt: string; offsite: boolean } | null;
}

// Must list exactly what do_uninstall in install.sh removes (units, the default nginx site, the logrotate and journald drop-ins, the helper, /opt/betazen-sip).
export const UNINSTALL_REMOVED = [
  'betazen-api, betazen-agent, betazen-backup and betazen-drift systemd units (stopped, disabled, deleted)',
  'The privileged helper and the BetaZen default nginx site (only files carrying the BetaZen marker; nginx is reloaded only when nginx -t passes)',
  'The logrotate and journald drop-ins written by BetaZen',
  'The application files in /opt/betazen-sip',
];
export const UNINSTALL_KEPT = [
  'MongoDB data (a local mongod is stopped and disabled, the data stays; a remote database is never touched)',
  '/etc/betazen-sip (master key and env files: needed to read data and backups)',
  '/var/lib/betazen-sip, /var/lib/betazen-backups, /var/lib/betazen-ops, recordings (/var/spool/asterisk/recording and /var/lib/betazen-recordings), CDR files, prompts and logs',
  'The SSH hardening drop-in (removing it could silently re-enable password login)',
  'Firewall rules (ufw), the fail2ban jail, coturn and Asterisk configuration, other nginx snippets, the agent sudoers entry and the betazen-sip console command: remove these by hand if you want them gone (Asterisk, coturn and nginx services are not stopped)',
  'WireGuard configuration and system packages',
];

export class UninstallInfoService {
  constructor(
    private readonly store: Store,
    private readonly now: () => Date,
  ) {}

  async view(): Promise<UninstallPlan> {
    const latest = await this.store
      .col<{ _id: string; state: string; finished_at: Date | null; offsite?: { state?: string } }>('backup_jobs')
      .findOne({ state: 'local_ok' }, { sort: { finished_at: -1 } });
    const finished = latest?.finished_at ?? null;
    const warnings: string[] = [];
    if (!latest || !finished) warnings.push('There is no completed backup. Create one (Backups page) before uninstalling; --purge-data refuses to run without a backup from the last 24 hours.');
    else if (this.now().getTime() - finished.getTime() > 24 * 3_600_000) warnings.push('The latest backup is older than 24 hours.');
    if (latest && latest.offsite?.state !== 'uploaded') warnings.push('The latest backup has no off-site copy; the local copies stay on this server unless you purge data.');
    warnings.push('Uninstalling never runs from the web panel. Open a root shell on the server (SSH or the provider console) and run the commands below.');
    return {
      command: 'sudo bash install.sh --uninstall',
      dryRun: 'sudo bash install.sh --uninstall --dry-run',
      purge: 'sudo bash install.sh --uninstall --purge-data',
      where: 'VPS SSH (root)',
      removed: UNINSTALL_REMOVED,
      kept: UNINSTALL_KEPT,
      warnings,
      latestBackup: latest && finished ? { id: latest._id, finishedAt: finished.toISOString(), offsite: latest.offsite?.state === 'uploaded' } : null,
    };
  }
}
