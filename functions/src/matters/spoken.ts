/**
 * Email addresses said out loud (client feedback, November 28): dictation writes "emilio arroba
 * gmail punto com" or "ana at acme dot com", so the address was not found and the user was asked
 * for it again. spokenAddresses() turns such words into the address (emilio@gmail.com) before the
 * draft reads the request; the app does the same on what it hears (src/screens/matters/matterVoice.ts),
 * so the user sees the real address in the box.
 *
 * Only a complete address is changed: a name, then "at" / "arroba" / "@", then a domain with at least
 * one "dot" / "punto" / "." and a final part of letters. "Meet at 5. Then" or "at the office" stay as
 * they are. In the name, "dot" / "punto", "underscore" / "guion bajo" and "dash" / "guion" are
 * written as ".", "_" and "-". The result is lowercased.
 */

const CHAR = 'A-Za-z0-9\\u00C0-\\u024F';
const WORD = `[${CHAR}]+`;
const LOCAL_SEP = '(?:[._-]|\\s+(?:dot|punto|underscore|gui[oó]n\\s+bajo|gui[oó]n|dash|hyphen)\\s+)';
const AT = '(?:\\s*@\\s*|\\s+(?:at|arroba)\\s+)';
const DOT = `(?:\\s*\\.(?=[${CHAR}])|\\s+(?:dot|punto)\\s+)`;
const LABEL = `${WORD}(?:-${WORD})*`;
// what comes before the name is captured and put back (no lookbehind, for every JavaScript engine)
const SPOKEN = new RegExp(`(^|[^${CHAR}._@-])(${WORD}(?:${LOCAL_SEP}${WORD})*)${AT}(${LABEL}(?:${DOT}${LABEL})*${DOT}[A-Za-z]{2,24})(?![${CHAR}@])`, 'gi');
const LOCAL_SEP_ALL = new RegExp(LOCAL_SEP, 'gi');
const DOT_ALL = new RegExp(DOT, 'gi');

function separator(spoken: string): string {
  const word = spoken.trim().toLowerCase();
  if (word === '.' || word === 'dot' || word === 'punto') return '.';
  if (word === '_' || word === 'underscore' || /^gui[oó]n\s+bajo$/.test(word)) return '_';
  return '-';
}

/** The text with every spoken email address written as an address. */
export function spokenAddresses(text: string): string {
  return text.replace(SPOKEN, (_match, before: string, local: string, domain: string) => {
    const name = local.replace(LOCAL_SEP_ALL, separator);
    return before + `${name}@${domain.replace(DOT_ALL, '.')}`.toLowerCase();
  });
}
