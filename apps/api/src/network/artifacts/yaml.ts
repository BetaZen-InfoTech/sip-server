/**
 * Minimal YAML 1.2 emitter for JSON-compatible data (block style, keys in the given order, strings
 * always JSON-quoted, which is valid YAML). No parser: plan import is JSON only (ADR-73).
 */
export function toYaml(value: unknown, indent = 0): string {
  const pad = '  '.repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return `${pad}[]\n`;
    return value
      .map((v) => {
        if (isScalar(v) || isEmpty(v)) return `${pad}- ${scalar(v)}\n`;
        const inner = toYaml(v, indent + 1);
        // First line of the nested block continues on the dash line.
        return `${pad}- ${inner.slice((indent + 1) * 2)}`;
      })
      .join('');
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    if (!entries.length) return `${pad}{}\n`;
    return entries
      .map(([k, v]) => {
        const key = JSON.stringify(k);
        if (isScalar(v) || isEmpty(v)) return `${pad}${key}: ${scalar(v)}\n`;
        return `${pad}${key}:\n${toYaml(v, indent + 1)}`;
      })
      .join('');
  }
  return `${pad}${scalar(value)}\n`;
}

function isScalar(v: unknown): boolean {
  return v === null || typeof v !== 'object';
}
function isEmpty(v: unknown): boolean {
  return (Array.isArray(v) && v.length === 0) || (!!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);
}
function scalar(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return '[]';
  if (typeof v === 'object') return '{}';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return JSON.stringify(String(v));
}
