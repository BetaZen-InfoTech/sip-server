import { useState } from 'react';
import { api, type DidImportResult, type SipOverview } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Spinner } from '../../ui';

const TONE: Record<string, 'green' | 'gray' | 'red' | 'amber'> = { create: 'green', exists_same_trunk: 'gray', conflict: 'red', duplicate_in_file: 'amber', invalid: 'red' };
const WORDS: Record<string, string> = { create: 'will be added', exists_same_trunk: 'already there', conflict: 'conflict', duplicate_in_file: 'duplicate in file', invalid: 'invalid' };

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** SIP-03: bulk import of numbers with a preview (dry run) and CSV export. */
export function DidBulkSection({ data, reload }: { data: SipOverview; reload: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const trunks = data.trunks.filter((t) => t.operator !== 'meta');
  const [trunkId, setTrunkId] = useState('');
  const [csv, setCsv] = useState('');
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [result, setResult] = useState<DidImportResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function run(dryRun: boolean) {
    setBusy(true);
    setError(null);
    try {
      const body = { trunkId, csv, dryRun, skipInvalid };
      const r = dryRun ? await api<DidImportResult>('POST', '/sip/dids/import', body) : await withStepUp(() => api<DidImportResult>('POST', '/sip/dids/import', body));
      setResult(r);
      if (!dryRun && r.applied) {
        await reload();
        setCsv('');
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  async function exportCsv() {
    setError(null);
    try {
      const r = await api<{ filename: string; csv: string }>('GET', `/sip/dids/export${trunkId ? `?trunkId=${encodeURIComponent(trunkId)}` : ''}`);
      download(r.filename, r.csv);
    } catch (e) {
      setError(e);
    }
  }

  function onFile(f: File | undefined) {
    if (!f) return;
    if (f.size > 256 * 1024) {
      setError(new Error('The file is larger than 256 KB (at most 1000 numbers per import).'));
      return;
    }
    void f.text().then((t) => {
      setCsv(t);
      setResult(null);
    });
  }

  return (
    <section className="card p-5" data-testid="sip-did-bulk">
      <h2 className="font-medium">4b. Bulk import and export of numbers</h2>
      <p className="mt-1 text-sm text-slate-600">
        One number per line, or a CSV with the columns <span className="font-mono text-xs">number,label,endpoint</span> (header optional, at most 1000 rows). Numbers are converted to +E.164 (10 digits and 0 + 10 digits are taken as Indian numbers). Check first: nothing is written until you import.
      </p>
      <ErrorNote error={error} />
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <div>
          <Field label="Trunk the numbers belong to">
            <select className="input" value={trunkId} onChange={(e) => setTrunkId(e.target.value)} data-testid="bulk-trunk">
              <option value="">Choose a trunk</option>
              {trunks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Numbers (CSV)">
            <textarea className="input h-40 font-mono text-xs" value={csv} onChange={(e) => { setCsv(e.target.value); setResult(null); }} placeholder={'number,label,endpoint\n+911140000001,Front desk,alice\n09876543210,Sales,'} data-testid="bulk-csv" />
          </Field>
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
            <input type="file" accept=".csv,text/csv,text/plain" onChange={(e) => onFile(e.target.files?.[0])} aria-label="CSV file" />
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={skipInvalid} onChange={(e) => setSkipInvalid(e.target.checked)} />
              Import the valid rows even if some are wrong
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-secondary" disabled={busy || !trunkId || !csv.trim()} onClick={() => void run(true)} data-testid="bulk-check">
              {busy && <Spinner />}Check (no changes)
            </button>
            <button className="btn btn-primary" disabled={busy || !trunkId || !csv.trim() || !result || !result.dryRun || result.wouldCreate === 0} onClick={() => void run(false)} data-testid="bulk-import">
              Import
            </button>
            <button className="btn btn-secondary" onClick={() => void exportCsv()} data-testid="bulk-export">
              Export {trunkId ? 'this trunk' : 'all numbers'} (CSV)
            </button>
          </div>
        </div>
        <div>
          {result && (
            <div data-testid="bulk-result">
              <p className="mb-2 text-sm">
                {result.dryRun ? 'Check result' : result.applied ? `Imported ${result.created} number(s)` : result.blocked ? 'Nothing imported: fix the marked rows or allow importing the valid rows only.' : 'Nothing imported'}:{' '}
                {Object.entries(result.counts)
                  .filter(([k, v]) => k !== 'total' && v > 0)
                  .map(([k, v]) => `${v} ${WORDS[k] ?? k}`)
                  .join(', ') || 'no rows'}
              </p>
              <div className="max-h-72 overflow-auto">
                <table className="w-full text-xs">
                  <thead className="text-left text-slate-500">
                    <tr>
                      <th className="pr-2">Line</th>
                      <th className="pr-2">Number</th>
                      <th>Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.results.map((r) => (
                      <tr key={r.line} className="border-t border-slate-100">
                        <td className="pr-2">{r.line}</td>
                        <td className="pr-2 font-mono">{r.number ?? r.input}</td>
                        <td>
                          <Badge tone={TONE[r.status] ?? 'gray'}>{WORDS[r.status] ?? r.status}</Badge> {r.message}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
