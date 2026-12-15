import { useState } from 'react';
import { bzAdmin } from '../../../api-bizenly';
import { CopyButton, ErrorNote } from '../../../ui';
import { Info, Section, useAction } from '../../ops-common';
import { SectionHeader } from '../common';
import { saveText } from '../download';
import type { SectionProps } from '../types';

/** Generates the implementation prompt for the Bizenly developers (or their coding assistant) from this server's real API. */
export default function Prompt({ appId }: SectionProps) {
  const act = useAction();
  const [data, setData] = useState<{ filename: string; markdown: string } | null>(null);

  async function generate() {
    const r = await act.run(() => bzAdmin.prompt(appId));
    if (r) setData(r);
  }

  return (
    <div className="space-y-4" data-testid="bizenly-prompt">
      <SectionHeader
        title="Generate Bizenly integration prompt"
        help={
          <>
            <p>Builds a complete implementation brief from this server's current API: connection settings, authentication, the routes and events to use, the rules Bizenly must follow and the acceptance checks. Give it to the Bizenly developers or to their coding assistant.</p>
            <p>It contains placeholders, never secrets. Generating it is recorded in the audit log. Generate again after changing permissions or upgrading the controller.</p>
          </>
        }
        actions={
          <button type="button" className="btn btn-primary" onClick={() => void generate()} disabled={act.busy} data-testid="prompt-generate">
            {act.busy ? 'Generating…' : data ? 'Generate again' : 'Generate prompt'}
          </button>
        }
      />
      <ErrorNote error={act.error} />
      {!data && !act.busy && !act.error && <Info>Press "Generate prompt" to see the text before you copy or download it.</Info>}
      {data && (
        <Section
          title={data.filename}
          testId="prompt-result"
          actions={
            <>
              <CopyButton text={data.markdown} label="Copy prompt" />
              <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => saveText(data.filename, data.markdown, 'text/markdown')} data-testid="prompt-download">
                Download
              </button>
            </>
          }
        >
          <p className="mb-2 text-xs text-slate-500">{data.markdown.length.toLocaleString()} characters</p>
          <pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs" data-testid="prompt-text">
            {data.markdown}
          </pre>
        </Section>
      )}
    </div>
  );
}
