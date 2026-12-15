import { useEffect, useState } from 'react';
import { bzAdmin, type BzEntitlements, type BzEntitlementsInput } from '../../api-bizenly';
import { useStepUp } from '../../StepUp';
import { ErrorNote, Field, formatTime } from '../../ui';
import { useAction } from '../applications/hooks';
import { ConfirmPanel } from '../ops-common';

type NumKey = 'maxWorkstations' | 'maxAgencies' | 'maxDids' | 'channelsTotal' | 'aiSessionsTotal' | 'translationSessionsTotal' | 'conferenceLegsTotal' | 'reservationTtlSeconds' | 'quarantineDays';
type ListKey = 'allowedOperators' | 'allowedRegions' | 'webhookAllowedHosts';
type BoolKey = 'didSelfService' | 'channelSelfService' | 'allowCrossWorkstationInternalCalls' | 'webhookSelfService';

const NUM: { key: NumKey; label: string; min: number; max: number; hint: string }[] = [
  { key: 'maxWorkstations', label: 'Maximum workstations', min: 0, max: 5000, hint: 'How many workstations may exist for this application.' },
  { key: 'maxAgencies', label: 'Maximum agencies', min: 0, max: 1000, hint: 'How many agencies may exist.' },
  { key: 'maxDids', label: 'Maximum DIDs', min: 0, max: 1_000_000, hint: 'Numbers the application may hold at the same time.' },
  { key: 'channelsTotal', label: 'Channel pool (total)', min: 0, max: 1_000_000, hint: 'Concurrent calls Bizenly may divide between its workstations. It cannot go below the channels already allocated.' },
  { key: 'aiSessionsTotal', label: 'AI sessions (total)', min: 0, max: 1_000_000, hint: 'Concurrent AI agent sessions.' },
  { key: 'translationSessionsTotal', label: 'Translation sessions (total)', min: 0, max: 1_000_000, hint: 'Concurrent live-translation sessions.' },
  { key: 'conferenceLegsTotal', label: 'Conference legs (total)', min: 0, max: 1_000_000, hint: 'Concurrent conference participants.' },
  { key: 'reservationTtlSeconds', label: 'Reservation lifetime (seconds)', min: 60, max: 86400, hint: 'How long a reserved DID is held before it returns to the pool (60 to 86400).' },
  { key: 'quarantineDays', label: 'Quarantine after release (days)', min: 0, max: 365, hint: 'A released DID is not offered to anyone for this many days.' },
];
const LISTS: { key: ListKey; label: string; hint: string }[] = [
  { key: 'allowedOperators', label: 'Allowed operators', hint: 'Lowercase operator codes such as jio, airtel, vi, bsnl. Empty means no restriction.' },
  { key: 'allowedRegions', label: 'Allowed regions', hint: 'Region names the application may pick DIDs from. Empty means no restriction.' },
  { key: 'webhookAllowedHosts', label: 'Allowed webhook hosts', hint: 'Lowercase host names. A webhook registered through the API must use one of them. Empty means the application cannot register any.' },
];
const BOOLS: { key: BoolKey; label: string; hint: string }[] = [
  { key: 'didSelfService', label: 'Bizenly may reserve, assign and release DIDs itself', hint: 'Off: only you assign DIDs from this panel.' },
  { key: 'channelSelfService', label: 'Bizenly may change channel allocations itself', hint: 'Off: only you allocate channels.' },
  { key: 'allowCrossWorkstationInternalCalls', label: 'Internal calls between different workstations', hint: 'Off: internal calls stay inside one tenant.' },
  { key: 'webhookSelfService', label: 'Bizenly may register its own webhooks through the API', hint: 'Off: you register webhooks in this panel.' },
];

const OP_RE = /^[a-z]{2,20}$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const splitList = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

interface Draft {
  nums: Record<NumKey, string>;
  lists: Record<ListKey, string>;
  bools: Record<BoolKey, boolean>;
  workstationManagement: 'owner' | 'application';
  didPool: 'offered_only' | 'all_available';
  releaseActiveCalls: 'wait' | 'terminate';
}

function toDraft(e: BzEntitlements): Draft {
  return {
    nums: Object.fromEntries(NUM.map((n) => [n.key, String(e[n.key])])) as Record<NumKey, string>,
    lists: Object.fromEntries(LISTS.map((l) => [l.key, e[l.key].join(', ')])) as Record<ListKey, string>,
    bools: Object.fromEntries(BOOLS.map((b) => [b.key, e[b.key]])) as Record<BoolKey, boolean>,
    workstationManagement: e.workstationManagement,
    didPool: e.didPool,
    releaseActiveCalls: e.releaseActiveCalls,
  };
}

/** Validates the draft and returns the fields that differ from the stored value. */
export function diffEntitlements(e: BzEntitlements, d: Draft): { errors: Record<string, string>; patch: BzEntitlementsInput } {
  const errors: Record<string, string> = {};
  const patch: Record<string, unknown> = {};
  for (const n of NUM) {
    const raw = d.nums[n.key].trim();
    const v = Number(raw);
    if (raw === '' || !Number.isInteger(v) || v < n.min || v > n.max) errors[n.key] = `Enter a whole number from ${n.min} to ${n.max}.`;
    else if (v !== e[n.key]) patch[n.key] = v;
  }
  for (const l of LISTS) {
    const items = splitList(d.lists[l.key]).map((x) => x.toLowerCase());
    const bad = items.find((x) => (l.key === 'allowedOperators' ? !OP_RE.test(x) : l.key === 'webhookAllowedHosts' ? !HOST_RE.test(x) : x.length > 64));
    if (bad) errors[l.key] = l.key === 'allowedOperators' ? `"${bad}" is not an operator code (2 to 20 lowercase letters).` : l.key === 'webhookAllowedHosts' ? `"${bad}" is not a valid host name.` : `"${bad}" is too long.`;
    else {
      const uniq = [...new Set(items)];
      if (uniq.join('\n') !== e[l.key].join('\n')) patch[l.key] = uniq;
    }
  }
  for (const b of BOOLS) if (d.bools[b.key] !== e[b.key]) patch[b.key] = d.bools[b.key];
  if (d.workstationManagement !== e.workstationManagement) patch.workstationManagement = d.workstationManagement;
  if (d.didPool !== e.didPool) patch.didPool = d.didPool;
  if (d.releaseActiveCalls !== e.releaseActiveCalls) patch.releaseActiveCalls = d.releaseActiveCalls;
  if (!errors.channelsTotal && typeof patch.channelsTotal === 'number' && patch.channelsTotal < e.channelsCommitted) errors.channelsTotal = `${e.channelsCommitted} channels are already allocated to workstations; release some first.`;
  return { errors, patch: patch as BzEntitlementsInput };
}

/** "Integration settings": what Bizenly may manage by itself, and the limits that apply. Saving needs a fresh identity check. */
export function EntitlementsEditor({ appId, onSaved }: { appId: string; onSaved?: () => void }) {
  const withStepUp = useStepUp();
  const act = useAction();
  const [ent, setEnt] = useState<BzEntitlements | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saved, setSaved] = useState(false);

  const load = () =>
    bzAdmin
      .entitlements(appId)
      .then((e) => {
        setEnt(e);
        setDraft(toDraft(e));
        setLoadError(null);
      })
      .catch(setLoadError);
  useEffect(() => {
    setEnt(null);
    setDraft(null);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId]);

  if (loadError && !ent) return <ErrorNote error={loadError} />;
  if (!ent || !draft) return <p className="text-sm text-slate-500">Loading settings…</p>;

  const { errors, patch } = diffEntitlements(ent, draft);
  const changed = Object.keys(patch).length;
  const hasErrors = Object.keys(errors).length > 0;

  async function save() {
    if (!ent) return;
    const r = await act.run(() => withStepUp(() => bzAdmin.putEntitlements(appId, { ...patch, expectedVersion: ent.version })));
    if (r) {
      setEnt(r);
      setDraft(toDraft(r));
      setConfirming(false);
      setSaved(true);
      onSaved?.();
    }
  }

  const errText = (k: string) => (errors[k] ? <span className="text-rose-700">{errors[k]}</span> : null);

  return (
    <div className="space-y-5" data-testid="bizenly-entitlements-wrap">
    <form
      className="space-y-5"
      data-testid="bizenly-entitlements"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        if (!hasErrors && changed > 0) setConfirming(true);
      }}
    >
      <p className="text-sm text-slate-600">
        Defaults deny everything. These settings decide what Bizenly may do through its API without asking you, and the limits that apply. Version {ent.version}
        {ent.updatedAt ? `, last changed ${formatTime(ent.updatedAt)}` : ', never changed (defaults)'}.
      </p>
      <div className="grid gap-4 md:grid-cols-3">
        <Field label="Who manages workstations" hint="Owner: you create them here. Application: Bizenly creates them through the API.">
          <select className="input" value={draft.workstationManagement} onChange={(e) => setDraft({ ...draft, workstationManagement: e.target.value as Draft['workstationManagement'] })} data-testid="ent-workstationManagement">
            <option value="owner">Owner (this panel)</option>
            <option value="application">Application (Bizenly API)</option>
          </select>
        </Field>
        <Field label="Which DIDs Bizenly may pick" hint="Offered only: numbers you offered to it. All available: any free number inside the operator and region limits.">
          <select className="input" value={draft.didPool} onChange={(e) => setDraft({ ...draft, didPool: e.target.value as Draft['didPool'] })} data-testid="ent-didPool">
            <option value="offered_only">Offered numbers only</option>
            <option value="all_available">All available numbers</option>
          </select>
        </Field>
        <Field label="Release while calls are live" hint="Wait: the release finishes after the calls end. Terminate: the calls are ended.">
          <select className="input" value={draft.releaseActiveCalls} onChange={(e) => setDraft({ ...draft, releaseActiveCalls: e.target.value as Draft['releaseActiveCalls'] })} data-testid="ent-releaseActiveCalls">
            <option value="wait">Wait for the calls</option>
            <option value="terminate">End the calls</option>
          </select>
        </Field>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {NUM.map((n) => (
          <Field key={n.key} label={n.label} hint={errText(n.key) ?? n.hint}>
            <input
              className={`input ${errors[n.key] ? 'border-rose-400' : ''}`}
              inputMode="numeric"
              value={draft.nums[n.key]}
              onChange={(e) => setDraft({ ...draft, nums: { ...draft.nums, [n.key]: e.target.value } })}
              aria-invalid={!!errors[n.key]}
              data-testid={`ent-${n.key}`}
            />
          </Field>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {LISTS.map((l) => (
          <Field key={l.key} label={l.label} hint={errText(l.key) ?? l.hint}>
            <textarea
              className={`input min-h-[4.5rem] font-mono text-xs ${errors[l.key] ? 'border-rose-400' : ''}`}
              value={draft.lists[l.key]}
              onChange={(e) => setDraft({ ...draft, lists: { ...draft.lists, [l.key]: e.target.value } })}
              aria-invalid={!!errors[l.key]}
              data-testid={`ent-${l.key}`}
            />
          </Field>
        ))}
      </div>
      <div className="space-y-2">
        {BOOLS.map((b) => (
          <label key={b.key} className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={draft.bools[b.key]} onChange={(e) => setDraft({ ...draft, bools: { ...draft.bools, [b.key]: e.target.checked } })} data-testid={`ent-${b.key}`} />
            <span>
              <span className="font-medium">{b.label}</span>
              <span className="block text-xs text-slate-500">{b.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {!confirming && <ErrorNote error={act.error} />}
      {saved && <p className="text-sm text-emerald-700" role="status" data-testid="ent-saved">Settings saved.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-primary" disabled={act.busy || hasErrors || changed === 0} data-testid="ent-save">
          Review and save{changed > 0 ? ` (${changed})` : ''}
        </button>
        <button type="button" className="btn btn-secondary" disabled={act.busy || changed === 0} onClick={() => { setDraft(toDraft(ent)); setConfirming(false); }}>
          Discard changes
        </button>
        {hasErrors && <span className="self-center text-sm text-rose-700">Fix the marked fields first.</span>}
      </div>
    </form>
      {confirming && (
        <ConfirmPanel
          title="Save integration settings?"
          confirmLabel="Save settings"
          busy={act.busy}
          error={act.error}
          onConfirm={() => void save()}
          onCancel={() => setConfirming(false)}
          testId="ent-confirm"
        >
          <p>These fields change and take effect for Bizenly within seconds:</p>
          <ul className="mt-1 list-inside list-disc font-mono text-xs">
            {Object.entries(patch).map(([k, v]) => (
              <li key={k}>
                {k}: {Array.isArray(v) ? (v.length ? v.join(', ') : '(empty)') : String(v)}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-600">You will be asked to confirm your identity again. If somebody else saved in the meantime the save is refused and you reload the current values.</p>
        </ConfirmPanel>
      )}
    </div>
  );
}
