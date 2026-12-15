/** YAML 1.2 serializer for JSON-compatible data (block style, 2-space indent). */

const RESERVED = /^(?:true|false|null|yes|no|on|off|y|n|~)$/i;
const PLAIN = /^[A-Za-z_$/][A-Za-z0-9_$/.-]*(?: [A-Za-z0-9_$/.-]+)*$/;
// eslint-disable-next-line no-control-regex
const BAD_FOR_BLOCK = /[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029\r]/;

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (n >= 0xdc00 && n <= 0xdfff) i++;
      else return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

function quote(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (c < 0x20 || c === 0x7f || c === 0x85 || c === 0x2028 || c === 0x2029) out += `\\u${c.toString(16).padStart(4, '0')}`;
    else if (c >= 0xd800 && c <= 0xdfff) out += '\\uFFFD';
    else out += ch;
  }
  return `${out}"`;
}

function scalarString(s: string): string {
  if (s === '') return '""';
  if (PLAIN.test(s) && !RESERVED.test(s) && !/[ ]$/.test(s)) return s;
  return quote(s);
}

/** A block scalar header+lines for a multi-line string, or null when it must be double-quoted. */
function blockScalar(s: string): { header: string; lines: string[] } | null {
  if (!s.includes('\n') || BAD_FOR_BLOCK.test(s) || hasLoneSurrogate(s) || !s.trim() || s.startsWith('\n')) return null;
  const trailing = /\n*$/.exec(s)![0].length;
  const chomp = trailing === 0 ? '-' : trailing === 1 ? '' : '+';
  const body = trailing ? s.slice(0, s.length - trailing) : s;
  const lines = body.split('\n');
  if (trailing > 1) for (let i = 1; i < trailing; i++) lines.push('');
  const lead = /^[ \t]/.test(lines[0] ?? '') ? '2' : '';
  return { header: `|${lead}${chomp}`, lines };
}

function key(k: string): string {
  return scalarString(k);
}

function isEmptyContainer(v: unknown): boolean {
  return (Array.isArray(v) && v.length === 0) || (isPlainObject(v) && Object.keys(v).length === 0);
}
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function normalise(v: unknown): unknown {
  if (v && typeof v === 'object' && typeof (v as { toJSON?: unknown }).toJSON === 'function') return (v as { toJSON(): unknown }).toJSON();
  if (typeof v === 'bigint') return v.toString();
  return v;
}

/** Inline scalar text (or an empty container) for non-container values. */
function inlineValue(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return Number.isNaN(v) ? '.nan' : v === Infinity ? '.inf' : v === -Infinity ? '-.inf' : Object.is(v, -0) ? '-0.0' : String(v);
  if (typeof v === 'string') return scalarString(v);
  if (Array.isArray(v)) return '[]';
  if (isPlainObject(v)) return '{}';
  return quote(String(v));
}

function render(v: unknown, ind: number, depth: number, stack: Set<object>): string[] {
  if (depth > 200) throw new Error('toYaml: structure too deep');
  const pad = ' '.repeat(ind);
  const lines: string[] = [];
  if (stack.has(v as object)) throw new Error('toYaml: circular structure');
  stack.add(v as object);
  if (Array.isArray(v)) {
    for (const raw of v) {
      const item = normalise(raw);
      if (typeof item === 'string' && blockScalar(item)) {
        const b = blockScalar(item)!;
        lines.push(`${pad}- ${b.header}`, ...b.lines.map((l) => (l ? `${pad}  ${l}` : '')));
      } else if (item && typeof item === 'object' && !isEmptyContainer(item)) {
        const sub = render(item, ind + 2, depth + 1, stack);
        sub[0] = `${pad}- ${(sub[0] ?? '').slice(ind + 2)}`;
        lines.push(...sub);
      } else lines.push(`${pad}- ${inlineValue(item)}`);
    }
  } else {
    for (const [k, raw] of Object.entries(v as Record<string, unknown>)) {
      const val = normalise(raw);
      if (val === undefined) continue;
      if (typeof val === 'string' && blockScalar(val)) {
        const b = blockScalar(val)!;
        lines.push(`${pad}${key(k)}: ${b.header}`, ...b.lines.map((l) => (l ? `${pad}  ${l}` : '')));
      } else if (val && typeof val === 'object' && !isEmptyContainer(val)) {
        lines.push(`${pad}${key(k)}:`, ...render(val, ind + 2, depth + 1, stack));
      } else lines.push(`${pad}${key(k)}: ${inlineValue(val)}`);
    }
  }
  stack.delete(v as object);
  return lines;
}

export function toYaml(value: unknown): string {
  const v = normalise(value);
  if (v && typeof v === 'object' && !isEmptyContainer(v)) return `${render(v, 0, 0, new Set()).join('\n')}\n`;
  if (typeof v === 'string' && v.includes('\n')) return `${quote(v)}\n`;
  return `${inlineValue(v)}\n`;
}
