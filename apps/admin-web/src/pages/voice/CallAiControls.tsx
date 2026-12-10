import { useState } from 'react';
import { api, type CallSessionView } from '../../api';
import type { AiAgentView } from '../../api-voice';
import { Badge, Field } from '../../ui';
import { useAction } from '../applications/hooks';
import { ConfirmDialog, useList, VoiceError } from './common';

const MODE_TEXT = { human: 'Person to person', ivr: 'IVR menu', ai_agent: 'AI agent', translation: 'Live translation' } as const;
const FINAL = ['completed', 'failed', 'canceled'];

/** Mode badge and the AI / translation commands of one call. Rendered in the live control panel and the call detail. */
export function CallAiControls({ session, onChanged }: { session: CallSessionView; onChanged?: () => void }) {
  const live = session.endedAt == null && !FINAL.includes(session.state);
  const mode = session.mode ?? 'human';
  const agents = useList<AiAgentView>('/ai/agents?kind=voice_agent&limit=200', ['agents']);
  const translators = useList<AiAgentView>('/ai/agents?kind=translator&limit=200', ['agents']);
  const { busy, error, run } = useAction();
  const [agentId, setAgentId] = useState('');
  const [agentLeg, setAgentLeg] = useState<'leave' | 'stay'>('leave');
  const [lang, setLang] = useState('');
  const [translatorId, setTranslatorId] = useState('');
  const [legId, setLegId] = useState('');
  const [confirm, setConfirm] = useState<'stop_ai' | 'stop_tr' | null>(null);
  const base = `/calls/${encodeURIComponent(session.id)}`;
  const upLegs = session.legs.filter((l) => l.state === 'up');
  const published = (list: AiAgentView[] | null) => (list ?? []).filter((a) => a.publishedVersion != null && !a.archived);
  const post = (path: string, body: unknown) =>
    run(async () => {
      await api('POST', `${base}${path}`, body);
      onChanged?.();
    });

  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4" data-testid="call-ai-controls">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">AI and translation</h3>
        <Badge tone={mode === 'human' ? 'gray' : 'blue'}>{MODE_TEXT[mode]}</Badge>
        {!live && <span className="text-xs text-slate-500">The call has ended.</span>}
      </div>
      <VoiceError error={error} />
      <div className="grid grid-cols-1 gap-x-4 gap-y-2 lg:grid-cols-2">
        <div>
          <Field label="AI agent">
            <select className="input" value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={!live}>
              <option value="">Choose an agent…</option>
              {published(agents.data).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          {agents.data && published(agents.data).length === 0 && <p className="mb-2 text-xs text-slate-500">No published AI agent exists. Create and publish one on the AI agents page.</p>}
          <div className="grid grid-cols-2 gap-x-3">
            <Field label="Other people on the call">
              <select className="input" value={agentLeg} onChange={(e) => setAgentLeg(e.target.value as 'leave' | 'stay')} disabled={!live}>
                <option value="leave">Disconnect them</option>
                <option value="stay">Keep them listening</option>
              </select>
            </Field>
            <Field label="Language (optional)">
              <input className="input font-mono" value={lang} maxLength={8} onChange={(e) => setLang(e.target.value.trim())} disabled={!live} placeholder="en" />
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary" disabled={!live || busy || !agentId || mode === 'ai_agent'} onClick={() => void post('/ai/start', { agentId, agentLeg, ...(lang ? { language: lang } : {}) })}>
              Start AI agent
            </button>
            <button className="btn btn-secondary" disabled={!live || busy || mode !== 'ai_agent'} onClick={() => setConfirm('stop_ai')}>
              Stop AI agent
            </button>
          </div>
        </div>
        <div>
          <Field label="Translator">
            <select className="input" value={translatorId} onChange={(e) => setTranslatorId(e.target.value)} disabled={!live}>
              <option value="">Choose a translator…</option>
              {published(translators.data).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Your leg (the person who uses the agent language)" hint="Needs exactly two connected legs.">
            <select className="input" value={legId} onChange={(e) => setLegId(e.target.value)} disabled={!live}>
              <option value="">Choose a leg…</option>
              {upLegs.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.role} {l.endpoint ?? l.number ?? l.id}
                </option>
              ))}
            </select>
          </Field>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary" disabled={!live || busy || !translatorId || !legId || mode === 'translation'} onClick={() => void post('/translation/start', { translatorId, agentLegId: legId })}>
              Start translation
            </button>
            <button className="btn btn-secondary" disabled={!live || busy || mode !== 'translation'} onClick={() => setConfirm('stop_tr')}>
              Stop translation
            </button>
          </div>
        </div>
      </div>
      <p className="mt-3 text-xs text-slate-500">
        Callers always hear a spoken AI disclosure first. Hold, transfer and merge are not available while an IVR, AI agent or translation is active.{' '}
        <a className="text-sky-700 underline" href="#/ai-sessions">
          Transcripts and usage
        </a>
      </p>
      {confirm && (
        <ConfirmDialog
          title={confirm === 'stop_ai' ? 'Stop the AI agent?' : 'Stop the translation?'}
          confirmLabel="Stop"
          busy={busy}
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            const c = confirm;
            setConfirm(null);
            void post(c === 'stop_ai' ? '/ai/stop' : '/translation/stop', {});
          }}
        >
          {confirm === 'stop_ai' ? 'The AI stops talking. If another person is connected the call continues, otherwise it ends after a short message.' : 'The two people hear each other directly again.'}
        </ConfirmDialog>
      )}
    </section>
  );
}
