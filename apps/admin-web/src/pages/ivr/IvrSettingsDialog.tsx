import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { IvrSettings } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { Field, Loading, LoadFailed, SubmitButton } from '../../ui';
import { useAction } from '../applications/hooks';
import { Modal, VoiceError } from '../voice/common';

export function IvrSettingsDialog({ onClose }: { onClose: () => void }) {
  const withStepUp = useStepUp();
  const [s, setS] = useState<IvrSettings | null>(null);
  const [prefixes, setPrefixes] = useState('');
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const { busy, error, run } = useAction();

  const load = () => {
    setLoadError(null);
    api<IvrSettings>('GET', '/ivr/settings')
      .then((r) => {
        setS(r);
        setPrefixes(r.externalPrefixes.join(', '));
      })
      .catch(setLoadError);
  };
  useEffect(load, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!s) return;
    await run(async () => {
      const body: IvrSettings = { ...s, externalPrefixes: prefixes.split(',').map((x) => x.trim()).filter(Boolean) };
      const r = await withStepUp(() => api<IvrSettings>('PUT', '/ivr/settings', body));
      setS(r);
      setSaved(true);
    });
  }
  const num = (k: keyof IvrSettings, label: string, min: number, max: number, hint?: string) => (
    <Field label={label} hint={hint ?? `${min} to ${max}`}>
      <input
        className="input"
        type="number"
        min={min}
        max={max}
        value={s ? Number(s[k]) : ''}
        onChange={(e) => {
          setSaved(false);
          setS({ ...s!, [k]: Number(e.target.value) });
        }}
        required
      />
    </Field>
  );

  return (
    <Modal title="IVR limits" onClose={onClose}>
      {loadError ? (
        <LoadFailed error={loadError} onRetry={load} />
      ) : !s ? (
        <Loading />
      ) : (
        <form onSubmit={save}>
          <VoiceError error={error} />
          <p className="mb-4 text-sm text-slate-600">These limits protect against loops and toll fraud. Saving needs a fresh verification.</p>
          {num('maxStepsPerCall', 'Steps per call', 10, 1000)}
          {num('maxVisitsPerNode', 'Visits per node', 1, 50)}
          {num('maxCallMinutes', 'Longest time in an IVR (minutes)', 1, 120)}
          <Field label="Allowed external number prefixes" hint="Comma separated. A transfer to an external number must start with one of these. Example: +91">
            <input
              className="input font-mono"
              value={prefixes}
              onChange={(e) => {
                setSaved(false);
                setPrefixes(e.target.value);
              }}
            />
          </Field>
          <Field label="Ring tone zone" hint="Two-letter tone zone, for example in or us.">
            <input
              className="input font-mono"
              value={s.ringbackTonezone}
              maxLength={8}
              onChange={(e) => {
                setSaved(false);
                setS({ ...s, ringbackTonezone: e.target.value });
              }}
            />
          </Field>
          {saved && <div className="mb-3 text-sm text-emerald-700">Saved.</div>}
          <SubmitButton busy={busy}>Save limits</SubmitButton>
        </form>
      )}
    </Modal>
  );
}
