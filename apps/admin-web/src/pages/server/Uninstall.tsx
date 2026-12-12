import { type UninstallPlan } from '../../api-p15';
import { CodeBlock, formatTime } from '../../ui';
import { Gate, Info, Section, useLoad } from '../ops-common';

/** Uninstall is console-only by design: a web session can never destroy the installation. */
export function Uninstall() {
  const state = useLoad<UninstallPlan>('/server/uninstall');
  return (
    <Gate state={state}>
      {(u) => (
        <div data-testid="uninstall">
          <Info tone="warn">
            Uninstalling cannot be started from this panel. It is run on the server console, keeps your data by default, and asks you to type the hostname.
          </Info>
          <Section title="Commands" hint="Where: VPS SSH (root)">
            <CodeBlock title="Preview only, changes nothing" code={u.dryRun} />
            <CodeBlock title="Uninstall, keep data" code={u.command} />
            <CodeBlock title="Uninstall and delete all data (needs a backup less than 24 hours old)" code={u.purge} />
          </Section>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Section title="Removed">
              <ul className="list-disc pl-5 text-sm text-slate-700">{u.removed.map((x) => <li key={x}>{x}</li>)}</ul>
            </Section>
            <Section title="Kept by default">
              <ul className="list-disc pl-5 text-sm text-slate-700">{u.kept.map((x) => <li key={x}>{x}</li>)}</ul>
            </Section>
          </div>
          {u.warnings.length > 0 && (
            <Section title="Warnings">
              <ul className="list-disc pl-5 text-sm text-amber-900">{u.warnings.map((x) => <li key={x}>{x}</li>)}</ul>
            </Section>
          )}
          <p className="text-sm text-slate-600" data-testid="uninstall-backup">
            {u.latestBackup ? `Latest backup: ${formatTime(u.latestBackup.finishedAt)}, ${u.latestBackup.offsite ? 'copied off the server' : 'only on this server'}.` : 'There is no successful backup yet. Create one on the Backups page first.'}
          </p>
        </div>
      )}
    </Gate>
  );
}
