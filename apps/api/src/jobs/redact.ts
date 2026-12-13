/**
 * Redaction of job output before it is stored (UI-14). The agent's helper should never print a
 * secret, but a failing tool may echo its environment, a config line or a credential-carrying URL,
 * and the job log is kept and shown in the panel. This is defence in depth, applied line by line
 * (with PEM blocks tracked across lines) before a line reaches the database.
 */

export const REDACTED = '[redacted]';

const SECRET_KEY = '(?:pass(?:word|wd|phrase)?|secret|token|api[_\\s-]?key|apikey|private[_\\s-]?key|credential|authorization|auth[_\\s-]?token|bearer|hmac|signing[_-]?key|psk|preshared[_-]?key|authtoken)';
// A quoted value: "..." or '...' with backslash escapes, or \"...\" inside JSON that was itself put in a string (any nesting:
// it ends at a quote with the same number of backslashes). A value cut off by the agent's line limit runs to the end of the line.
const QUOTED = `(?<esc>\\\\{1,15})(?<q>["']).*?(?:(?<!\\\\)\\k<esc>\\k<q>|$)|"(?:[^"\\\\]|\\\\.)*\\\\?(?:"|$)|'(?:[^'\\\\]|\\\\.)*\\\\?(?:'|$)`;
// key=value, key: value, "key": "value", \"key\":\"value\", KEY="value" (key may be prefixed/suffixed, e.g. DB_PASSWORD, tokenValue)
const KEY_VALUE = new RegExp(`((?<![A-Za-z0-9])[A-Za-z0-9_.-]{0,40}?${SECRET_KEY}[A-Za-z0-9_.-]{0,40}(?:\\\\{0,15}["'])?\\s*[=:]\\s*)(?:(?:Bearer|Basic)\\s+)?(?:${QUOTED}|[^\\s,;&"']+)`, 'gis');
// --password X, --token=X, "--api-key", "X". The option name must end in the secret word, so --token-ttl 60 and --password-file f stay
// readable; --bypass, --no-password, a following option and prose ("--password is required") are not secrets either.
const SECRET_FLAG =
  '(?<![A-Za-z0-9_-])--?(?!-?no-)(?:[A-Za-z0-9_.-]{0,40}?(?:password|passwd|passphrase|secret|token|credentials?|api[_-]?key|private[_-]?key|preshared[_-]?key|signing[_-]?key|secret[_-]?(?:access[_-]?)?key)|(?:[A-Za-z0-9_.-]{0,40}[_.-])?(?:pass|psk|hmac|bearer|authorization))';
const PROSE = '(?:option|flag|argument|parameter|value|is|was|to|or|and|with|for|has|must|cannot|requires?|given)[.,;:]?(?:\\s|$)';
const NEXT_OPTION = '--?[a-z][a-z-]*(?:[\\s=]|$)';
const BARE_VALUE = `(?:[^\\s"'\\\\]|\\\\(?!["']))+`;
const FLAG_VALUE = new RegExp(`(${SECRET_FLAG}(?:\\s*=\\s*|\\s+(?!${PROSE})|\\\\{0,15}["']\\s*,\\s*))(?!${NEXT_OPTION}|\\\\\\s*$)(?:${QUOTED}|${BARE_VALUE})`, 'gis');
/** The option is the last thing on a line that explicitly continues: `--password \` or a pretty-printed argv (`"--password",`). */
const FLAG_AT_LINE_END = new RegExp(`${SECRET_FLAG}(?:\\s*\\\\|\\\\{0,15}["']\\s*,)\\s*$`, 'i');
const FIRST_VALUE = new RegExp(`^(\\s*)(?:${QUOTED}|${BARE_VALUE})`, 's');
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const URL_USERINFO = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)([^\s/:@]+):([^\s/@]+)@/gi;
const AGE_SECRET = /AGE-SECRET-KEY-1[A-Z0-9]{20,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const PEM_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}(?:PRIVATE KEY|ENCRYPTED|SECRET)[A-Z0-9 ]{0,40}-----/;
const PEM_END = /-----END [A-Z0-9 ]{0,80}-----/;
const MAX_LINE = 4000;
const WG_KEY_LINE = /^(\s*(?:PrivateKey|PresharedKey)\s*=\s*)\S+/i;

/** Stateless redaction of one line. */
export function redactText(input: string): string {
  // Bounded work per line. The rest is dropped, not redacted in pieces: a secret across two pieces would be recognised in neither.
  // (The agent already cuts output lines at 1000 characters.)
  if (input.length > MAX_LINE) return `${redactText(input.slice(0, MAX_LINE))}...[truncated]`;
  return input
    .replace(WG_KEY_LINE, `$1${REDACTED}`)
    .replace(FLAG_VALUE, `$1${REDACTED}`)
    .replace(KEY_VALUE, `$1${REDACTED}`)
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(URL_USERINFO, `$1$2:${REDACTED}@`)
    .replace(AGE_SECRET, REDACTED)
    .replace(JWT, REDACTED);
}

/** A redactor per job: remembers across lines that a PEM private-key block is open, or that the next line starts with an option's value. */
export function createLineRedactor(): (line: string) => string {
  let inPem = false;
  let valueNext = false;
  return (line) => {
    if (inPem) {
      const end = PEM_END.exec(line);
      if (!end) return REDACTED;
      inPem = false;
      return `${line.slice(0, end.index).trim() ? REDACTED : ''}${redactText(line.slice(end.index))}`;
    }
    const begin = PEM_BEGIN.exec(line);
    if (begin) {
      const bodyAt = begin.index + begin[0].length;
      // A one-line block (begin and end on the same line) is dropped whole.
      if (PEM_END.test(line.slice(bodyAt))) return REDACTED;
      inPem = true;
      // The body can start on this very line (a key inside a JSON string, cut off before its end marker).
      return `${redactText(line.slice(0, bodyAt))}${line.slice(bodyAt).trim() ? REDACTED : ''}`;
    }
    const text = valueNext ? line.replace(FIRST_VALUE, `$1${REDACTED}`) : line;
    valueNext = FLAG_AT_LINE_END.test(line.slice(-200));
    return redactText(text);
  };
}
