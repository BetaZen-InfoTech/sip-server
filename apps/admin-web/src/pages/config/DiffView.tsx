import { type DiffView as Diff } from '../../api-p15';

/** Unified diff. Text is rendered as plain text (escaped by React); secrets are never part of a diff. */
export function DiffView({ diff }: { diff: Diff }) {
  if (diff.files.length === 0) return <p className="text-sm text-slate-600" data-testid="diff-empty">No differences between {diff.from} and {diff.to}.</p>;
  return (
    <div data-testid="diff" className="space-y-4">
      {diff.files.map((f) => (
        <div key={f.name}>
          <h4 className="font-mono text-xs font-semibold">{f.name}</h4>
          <div className="mt-1 max-h-96 overflow-auto rounded-lg bg-slate-900 p-2 font-mono text-xs leading-relaxed">
            {f.hunks.map((h, i) => (
              <div key={i}>
                <div className="text-sky-300">{`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`}</div>
                {h.lines.map((l, j) => (
                  <div key={j} className={`whitespace-pre-wrap break-words ${l.op === '+' ? 'bg-emerald-900/40 text-emerald-200' : l.op === '-' ? 'bg-rose-900/40 text-rose-200' : 'text-slate-300'}`}>
                    {l.op}
                    {l.text}
                  </div>
                ))}
              </div>
            ))}
          </div>
          {f.truncated && <p className="mt-1 text-xs text-amber-800">The diff was cut at 400 lines. Download the revision to see everything.</p>}
        </div>
      ))}
    </div>
  );
}
