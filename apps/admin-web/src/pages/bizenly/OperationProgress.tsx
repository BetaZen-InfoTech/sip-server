import { useEffect, useRef, useState } from 'react';
import { bzAdmin, type BzOperation } from '../../api-bizenly';
import { Badge, formatTime } from '../../ui';

const FINAL = new Set(['succeeded', 'failed', 'cancelled']);
const TONE: Record<string, 'green' | 'amber' | 'red' | 'gray' | 'blue'> = { succeeded: 'green', failed: 'red', cancelled: 'gray', running: 'blue', waiting: 'amber', pending: 'gray', done: 'green', skipped: 'gray' };

/**
 * Shows an asynchronous operation (HTTP 202) and polls it until it reaches a final state.
 * The operation is shown as the server reports it; nothing is marked done here.
 */
export function OperationProgress({ appId, operation, onFinished, testId = 'bizenly-operation' }: { appId: string; operation: BzOperation; onFinished?: (op: BzOperation) => void; testId?: string }) {
  const [op, setOp] = useState(operation);
  const [pollError, setPollError] = useState<string | null>(null);
  const done = useRef(FINAL.has(operation.state));
  const cb = useRef(onFinished);
  cb.current = onFinished;

  useEffect(() => {
    setOp(operation);
    done.current = FINAL.has(operation.state);
    if (done.current) return;
    let alive = true;
    const t = setInterval(() => {
      bzAdmin
        .operation(appId, operation.id)
        .then((r) => {
          if (!alive) return;
          setPollError(null);
          setOp(r.operation);
          if (FINAL.has(r.operation.state) && !done.current) {
            done.current = true;
            clearInterval(t);
            cb.current?.(r.operation);
          }
        })
        .catch((e: unknown) => alive && setPollError(e instanceof Error ? e.message : 'Cannot read the operation.'));
    }, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [appId, operation]);

  return (
    <div className="my-3 rounded-lg border border-slate-200 bg-white p-3 text-sm" data-testid={testId} role="status">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">Operation {op.kind.replace(/_/g, ' ')}</span>
        <Badge tone={TONE[op.state] ?? 'gray'}>{op.state}</Badge>
        <span className="font-mono text-xs text-slate-500">{op.id}</span>
      </div>
      <ol className="mt-2 space-y-1">
        {op.steps.map((s, i) => (
          <li key={`${s.name}-${i}`} className="flex flex-wrap items-center gap-2 text-xs">
            <Badge tone={TONE[s.state] ?? 'gray'}>{s.state}</Badge>
            <span>{s.name.replace(/_/g, ' ')}</span>
            {s.detail && <span className="text-slate-500">{s.detail}</span>}
            <span className="text-slate-400">{formatTime(s.at)}</span>
          </li>
        ))}
        {op.steps.length === 0 && <li className="text-xs text-slate-500">No steps reported yet.</li>}
      </ol>
      {op.error && (
        <p className="mt-2 text-rose-700" role="alert">
          {op.error.message} <span className="font-mono text-xs">({op.error.code})</span>
        </p>
      )}
      {op.result && op.state === 'succeeded' && <pre className="mt-2 overflow-x-auto rounded bg-slate-50 p-2 text-xs">{JSON.stringify(op.result, null, 2)}</pre>}
      {pollError && <p className="mt-2 text-xs text-amber-800">Cannot refresh the state right now ({pollError}). Trying again.</p>}
    </div>
  );
}
