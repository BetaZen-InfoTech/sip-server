import { useEffect, useState, type FormEvent } from 'react';
import { api, type ApplicationDetail, type AppPolicy, type ExtensionRangeRow, type ProvisioningSettings, type PushStatusView, type UsageReport } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Loading, LoadFailed, SubmitButton } from '../../ui';
import { useAction, useResource } from './hooks';

const PREFIX = /^\+[1-9][0-9]{0,5}$/;

interface Form {
  maxVoiceAccounts: string;
  maxConcurrentCalls: string;
  callsPerMinute: string;
  requestsPerMinute: string;
  allowOutbound: boolean;
  allowedPrefixes: string;
  rangeFrom: string;
  rangeTo: string;
  ringEnabled: boolean;
  ringTimeout: string;
  joinTimeout: string;
  reconnect: string;
  fallback: 'none' | 'sip';
  directPush: boolean;
  pushTargets: 'voice_account' | 'tenant';
  maxDevices: string;
}

function toForm(p: AppPolicy): Form {
  return {
    maxVoiceAccounts: String(p.maxVoiceAccounts),
    maxConcurrentCalls: String(p.maxConcurrentCalls),
    callsPerMinute: String(p.callsPerMinute),
    requestsPerMinute: String(p.requestsPerMinute),
    allowOutbound: p.allowOutbound,
    allowedPrefixes: p.allowedPrefixes.join(', '),
    rangeFrom: p.extensionRange ? String(p.extensionRange.from) : '',
    rangeTo: p.extensionRange ? String(p.extensionRange.to) : '',
    ringEnabled: p.ring?.enabled ?? true,
    ringTimeout: String(p.ring?.ringTimeoutSec ?? 30),
    joinTimeout: String(p.ring?.joinTimeoutSec ?? 20),
    reconnect: String(p.ring?.reconnectSec ?? 30),
    fallback: p.ring?.fallback ?? 'none',
    directPush: p.ring?.directPush ?? false,
    pushTargets: p.ring?.pushTargets ?? 'voice_account',
    maxDevices: String(p.ring?.maxDevicesPerVoiceAccount ?? 5),
  };
}

function intIn(v: string, lo: number, hi: number): boolean {
  return /^\d+$/.test(v) && Number(v) >= lo && Number(v) <= hi;
}

/** Client-side checks that mirror the server's; the server stays the authority. */
export function validatePolicy(f: Form): Record<string, string> {
  const e: Record<string, string> = {};
  if (!intIn(f.maxVoiceAccounts, 0, 10000)) e.maxVoiceAccounts = 'Whole number from 0 to 10000.';
  if (!intIn(f.maxConcurrentCalls, 0, 1000)) e.maxConcurrentCalls = 'Whole number from 0 to 1000.';
  if (!intIn(f.callsPerMinute, 1, 600)) e.callsPerMinute = 'Whole number from 1 to 600.';
  if (!intIn(f.requestsPerMinute, 60, 6000)) e.requestsPerMinute = 'Whole number from 60 to 6000.';
  const prefixes = f.allowedPrefixes.split(',').map((s) => s.trim()).filter(Boolean);
  if (prefixes.length > 20) e.allowedPrefixes = 'At most 20 prefixes.';
  else if (prefixes.some((p) => !PREFIX.test(p))) e.allowedPrefixes = 'Each prefix looks like +91 (a plus sign and 1 to 6 digits, not starting with 0).';
  if (f.rangeFrom || f.rangeTo) {
    if (!/^\d{3,6}$/.test(f.rangeFrom) || !/^\d{3,6}$/.test(f.rangeTo)) e.range = 'Both ends must be 3 to 6 digit extensions.';
    else if (Number(f.rangeFrom) > Number(f.rangeTo)) e.range = 'The first extension must not be above the last.';
    else if (Number(f.rangeTo) - Number(f.rangeFrom) + 1 > 10000) e.range = 'A range holds at most 10000 extensions.';
  }
  if (!intIn(f.ringTimeout, 10, 120)) e.ringTimeout = 'Whole number of seconds from 10 to 120.';
  if (!intIn(f.joinTimeout, 5, 60)) e.joinTimeout = 'Whole number of seconds from 5 to 60.';
  if (!intIn(f.reconnect, 0, 120)) e.reconnect = 'Whole number of seconds from 0 to 120 (0 = no reconnection).';
  if (!intIn(f.maxDevices, 1, 20)) e.maxDevices = 'Whole number from 1 to 20.';
  return e;
}

export function Policy({ app }: { app: ApplicationDetail }) {
  const withStepUp = useStepUp();
  const policy = useResource(async () => (await api<{ policy: AppPolicy }>('GET', `/applications/${app.id}/policy`)).policy, [app.id]);
  const ranges = useResource(async () => (await api<{ ranges?: ExtensionRangeRow[] } | ExtensionRangeRow[]>('GET', '/policies/extension-ranges')) as unknown, [app.id]);
  const usage = useResource(() => api<UsageReport>('GET', `/applications/${app.id}/usage`), [app.id]);
  const push = useResource(() => api<PushStatusView>('GET', `/applications/${app.id}/push`), [app.id]);
  const pushCreds = !!(push.data?.fcm?.configured || push.data?.apns?.configured);
  const { busy, error: actionError, run } = useAction();
  const [form, setForm] = useState<Form | null>(null);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (policy.data) setForm(toForm(policy.data));
  }, [policy.data]);

  if (policy.loading && !policy.data) return <Loading />;
  if (policy.error && !policy.data) return <LoadFailed error={policy.error} onRetry={() => void policy.reload()} />;
  if (!form) return <Loading />;
  const errors = validatePolicy(form);
  const set = (patch: Partial<Form>) => {
    setSaved(false);
    setForm({ ...form, ...patch });
  };

  const rangeRows: ExtensionRangeRow[] = Array.isArray(ranges.data) ? (ranges.data as ExtensionRangeRow[]) : ((ranges.data as { ranges?: ExtensionRangeRow[] } | null)?.ranges ?? []);
  const others = rangeRows.filter((r) => r.appId !== app.id);

  function suggestRange() {
    const size = Math.max(1, Number(form!.maxVoiceAccounts) || 100);
    const sorted = [...others].sort((a, b) => a.from - b.from);
    let start = 1000;
    for (const r of sorted) {
      if (start + size - 1 < r.from) break;
      start = Math.max(start, r.to + 1);
    }
    set({ rangeFrom: String(start), rangeTo: String(start + size - 1) });
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (Object.keys(errors).length) return;
    await run(async () => {
      await withStepUp(() =>
        api('PUT', `/applications/${app.id}/policy`, {
          maxVoiceAccounts: Number(form!.maxVoiceAccounts),
          maxConcurrentCalls: Number(form!.maxConcurrentCalls),
          callsPerMinute: Number(form!.callsPerMinute),
          requestsPerMinute: Number(form!.requestsPerMinute),
          allowOutbound: form!.allowOutbound,
          allowedPrefixes: form!.allowedPrefixes.split(',').map((s) => s.trim()).filter(Boolean),
          extensionRange: form!.rangeFrom ? { from: Number(form!.rangeFrom), to: Number(form!.rangeTo) } : null,
          ring: {
            enabled: form!.ringEnabled,
            ringTimeoutSec: Number(form!.ringTimeout),
            joinTimeoutSec: Number(form!.joinTimeout),
            reconnectSec: Number(form!.reconnect),
            fallback: form!.fallback,
            directPush: form!.directPush,
            pushTargets: form!.pushTargets,
            maxDevicesPerVoiceAccount: Number(form!.maxDevices),
          },
        }),
      );
      setSaved(true);
      await policy.reload(true);
      await usage.reload(true);
    });
  }

  const live = usage.data?.live;
  const noPush = form.directPush && !pushCreds;
  const show = (k: keyof Form | 'range') => (touched && errors[k] ? <span className="text-xs text-rose-700">{errors[k]}</span> : null);

  return (
    <div className="space-y-6" data-testid="app-policy">
      <section className="card p-5">
        <h3 className="font-medium">Policy &amp; quotas</h3>
        <p className="mt-1 text-sm text-slate-600">
          Limits for this application. The defaults are safe: no voice accounts, no concurrent calls and no outbound calling until you raise them. Lowering a limit never deletes anything; it only refuses
          new creations.
        </p>
        <ErrorNote error={actionError} />
        {saved && (
          <p className="mb-3 text-sm text-emerald-700" data-testid="policy-saved">
            Policy saved.
          </p>
        )}
        <form onSubmit={save} noValidate>
          <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
            <Field label="Maximum voice accounts" hint={live ? `In use: ${live.voiceAccounts.count}` : undefined}>
              <input className="input" inputMode="numeric" value={form.maxVoiceAccounts} onChange={(e) => set({ maxVoiceAccounts: e.target.value })} />
              {show('maxVoiceAccounts')}
            </Field>
            <Field label="Maximum concurrent calls" hint={live ? `Right now: ${live.activeCalls} active, ${live.originating} starting` : undefined}>
              <input className="input" inputMode="numeric" value={form.maxConcurrentCalls} onChange={(e) => set({ maxConcurrentCalls: e.target.value })} />
              {show('maxConcurrentCalls')}
            </Field>
            <Field label="Outgoing calls per minute" hint="1 to 600. Applies to POST /v1/calls.">
              <input className="input" inputMode="numeric" value={form.callsPerMinute} onChange={(e) => set({ callsPerMinute: e.target.value })} />
              {show('callsPerMinute')}
            </Field>
            <Field label="API requests per minute" hint="60 to 6000. Counted per application token bucket.">
              <input className="input" inputMode="numeric" value={form.requestsPerMinute} onChange={(e) => set({ requestsPerMinute: e.target.value })} />
              {show('requestsPerMinute')}
            </Field>
          </div>
          <label className="mb-4 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={form.allowOutbound} onChange={(e) => set({ allowOutbound: e.target.checked })} />
            Allow calls to external numbers (through your trunks)
          </label>
          <Field label="Allowed destination prefixes (comma separated)" hint="Outbound calls and caller-ID accounts are limited to these prefixes, e.g. +91.">
            <input className="input font-mono" value={form.allowedPrefixes} onChange={(e) => set({ allowedPrefixes: e.target.value })} placeholder="+91" />
            {show('allowedPrefixes')}
          </Field>
          <fieldset className="mb-4">
            <legend className="label">Extension range for voice accounts</legend>
            <div className="flex flex-wrap items-center gap-2">
              <input className="input w-28" inputMode="numeric" aria-label="First extension" value={form.rangeFrom} onChange={(e) => set({ rangeFrom: e.target.value })} placeholder="2000" />
              <span>to</span>
              <input className="input w-28" inputMode="numeric" aria-label="Last extension" value={form.rangeTo} onChange={(e) => set({ rangeTo: e.target.value })} placeholder="2099" />
              <button type="button" className="btn btn-secondary" onClick={suggestRange} disabled={ranges.loading && !ranges.data}>
                Suggest free range
              </button>
            </div>
            {show('range')}
            <p className="mt-1 text-xs text-slate-500">
              Ranges of different applications must not overlap.
              {others.length > 0 && ` Taken: ${others.map((r) => `${r.appName ?? 'other app'} ${r.from}-${r.to}`).join(', ')}.`}
              {ranges.error != null && ' (Could not load the other ranges; the server still checks the overlap.)'}
            </p>
          </fieldset>
          <fieldset className="mb-4 rounded-lg border border-slate-200 p-4" data-testid="ring-policy">
            <legend className="px-1 text-sm font-medium">Incoming calls (ring and answer)</legend>
            <p className="mb-3 text-xs text-slate-500">
              Applies to voice accounts whose incoming mode is "claim": the caller keeps ringing while the application notifies its devices; the first device to answer gets the call.
            </p>
            <label className="mb-3 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.ringEnabled} onChange={(e) => set({ ringEnabled: e.target.checked })} />
              Enable ring sessions for this application
            </label>
            <div className="grid grid-cols-1 gap-x-4 md:grid-cols-2">
              <Field label="Ring timeout (seconds)" hint="10 to 120. How long devices may ring.">
                <input className="input" inputMode="numeric" value={form.ringTimeout} onChange={(e) => set({ ringTimeout: e.target.value })} />
                {show('ringTimeout')}
              </Field>
              <Field label="Join timeout (seconds)" hint="5 to 60. Time from accept until the device must have connected.">
                <input className="input" inputMode="numeric" value={form.joinTimeout} onChange={(e) => set({ joinTimeout: e.target.value })} />
                {show('joinTimeout')}
              </Field>
              <Field label="Reconnect window (seconds)" hint="0 to 120. How long a call waits for a dropped device to rejoin; 0 ends the call at once.">
                <input className="input" inputMode="numeric" value={form.reconnect} onChange={(e) => set({ reconnect: e.target.value })} />
                {show('reconnect')}
              </Field>
              <Field label="Maximum devices per voice account" hint="1 to 20.">
                <input className="input" inputMode="numeric" value={form.maxDevices} onChange={(e) => set({ maxDevices: e.target.value })} />
                {show('maxDevices')}
              </Field>
              <Field label="When nobody answers">
                <select className="input" value={form.fallback} onChange={(e) => set({ fallback: e.target.value as 'none' | 'sip' })}>
                  <option value="none">End the call as missed</option>
                  <option value="sip">Ring the voice account's SIP phone</option>
                </select>
              </Field>
              <Field label="Direct push goes to">
                <select className="input" value={form.pushTargets} onChange={(e) => set({ pushTargets: e.target.value as 'voice_account' | 'tenant' })}>
                  <option value="voice_account">Devices of the called voice account</option>
                  <option value="tenant">Devices of every voice account in the tenant</option>
                </select>
              </Field>
            </div>
            <label className="mb-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.directPush} onChange={(e) => set({ directPush: e.target.checked })} />
              Direct push from this server (needs push credentials)
            </label>
            {noPush && (
              <p className="text-xs text-amber-800" data-testid="direct-push-warning">
                No push credentials are stored for this application, so the server will refuse to save this. Add them on the Push tab first.
              </p>
            )}
          </fieldset>
          <SubmitButton busy={busy} className="btn btn-primary">
            Save policy
          </SubmitButton>
        </form>
      </section>
      <AutoApply />
    </div>
  );
}

function AutoApply() {
  const withStepUp = useStepUp();
  const settings = useResource(() => api<ProvisioningSettings>('GET', '/provisioning/settings'), []);
  const { busy, error, run } = useAction();
  const on = settings.data?.autoApply ?? false;

  async function toggle() {
    const next = !on;
    if (next && !window.confirm('Turn on automatic apply? About 30 seconds after a voice account changes, the SIP configuration is applied for you. That also deploys any other saved, unapplied SIP changes.')) return;
    await run(async () => {
      const call = () => api('PUT', '/provisioning/settings', { autoApply: next });
      if (next) await withStepUp(call);
      else await call();
      await settings.reload(true);
    });
  }

  return (
    <section className="card p-5" data-testid="auto-apply">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Auto-apply voice account changes</h3>
        {settings.data && <Badge tone={on ? 'amber' : 'gray'}>{on ? 'on' : 'off'}</Badge>}
      </div>
      <p className="mt-1 text-sm text-slate-600">
        Global setting for all applications. When off (the default), new voice accounts wait as <em>pending apply</em> until you apply the SIP configuration yourself. When on, the system applies
        about 30 seconds after the last change, and that also deploys any other saved, unapplied SIP changes.
      </p>
      <ErrorNote error={error} />
      {settings.loading && !settings.data ? (
        <Loading />
      ) : settings.error && !settings.data ? (
        <LoadFailed error={settings.error} onRetry={() => void settings.reload()} />
      ) : (
        <button type="button" className="btn btn-secondary mt-3" disabled={busy} onClick={() => void toggle()}>
          {on ? 'Turn off automatic apply' : 'Turn on automatic apply'}
        </button>
      )}
    </section>
  );
}

