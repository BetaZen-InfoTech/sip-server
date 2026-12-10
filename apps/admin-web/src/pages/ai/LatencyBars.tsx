/** Plain SVG bar chart of reply delays in milliseconds. Bars above `warnMs` turn amber. */
export function LatencyBars({ values, warnMs = 1500, title }: { values: { label: string; ms: number }[]; warnMs?: number; title: string }) {
  if (values.length === 0) return <div className="text-sm text-slate-500">No delay measurements yet.</div>;
  const max = Math.max(warnMs, ...values.map((v) => v.ms));
  const bw = 18;
  const gap = 6;
  const h = 90;
  const w = values.length * (bw + gap) + gap;
  return (
    <figure data-testid="latency-bars">
      <svg width={w} height={h + 22} role="img" aria-label={title} className="max-w-full overflow-visible">
        <line x1="0" x2={w} y1={h - (warnMs / max) * h} y2={h - (warnMs / max) * h} stroke="#f59e0b" strokeDasharray="3 3" />
        {values.map((v, i) => {
          const bh = Math.max(2, (v.ms / max) * h);
          return (
            <g key={i} transform={`translate(${gap + i * (bw + gap)},0)`}>
              <rect y={h - bh} width={bw} height={bh} rx="2" fill={v.ms > warnMs ? '#f59e0b' : '#0ea5e9'}>
                <title>{`${v.label}: ${v.ms} ms`}</title>
              </rect>
              <text x={bw / 2} y={h + 14} fontSize="9" textAnchor="middle" fill="#64748b">
                {v.label}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-1 text-xs text-slate-500">
        {title}. Dashed line: warning level {warnMs} ms.
      </figcaption>
    </figure>
  );
}
