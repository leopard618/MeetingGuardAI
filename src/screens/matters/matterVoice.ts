/**
 * Pure helpers of the assistant's voice on the matters screens (A3; docs/v1/ARCHITECTURE.md
 * section 36). The hook is useMatterVoice.ts. A3 feedback: the microphone no longer listens while an answer
 * is spoken (the phone's speaker wrote the assistant's own words into the box), so there is no echo
 * to tell apart any more.
 */

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Bytes of a base64 string (the natural voice's MP3); characters outside the alphabet are skipped. */
export function base64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let index = 0;
  for (const char of clean) {
    buffer = (buffer << 6) | BASE64.indexOf(char);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index] = (buffer >> bits) & 0xff;
      index += 1;
    }
  }
  return out.subarray(0, index);
}

/*
 * Email addresses said out loud (client feedback, November 28): "emilio arroba gmail punto com" or
 * "ana at acme dot com" is written as emilio@gmail.com / ana@acme.com, so the box shows the real
 * address and the draft finds it. The server does the same (functions/src/matters/spoken.ts, keep
 * both alike). Only a complete address changes: "meet at 5. Then" or "at the office" stay.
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

/**
 * Client feedback: what the user says is added to what they typed, never in its place. `before` is
 * the box when the microphone started.
 */
export function addSpoken(before: string, spoken: string): string {
  const typed = before.trim();
  const said = spoken.trim();
  if (!typed) return said;
  if (!said) return typed;
  return `${typed} ${said}`;
}

/** What was typed before `spoken` was added (addSpoken): the box after a spoken yes or no was used. */
export function typedPart(text: string, spoken: string): string {
  const said = spoken.trim();
  const all = text.trim();
  return said && all.endsWith(said) ? all.slice(0, all.length - said.length).trim() : '';
}

/** The ask intents that are an action the owner must confirm first. */
export const ACTION_INTENTS = ['pause', 'resume', 'cancel', 'change', 'new_matter', 'move_meeting', 'message'] as const;
export type ActionIntent = (typeof ACTION_INTENTS)[number];

export function isActionIntent(intent: string): intent is ActionIntent {
  return (ACTION_INTENTS as readonly string[]).includes(intent);
}
