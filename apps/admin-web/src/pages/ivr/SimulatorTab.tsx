import { useState } from 'react';
import { api } from '../../api';
import type { IvrFlowDetail, SimulationInput, SimulationResult } from '../../api-voice';
import { Badge, EmptyState, Field, TableWrap } from '../../ui';
import { useAction } from '../applications/hooks';
import { VoiceError } from '../voice/common';

/** Runs the flow engine on the server with scripted key presses. No call is made, nothing is dialed. */
export function SimulatorTab({ flow, dirty }: { flow: IvrFlowDetail; dirty: boolean }) {
  const { busy, error, run } = useAction();
  const [source, setSource] = useState<string>('draft');
  const [caller, setCaller] = useState('+919800000001');
  const [did, setDid] = useState('');
  const [inputs, setInputs] = useState<SimulationInput[]>([]);
  const [digit, setDigit] = useState('1');
  const [result, setResult] = useState<SimulationResult | null>(null);

  const label = (i: SimulationInput) => ('digit' in i ? `press ${i.digit}` : 'timeout' in i ? 'no key pressed' : 'task' in i ? `tool, voicemail or call-back ${i.task === 'ok' ? 'succeeds' : 'fails'}` : `transfer ${i.dial}`);
  const simulate = () =>
    run(async () => {
      setResult(
        await api<SimulationResult>('POST', `/ivr/flows/${flow.id}/simulate`, {
          source: source === 'draft' ? 'draft' : Number(source),
          ...(caller ? { caller } : {}),
          ...(did ? { did } : {}),
          inputs,
        }),
      );
    });

  return (
    <div data-testid="ivr-simulator">
      <p className="mb-3 text-sm text-slate-600">Walk through the flow without a call. Add the key presses the caller would make, in order, and run. Whenever the flow waits for input and the script has none left, the run stops with "awaiting input".</p>
      {dirty && <div className="mb-3 text-sm text-amber-800">The simulator uses the saved draft. Save your changes first to include them.</div>}
      <VoiceError error={error} />
      <div className="grid grid-cols-1 gap-x-4 sm:grid-cols-3">
        <Field label="Simulate">
          <select className="input" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="draft">Saved draft</option>
            {flow.versions.map((v) => (
              <option key={v.version} value={v.version}>
                Version {v.version}
                {v.published ? ' (live)' : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Caller number">
          <input className="input font-mono" value={caller} onChange={(e) => setCaller(e.target.value)} />
        </Field>
        <Field label="Dialed number (optional)">
          <input className="input font-mono" value={did} onChange={(e) => setDid(e.target.value)} />
        </Field>
      </div>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Field label="Key">
          <select className="input" value={digit} onChange={(e) => setDigit(e.target.value)}>
            {['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '#'].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </Field>
        <div className="mb-4 flex flex-wrap gap-2">
          <button className="btn btn-secondary" disabled={inputs.length >= 100} onClick={() => setInputs([...inputs, { digit }])}>
            Add key press
          </button>
          <button className="btn btn-secondary" disabled={inputs.length >= 100} onClick={() => setInputs([...inputs, { timeout: true }])}>
            Add silence
          </button>
          <button className="btn btn-secondary" disabled={inputs.length >= 100} onClick={() => setInputs([...inputs, { dial: 'answered' }])}>
            Transfer answered
          </button>
          <button className="btn btn-secondary" disabled={inputs.length >= 100} onClick={() => setInputs([...inputs, { dial: 'failed' }])}>
            Transfer fails
          </button>
          <button className="btn btn-secondary" disabled={inputs.length >= 100} onClick={() => setInputs([...inputs, { task: 'ok' }])}>
            Tool / voicemail / call-back succeeds
          </button>
          <button className="btn btn-secondary" disabled={inputs.length >= 100} onClick={() => setInputs([...inputs, { task: 'failed' }])}>
            Tool / voicemail / call-back fails
          </button>
        </div>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2" data-testid="sim-inputs">
        {inputs.length === 0 && <span className="text-sm text-slate-500">No scripted input (the run stops at the first wait).</span>}
        {inputs.map((i, n) => (
          <span key={n} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs">
            {n + 1}. {label(i)}
            <button type="button" className="text-slate-500 hover:text-slate-900" aria-label={`Remove step ${n + 1}`} onClick={() => setInputs(inputs.filter((_, j) => j !== n))}>
              x
            </button>
          </span>
        ))}
        {inputs.length > 0 && (
          <button className="text-xs text-sky-700 underline" onClick={() => setInputs([])}>
            Clear
          </button>
        )}
      </div>
      <button className="btn btn-primary" disabled={busy} onClick={() => void simulate()}>
        Run simulation
      </button>
      {result && (
        <div className="mt-5" data-testid="sim-result">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className="font-medium">Result</h3>
            <Badge tone={result.end.reason === 'error' || result.end.reason === 'limit' ? 'red' : result.end.reason === 'awaiting_input' ? 'amber' : 'green'}>{result.end.reason.replace('_', ' ')}</Badge>
            {result.end.detail && <span className="text-sm text-slate-600">{result.end.detail}</span>}
          </div>
          {result.steps.length === 0 ? (
            <EmptyState>The run produced no steps.</EmptyState>
          ) : (
            <TableWrap>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-slate-500">
                  <tr>
                    <th className="py-1 pr-3">#</th>
                    <th className="pr-3">Node</th>
                    <th className="pr-3">Type</th>
                    <th className="pr-3">What happens</th>
                    <th className="pr-3">Language</th>
                    <th>Prompt</th>
                  </tr>
                </thead>
                <tbody>
                  {result.steps.map((s, i) => (
                    <tr key={i} className="border-t border-slate-100 align-top">
                      <td className="py-1.5 pr-3">{i + 1}</td>
                      <td className="pr-3 font-mono text-xs">{s.node}</td>
                      <td className="pr-3">{s.type}</td>
                      <td className="pr-3">
                        {s.action}
                        {s.detail && <span className="text-slate-500"> ({s.detail})</span>}
                      </td>
                      <td className="pr-3 font-mono text-xs">{s.lang}</td>
                      <td className="font-mono text-xs">{s.prompt ?? '-'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </div>
      )}
    </div>
  );
}
