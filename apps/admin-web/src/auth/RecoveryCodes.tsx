import { useState } from 'react';

export function RecoveryCodes({ codes, onContinue, continueLabel = 'Continue to the dashboard' }: { codes: string[]; onContinue: () => void; continueLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = `BetaZen SIP Controller - recovery codes\nGenerated ${new Date().toISOString()}\nEach code can be used once.\n\n${codes.join('\n')}\n`;

  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'betazen-recovery-codes.txt';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div>
      <ul className="mb-4 grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-sm" data-testid="recovery-codes">
        {codes.map((c) => (
          <li key={c} className="rounded bg-white px-2 py-1 text-center">
            {c}
          </li>
        ))}
      </ul>
      <div className="mb-4 flex gap-2">
        <button type="button" className="btn btn-secondary flex-1" onClick={download}>
          Download .txt
        </button>
        <button type="button" className="btn btn-secondary flex-1" onClick={copy}>
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <label className="mb-4 flex items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" className="mt-0.5" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I stored these codes somewhere safe and offline.
      </label>
      <button type="button" className="btn btn-primary w-full" disabled={!saved} onClick={onContinue}>
        {continueLabel}
      </button>
    </div>
  );
}
