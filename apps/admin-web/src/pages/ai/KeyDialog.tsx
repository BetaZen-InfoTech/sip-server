import { useState, type FormEvent } from 'react';
import { api } from '../../api';
import type { AiProviderView, ProviderKindInfo } from '../../api-voice';
import { useStepUp } from '../../StepUp';
import { useAction } from '../applications/hooks';
import { Modal, VoiceError } from '../voice/common';

/** Write-only API key entry. The key is sent once over the admin API and is never shown again. */
export function KeyDialog({ provider, info, onClose, onSaved }: { provider: AiProviderView; info: ProviderKindInfo | undefined; onClose: () => void; onSaved: () => Promise<void> }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const [key, setKey] = useState('');
  const ok = key.length >= 8 && key.length <= 400 && !/\s/.test(key);

  async function submit(e: FormEvent) {
    e.preventDefault();
    await run(async () => {
      await withStepUp(() => api('PUT', `/ai/providers/${provider.id}/key`, { apiKey: key }));
      setKey('');
      await onSaved();
    });
  }
  return (
    <Modal title={`API key for ${provider.name}`} onClose={onClose}>
      <form onSubmit={submit} autoComplete="off">
        <VoiceError error={error} />
        <p className="mb-3 text-sm text-slate-600">
          {info?.keyHelp ?? 'Paste the secret API key from the provider console.'} The key is encrypted on this server, can never be read back, and is only sent to {info?.label ?? 'the provider'}. Saving needs a fresh
          verification.
        </p>
        {provider.keySet && <p className="mb-3 text-sm text-amber-800">A key is already stored. Saving replaces it.</p>}
        <label className="label" htmlFor="provider-key">
          API key
        </label>
        <input
          id="provider-key"
          className="input font-mono"
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          value={key}
          onChange={(e) => setKey(e.target.value.trim())}
          minLength={8}
          maxLength={400}
          required
        />
        <div className="mb-4 mt-1 text-xs text-slate-500">{key && !ok ? <span className="text-rose-700">8 to 400 characters, no spaces.</span> : 'After saving, press Test to check it with the provider.'}</div>
        <button type="submit" className="btn btn-primary w-full" disabled={busy || !ok}>
          Save key
        </button>
      </form>
    </Modal>
  );
}
