import { useMemo, useState } from 'react';
import { api, type ApplicationDetail } from '../../api';
import { useStepUp } from '../../StepUp';
import { Badge, ErrorNote, Field, Spinner } from '../../ui';
import { useAction } from './hooks';

interface AgencyRow {
  agencyId: string;
  workstations: string;
}
interface StorefrontRow {
  host: string;
  workstationId: string;
}

const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function asStrings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

function readAgencies(m: Record<string, unknown>): AgencyRow[] {
  return (Array.isArray(m.agencies) ? m.agencies : []).map((a) => {
    const r = a as { agencyId?: unknown; workstationIds?: unknown };
    return { agencyId: String(r.agencyId ?? ''), workstations: asStrings(r.workstationIds).join(', ') };
  });
}
function readStorefronts(m: Record<string, unknown>): StorefrontRow[] {
  return (Array.isArray(m.storefronts) ? m.storefronts : []).map((s) => {
    const r = s as { host?: unknown; workstationId?: unknown };
    return { host: String(r.host ?? ''), workstationId: String(r.workstationId ?? '') };
  });
}
const split = (s: string) => s.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

/**
 * Structured editor for the Bizenly mapping (agencies, their workstations, storefront hostnames). It writes through the existing
 * PATCH /applications/:id (step-up) and validates the same rules the server enforces. Legacy fields from 0.7 stay read-only
 * until the owner moves them into the agencies list.
 */
export function MappingEditor({ app, onSaved }: { app: ApplicationDetail; onSaved: () => void }) {
  const withStepUp = useStepUp();
  const { busy, error, run } = useAction();
  const m = app.mapping;
  const legacyAgency = typeof m.agencyId === 'string' ? m.agencyId : null;
  const legacyWorkstations = asStrings(m.workstationIds);
  const [legacyMigrated, setLegacyMigrated] = useState(false);
  const [agencies, setAgencies] = useState<AgencyRow[]>(() => readAgencies(m));
  const [storefronts, setStorefronts] = useState<StorefrontRow[]>(() => readStorefronts(m));
  const [problems, setProblems] = useState<string[]>([]);
  const [saved, setSaved] = useState(false);

  const effectiveLegacy = legacyMigrated ? [] : legacyWorkstations;
  const mapped = useMemo(() => [...effectiveLegacy, ...agencies.flatMap((a) => split(a.workstations))], [effectiveLegacy, agencies]);

  function migrate() {
    setAgencies([...agencies, { agencyId: legacyAgency ?? '', workstations: legacyWorkstations.join(', ') }]);
    setLegacyMigrated(true);
  }

  function validate(): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const w of mapped) {
      if (!ID_RE.test(w)) out.push(`Workstation ID "${w}" has characters that are not allowed (letters, digits and . _ : - only).`);
      if (seen.has(w)) out.push(`Workstation "${w}" appears more than once. Each workstation belongs to exactly one agency.`);
      seen.add(w);
    }
    if (mapped.length > 5000) out.push('At most 5000 workstations are allowed.');
    const aSeen = new Set<string>();
    agencies.forEach((a, i) => {
      if (!ID_RE.test(a.agencyId.trim())) out.push(`Agency ${i + 1}: enter an agency ID (letters, digits and . _ : - only).`);
      else if (aSeen.has(a.agencyId.trim()) || (!legacyMigrated && a.agencyId.trim() === legacyAgency)) out.push(`Agency "${a.agencyId.trim()}" is listed twice.`);
      aSeen.add(a.agencyId.trim());
      if (split(a.workstations).length === 0) out.push(`Agency ${i + 1}: add at least one workstation ID.`);
    });
    const hosts = new Set<string>();
    storefronts.forEach((s, i) => {
      const h = s.host.trim().toLowerCase();
      if (!HOST_RE.test(h)) out.push(`Storefront ${i + 1}: "${s.host}" is not a valid hostname.`);
      if (hosts.has(h)) out.push(`Storefront host "${h}" is listed twice.`);
      hosts.add(h);
      if (!mapped.includes(s.workstationId)) out.push(`Storefront ${h || i + 1}: choose a workstation that is mapped above.`);
    });
    return out;
  }

  async function save() {
    setSaved(false);
    const p = validate();
    setProblems(p);
    if (p.length > 0) return;
    if (!window.confirm('Save the mapping? Workstations removed from it lose access on the very next request of their tokens.')) return;
    const next: Record<string, unknown> = { ...m };
    next.agencies = agencies.map((a) => ({ agencyId: a.agencyId.trim(), workstationIds: split(a.workstations) }));
    next.storefronts = storefronts.map((s) => ({ host: s.host.trim().toLowerCase(), workstationId: s.workstationId }));
    if (legacyMigrated) {
      delete next.agencyId;
      next.workstationIds = [];
    }
    const ok = await run(async () => {
      await withStepUp(() => api('PATCH', `/applications/${app.id}`, { mapping: next }));
      return true;
    });
    if (ok) {
      setSaved(true);
      onSaved();
    }
  }

  return (
    <div className="space-y-5" data-testid="bizenly-mapping">
      <p className="text-sm text-slate-600">
        The mapping decides which Bizenly agencies, workstations and storefront hostnames may use voice. It is owner-controlled: Bizenly cannot change it, and a removed
        workstation stops working on the next request.
      </p>
      {(legacyAgency || legacyWorkstations.length > 0) && !legacyMigrated && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm" data-testid="bizenly-legacy">
          <div className="font-medium">Existing mapping (read-only)</div>
          <div className="mt-1 text-slate-700">
            Agency: <span className="font-mono text-xs">{legacyAgency ?? '—'}</span>, workstations: <span className="break-all font-mono text-xs">{legacyWorkstations.join(', ') || '—'}</span>
          </div>
          <button type="button" className="btn btn-secondary mt-2 px-2 py-1 text-xs" onClick={migrate}>
            Move into the agencies list below
          </button>
        </div>
      )}
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="font-medium">Agencies and workstations</h4>
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setAgencies([...agencies, { agencyId: '', workstations: '' }])}>
            Add agency
          </button>
        </div>
        {agencies.length === 0 && <p className="text-sm text-slate-500">No agencies yet.</p>}
        {agencies.map((a, i) => (
          <div key={i} className="mb-3 grid grid-cols-1 gap-x-3 rounded-lg border border-slate-200 p-3 md:grid-cols-[14rem_minmax(0,1fr)_auto]">
            <Field label={`Agency ${i + 1} ID`}>
              <input className="input font-mono" value={a.agencyId} onChange={(e) => setAgencies(agencies.map((x, j) => (j === i ? { ...x, agencyId: e.target.value } : x)))} />
            </Field>
            <Field label={`Agency ${i + 1} workstation IDs`} hint="Separated by commas or spaces.">
              <input className="input font-mono" value={a.workstations} onChange={(e) => setAgencies(agencies.map((x, j) => (j === i ? { ...x, workstations: e.target.value } : x)))} />
            </Field>
            <div className="flex items-end pb-4">
              <button type="button" className="btn btn-secondary px-2 py-1 text-xs" aria-label={`Remove agency ${i + 1}`} onClick={() => setAgencies(agencies.filter((_, j) => j !== i))}>
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="font-medium">Storefront hostnames</h4>
          <button type="button" className="btn btn-secondary px-2 py-1 text-xs" onClick={() => setStorefronts([...storefronts, { host: '', workstationId: '' }])}>
            Add storefront
          </button>
        </div>
        <p className="mb-2 text-xs text-slate-500">A storefront hostname resolves to one workstation, so a token can be bound by the hostname the visitor used. Nothing here changes the storefront's own DNS.</p>
        {storefronts.length === 0 && <p className="text-sm text-slate-500">No storefront hostnames.</p>}
        {storefronts.map((s, i) => (
          <div key={i} className="mb-3 grid grid-cols-1 gap-x-3 rounded-lg border border-slate-200 p-3 md:grid-cols-[minmax(0,1fr)_14rem_auto]">
            <Field label={`Storefront ${i + 1} hostname`}>
              <input className="input font-mono" value={s.host} onChange={(e) => setStorefronts(storefronts.map((x, j) => (j === i ? { ...x, host: e.target.value } : x)))} placeholder="shop.example.com" />
            </Field>
            <Field label={`Storefront ${i + 1} workstation`}>
              <select className="input" value={s.workstationId} onChange={(e) => setStorefronts(storefronts.map((x, j) => (j === i ? { ...x, workstationId: e.target.value } : x)))}>
                <option value="">Choose…</option>
                {[...new Set(mapped)].map((w) => (
                  <option key={w} value={w}>
                    {w}
                  </option>
                ))}
              </select>
            </Field>
            <div className="flex items-end pb-4">
              <button type="button" className="btn btn-secondary px-2 py-1 text-xs" aria-label={`Remove storefront ${i + 1}`} onClick={() => setStorefronts(storefronts.filter((_, j) => j !== i))}>
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>
      {problems.length > 0 && (
        <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800" data-testid="mapping-problems">
          <ul className="list-disc pl-5">
            {problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <ErrorNote error={error} />
      <div className="flex items-center gap-3">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void save()}>
          {busy && <Spinner />}Save mapping
        </button>
        {saved && <Badge tone="green">saved</Badge>}
      </div>
    </div>
  );
}
