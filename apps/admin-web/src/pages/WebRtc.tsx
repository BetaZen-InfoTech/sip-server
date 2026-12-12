import { useState } from 'react';
import { PageHeader, Tabs } from '../ui';
import { Devices } from './webrtc/Devices';
import { Quotas } from './webrtc/Quotas';
import { RingSessions } from './webrtc/RingSessions';
import { Softphone } from './webrtc/Softphone';
import { Status } from './webrtc/Status';

type Tab = 'status' | 'devices' | 'ring' | 'quotas' | 'softphone';
const TABS: { id: Tab; label: string }[] = [
  { id: 'status', label: 'Status' },
  { id: 'devices', label: 'Devices' },
  { id: 'ring', label: 'Ring sessions' },
  { id: 'quotas', label: 'Relay quotas' },
  { id: 'softphone', label: 'Softphone (test)' },
];

export function WebRtc() {
  const [tab, setTab] = useState<Tab>('status');
  return (
    <>
      <PageHeader
        title="WebRTC & Devices"
        description="Browser and mobile calling: secure WebSocket signalling, the TURN relay, registered devices and incoming-call ring sessions."
      />
      <Tabs tabs={TABS} value={tab} onChange={setTab} label="WebRTC sections" />
      {tab === 'status' && <Status />}
      {tab === 'devices' && <Devices />}
      {tab === 'ring' && <RingSessions />}
      {tab === 'quotas' && <Quotas />}
      {tab === 'softphone' && <Softphone />}
    </>
  );
}
