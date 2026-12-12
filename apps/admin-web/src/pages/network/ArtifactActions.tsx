import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { downloadArtifact, saveBlob, type ArtifactView, type Downloaded } from '../../api-network';
import { useStepUp } from '../../StepUp';
import { Badge, CodeBlock, CopyButton, ErrorNote, Spinner, formatBytes, formatTime } from '../../ui';
import { RunsOnChip } from './net-common';
import { useAction } from '../ops-common';

/** Per-OS commands to compare a downloaded file with the checksum the server recorded. */
export function ChecksumHelp({ filename, sha256 }: { filename: string; sha256: string }) {
  return (
    <details className="mt-2 text-xs text-slate-600">
      <summary className="cursor-pointer">Verify the checksum</summary>
      <p className="mt-1">Expected SHA-256: <span className="break-all font-mono">{sha256}</span></p>
      <CodeBlock title="Windows PowerShell" code={`(Get-FileHash -Algorithm SHA256 .\\${filename}).Hash.ToLower()`} />
      <CodeBlock title="Linux" code={`sha256sum ${filename}`} />
      <CodeBlock title="macOS" code={`shasum -a 256 ${filename}`} />
    </details>
  );
}

/**
 * Secret-bearing file shown exactly once: the text lives in memory only until the dialog closes. The server deleted its
 * copy of the secret when it sent the file, so a second download is refused (410).
 */
function SecretDialog({ file, onClose, title }: { file: Downloaded; onClose: () => void; title: string }) {
  const [qr, setQr] = useState('');
  const isConf = /\[Interface\]/.test(file.text);
  useEffect(() => {
    if (!isConf) return;
    void QRCode.toString(file.text, { type: 'svg', margin: 1, errorCorrectionLevel: 'L' }).then(setQr, () => setQr(''));
  }, [file.text, isConf]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/50 p-4" role="dialog" aria-modal="true" aria-labelledby="secret-dialog-title">
      <div className="card max-h-[90vh] w-full max-w-2xl overflow-y-auto p-5" data-testid="secret-dialog">
        <h2 id="secret-dialog-title" className="text-lg font-semibold">{title}</h2>
        <p className="mt-1 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          This file contains a private key. It is shown only now and cannot be downloaded again; the server has already deleted its copy. Save it, import it on the device, then close this window.
        </p>
        <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-slate-100" data-testid="secret-text">{file.text}</pre>
        {qr && <div className="mx-auto mt-3 h-56 w-56 bg-white p-1 [&>svg]:h-full [&>svg]:w-full" data-testid="secret-qr" aria-label="QR code of the configuration" dangerouslySetInnerHTML={{ __html: qr }} />}
        <div className="mt-4 flex flex-wrap gap-2">
          <CopyButton text={file.text} label="Copy text" />
          <button className="btn btn-secondary" onClick={() => saveBlob(file)}>Save file ({file.filename})</button>
          <button className="btn btn-primary ml-auto" onClick={onClose}>I saved it, close</button>
        </div>
        {file.sha256 && <ChecksumHelp filename={file.filename} sha256={file.sha256} />}
      </div>
    </div>
  );
}

/** Buttons and details of one generated file. Used by VPN, Hardware, MikroTik and the Downloads Center. */
export function ArtifactActions({ art, onChanged, compact }: { art: ArtifactView; onChanged?: () => void; compact?: boolean }) {
  const withStepUp = useStepUp();
  const a = useAction();
  const [secret, setSecret] = useState<Downloaded | null>(null);
  const spent = art.secretBearing && art.consumedAt !== null;
  const expired = new Date(art.expiresAt).getTime() < Date.now();

  async function download() {
    const f = await a.run(() => (art.secretBearing ? withStepUp(() => downloadArtifact(art.id)) : downloadArtifact(art.id)));
    if (!f) return;
    if (art.secretBearing) setSecret(f);
    else saveBlob(f);
    onChanged?.();
  }
  return (
    <div className="text-sm" data-testid={`artifact-${art.kind}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{art.title}</span>
        <Badge tone="gray">{art.format}</Badge>
        {art.secretBearing && <Badge tone="amber">contains a secret, one download</Badge>}
        <RunsOnChip runsOn={art.runsOn} />
      </div>
      <div className="mt-1 text-xs text-slate-500">
        <span className="font-mono">{art.filename}</span>
        {art.bytes !== null && ` · ${formatBytes(art.bytes)}`} · expires {formatTime(art.expiresAt)}
      </div>
      {!compact && art.instructions.length > 0 && <ol className="mt-2 list-decimal pl-5 text-xs text-slate-700">{art.instructions.map((s, i) => <li key={i}>{s}</li>)}</ol>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button className="btn btn-secondary px-3 py-1 text-xs" onClick={() => void download()} disabled={a.busy || spent || expired}>
          {a.busy && <Spinner />} {spent ? 'Already downloaded' : expired ? 'Expired' : art.secretBearing ? 'Download once (verification needed)' : 'Download'}
        </button>
        {art.sha256 && !art.secretBearing && <span className="break-all font-mono text-[11px] text-slate-500" title="SHA-256">sha256 {art.sha256.slice(0, 16)}…</span>}
      </div>
      <ErrorNote error={a.error} />
      {art.sha256 && !art.secretBearing && !compact && <ChecksumHelp filename={art.filename} sha256={art.sha256} />}
      {secret && <SecretDialog file={secret} title={art.title} onClose={() => setSecret(null)} />}
    </div>
  );
}
