import { useState, type FormEvent } from 'react';
import { api, listOf } from '../../api';
import type { AiAgentDetail, AiAgentView } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Badge, EmptyState, Field, formatTime, Loading, LoadFailed, SubmitButton, TableWrap } from '../../ui';
import { useAction, useAppNames, useResource } from '../applications/hooks';
import { Modal, useDebounced, VoiceError } from '../voice/common';

export function AgentList({ kind, onOpen }: { kind: 'voice_agent' | 'translator'; onOpen: (id: string) => void }) {
  const [q, setQ] = useState('');
  const [archived, setArchived] = useState(false);
  const dq = useDebounced(q, 300);
  const apps = useAppNames();
  const [creating, setCreating] = useState(false);
  const res = useResource(
    async () => {
      const qs = new URLSearchParams({ kind, limit: '200' });
      if (archived) qs.set('archived', 'true');
      return listOf<AiAgentView>(await api('GET', `/ai/agents?${qs}`), 'agents');
    },
    [kind, archived],
  );
  const noun = kind === 'voice_agent' ? 'AI agent' : 'translator';
  const rows = (res.data ?? []).filter((a) => !dq || a.name.toLowerCase().includes(dq.toLowerCase()));

  return (
    <div data-testid={`${kind}-list`}>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-[10rem] flex-1">
          <label className="label" htmlFor="agent-search">
            Search
          </label>
          <input id="agent-search" className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name" />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Show archived
        </label>
        <button className="btn btn-primary" onClick={() => setCreating(true)}>
          New {noun}
        </button>
      </div>
      {res.loading && !res.data ? (
        <Loading />
      ) : res.error && !res.data ? (
        <LoadFailed error={res.error} onRetry={() => void res.reload()} />
      ) : rows.length === 0 ? (
        <EmptyState testId={`${kind}-empty`}>
          {kind === 'voice_agent'
            ? 'No AI voice agent yet. An agent answers calls by itself using your instructions, speaks the caller\'s language and can hand over to a person. Add a provider with a key first, then create an agent.'
            : 'No translator yet. A translator lets two people who speak different languages talk to each other on one call. Add a provider with a key first, then create a translator.'}
        </EmptyState>
      ) : (
        <TableWrap>
          <table className="w-full text-sm" data-testid={`${kind}-table`}>
            <thead className="text-left text-xs text-slate-500">
              <tr>
                <th className="py-1 pr-3">Name</th>
                <th className="pr-3">Status</th>
                <th className="pr-3">Languages</th>
                <th className="pr-3">Owner</th>
                <th className="pr-3">Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id} className="border-t border-slate-100 align-top" data-testid={`agent-row-${a.name}`}>
                  <td className="py-1.5 pr-3 font-medium">{a.name}</td>
                  <td className="pr-3">
                    <div className="flex flex-wrap gap-1">
                      {a.archived ? <Badge tone="gray">Archived</Badge> : a.publishedVersion != null ? <Badge tone="green">Live v{a.publishedVersion}</Badge> : <Badge tone="amber">Not published</Badge>}
                      {a.errorCount > 0 && <Badge tone="red">{a.errorCount} error(s)</Badge>}
                    </div>
                  </td>
                  <td className="pr-3 font-mono text-xs">{a.languages.join(', ')}</td>
                  <td className="pr-3 text-xs">{a.appId ? (apps[a.appId] ?? 'application') : 'Owner'}</td>
                  <td className="pr-3 text-xs">{formatTime(a.updatedAt)}</td>
                  <td className="text-right">
                    <button className="btn btn-secondary px-2 py-1 text-xs" onClick={() => onOpen(a.id)}>
                      Open
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      )}
      {creating && (
        <CreateAgent
          kind={kind}
          noun={noun}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            onOpen(id);
          }}
        />
      )}
    </div>
  );
}

function CreateAgent({ kind, noun, onClose, onCreated }: { kind: 'voice_agent' | 'translator'; noun: string; onClose: () => void; onCreated: (id: string) => void }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [name, setName] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      const d = await withStepUp(() => api<AiAgentDetail>('POST', '/ai/agents', { kind, name: name.trim() }));
      onCreated(d.id);
    });
  }
  return (
    <Modal title={`New ${noun}`} onClose={onClose}>
      <form onSubmit={submit}>
        <VoiceError error={error} />
        <Field label="Name" hint="2 to 80 characters">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={80} required />
        </Field>
        <p className="mb-4 text-sm text-slate-600">The draft starts with safe defaults. You then choose the providers, write the instructions and publish.</p>
        <SubmitButton busy={busy}>Create</SubmitButton>
      </form>
    </Modal>
  );
}
