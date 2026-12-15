import { useState } from 'react';
import { bzAdmin } from '../../../api-bizenly';
import { DataTable } from '../../../table';
import { CopyButton, ErrorNote, formatBytes } from '../../../ui';
import { Info, Section, downloadFile, useAction } from '../../ops-common';
import { useResource } from '../../applications/hooks';
import { LoadGate, SectionHeader } from '../common';
import type { SectionProps } from '../types';

/** Files the Bizenly developers need, generated for this server. Placeholders only: no secrets are included. */
export default function Package({ appId }: SectionProps) {
  const info = useResource(() => bzAdmin.packageInfo(appId), [appId]);
  const act = useAction();
  const [busyName, setBusyName] = useState<string | null>(null);
  const base = `/bizenly/${encodeURIComponent(appId)}`;

  async function file(name: string) {
    setBusyName(name);
    await act.run(() => downloadFile(`${base}/package/files/${encodeURIComponent(name)}`, name));
    setBusyName(null);
  }
  async function zip(fallback: string) {
    setBusyName('*zip');
    await act.run(() => downloadFile(`${base}/package.zip`, fallback));
    setBusyName(null);
  }

  return (
    <div className="space-y-4" data-testid="bizenly-package">
      <SectionHeader
        title="Download integration package"
        help={
          <>
            <p>Everything a developer needs to build the Bizenly side: the OpenAPI document, event and error catalogues, configuration templates and examples, all generated from this server's current version.</p>
            <p>The files contain placeholders instead of secrets. The SHA-256 next to each file lets the developer verify the download. Every download is recorded in the audit log.</p>
          </>
        }
      />
      <LoadGate state={info}>
        {(p) => (
          <Section
            title="Files"
            testId="package-files"
            actions={
              <button type="button" className="btn btn-primary" onClick={() => void zip(p.zipName)} disabled={act.busy} data-testid="package-download-zip">
                {busyName === '*zip' ? 'Preparing…' : `Download all (${p.zipName})`}
              </button>
            }
          >
            <Info testId="package-notice">{p.notice}</Info>
            <ErrorNote error={act.error} />
            <DataTable
              testId="bizenly-package-table"
              rows={p.files}
              rowKey={(f) => f.name}
              empty="This build contains no package files."
              columns={[
                { id: 'name', header: 'File', cell: (f) => <span className="font-mono text-xs">{f.name}</span> },
                { id: 'type', header: 'Type', cell: (f) => f.contentType, hideBelow: 'md' },
                { id: 'size', header: 'Size', cell: (f) => formatBytes(f.sizeBytes) },
                {
                  id: 'sha',
                  header: 'SHA-256',
                  hideBelow: 'sm',
                  cell: (f) => (
                    <span className="flex items-center gap-1">
                      <span className="font-mono text-xs">{f.sha256.slice(0, 16)}…</span>
                      <CopyButton text={f.sha256} label="Copy" />
                    </span>
                  ),
                },
                {
                  id: 'dl',
                  header: '',
                  className: 'text-right',
                  cell: (f) => (
                    <button type="button" className="btn btn-secondary px-2 py-1 text-xs" disabled={act.busy} onClick={() => void file(f.name)} data-testid={`package-download-${f.name.replace(/[^a-z0-9]/gi, '-')}`}>
                      {busyName === f.name ? 'Downloading…' : 'Download'}
                    </button>
                  ),
                },
              ]}
            />
          </Section>
        )}
      </LoadGate>
    </div>
  );
}
