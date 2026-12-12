/** Parser for `ufw status numbered` (the helper hands the lines over unparsed; the API reads them as data). */

export type UfwTag = 'betazen-owner' | 'betazen-wg' | 'betazen-sip' | 'betazen-turn' | 'installer' | 'other';

export interface ObservedRule {
  num: number;
  to: string;
  action: 'allow' | 'deny' | 'reject' | 'limit';
  direction: 'in' | 'out' | 'fwd' | null;
  from: string;
  iface: string | null;
  v6: boolean;
  comment: string;
  tag: UfwTag;
  /** Canonical parts of "to" when it is a port rule, else nulls. */
  port: string | null;
  proto: 'tcp' | 'udp' | 'any';
}

const LINE = /^\[\s*(\d+)\]\s+(.+?)\s{2,}(ALLOW|DENY|REJECT|LIMIT)(?:\s+(IN|OUT|FWD))?\s+(.+?)\s*$/;

export function tagOf(comment: string): UfwTag {
  if (/^betazen-(owner|wg|sip|turn)$/.test(comment)) return comment as UfwTag;
  return comment ? 'installer' : 'other';
}

export function parseUfwLine(line: string): ObservedRule | null {
  const m = LINE.exec(line.trimEnd());
  if (!m) return null;
  let rest = m[5]!;
  let comment = '';
  const hash = rest.indexOf('#');
  if (hash >= 0) {
    comment = rest.slice(hash + 1).trim();
    rest = rest.slice(0, hash).trim();
  }
  let to = m[2]!.replace(/\s+/g, ' ').trim();
  let from = rest.replace(/\s+/g, ' ').trim();
  const v6 = /\(v6\)/.test(to) || /\(v6\)/.test(from);
  to = to.replace(/ ?\(v6\)/g, '').trim();
  from = from.replace(/ ?\(v6\)/g, '').trim();
  let iface: string | null = null;
  const on = /(?:^| )on (\S+)$/.exec(to) ?? /(?:^| )on (\S+)$/.exec(from);
  if (on) {
    iface = on[1]!;
    to = to.replace(/(?:^| )on \S+$/, '').trim();
    from = from.replace(/(?:^| )on \S+$/, '').trim();
  }
  let port: string | null = null;
  let proto: 'tcp' | 'udp' | 'any' = 'any';
  const pm = /^(\d{1,5}(?::\d{1,5})?)(?:\/(tcp|udp))?$/.exec(to);
  if (pm) {
    port = pm[1]!;
    proto = (pm[2] as 'tcp' | 'udp' | undefined) ?? 'any';
  }
  return {
    num: Number(m[1]),
    to,
    action: m[3]!.toLowerCase() as ObservedRule['action'],
    direction: m[4] ? (m[4].toLowerCase() as 'in' | 'out' | 'fwd') : null,
    from,
    iface,
    v6,
    comment,
    tag: tagOf(comment),
    port,
    proto,
  };
}

export function parseUfwNumbered(lines: string[]): ObservedRule[] {
  return lines.map(parseUfwLine).filter((r): r is ObservedRule => r !== null);
}

/** Key of a rule in the owner-rule form `action|proto|port|from|iface` (from "Anywhere" -> "any"). */
export function ruleKey(r: { action: string; proto: string; port: string | null; from: string; iface: string | null }): string {
  return `${r.action}|${r.proto}|${r.port ?? '-'}|${r.from}|${r.iface ?? '-'}`;
}
export function observedKey(r: ObservedRule): string {
  const from = r.from === 'Anywhere' ? 'any' : r.from.replace(/\/32$/, '');
  return ruleKey({ action: r.action, proto: r.proto, port: r.port, from, iface: r.iface });
}
