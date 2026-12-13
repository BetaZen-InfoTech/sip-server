/**
 * Redaction of job output before it is stored (UI-14). The agent's helper should never print a
 * secret, but a failing tool may echo its environment, a config line or a credential-carrying URL,
 * and the job log is kept and shown in the panel. This is defence in depth, applied line by line
 * (with PEM blocks tracked across lines) before a line reaches the database.
 */

export const REDACTED = '[redacted]';

const SECRET_KEY = '(?:pass(?:word|wd|phrase)?|secret|token|api[_\\s-]?key|apikey|private[_\\s-]?key|credential|authorization|auth[_\\s-]?token|bearer|hmac|signing[_-]?key|psk|preshared[_-]?key|authtoken)';
// key=value, key: value, "key": "value", KEY="value" (key may be prefixed/suffixed, e.g. DB_PASSWORD, tokenValue)
const KEY_VALUE = new RegExp(`((?<![A-Za-z0-9])[A-Za-z0-9_.-]{0,40}?${SECRET_KEY}[A-Za-z0-9_.-]{0,40}["']?\\s*[=:]\\s*)(?:(?:Bearer|Basic)\\s+)?(?:"[^"]*"|'[^']*'|[^\\s,;&"']+)`, 'gi');
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_USERINFO = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@]+):([^\s/@]+)@/gi;
const AGE_SECRET = /AGE-SECRET-KEY-1[A-Z0-9]{20,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|ENCRYPTED|SECRET)[A-Z0-9 ]*-----/;
const PEM_END = /-----END [A-Z0-9 ]*-----/;
const MAX_SLICE = 2000;
const WG_KEY_LINE = /^(\s*(?:PrivateKey|PresharedKey)\s*=\s*)\S+/i;

/** Stateless redaction of one line. */
export function redactText(input: string): string {
  // Bounded work per line: very long input is redacted in slices so the regexes never see more than MAX_SLICE characters.
  if (input.length > MAX_SLICE) {
    let out = '';
    for (let i = 0; i < input.length; i += MAX_SLICE) out += redactText(input.slice(i, i + MAX_SLICE));
    return out;
  }
  return input
    .replace(WG_KEY_LINE, `$1${REDACTED}`)
    .replace(KEY_VALUE, `$1${REDACTED}`)
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(URL_USERINFO, `$1$2:${REDACTED}@`)
    .replace(AGE_SECRET, REDACTED)
    .replace(JWT, REDACTED);
}

/** A redactor per job: remembers that a PEM private-key block is open across lines. */
export function createLineRedactor(): (line: string) => string {
  let inPem = false;
  return (line) => {
    if (inPem) {
      if (PEM_END.test(line)) inPem = false;
      return PEM_END.test(line) ? line : REDACTED;
    }
    if (PEM_BEGIN.test(line)) {
      // A one-line block (begin and end on the same line) is dropped whole.
      if (PEM_END.test(line.slice(line.search(PEM_BEGIN) + 10))) return REDACTED;
      inPem = true;
      return line;
    }
    return redactText(line);
  };
}
