import { useState } from 'react';
import { type SshView } from '../api-p15';
import { Badge, formatTime, PageHeader, Tabs } from '../ui';
import { Blocked, Gate, Info, useLoad } from './ops-common';
import { AccessLog } from './ssh/AccessLog';
import { Hardening } from './ssh/Hardening';
import { Keys } from './ssh/Keys';

type Tab = 'keys' | 'access' | 'hardening';

/** SSH keys, access log and timed-rollback hardening. */
export function Ssh() {
  const [tab, setTab] = useState<Tab>('keys');
  const state = useLoad<SshView>('/ssh', 20_000);
  return (
    <>
      <PageHeader title="SSH & root" description="Key-only SSH with a safety timer: the controller restores the old settings unless you prove a new key login works." />
      <Gate state={state}>
        {(v) => (
          <div data-testid="ssh">
            {v.source === 'unprivileged' && (
              <Blocked title="Key lists and the access log need the privileged agent" testId="ssh-blocked">
                Only the effective SSH settings can be read without root. Press "Refresh" on the Keys tab. If the agent is unavailable, see the Troubleshooting document.
              </Blocked>
            )}
            <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
              <span>Password login:</span>
              <Badge tone={v.effective.passwordAuthentication === 'no' ? 'green' : 'amber'}>{v.effective.passwordAuthentication}</Badge>
              <span>Root login:</span>
              <Badge tone={v.effective.permitRootLogin === 'yes' ? 'red' : 'green'}>{v.effective.permitRootLogin}</Badge>
              <span className="text-xs text-slate-500">{v.at ? `snapshot ${formatTime(v.at)}` : 'live, no snapshot'}</span>
            </div>
            <Tabs label="SSH" value={tab} onChange={setTab} tabs={[{ id: 'keys', label: 'Keys' }, { id: 'access', label: 'Access log' }, { id: 'hardening', label: 'Hardening' }]} />
            {tab === 'keys' && <Keys view={v} reload={state.reload} />}
            {tab === 'access' && <AccessLog view={v} />}
            {tab === 'hardening' && <Hardening view={v} reload={state.reload} />}
            {tab === 'keys' && <Info>Keep a way in that does not depend on SSH: your provider's web console. Write down how to open it before restricting SSH.</Info>}
          </div>
        )}
      </Gate>
    </>
  );
}
