import { useState, type FormEvent } from 'react';
import { api, type ApplicationDetail, type DeviceView, type PushResultView, type PushStatusView } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, CodeBlock, EmptyState, ErrorNote, Field, Loading, LoadFailed, SubmitButton, formatTime } from '../../ui';
import { useAction, useResource } from './hooks';

/** Client-side shape check of a Firebase service-account key; the server validates again and stays the authority. */
export function validateServiceAccount(text: string): string | null {
  if (!text.trim()) return 'Paste the service-account JSON.';
  if (text.length > 16 * 1024) return 'The key is larger than 16 KB.';
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return 'This is not valid JSON.';
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return 'This is not valid JSON.';
  if (j.type !== 'service_account') return 'The JSON must have "type": "service_account".';
  if (typeof j.project_id !== 'string' || !j.project_id) return 'The JSON has no project_id.';
  if (typeof j.client_email !== 'string' || !j.client_email.includes('@')) return 'The JSON has no client_email.';
  if (typeof j.private_key !== 'string' || !/-----BEGIN (RSA )?PRIVATE KEY-----/.test(j.private_key)) return 'The JSON has no private_key.';
  return null;
}

export function validateApns(f: { keyId: string; teamId: string; bundleId: string; privateKeyPem: string }): Record<string, string> {
  const e: Record<string, string> = {};
  if (!/^[A-Z0-9]{10}$/.test(f.keyId)) e.keyId = 'Exactly 10 capital letters or digits.';
  if (!/^[A-Z0-9]{10}$/.test(f.teamId)) e.teamId = 'Exactly 10 capital letters or digits.';
  if (!/^[A-Za-z0-9.-]{3,150}$/.test(f.bundleId)) e.bundleId = 'A bundle id such as com.example.app.';
  if (!/-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----/.test(f.privateKeyPem.trim())) e.privateKeyPem = 'Paste the .p8 key including the BEGIN/END PRIVATE KEY lines.';
  return e;
}

export function Push({ app }: { app: ApplicationDetail }) {
  const withStepUp = useStepUp();
  const status = useResource(() => api<PushStatusView>('GET', `/applications/${app.id}/push`), [app.id]);
  const action = useAction();
  const [json, setJson] = useState('');
  const [jsonTouched, setJsonTouched] = useState(false);
  const [apns, setApns] = useState({ keyId: '', teamId: '', bundleId: '', privateKeyPem: '', environment: 'sandbox' as 'sandbox' | 'production' });
  const [apnsTouched, setApnsTouched] = useState(false);

  if (status.loading && !status.data) return <Loading />;
  if (status.error && !status.data) return <LoadFailed error={status.error} onRetry={() => void status.reload()} />;
  const s = status.data;
  const jsonError = validateServiceAccount(json);
  const apnsErrors = validateApns(apns);

  async function saveFcm(e: FormEvent) {
    e.preventDefault();
    setJsonTouched(true);
    if (jsonError) return;
    if (s?.fcm?.configured && !window.confirm('Replace the stored Firebase credential? Pushes use the new key from now on.')) return;
    await action.run(async () => {
      await withStepUp(() => api('PUT', `/applications/${app.id}/push/fcm`, { serviceAccountJson: json }));
      setJson('');
      setJsonTouched(false);
      await status.reload(true);
    });
  }

  async function saveApns(e: FormEvent) {
    e.preventDefault();
    setApnsTouched(true);
    if (Object.keys(apnsErrors).length) return;
    if (s?.apns?.configured && !window.confirm('Replace the stored APNs credential? Pushes use the new key from now on.')) return;
    await action.run(async () => {
      await withStepUp(() => api('PUT', `/applications/${app.id}/push/apns`, { ...apns, privateKeyPem: apns.privateKeyPem.trim() }));
      setApns({ ...apns, privateKeyPem: '' });
      setApnsTouched(false);
      await status.reload(true);
    });
  }

  async function remove(kind: 'fcm' | 'apns') {
    if (!window.confirm(`Remove the stored ${kind === 'fcm' ? 'Firebase (FCM)' : 'APNs'} credential? Direct push to those devices stops.`)) return;
    await action.run(async () => {
      await withStepUp(() => api('DELETE', `/applications/${app.id}/push/${kind}`));
      await status.reload(true);
    });
  }

  return (
    <div className="space-y-6" data-testid="app-push">
      <section className="card p-5">
        <h3 className="font-medium">Direct push credentials</h3>
        <p className="mt-1 text-sm text-slate-600">
          Optional. By default the application's own backend sends the push notification when it receives the <code>call.ringing</code> webhook. Store credentials here only if you want
          this server to send the incoming-call push itself (Policy → Incoming calls → Direct push). Keys are stored encrypted and never shown again.
        </p>
        <ErrorNote error={action.error} />
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          <span>
            Firebase (Android): {s?.fcm?.configured ? <Badge tone="green">configured</Badge> : <Badge tone="gray">not configured</Badge>}
          </span>
          <span>
            Apple (iOS VoIP): {s?.apns?.configured ? <Badge tone="green">configured</Badge> : <Badge tone="gray">not configured</Badge>}
          </span>
        </div>
      </section>

      <section className="card p-5" data-testid="push-fcm">
        <h3 className="font-medium">Firebase Cloud Messaging (Android)</h3>
        {s?.fcm?.configured && (
          <p className="mt-2 text-sm text-slate-700">
            Project <span className="font-mono">{s.fcm.projectId}</span> · {s.fcm.clientEmail}
            {s.fcm.updatedAt && ` · updated ${formatTime(s.fcm.updatedAt)}`}{' '}
            <button className="btn btn-danger ml-2 px-2 py-1 text-xs" disabled={action.busy} onClick={() => void remove('fcm')}>
              Remove
            </button>
          </p>
        )}
        <form onSubmit={saveFcm} noValidate className="mt-3">
          <Field label="Service-account JSON" hint="Firebase console, Project settings, Service accounts, Generate new private key. The key needs the Firebase Cloud Messaging API (HTTP v1) permission.">
            <textarea className="input h-32 font-mono text-xs" value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} autoComplete="off" />
            {jsonTouched && jsonError && <span className="text-xs text-rose-700">{jsonError}</span>}
          </Field>
          <SubmitButton busy={action.busy} className="btn btn-primary">
            {s?.fcm?.configured ? 'Replace Firebase key' : 'Save Firebase key'}
          </SubmitButton>
        </form>
      </section>

      {(s?.apnsTopicMismatch ?? 0) > 0 && (
        <p role="alert" className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="push-topic-mismatch">
          {s?.apnsTopicMismatch} iOS device(s) are registered with an APNs topic that is not {s?.apns?.bundleId}.voip, so incoming-call pushes to them are refused. After a bundle id change, have those devices open the app once so they register again.
        </p>
      )}
      <section className="card p-5" data-testid="push-apns">
        <h3 className="font-medium">Apple Push Notification service (iOS VoIP)</h3>
        {s?.apns?.configured && (
          <p className="mt-2 text-sm text-slate-700">
            Key <span className="font-mono">{s.apns.keyId}</span> · team <span className="font-mono">{s.apns.teamId}</span> · {s.apns.bundleId} · {s.apns.environment}
            {s.apns.updatedAt && ` · updated ${formatTime(s.apns.updatedAt)}`}{' '}
            <button className="btn btn-danger ml-2 px-2 py-1 text-xs" disabled={action.busy} onClick={() => void remove('apns')}>
              Remove
            </button>
          </p>
        )}
        <form onSubmit={saveApns} noValidate className="mt-3">
          <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
            <Field label="APNs key ID">
              <input className="input font-mono" value={apns.keyId} onChange={(e) => setApns({ ...apns, keyId: e.target.value.trim() })} />
              {apnsTouched && apnsErrors.keyId && <span className="text-xs text-rose-700">{apnsErrors.keyId}</span>}
            </Field>
            <Field label="Apple team ID">
              <input className="input font-mono" value={apns.teamId} onChange={(e) => setApns({ ...apns, teamId: e.target.value.trim() })} />
              {apnsTouched && apnsErrors.teamId && <span className="text-xs text-rose-700">{apnsErrors.teamId}</span>}
            </Field>
            <Field label="Bundle ID" hint="The VoIP topic is this id followed by .voip.">
              <input className="input font-mono" value={apns.bundleId} onChange={(e) => setApns({ ...apns, bundleId: e.target.value.trim() })} />
              {apnsTouched && apnsErrors.bundleId && <span className="text-xs text-rose-700">{apnsErrors.bundleId}</span>}
            </Field>
            <Field label="APNs environment">
              <select className="input" value={apns.environment} onChange={(e) => setApns({ ...apns, environment: e.target.value as 'sandbox' | 'production' })}>
                <option value="sandbox">sandbox (development builds)</option>
                <option value="production">production (App Store / TestFlight)</option>
              </select>
            </Field>
          </div>
          <Field label="APNs auth key (.p8)">
            <textarea className="input h-28 font-mono text-xs" value={apns.privateKeyPem} onChange={(e) => setApns({ ...apns, privateKeyPem: e.target.value })} spellCheck={false} autoComplete="off" />
            {apnsTouched && apnsErrors.privateKeyPem && <span className="text-xs text-rose-700">{apnsErrors.privateKeyPem}</span>}
          </Field>
          <SubmitButton busy={action.busy} className="btn btn-primary">
            {s?.apns?.configured ? 'Replace APNs key' : 'Save APNs key'}
          </SubmitButton>
        </form>
        <p className="mt-3 text-xs text-slate-500">No VoIP push is sent for call cancellation: iOS requires every VoIP push to show a call. iPhone apps learn about cancellation through the application's own channel.</p>
      </section>

      <TestPush app={app} />
    </div>
  );
}

function TestPush({ app }: { app: ApplicationDetail }) {
  const devices = useResource(async () => (await api<{ items: DeviceView[] }>('GET', `/devices?appId=${app.id}&state=active&limit=100`)).items, [app.id]);
  const action = useAction();
  const [deviceId, setDeviceId] = useState('');
  const [result, setResult] = useState<PushResultView | null>(null);
  const pushable = (devices.data ?? []).filter((d) => d.push.kind !== 'none');

  return (
    <section className="card p-5" data-testid="push-test">
      <h3 className="font-medium">Send a test push</h3>
      <p className="mt-1 text-sm text-slate-600">Sends a harmless test message to one registered device and shows the real answer from Firebase or Apple.</p>
      <ErrorNote error={action.error} />
      {devices.loading && !devices.data ? (
        <Loading />
      ) : devices.error && !devices.data ? (
        <LoadFailed error={devices.error} onRetry={() => void devices.reload()} />
      ) : pushable.length === 0 ? (
        <div className="mt-3">
          <EmptyState testId="push-test-empty">No active device with a push token is registered for this application yet.</EmptyState>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <select className="input max-w-sm" aria-label="Device for the test push" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
            <option value="">Choose a device…</option>
            {pushable.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label ?? d.installationId} ({d.push.kind})
              </option>
            ))}
          </select>
          <button
            className="btn btn-primary"
            disabled={!deviceId || action.busy}
            onClick={() =>
              void action.run(async () => {
                setResult(await api<PushResultView>('POST', `/applications/${app.id}/push/test`, { deviceId }));
              })
            }
          >
            Send test push
          </button>
        </div>
      )}
      {result && (
        <div className="mt-3 text-sm" data-testid="push-test-result">
          <Badge tone={result.ok ? 'green' : 'red'}>{result.ok ? 'accepted by the provider' : 'failed'}</Badge>{' '}
          {result.status !== null && <span className="font-mono text-xs">HTTP {result.status}</span>} {result.error && <span className="text-rose-700">{result.error}</span>}
          {result.tokenInvalid && <p className="text-xs text-amber-800">The provider reported the token as invalid; it was cleared and the app must register again.</p>}
        </div>
      )}
      <CodeBlock title="What a device receives (data only, no secrets)" code={`{ "type": "bz.incoming_call", "callId": "…", "voiceAccountId": "…", "from": "+91…", "expiresAt": "…" }`} />
    </section>
  );
}
