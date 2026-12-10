/** Hand-written SVG charts (no dependency, no inline script or style: fits the strict CSP). */

export interface ChartSeries {
  label: string;
  color: string;
  /** One value per time point; null = not measured (drawn as a gap, never as zero). */
  values: (number | null)[];
}

/** Colour-blind-safe categorical colours (Okabe-Ito subset). */
export const SERIES_COLORS = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00'] as const;

const W = 640;
const H = 180;
const PAD = { l: 48, r: 8, t: 8, b: 22 };

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}

export function LineChart({ title, times, series, format = (n) => String(Math.round(n * 100) / 100), fixedMax, testId }: { title: string; times: string[]; series: ChartSeries[]; format?: (n: number) => string; fixedMax?: number; testId?: string }) {
  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null && Number.isFinite(v));
  const n = times.length;
  if (n < 2 || all.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-600" data-testid={testId}>
        <div className="font-medium text-slate-700">{title}</div>
        Not measured in this period. A series stays empty (never zero) while its source cannot be read.
      </div>
    );
  }
  const max = fixedMax ?? niceMax(Math.max(...all));
  const x = (i: number) => PAD.l + (i / (n - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - Math.min(v, max) / max) * (H - PAD.t - PAD.b);
  const paths = series.map((s) => {
    let d = '';
    let pen = false;
    s.values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  });
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const first = new Date(times[0]!);
  const last = new Date(times[n - 1]!);
  const span = last.getTime() - first.getTime();
  const fmt = (d: Date) => (span > 36 * 3600_000 ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }));
  const latest = series.map((s) => {
    for (let i = s.values.length - 1; i >= 0; i--) if (s.values[i] !== null) return s.values[i];
    return null;
  });
  return (
    <figure className="m-0" data-testid={testId}>
      <figcaption className="mb-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className="font-medium text-slate-800">{title}</span>
        {series.map((s, i) => (
          <span key={s.label} className="inline-flex items-center gap-1 text-xs text-slate-600">
            <span className="inline-block h-0.5 w-4" aria-hidden="true">
              <svg width="16" height="4" viewBox="0 0 16 4"><rect width="16" height="3" y="0.5" fill={s.color} /></svg>
            </span>
            {s.label}
            <span className="text-slate-500">{latest[i] === null || latest[i] === undefined ? ': not measured' : `: ${format(latest[i]!)}`}</span>
          </span>
        ))}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${title}, ${series.map((s) => s.label).join(', ')}`}>
        <title>{title}</title>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="#e2e8f0" strokeWidth="1" />
            <text x={PAD.l - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#64748b">{format(t)}</text>
          </g>
        ))}
        <text x={PAD.l} y={H - 6} fontSize="11" fill="#64748b">{fmt(first)}</text>
        <text x={W - PAD.r} y={H - 6} textAnchor="end" fontSize="11" fill="#64748b">{fmt(last)}</text>
        {paths.map((d, i) => (d ? <path key={series[i]!.label} d={d} fill="none" stroke={series[i]!.color} strokeWidth="2" strokeLinejoin="round" /> : null))}
      </svg>
    </figure>
  );
}

/** Tiny trend line for a tile. Gaps for not-measured points. */
export function Sparkline({ values, color = '#0072B2', label }: { values: (number | null)[]; color?: string; label: string }) {
  const nums = values.filter((v): v is number => v !== null);
  if (values.length < 2 || nums.length < 2) return null;
  const lo = Math.min(...nums);
  const hi = Math.max(...nums);
  const w = 120;
  const h = 28;
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v === null) {
      pen = false;
      return;
    }
    const px = (i / (values.length - 1)) * w;
    const py = hi === lo ? h / 2 : h - 2 - ((v - lo) / (hi - lo)) * (h - 4);
    d += `${pen ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)} `;
    pen = true;
  });
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-7 w-full" role="img" aria-label={label}>
      <title>{label}</title>
      <path d={d.trim()} fill="none" stroke={color} strokeWidth="1.5" />
    </svg>
  );
}
