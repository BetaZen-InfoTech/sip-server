import type { SipOverview } from '../../api';
import type { AiAgentView, DialTarget, HandoverTarget, IvrFlowView } from '../../api-voice';
import { Field } from '../../ui';

type Kind = 'none' | 'endpoint' | 'voice_account' | 'external' | 'ivr';

export interface TargetLookups {
  sip: SipOverview | null;
  voiceAccounts?: { id: string; displayName: string }[];
  flows?: IvrFlowView[];
}

/** Picker for a dial or handover target. `kinds` limits what the owner may choose. */
export function TargetPicker({
  value,
  onChange,
  kinds,
  lookups,
  label = 'Target',
}: {
  value: HandoverTarget | DialTarget | null;
  onChange: (v: HandoverTarget | null) => void;
  kinds: Kind[];
  lookups: TargetLookups;
  label?: string;
}) {
  const kind: Kind = value ? value.kind : 'none';
  const sip = lookups.sip;
  const names: Record<Kind, string> = { none: 'No target', endpoint: 'Extension (endpoint)', voice_account: 'Application voice account', external: 'External number via trunk', ivr: 'IVR flow' };

  function switchKind(k: Kind) {
    if (k === 'none') return onChange(null);
    if (k === 'endpoint') return onChange({ kind: 'endpoint', endpointId: sip?.endpoints[0]?.id ?? '' });
    if (k === 'voice_account') return onChange({ kind: 'voice_account', voiceAccountId: lookups.voiceAccounts?.[0]?.id ?? '' });
    if (k === 'ivr') return onChange({ kind: 'ivr', flowId: lookups.flows?.[0]?.id ?? '' });
    const trunk = sip?.trunks[0];
    onChange({ kind: 'external', trunkId: trunk?.id ?? '', number: '', callerDid: sip?.dids.find((d) => d.trunkId === trunk?.id)?.number ?? '' });
  }

  return (
    <div className="rounded-lg border border-slate-200 p-3">
      <Field label={label}>
        <select className="input" value={kind} onChange={(e) => switchKind(e.target.value as Kind)}>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {names[k]}
            </option>
          ))}
        </select>
      </Field>
      {value?.kind === 'endpoint' && (
        <Field label="Extension">
          <select className="input" value={value.endpointId} onChange={(e) => onChange({ kind: 'endpoint', endpointId: e.target.value })}>
            <option value="">Choose…</option>
            {(sip?.endpoints ?? []).map((e) => (
              <option key={e.id} value={e.id} disabled={!e.enabled}>
                {e.extension} {e.displayName}
                {e.enabled ? '' : ' (disabled)'}
              </option>
            ))}
          </select>
        </Field>
      )}
      {value?.kind === 'voice_account' && (
        <Field label="Voice account">
          <select className="input" value={value.voiceAccountId} onChange={(e) => onChange({ kind: 'voice_account', voiceAccountId: e.target.value })}>
            <option value="">Choose…</option>
            {(lookups.voiceAccounts ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
              </option>
            ))}
          </select>
        </Field>
      )}
      {value?.kind === 'ivr' && (
        <>
          <Field label="IVR flow">
            <select className="input" value={value.flowId} onChange={(e) => onChange({ kind: 'ivr', flowId: e.target.value })}>
              <option value="">Choose…</option>
              {(lookups.flows ?? []).map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                  {f.publishedVersion == null ? ' (not published)' : ''}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Start at node (optional)">
            <input className="input font-mono" value={value.node ?? ''} onChange={(e) => onChange({ kind: 'ivr', flowId: value.flowId, ...(e.target.value ? { node: e.target.value } : {}) })} />
          </Field>
        </>
      )}
      {value?.kind === 'external' && (
        <>
          <p className="mb-3 rounded bg-amber-50 p-2 text-xs text-amber-900">
            An external number costs money and is a fraud risk. It is fixed here (callers can never choose it), limited to the allowed prefixes, and publishing needs a fresh verification.
          </p>
          <Field label="Trunk">
            <select className="input" value={value.trunkId} onChange={(e) => onChange({ ...value, trunkId: e.target.value, callerDid: sip?.dids.find((d) => d.trunkId === e.target.value)?.number ?? '' })}>
              <option value="">Choose…</option>
              {(sip?.trunks ?? []).map((t) => (
                <option key={t.id} value={t.id} disabled={!t.enabled}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Number to dial (E.164)" hint="Example: +919830012345">
            <input className="input font-mono" value={value.number} onChange={(e) => onChange({ ...value, number: e.target.value.trim() })} placeholder="+91…" />
          </Field>
          <Field label="Caller ID (a number of this trunk)">
            <select className="input" value={value.callerDid} onChange={(e) => onChange({ ...value, callerDid: e.target.value })}>
              <option value="">Choose…</option>
              {(sip?.dids ?? []).filter((d) => d.trunkId === value.trunkId && d.enabled).map((d) => (
                <option key={d.number} value={d.number}>
                  {d.number} {d.label}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
    </div>
  );
}

export function agentName(list: AiAgentView[] | null, id: string): string {
  return list?.find((a) => a.id === id)?.name ?? id;
}
