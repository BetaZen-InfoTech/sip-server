import { useEffect, useState } from 'react';
import { api, type SipOverview } from '../../api';
import { type SupervisionMode, type SupervisionPolicy as Policy, SUPERVISION_ACK_TEXT } from '../../api-p15';
import { type PromptView } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Spinner, formatTime } from '../../ui';
import { Gate, Info, Section, useAction, useLoad } from '../ops-common';

const ALL: SupervisionMode[] = ['listen', 'whisper', 'barge'];

/** Settings for listen / whisper / barge. Off by default; enabling needs an acknowledgement. */
export function SupervisionPolicy() {
  const policy = useLoad<Policy>('/supervision/policy');
  return <Gate state={policy}>{(p) => <Form p={p} reload={() => void policy.reload()} />}</Gate>;
}

function Form({ p, reload }: { p: Policy; reload: () => void }) {
  const withStepUp = useStepUp();
  const save = useAction();
  const sip = useLoad<SipOverview>('/sip/overview');
  const prompts = useLoad<{ prompts: PromptView[] } | PromptView[]>('/voice-prompts?ownerKind=ivr_flow');
  const [f, setF] = useState<Policy>(p);
  const [ack, setAck] = useState(false);
  useEffect(() => setF(p), [p]);

  const promptList = (Array.isArray(prompts.data) ? prompts.data : prompts.data?.prompts ?? []).filter((x) => x.sha256 && x.hasAudio);
  const owner = (sip.data?.endpoints ?? []).filter((e) => !e.appId);
  const needAck = f.enabled && !p.acknowledgement;
  const noticeMissing = f.enabled && f.notice === 'prompt' && !f.noticePromptSha256;

  return (
    <Section title="Call supervision (listen, whisper, barge)" hint="Off by default. Only for calls on this server, only to your own phones." testId="supervision-policy">
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          await save.run(() => withStepUp(() => api('PUT', '/supervision/policy', { ...f, acknowledgement: needAck ? { version: 'supervision-v1', acceptedAt: new Date().toISOString(), acceptedBy: 'owner' } : f.acknowledgement })), 'Saved.');
          reload();
        }}
      >
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />Allow call supervision</label>
        {p.acknowledgement && <p className="text-xs text-slate-500">Acknowledged {formatTime(p.acknowledgement.acceptedAt)} ({p.acknowledgement.version}).</p>}
        {needAck && (
          <Info tone="warn" testId="supervision-ack">
            <p className="font-medium">Before you turn this on</p>
            <ul className="list-disc pl-5">{SUPERVISION_ACK_TEXT.map((t) => <li key={t}>{t}</li>)}</ul>
            <label className="mt-2 flex items-start gap-2"><input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />I confirm all of the above.</label>
          </Info>
        )}
        <fieldset className="space-y-1" disabled={!f.enabled}>
          <legend className="text-sm font-medium">Allowed modes</legend>
          {ALL.map((m) => (
            <label key={m} className="mr-4 inline-flex items-center gap-2 text-sm">
              <input type="checkbox" checked={f.allowedModes.includes(m)} onChange={(e) => setF({ ...f, allowedModes: e.target.checked ? [...f.allowedModes, m] : f.allowedModes.filter((x) => x !== m) })} />{m}
            </label>
          ))}
        </fieldset>
        <fieldset disabled={!f.enabled}>
          <legend className="text-sm font-medium">Supervisor phones (your own endpoints, at most 10)</legend>
          {sip.loading && <Spinner />}
          {owner.length === 0 && !sip.loading && <p className="text-sm text-slate-600">No owner endpoint exists yet. Create one on the SIP page.</p>}
          <div className="mt-1 space-y-1">
            {owner.map((e) => (
              <label key={e.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={f.supervisorEndpointIds.includes(e.id)} onChange={(ev) => setF({ ...f, supervisorEndpointIds: ev.target.checked ? [...f.supervisorEndpointIds, e.id].slice(0, 10) : f.supervisorEndpointIds.filter((x) => x !== e.id) })} />
                {e.displayName || e.username} ({e.extension})
              </label>
            ))}
          </div>
        </fieldset>
        <Field label="Notice to the call">
          <select className="input max-w-sm" value={f.notice} disabled={!f.enabled} onChange={(e) => setF({ ...f, notice: e.target.value as 'none' | 'prompt' })}>
            <option value="prompt">Play a notice prompt (recommended)</option>
            <option value="none">No notice</option>
          </select>
        </Field>
        {f.notice === 'prompt' && (
          <Field label="Notice prompt" hint="A prompt with audio from your IVR prompts. Without it supervision refuses to start.">
            <select className="input max-w-md" value={f.noticePromptSha256 ?? ''} disabled={!f.enabled} onChange={(e) => setF({ ...f, noticePromptSha256: e.target.value || null })}>
              <option value="">Choose a prompt…</option>
              {promptList.map((x) => <option key={x.id} value={x.sha256!}>{x.key} ({x.lang})</option>)}
            </select>
          </Field>
        )}
        {noticeMissing && <p className="text-sm text-amber-800" role="alert">Choose a notice prompt, or supervision will refuse to start.</p>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!f.enabled} checked={f.allowApplicationCalls} onChange={(e) => setF({ ...f, allowApplicationCalls: e.target.checked })} />Also allow calls that belong to applications <Badge tone="amber">off is safer</Badge></label>
        <ErrorNote error={save.error} />
        <button type="submit" className="btn btn-primary" disabled={save.busy || (needAck && !ack)}>{save.busy && <Spinner />}Save</button>
        {save.done && <span className="ml-3 text-sm text-emerald-700" role="status">{save.done}</span>}
      </form>
    </Section>
  );
}
