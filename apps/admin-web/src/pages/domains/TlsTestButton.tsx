import { useState } from 'react';
import { Badge, ErrorNote, Spinner, formatTime } from '../../ui';
import { providerApi, type TlsTestResult } from './api';

/** Runs a real TLS handshake with one configured hostname on its service port and shows what the world would see. */
export function TlsTestButton({ host, port }: { host: string; port?: number }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<TlsTestResult | null>(null);
  const [error, setError] = useState<unknown>(null);

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(await providerApi.tlsTest(host));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2">
      <button type="button" className="btn btn-secondary" onClick={() => void run()} disabled={busy} aria-label={`Test TLS for ${host}`}>
        {busy && <Spinner />}Test TLS{port ? ` (port ${port})` : ''}
      </button>
      <ErrorNote error={error} />
      {result && (
        <div className="mt-2 max-w-md rounded-lg border border-slate-200 p-3 text-xs" data-testid={`tls-result-${host}`}>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={result.ok ? 'green' : 'red'}>{result.ok ? 'Certificate OK' : 'Problem'}</Badge>
            <span className="font-mono">
              {host}:{result.port}
            </span>
          </div>
          {result.error && <p className="mt-2 text-rose-700">{result.error}</p>}
          {result.reachable && (
            <dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1">
              <dt className="text-slate-500">Name matches</dt>
              <dd>{result.nameMatches ? 'yes' : 'NO: the certificate does not cover this hostname'}</dd>
              <dt className="text-slate-500">Trusted</dt>
              <dd>{result.trusted ? 'yes (public CA chain)' : `no${result.trustError ? `: ${result.trustError}` : ''}`}</dd>
              <dt className="text-slate-500">Issuer</dt>
              <dd className="break-words">{result.issuer ?? '-'}</dd>
              <dt className="text-slate-500">Names</dt>
              <dd className="break-words font-mono">{result.names.join(', ') || result.subject || '-'}</dd>
              <dt className="text-slate-500">Expires</dt>
              <dd>{result.validTo ? `${formatTime(result.validTo)}${result.daysLeft !== null ? ` (${result.daysLeft} days)` : ''}` : '-'}</dd>
              <dt className="text-slate-500">Protocol</dt>
              <dd>{result.protocol ?? '-'}</dd>
            </dl>
          )}
          {result.address && <p className="mt-2 text-slate-500">Connected to {result.address}.</p>}
        </div>
      )}
    </div>
  );
}
