import { useState } from 'react';
import { PageHeader, Tabs } from '../ui';
import { Overview } from './server/Overview';
import { Ports } from './server/Ports';
import { Processes } from './server/Processes';
import { Reboot } from './server/Reboot';
import { Services } from './server/Services';
import { Uninstall } from './server/Uninstall';

type Tab = 'overview' | 'services' | 'ports' | 'processes' | 'reboot' | 'uninstall';
const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'services', label: 'Services' },
  { id: 'ports', label: 'Listening ports' },
  { id: 'processes', label: 'Processes' },
  { id: 'reboot', label: 'Reboot' },
  { id: 'uninstall', label: 'Uninstall' },
];

export function Server() {
  const [tab, setTab] = useState<Tab>('overview');
  return (
    <>
      <PageHeader title="Server" description="This server's hardware, time, services, open ports and restarts. Privileged changes run through the restricted agent." />
      <Tabs label="Server" tabs={TABS} value={tab} onChange={setTab} />
      {tab === 'overview' && <Overview />}
      {tab === 'services' && <Services />}
      {tab === 'ports' && <Ports />}
      {tab === 'processes' && <Processes />}
      {tab === 'reboot' && <Reboot />}
      {tab === 'uninstall' && <Uninstall />}
    </>
  );
}
