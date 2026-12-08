import { useState, type FormEvent } from 'react';
import { api, type Challenge } from '../api';
import { AuthLayout, ErrorNote, Field, SubmitButton } from '../ui';
import { ChallengeSteps } from './ChallengeSteps';

export function Login({ onSignedIn, notice }: { onSignedIn: () => void; notice?: string | null }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setChallenge(await api<Challenge>('POST', '/auth/login', { email, password }));
      setPassword('');
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  if (challenge) {
    return (
      <AuthLayout title="Verify it's you" subtitle={`Signing in as ${email}`}>
        <ChallengeSteps
          challenge={challenge}
          onComplete={() => onSignedIn()}
          onRestart={() => setTimeout(() => setChallenge(null), 2500)}
        />
        <button type="button" className="mt-4 w-full text-center text-sm text-slate-500 hover:text-slate-800" onClick={() => setChallenge(null)}>
          Start over
        </button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Sign in" subtitle="Owner access only.">
      {notice && <div className="mb-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{notice}</div>}
      <ErrorNote error={error} />
      <form onSubmit={submit}>
        <Field label="Email">
          <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password">
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        <SubmitButton busy={busy}>Continue</SubmitButton>
      </form>
    </AuthLayout>
  );
}
