import type { FraudPolicy } from '../security-model';

/**
 * Destination classification (ADR-62): pure, no I/O. A blocked prefix always wins (revenue-share fraud numbers are never
 * allowed, whatever the allow-lists say); inside the home country everything else is allowed; elsewhere only what the
 * owner allow-listed, and only when the policy is `allow_listed`.
 */
export type DestinationVerdict = { ok: true } | { ok: false; reason: 'destination_blocked' | 'international_blocked'; prefix: string | null };

type Policy = Pick<FraudPolicy, 'homeCountryCode' | 'international' | 'internationalAllow' | 'blockedPrefixes'>;

/** The longest prefix of `list` that `number` starts with, or null. */
export function longestPrefix(number: string, list: readonly string[]): string | null {
  let best: string | null = null;
  for (const p of list) if (number.startsWith(p) && (best === null || p.length > best.length)) best = p;
  return best;
}

export function classifyDestination(number: string, p: Policy): DestinationVerdict {
  const blocked = longestPrefix(number, p.blockedPrefixes);
  if (blocked) return { ok: false, reason: 'destination_blocked', prefix: blocked };
  if (number.startsWith(p.homeCountryCode)) return { ok: true };
  if (p.international === 'allow_listed' && longestPrefix(number, p.internationalAllow)) return { ok: true };
  return { ok: false, reason: 'international_blocked', prefix: null };
}
