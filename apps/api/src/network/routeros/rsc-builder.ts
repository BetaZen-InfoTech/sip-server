import { createHash } from 'node:crypto';
import { NetError } from '../contracts';
import { WG_KEY_RE } from '../vpn/wg-keys';

/**
 * Typed RouterOS v7 script builder (ADR-72). Every value reaches the script through a validator in
 * `q`; every line is checked once more before it is emitted, so a bad value fails generation
 * instead of producing a script. Objects carry comment="betazen:<profile>:<key>" and are guarded
 * so that importing the file twice changes nothing.
 */

export const GENERATOR_VERSION = 1;
export const MIN_ROS = '7.12';

const NAME_RE = /^[A-Za-z0-9._/-]{1,32}$/;
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const CIDR_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\/(?:3[0-2]|[12]?\d)$/;

function bad(what: string, v: unknown): never {
  throw new NetError('validation_failed', `refusing to put ${what} into a RouterOS script: ${JSON.stringify(String(v)).slice(0, 60)}`);
}

export const q = {
  name: (v: string): string => (NAME_RE.test(v) ? v : bad('an unsafe name', v)),
  ip: (v: string): string => (IPV4_RE.test(v) ? v : bad('an invalid IPv4 address', v)),
  cidr: (v: string): string => (CIDR_RE.test(v) ? v : bad('an invalid CIDR', v)),
  int: (v: number, min: number, max: number): string => (Number.isInteger(v) && v >= min && v <= max ? String(v) : bad('an out-of-range number', v)),
  host: (v: string): string => (IPV4_RE.test(v) || /^(?=.{1,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(v) ? v : bad('an invalid host name', v)),
  key: (v: string): string => (WG_KEY_RE.test(v) ? v : bad('an invalid WireGuard key', v)),
  /** Free text becomes a short, harmless label. */
  label: (v: string): string => v.replace(/[^A-Za-z0-9 ._-]/g, '').trim().slice(0, 40) || 'unnamed',
  /** Quoted token (names, addresses already validated). */
  s: (v: string): string => `"${v}"`,
};

const COMMENT_SAFE = /[^A-Za-z0-9 ._:/,=+()#-]/g;
const comment = (t: string) => t.replace(COMMENT_SAFE, '?');

/** Last gate before a line is emitted. */
function assertLine(line: string): void {
  if (/[\r\n;$`\\{}()]/.test(line)) bad('a forbidden character', line);
  if (!/^[A-Za-z0-9 ._:/,=+\-"@*\[\]]*$/.test(line)) bad('a forbidden character', line);
  if ((line.match(/"/g) ?? []).length % 2 !== 0) bad('an unbalanced quote', line);
  const stripped = line.replace(/\[\/?[a-z/-]* ?find [A-Za-z0-9 ._:/,=+\-"@*]*\]/g, '');
  if (/[\[\]]/.test(stripped)) bad('unexpected brackets', line);
}

export interface RscHeader {
  profile: string;
  title: string;
  device: string;
  revision: number;
  /** File name the owner will upload (shown in the import command). */
  filename?: string;
  /** Where the commands run, in plain words. */
  extraNotes?: string[];
}

/** The one name of a generated RouterOS file: used for the download, the `/import file-name=` line in its header and every guide. */
export function rscFilename(profile: string, deviceLabel: string): string {
  const slug = deviceLabel.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'device';
  return `${profile}-${slug}.rsc`;
}

export class Rsc {
  private readonly lines: string[] = [];
  constructor(private readonly h: RscHeader) {}

  section(title: string): this {
    this.lines.push('', `# ---- ${comment(title)}`);
    return this;
  }
  comment(text: string): this {
    for (const l of text.split('\n')) this.lines.push(`# ${comment(l)}`);
    return this;
  }
  put(msg: string): this {
    const m = msg.replace(/[^A-Za-z0-9 ._:/,=+()#-]/g, '?');
    this.lines.push(`:put "${m}"`);
    return this;
  }

  private tag(key: string): string {
    return `comment="betazen:${this.h.profile}:${q.name(key)}"`;
  }

  /**
   * Create the object when `findExpr` matches nothing; with `setArgs` an existing object is updated
   * instead (so a second import with changed values converges). `top` puts a filter/nat rule first.
   */
  ensure(path: string, findExpr: string, addArgs: string, setArgs: string | undefined, key: string, opts: { top?: boolean } = {}): this {
    if (!/^(\/[a-z0-9-]+)+$/.test(path)) bad('a path', path);
    const add = `${path}/add ${addArgs}${opts.top ? ' place-before=0' : ''} ${this.tag(key)}`;
    const find = `[${path}/find ${findExpr}]`;
    const line = setArgs
      ? `:if ([:len ${find}] = 0) do={ ${add} } else={ ${path}/set ${find} ${setArgs} }`
      : `:if ([:len ${find}] = 0) do={ ${add} }`;
    // The :if scaffolding is ours; check the pieces that carry values.
    assertLine(add);
    assertLine(find.slice(1, -1).replace(`${path}/find `, `find `));
    if (setArgs) assertLine(setArgs);
    this.lines.push(line);
    return this;
  }

  /** Unconditional set of existing objects (used for VLAN filtering and similar single switches). */
  set(path: string, findExpr: string, args: string): this {
    if (!/^(\/[a-z0-9-]+)+$/.test(path)) bad('a path', path);
    assertLine(`find ${findExpr}`);
    assertLine(args);
    this.lines.push(`${path}/set [${path}/find ${findExpr}] ${args}`);
    return this;
  }

  /** Removes every object this generator tagged in `path` (rollback). */
  removeTagged(path: string, profilePrefix = 'betazen:'): this {
    if (!/^(\/[a-z0-9-]+)+$/.test(path)) bad('a path', path);
    this.lines.push(`:do { ${path}/remove [${path}/find comment~"^${profilePrefix}"] } on-error={}`);
    return this;
  }

  body(): string {
    return this.lines.join('\n');
  }

  render(): string {
    const body = this.body();
    const id = createHash('sha256').update(body).digest('hex').slice(0, 12);
    const file = this.h.filename ?? `${this.h.profile}.rsc`;
    const head = [
      '# BetaZen SIP Controller - generated RouterOS script (not applied automatically)',
      `# Profile: ${comment(this.h.profile)}   Generator: v${GENERATOR_VERSION}   Revision: ${this.h.revision}   Content id: ${id}`,
      `# For: ${comment(this.h.device)}`,
      `# ${comment(this.h.title)}`,
      `# Requires: RouterOS >= ${MIN_ROS} (version 7). Not for RouterOS 6 or SwOS.`,
      '#',
      '# Runs on: MikroTik Terminal (WinBox New Terminal, or SSH to the router). Nothing here runs on the VPS.',
      '# Before you import, take your own backup in that terminal (use your own password where asked):',
      '#   /export file=pre-betazen',
      '#   /system backup save name=pre-betazen',
      '# Upload this file (WinBox > Files > Upload), then import it:',
      `#   /import file-name=${comment(file)} verbose=yes`,
      '# Importing the same file twice is safe: existing objects are found by their betazen: comment and not duplicated.',
      '# Use Safe Mode (Ctrl+X in the terminal) when you change VLANs, and keep a local console connection.',
      ...(this.h.extraNotes ?? []).map((n) => `# ${comment(n)}`),
    ];
    return [...head, body, ''].join('\n');
  }
}
