import { useEffect, useState, type ReactNode } from 'react';
import { ApiFailure, api, listOf, type SipOverview } from '../../api';
import type { AiAgentView, AiProviderView } from '../../api-voice';
import { Badge, describeError, ErrorNote } from '../../ui';
import { useResource } from '../applications/hooks';

/** Readable text for the typed errors Phase 10 adds. Falls back to the server message. */
const CODE_TEXT: Record<string, string> = {
  provider_key_missing: 'BLOCKED: the provider has no API key. Enter it on the AI providers page first.',
  provider_disabled: 'The provider is disabled.',
  provider_not_allowed: 'This provider is not allowed for the application.',
  capability_not_supported: 'The chosen provider or model does not support this function.',
  ai_disabled: 'AI calling is switched off. Enable it on the AI providers page.',
  compliance_ack_required: 'The data-processing acknowledgment is missing. Acknowledge it on the AI providers page first.',
  ai_budget_exceeded: 'A budget limit was reached.',
  ai_capacity: 'All AI sessions are busy. Try again shortly or raise the limit.',
  media_unavailable: 'The AI media engine is not available. Run the media self-test on the AI providers page.',
  mode_conflict: 'The call is in a mode that does not allow this now (IVR, AI agent or translation is active). Stop it first, or wait for it to finish.',
  draft_conflict: 'The draft was changed elsewhere. Reload it, then apply your edits again.',
  graph_invalid: 'The flow has errors. Fix the issues listed, then publish again.',
  prompt_missing: 'Some prompts have no audio yet. Upload a WAV file or generate speech for them.',
  in_use: 'It is still in use. Remove the references first.',
  flow_not_published: 'The flow has no published version.',
  runtime_unavailable: 'The call runtime is not connected to Asterisk.',
  audio_invalid: 'The file is not a valid WAV (PCM, at most 120 seconds).',
  provider_error: 'The provider returned an error.',
};

export function voiceErrorText(e: unknown): string {
  if (e instanceof ApiFailure) {
    const base = CODE_TEXT[e.code];
    if (base) {
      const extra = e.code === 'provider_error' && typeof e.body.code === 'string' ? ` (${e.body.code})` : '';
      return base + extra;
    }
  }
  return describeError(e);
}

export function VoiceError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <div role="alert" className="mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">
      {voiceErrorText(error)}
    </div>
  );
}

export function errorCode(e: unknown): string | null {
  return e instanceof ApiFailure ? e.code : null;
}

/** Amber banner for something that cannot work until the owner supplies an input. */
export function Blocked({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status" data-testid={testId}>
      <Badge tone="amber">BLOCKED</Badge> <span className="ml-1">{children}</span>
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`card my-4 w-full ${wide ? 'max-w-3xl' : 'max-w-lg'} p-5`}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={onClose} aria-label="Close">
            Close
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** In-page confirmation dialog (the project also uses window.confirm for light actions). */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Modal title={title} onClose={onCancel}>
      <div className="text-sm text-slate-700">{children}</div>
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
          {confirmLabel}
        </button>
      </div>
    </Modal>
  );
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Download a JSON-serializable value as a file (no network). */
export function downloadJson(name: string, value: unknown) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export const LANG_OPTIONS: { code: string; label: string }[] = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'mr', label: 'Marathi' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'kn', label: 'Kannada' },
  { code: 'ml', label: 'Malayalam' },
  { code: 'pa', label: 'Punjabi' },
  { code: 'ur', label: 'Urdu' },
];
export const LANG_RE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
export const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;
export const NODE_RE = /^[a-z][a-z0-9_-]{0,31}$/;

/** Loads a list endpoint; a missing module (404) or other failure becomes an empty list with an error the caller may show. */
export function useList<T>(path: string, keys: string[], deps: unknown[] = []) {
  return useResource(async () => listOf<T>(await api('GET', path), ...keys), deps);
}

/** Endpoints, trunks and DIDs for target pickers. */
export function useSipLookups() {
  return useResource(() => api<SipOverview>('GET', '/sip/overview'), []);
}

export function useAiLookups() {
  const providers = useList<AiProviderView>('/ai/providers', ['providers']);
  const agents = useList<AiAgentView>('/ai/agents?kind=voice_agent&limit=200', ['agents']);
  const translators = useList<AiAgentView>('/ai/agents?kind=translator&limit=200', ['agents']);
  return { providers, agents, translators };
}

export function StatusChip({ status }: { status: AiProviderView['status'] }) {
  const tone = { blocked_no_key: 'amber', untested: 'gray', ok: 'green', error: 'red', disabled: 'gray' } as const;
  const text = { blocked_no_key: 'BLOCKED: no key', untested: 'Untested', ok: 'Working', error: 'Error', disabled: 'Disabled' } as const;
  return <Badge tone={tone[status]}>{text[status]}</Badge>;
}

export function IssueList({ issues, onPick }: { issues: { severity: 'error' | 'warning'; code: string; nodeId: string | null; path: string; message: string }[]; onPick?: (nodeId: string) => void }) {
  if (issues.length === 0) return <div className="text-sm text-emerald-700" data-testid="no-issues">No problems found.</div>;
  return (
    <ul className="space-y-1 text-sm" data-testid="issue-list">
      {issues.map((i, n) => (
        <li key={`${i.code}-${i.path}-${n}`} className="flex flex-wrap items-start gap-2">
          <Badge tone={i.severity === 'error' ? 'red' : 'amber'}>{i.severity}</Badge>
          <span className="min-w-0 flex-1 break-words">
            <span className="font-mono text-xs text-slate-500">{i.code}</span> {i.message}
            {i.nodeId && (onPick ? (
              <button type="button" className="ml-2 text-sky-700 underline" onClick={() => onPick(i.nodeId!)}>
                {i.nodeId}
              </button>
            ) : (
              <span className="ml-2 font-mono text-xs">{i.nodeId}</span>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function ErrorOrNothing({ error }: { error: unknown }) {
  return error ? <ErrorNote error={error} /> : null;
}
