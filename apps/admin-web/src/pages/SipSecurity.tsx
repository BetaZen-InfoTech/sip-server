import { useState } from 'react';
import { PageHeader, Tabs } from '../ui';
import { Bans } from './security/Bans';
import { Destinations } from './security/Destinations';
import { Limits } from './security/Limits';
import { Orphans } from './security/Orphans';
import { Overview } from './security/Overview';
import { Spend } from './security/Spend';
import { WsAccess } from './security/WsAccess';

type Tab = 'overview' | 'destinations' | 'limits' | 'spend' | 'bans' | 'ws' | 'orphans';
const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'destinations', label: 'Destinations' },
  { id: 'limits', label: 'Call limits' },
  { id: 'spend', label: 'Spend caps' },
  { id: 'bans', label: 'Address bans' },
  { id: 'ws', label: 'WebSocket access' },
  { id: 'orphans', label: 'Orphan endpoints' },
];

/** Phase 13 (ADR-59, 61..63): SIP fraud protection and scan blocking. */
export function SipSecurity() {
  const [tab, setTab] = useState<Tab>('overview');
  return (
    <>
      <PageHeader title="SIP security" description="Toll-fraud protection for outbound calls, automatic bans of scanning addresses, spend caps and WebSocket access control." />
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="SIP security sections" />
      {tab === 'overview' && <Overview />}
      {tab === 'destinations' && <Destinations />}
      {tab === 'limits' && <Limits />}
      {tab === 'spend' && <Spend />}
      {tab === 'bans' && <Bans />}
      {tab === 'ws' && <WsAccess />}
      {tab === 'orphans' && <Orphans />}
    </>
  );
}
