import { useState } from 'react';
import { api, listOf, type AppPolicy, type VoiceAccount } from '../../../api';
import { Badge, Tabs } from '../../../ui';
import { Tenants } from '../../applications/Tenants';
import { VoiceAccounts } from '../../applications/VoiceAccounts';
import { useResource } from '../../applications/hooks';
import { SectionHeader } from '../common';
import type { SectionProps } from '../types';

type Tab = 'accounts' | 'tenants';

/** Voice accounts (SIP/WebRTC users) and tenants (one per workstation) of the application. */
export default function VoiceAccountsSection({ appId, app }: SectionProps) {
  const [tab, setTab] = useState<Tab>('accounts');
  const accounts = useResource(async () => listOf<VoiceAccount>(await api('GET', `/applications/${appId}/voice-accounts`), 'voiceAccounts'), [appId, tab]);
  const policy = useResource(async () => (await api<{ policy: AppPolicy }>('GET', `/applications/${appId}/policy`)).policy, [appId]);
  const list = accounts.data ?? [];
  const count = (s: VoiceAccount['state']) => list.filter((a) => a.state === s).length;

  return (
    <div data-testid="bizenly-voice-accounts">
      <SectionHeader
        title="Voice accounts"
        help={
          <>
            <p>
              A voice account is one SIP user (and optionally a WebRTC user) that belongs to a tenant. Bizenly creates one tenant per workstation; the voice accounts of that tenant are the people who can place and receive calls. SIP
              passwords are shown once, when an account is created or its password is rotated.
            </p>
            <p>
              <Badge tone="amber">pending apply</Badge> means the account is saved but Asterisk has not loaded it yet (the configuration is applied by the controller shortly after). <Badge tone="gray">disabled</Badge> accounts cannot register or call.
            </p>
          </>
        }
      />
      {accounts.data && (
        <p className="mb-3 flex flex-wrap items-center gap-2 text-sm text-slate-600" data-testid="voice-account-summary">
          <span>{list.length}{policy.data ? ` of ${policy.data.maxVoiceAccounts}` : ''} voice accounts:</span>
          <Badge tone="green">{count('active')} active</Badge>
          <Badge tone="amber">{count('pending_apply')} pending apply</Badge>
          <Badge tone="gray">{count('disabled')} disabled</Badge>
        </p>
      )}
      <Tabs
        tabs={[
          { id: 'accounts' as Tab, label: 'Voice accounts' },
          { id: 'tenants' as Tab, label: 'Tenants (workstations)' },
        ]}
        value={tab}
        onChange={setTab}
        label="Voice account sections"
      />
      {tab === 'accounts' && <VoiceAccounts app={app} />}
      {tab === 'tenants' && <Tenants app={app} />}
    </div>
  );
}
