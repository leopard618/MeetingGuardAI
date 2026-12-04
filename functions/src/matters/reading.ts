/**
 * Audit of December 3: WHEN a contact's own words ask for, and what they turn down, read by CODE
 * (pure; English and Spanish).
 *
 * Why this file exists. The first readers (scheduling.ts readRange and resolvePick) took every day
 * and every clock time they found as a wish. So "Friday at 9 is too early for me" booked Friday at
 * 9, "Tuesday, but not at 10" booked 10:00, "Tuesday before 3 pm" booked 3 pm, "Any day except
 * Wednesday" offered Wednesday, and "el martes 24 a las 10" booked Tuesday the 17th. This reader
 * keeps what is asked for apart from what is turned down and from limits, and it says so when it
 * is not sure. The caller (replies.ts planScheduling) acts by itself only when this reading AND
 * the model's own reading agree; otherwise it offers times or asks the owner.
 *
 * What is read:
 * - readWords(text, day): the days (commitments/due.ts resolveDue, plus what it does not read: a
 *   weekday with its day number, "the 15th", a weekday of next week, the whole next week, "after
 *   Wednesday"), the clock times (also "3:30" as a working-day hour, "17,30", "a las 5 y 20",
 *   "half past 3"), limits ("before 3 pm", "between 2 and 4", "2-4 pm"), a part of the day, "later"
 *   and "earlier", and whether another time zone is named;
 * - readReply(text, day): the same per clause of the NEW text, with its direction: a clause that
 *   turns something down ("can't", "not", "too early", "no puedo", "except", "menos el") puts its
 *   days and times under `declined`; the others under `asked`. A bare list after a refusal keeps
 *   the refusal ("I can't do Monday, Tuesday or Wednesday"); a contrast turns it ("but Friday
 *   works", "el lunes no, el martes", "not Monday, Tuesday");
 * - isPlainYes(text, day): a yes and nothing else: no refusal, no "but", no condition, no
 *   question, no day or time of its own.
 *
 * Nothing here decides anything: every result is checked against the plan, the calendar and the
 * model's reading before the assistant acts.
 */
import { resolveDue, weekdayOf } from '../commitments/due';
import { MONTHS } from '../shared/textDates';
import { addDaysToLocalDate, isLocalDate } from '../shared/time';

// ---------------------------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------------------------

/** Lower case, accents folded, straight apostrophes ("mañana" -> "manana", a curly apostrophe -> a straight one). */
export function foldWords(text: string): string {
  return text
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .toLowerCase();
}

const QUOTED_START =
  /\n[ \t]*(?:>|--[ \t]*(?:\n|$)|_{5,}|-{3,}[ \t]*(?:original message|mensaje original|forwarded message|mensaje reenviado)|on .{4,200} wrote:|el .{4,200} escribi[oó]:|from:[ \t].{1,200}\n[ \t]*(?:sent|date|enviado|fecha):|sent from my |enviado desde mi |get outlook for |obtener outlook para )/i;
const DISCLAIMER_START =
  /\n[ \t]*(?:this (?:e-?mail|message)(?: and any attachments?)? (?:is|are|may|contains?)|confidentiality notice|if you are not the intended recipient|este (?:mensaje|correo)(?: electr[oó]nico)?(?: y sus (?:anexos|adjuntos))? (?:es|son|puede|contiene)|aviso de confidencialidad|si usted no es el destinatario)/i;

/**
 * The contact's NEW words: the text above the quoted thread, the "-- " signature and a legal
 * footer. Only this text is ever read for a wish or a refusal: "not" in a disclaimer or in the
 * email it answers says nothing about the meeting.
 */
export function freshText(text: string): string {
  const unix = `\n${text.replace(/\r\n?/g, '\n')}`;
  let end = unix.length;
  for (const re of [QUOTED_START, DISCLAIMER_START]) {
    const match = re.exec(unix);
    if (match && match.index < end) end = match.index;
  }
  return unix.slice(0, end).trim();
}

/** Marks that no email holds (private use characters): a dot kept inside a number, and a cut between clauses. */
const DOT_MARK = String.fromCharCode(0xe000);
const CUT_MARK = String.fromCharCode(0xe001);

const blank = (text: string, index: number, length: number): string => text.slice(0, index) + ' '.repeat(length) + text.slice(index + length);

/** Limits written with a "no": "no later than 3" is "before 3", "not before 10" is "from 10" ("not before Monday": Monday or later). */
const NO_LATER = /(?<![a-z])(?:no later than|not later than|a mas tardar(?: a)?|no mas tarde de)(?![a-z])/g;
const NOT_BEFORE = /(?<![a-z])(?:not before|no earlier than|no antes de)(?![a-z])/g;

/** Folded text with the "no" of a limit written out, so it is read as a limit and not as a refusal. */
function plain(folded: string): string {
  return folded.replace(NO_LATER, (found) => 'before'.padEnd(found.length)).replace(NOT_BEFORE, (found) => 'from'.padEnd(found.length));
}

// ---------------------------------------------------------------------------------------------
// Clock times
// ---------------------------------------------------------------------------------------------

const NUMBER_WORDS: Readonly<Record<string, number>> = {
  una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const MINUTE_WORDS: Readonly<Record<string, number>> = {
  media: 30, cuarto: 15, cinco: 5, diez: 10, quince: 15, veinte: 20, veinticinco: 25, treinta: 30, cuarenta: 40, cincuenta: 50,
  thirty: 30, fifteen: 15, 'forty five': 45, 'forty-five': 45, ten: 10, twenty: 20, five: 5,
};
const HOUR_WORD_ALT = Object.keys(NUMBER_WORDS).join('|');
const MINUTE_WORD_ALT = Object.keys(MINUTE_WORDS)
  .sort((a, b) => b.length - a.length)
  .join('|');

const hhmm = (hour: number, minute: number): string => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** A part of the day right after a clock time ("de la tarde", "in the morning"). */
const PART_AFTER = String.raw`(?:\s+(de la manana|por la manana|in the morning|de la tarde|por la tarde|in the afternoon|de la noche|por la noche|in the evening|at night|tonight|del mediodia|del dia))?`;
const MERIDIEM = String.raw`(?:\s*([ap])\.?\s?m(?![a-z])\.?)?`;
/**
 * One clock time, tried at an exact position: "15:20", "3:20 pm", "15h30", "17,30", "3 pm", a bare
 * hour or its word, with "y media", "y 20", "menos cuarto", "thirty", "o'clock".
 */
const TIME_AT = new RegExp(
  String.raw`(?:(\d{1,2})(?:(:|\s?h\s?|[.,])([0-5]\d))?(?![\d:])|(${HOUR_WORD_ALT})(?![a-z]))` +
    String.raw`(\s?h(?![a-z0-9]))?` +
    String.raw`(?:\s+y\s+(${MINUTE_WORD_ALT}|[0-5]?\d)(?![a-z0-9])|\s+menos\s+(${MINUTE_WORD_ALT}|[0-5]?\d)(?![a-z0-9])|\s+(o'?clock|en punto|${MINUTE_WORD_ALT})(?![a-z0-9]))?` +
    MERIDIEM +
    PART_AFTER,
  'y',
);
/** After a bare number: a count, not a clock time ("about 2 hours", "at 3 locations", "at one point"). */
const NOT_A_TIME_AFTER = /^\s*(?:hours?|hrs?|minutes?|mins?|days?|weeks?|months?|people|persons?|times|of us|locations?|points?|stage|moment|horas?|minutos?|dias?|semanas?|meses|personas?|veces|%|euros?|usd|dollars?|dolares|pesos?)(?![a-z])/;
/** Marks of the morning or the afternoon on one end of a range. */
const HALF_OF_DAY = /[ap]\.?\s?m(?![a-z])|manana|tarde|noche|morning|afternoon|evening|night|dia/;
const AFTERNOON_MARK = /p\.?\s?m(?![a-z])|tarde|noche|afternoon|evening|night/;

interface ClockRead {
  time: string;
  length: number;
  /** Written in a form that is certainly a clock time (minutes, "h", am/pm, a part of the day). */
  explicit: boolean;
}

/**
 * The hour as a working day reads it when nothing says morning or afternoon: 1 to 7 are in the
 * afternoon ("at 3", "3:30"), 8 to 11 in the morning, 12 is noon (client test of December 2; the
 * audit of December 3 for "3:30"). "07:30", written with its zero, is the 24 hour clock.
 */
function hourOf(hour: number, meridiem: string | undefined, part: string | undefined, as24: boolean): number | null {
  if (hour > 23) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    return meridiem === 'a' ? (hour === 12 ? 0 : hour) : hour === 12 ? 12 : hour + 12;
  }
  if (part) {
    if (/tarde|noche|afternoon|evening|night|tonight/.test(part)) return hour < 12 ? hour + 12 : hour;
    if (/mediodia|del dia/.test(part)) return hour >= 1 && hour <= 5 ? hour + 12 : hour;
    return hour; // the morning
  }
  if (hour >= 13 || as24) return hour;
  if (hour === 0) return null;
  return hour >= 1 && hour <= 7 ? hour + 12 : hour;
}

/** A clock time that starts exactly at `at`; `bare` allows a hour with nothing else ("3", "tres"). */
function timeAt(text: string, at: number, bare: boolean): ClockRead | null {
  TIME_AT.lastIndex = at;
  const m = TIME_AT.exec(text);
  if (!m) return null;
  const [whole, digits, separator, minutesDigits, word, hSuffix, plus, minus, extra, meridiem, part] = m;
  const base = digits !== undefined ? Number(digits) : NUMBER_WORDS[word ?? ''];
  if (base === undefined || !Number.isFinite(base)) return null;
  let minute = minutesDigits !== undefined ? Number(minutesDigits) : 0;
  const wordMinutes = (token: string | undefined): number | null => (token === undefined ? null : /^\d+$/.test(token) ? Number(token) : (MINUTE_WORDS[token] ?? null));
  const added = wordMinutes(plus);
  const taken = wordMinutes(minus);
  const said = extra !== undefined && !/clock|punto/.test(extra) ? wordMinutes(extra) : null;
  if (added !== null) minute = added;
  if (said !== null) minute = said;
  if (minute > 59) return null;
  const explicit = minutesDigits !== undefined || hSuffix !== undefined || meridiem !== undefined || part !== undefined || plus !== undefined || minus !== undefined || extra !== undefined;
  if (!explicit) {
    if (!bare || NOT_A_TIME_AFTER.test(text.slice(at + whole.length))) return null;
  }
  // "07:30" with its zero and "15h" / "7h30" are the 24 hour clock: taken as written
  const as24 = digits !== undefined && ((digits.length === 2 && digits.startsWith('0')) || hSuffix !== undefined || (separator !== undefined && separator.includes('h')));
  let hour = hourOf(base, meridiem, part, as24);
  if (hour === null) return null;
  if (taken !== null) {
    const total = hour * 60 - taken;
    if (total < 0) return null;
    hour = Math.floor(total / 60);
    minute = total % 60;
  }
  return { time: hhmm(hour, minute), length: whole.trimEnd().length, explicit };
}

const NOON_RE = /(?<![a-z])(?:noon|midday|mediodia)(?![a-z])/g;
const HALF_RE = new RegExp(String.raw`(?<![a-z])(half past|quarter past|quarter to)\s+(\d{1,2}|${HOUR_WORD_ALT})(?![a-z0-9:])` + MERIDIEM + PART_AFTER, 'g');
/** Words that put a clock time after them: "at 3", "a las 12", "around 10". */
const CUE_RE = /(?<![a-z])(?:at|a las|a la|sobre las|sobre la|hacia las|hacia la|around|about|@)\s*/g;
const TO_BOUND_RE = /(?<![a-z])(?:before|until|till|by|antes de|hasta)\s+(?:las\s+|la\s+)?/g;
const FROM_BOUND_RE = /(?<![a-z])(?:after|from|despues de|desde|a partir de|pasadas|pasada)\s+(?:las\s+|la\s+)?/g;
const RANGE_LEAD_RE = /(?<![a-z])(?:between|entre|from|desde|de)\s+(?:las\s+|la\s+)?/g;
const RANGE_JOIN = /^\s*(?:and|y|to|until|till|a|hasta|-|\u2013|\u2014)\s*(?:las\s+|la\s+)?/;
const DASH_JOIN = /^\s?(?:-|\u2013|\u2014)\s?/;
/** A written clock form anywhere ("15:20", "3:20 pm", "15h30", "3 pm"): never a bare number. */
const CLOCK_START_RE = /(?<![\d:.,/a-z-])(?=\d{1,2}(?::[0-5]\d|\s?h\s?[0-5]\d|\s?h(?![a-z0-9])|\s*[ap]\.?\s?m(?![a-z])))/g;

export interface ClockWords {
  /** Clock times asked for as such, "HH:MM", in the order written. */
  times: string[];
  /** Limits: "before 3 pm" is `to` 15:00, "after 10" is `from` 10:00, "2-4 pm" is both. */
  from: string | null;
  to: string | null;
  /** The text with every clock expression blanked (so a day number is never read out of one). */
  rest: string;
}

/**
 * The two ends of a range that starts at `startAt`: "2-4 pm" is 14:00 to 16:00, "8-10 pm" is 20:00
 * to 22:00, "10-2 pm" is 10:00 to 14:00. Without a lead word ("between", "de") at least one end
 * must be written as a clock time, so "7-8 December" is no range of hours.
 */
function rangeEnds(text: string, startAt: number, lead: boolean): { from: string; to: string; length: number } | null {
  const first = timeAt(text, startAt, true);
  if (!first) return null;
  const join = (lead ? RANGE_JOIN : DASH_JOIN).exec(text.slice(startAt + first.length));
  if (!join) return null;
  const secondAt = startAt + first.length + join[0].length;
  const second = timeAt(text, secondAt, true);
  if (!second) return null;
  if (!lead && !first.explicit && !second.explicit) return null;
  let from = minutesOf(first.time);
  const to = minutesOf(second.time);
  const firstText = text.slice(startAt, startAt + first.length);
  const secondText = text.slice(secondAt, secondAt + second.length);
  // the end's afternoon is the start's too ("8-10 pm"), unless that puts the start after the end ("10-2 pm")
  if (!HALF_OF_DAY.test(firstText) && AFTERNOON_MARK.test(secondText) && from < 720 && from + 720 < to) from += 720;
  if (from >= to) return null;
  return { from: hhmm(Math.floor(from / 60), from % 60), to: second.time, length: secondAt + second.length - startAt };
}

/** Every clock time, range and limit in `folded` (already folded text). */
export function readClock(folded: string): ClockWords {
  let work = plain(folded);
  const times: { at: number; time: string }[] = [];
  let from: string | null = null;
  let to: string | null = null;
  // ranges with a lead word: "between 2 and 4", "from 9 to 11", "entre las 2 y las 4", "de 2 a 4 de la tarde"
  for (const m of [...work.matchAll(RANGE_LEAD_RE)]) {
    const range = rangeEnds(work, (m.index ?? 0) + m[0].length, true);
    if (!range) continue;
    from = from ?? range.from;
    to = to ?? range.to;
    work = blank(work, m.index ?? 0, m[0].length + range.length);
  }
  // ranges with a dash: "2-4 pm", "9:00-10:30"
  for (let at = 0; at < work.length; at += 1) {
    if (!/\d/.test(work[at] ?? '') || /[\d:.,/-]/.test(work[at - 1] ?? ' ')) continue;
    const range = rangeEnds(work, at, false);
    if (!range) continue;
    from = from ?? range.from;
    to = to ?? range.to;
    work = blank(work, at, range.length);
  }
  // limits: "before 3 pm", "hasta las 3", "after 10", "a partir de las 4"
  for (const [re, side] of [
    [TO_BOUND_RE, 'to'],
    [FROM_BOUND_RE, 'from'],
  ] as const) {
    for (const m of [...work.matchAll(re)]) {
      const read = timeAt(work, (m.index ?? 0) + m[0].length, true);
      if (!read) continue;
      if (side === 'to') to = to ?? read.time;
      else from = from ?? read.time;
      work = blank(work, m.index ?? 0, m[0].length + read.length);
    }
  }
  // "half past 3", "quarter to 4"
  for (const m of [...work.matchAll(HALF_RE)]) {
    const base = /^\d+$/.test(m[2] ?? '') ? Number(m[2]) : NUMBER_WORDS[m[2] ?? ''];
    const hour = base === undefined ? null : hourOf(base, m[3], m[4], false);
    if (hour === null) continue;
    const total = hour * 60 + (m[1] === 'half past' ? 30 : m[1] === 'quarter past' ? 15 : -15);
    if (total < 0) continue;
    times.push({ at: m.index ?? 0, time: hhmm(Math.floor(total / 60) % 24, total % 60) });
    work = blank(work, m.index ?? 0, m[0].length);
  }
  // a time after a time word: "at 3", "a las 12 del dia", "a las 17,30", "around 10 in the morning"
  for (const m of [...work.matchAll(CUE_RE)]) {
    const read = timeAt(work, (m.index ?? 0) + m[0].length, true);
    if (!read) continue;
    times.push({ at: m.index ?? 0, time: read.time });
    work = blank(work, m.index ?? 0, m[0].length + read.length);
  }
  // written clock forms anywhere: "15:20", "3 pm", "15h30"
  for (const m of [...work.matchAll(CLOCK_START_RE)]) {
    const read = timeAt(work, m.index ?? 0, false);
    if (!read) continue;
    times.push({ at: m.index ?? 0, time: read.time });
    work = blank(work, m.index ?? 0, read.length);
  }
  for (const m of [...work.matchAll(NOON_RE)]) {
    times.push({ at: m.index ?? 0, time: '12:00' });
    work = blank(work, m.index ?? 0, m[0].length);
  }
  return { times: [...new Set(times.sort((a, b) => a.at - b.at).map((entry) => entry.time))], from, to, rest: work };
}

/** The clock times a text names as times to meet at (limits and ranges are not): scheduling.ts readMeetingTimes. */
export function clockTimesIn(text: string): string[] {
  return readClock(foldWords(text)).times;
}

// ---------------------------------------------------------------------------------------------
// Days
// ---------------------------------------------------------------------------------------------

const WEEKDAY: Readonly<Record<string, number>> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tues: 2, tue: 2, wednesday: 3, wed: 3, thursday: 4, thurs: 4, thur: 4, thu: 4,
  friday: 5, fri: 5, saturday: 6, sat: 6, domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6,
};
const WD = Object.keys(WEEKDAY)
  .sort((a, b) => b.length - a.length)
  .join('|');
const MONTH_ALT = Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join('|');
const NEXT_WEEK = String.raw`(?:the\s+)?next\s+week|(?:the\s+)?following\s+week|(?:la\s+)?proxima\s+semana|(?:la\s+)?semana\s+proxima|(?:la\s+)?semana\s+que\s+viene|(?:la\s+)?semana\s+siguiente|(?:la\s+)?siguiente\s+semana`;
const S = '(?<![a-z0-9])';
const T = '(?![a-z0-9])';
const WEEKDAY_OF_NEXT_WEEK_RE = new RegExp(`${S}(?:(?:on|el)\\s+)?(${WD})\\s+(?:of\\s+|de\\s+)?(?:${NEXT_WEEK})${T}|${S}(?:${NEXT_WEEK})\\s*,?\\s+(?:on\\s+|el\\s+)?(${WD})${T}`, 'g');
const NEXT_WEEKDAY_RE = new RegExp(`${S}next\\s+(${WD})${T}|${S}(?:el\\s+)?proxim[oa]\\s+(${WD})${T}|${S}(?:el\\s+)?(${WD})\\s+(?:que\\s+viene|proximo)${T}`, 'g');
const NEXT_WEEK_RE = new RegExp(`${S}(?:${NEXT_WEEK})${T}`, 'g');
const THIS_WEEK_RE = new RegExp(`${S}(?:this\\s+week|esta\\s+semana)${T}`, 'g');
const WEEKEND_RE = new RegExp(`${S}(?:(?:this|the)\\s+)?weekend${T}|${S}(?:(?:el|este)\\s+)?(?:fin\\s+de\\s+semana|finde)${T}`, 'g');
/** A limit on the day: "after Wednesday", "a partir del lunes", "before Friday", "hasta el jueves". */
const AFTER_DAY_RE = new RegExp(`${S}(after|despues\\s+del?|pasado\\s+el|from|starting|a\\s+partir\\s+del?|desde\\s+el)\\s+(?:el\\s+)?(${WD})(?:\\s+on(?:wards?)?)?${T}`, 'g');
const BEFORE_DAY_RE = new RegExp(`${S}(before|antes\\s+del?|until|till|by|through|hasta\\s+el|hasta)\\s+(?:el\\s+)?(${WD})${T}`, 'g');
/** A weekday with its day number: "martes 24", "Tuesday the 24th", "el martes dia 24". */
const WEEKDAY_NUMBER_RE = new RegExp(`${S}(${WD})\\s*,?\\s+(?:the\\s+|el\\s+)?(?:dia\\s+)?(\\d{1,2})(st|nd|rd|th|o)?(?![\\d:.,/a-z])`, 'g');
/** A day number alone: "the 15th", "on the 15th", "el 15", "el dia 15". */
const DAY_NUMBER_RE = new RegExp(
  `${S}(?:on\\s+)?the\\s+(\\d{1,2})(?:st|nd|rd|th)(?![a-z0-9])|${S}(?:el|del)\\s+(?:dia\\s+)?(\\d{1,2})(?![\\d:.,/a-z])(?!\\s+(?:de\\s+)?(?:${MONTH_ALT})(?![a-z]))(?!\\s*(?:de\\s+la|de\\s+las|h(?![a-z])|[ap]\\.?\\s?m(?![a-z])|%))`,
  'g',
);
/** "may" as a verb ("Tuesday at 10 may work"), which the date reader would take for the month. */
const MODAL_MAY_RE = /(?<![a-z])may(?=\s+(?:work|be|suit|not|also|have|need|still|well|i|we|you|it|come|join|make|do|go)(?![a-z]))/g;

const dayOfMonth = (date: string): number => Number(date.slice(8, 10));

/** The first date from `day` on with this day number (at most 62 days ahead); null when none. */
function dateWithDayNumber(day: string, number: number): string | null {
  if (number < 1 || number > 31) return null;
  let date = day;
  for (let i = 0; i < 62; i += 1) {
    if (dayOfMonth(date) === number) return date;
    date = addDaysToLocalDate(date, 1);
  }
  return null;
}

const comingMonday = (day: string): string => addDaysToLocalDate(day, (8 - weekdayOf(day)) % 7 || 7);
const firstAfter = (day: string, weekday: number): string => addDaysToLocalDate(day, (weekday - weekdayOf(day) + 7) % 7 || 7);
const daysFrom = (start: string, count: number): string[] => Array.from({ length: Math.max(0, count) }, (_, i) => addDaysToLocalDate(start, i));
const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export interface DayWords {
  /** The days the words name, sorted, unique. */
  dates: string[];
  /**
   * "next Friday" said early in the week: this Friday or the one after. Both are in `dates`; the
   * caller keeps the one inside the plan's days when only one is.
   */
  twoReadings: string[][];
  /** A whole period was named (next week, this week, the weekend, "after Wednesday"): any of its days. */
  period: boolean;
  /** A weekday and a day number that do not belong together ("Tuesday the 24th" when the 24th is a Monday). */
  conflict: boolean;
  /** The text with every day expression read here blanked. */
  rest: string;
}

/**
 * The days a folded text names, counted from `day` (YYYY-MM-DD, the day the email was written).
 * `hasClock`: the same words hold a clock time, so "martes 10 a las 11" is the 10th at 11:00.
 */
export function readDays(folded: string, day: string, hasClock = false): DayWords {
  let work = folded.replace(MODAL_MAY_RE, 'can');
  const dates: string[] = [];
  const twoReadings: string[][] = [];
  let period = false;
  let conflict = false;
  const take = (re: RegExp, read: (m: RegExpMatchArray) => string[] | null): void => {
    for (const m of [...work.matchAll(re)]) {
      const found = read(m);
      if (found === null) continue;
      dates.push(...found);
      work = blank(work, m.index ?? 0, m[0].length);
    }
  };
  // "Tuesday next week", "la proxima semana el martes": that weekday of next week
  take(WEEKDAY_OF_NEXT_WEEK_RE, (m) => {
    const weekday = WEEKDAY[m[1] ?? m[2] ?? ''];
    return weekday === undefined ? null : [addDaysToLocalDate(comingMonday(day), (weekday + 6) % 7)];
  });
  // "next Monday" said on a Friday is the coming Monday; "next Friday" said on a Monday has two readings
  take(NEXT_WEEKDAY_RE, (m) => {
    const weekday = WEEKDAY[m[1] ?? m[2] ?? m[3] ?? ''];
    if (weekday === undefined) return null;
    const first = firstAfter(day, weekday);
    if (first >= comingMonday(day)) return [first];
    const both = [first, addDaysToLocalDate(first, 7)];
    twoReadings.push(both);
    return both;
  });
  // "after Wednesday": the days after it, to the end of that week; "a partir del lunes": from it on
  take(AFTER_DAY_RE, (m) => {
    const weekday = WEEKDAY[m[2] ?? ''];
    if (weekday === undefined) return null;
    const named = firstAfter(addDaysToLocalDate(day, -1), weekday);
    const start = /^(?:after|despues|pasado)/.test(m[1] ?? '') ? addDaysToLocalDate(named, 1) : named;
    period = true;
    return daysFrom(start, Math.max(1, ((7 - weekdayOf(start)) % 7) + 1));
  });
  // "before Friday": from the day it is written to the day before; "by Friday", "hasta el viernes": that day too
  take(BEFORE_DAY_RE, (m) => {
    const weekday = WEEKDAY[m[2] ?? ''];
    if (weekday === undefined) return null;
    const named = firstAfter(addDaysToLocalDate(day, -1), weekday);
    const last = /^(?:before|antes)/.test(m[1] ?? '') ? addDaysToLocalDate(named, -1) : named;
    if (last < day) return [];
    period = true;
    return daysFrom(day, daysBetween(day, last) + 1);
  });
  take(NEXT_WEEK_RE, () => {
    period = true;
    return daysFrom(comingMonday(day), 7);
  });
  take(THIS_WEEK_RE, () => {
    period = true;
    return daysFrom(day, ((7 - weekdayOf(day)) % 7) + 1);
  });
  take(WEEKEND_RE, () => {
    period = true;
    return daysFrom(addDaysToLocalDate(day, (6 - weekdayOf(day) + 7) % 7), 2);
  });
  // a weekday with its day number: the number is the day when it has "th", is above 12, or the
  // words hold a clock time elsewhere ("el martes 10 a las 11"); "Tuesday 10" alone stays unread
  take(WEEKDAY_NUMBER_RE, (m) => {
    const weekday = WEEKDAY[m[1] ?? ''];
    const number = Number(m[2]);
    if (weekday === undefined || !(m[3] !== undefined || number > 12 || hasClock)) return null;
    const date = dateWithDayNumber(day, number);
    if (date === null) return null;
    if (weekdayOf(date) === weekday) return [date];
    // they do not belong together: both readings, so nothing is taken as one certain day
    conflict = true;
    return [firstAfter(day, weekday), date];
  });
  take(DAY_NUMBER_RE, (m) => {
    const date = dateWithDayNumber(day, Number(m[1] ?? m[2]));
    return date === null ? null : [date];
  });
  const reading = resolveDue(work.replace(/\s+/g, ' ').trim().slice(0, 300), day);
  if (reading.kind !== 'none' && reading.kind !== 'ambiguous') dates.push(...reading.dates.filter(isLocalDate));
  return { dates: [...new Set(dates)].sort(), twoReadings, period, conflict, rest: work };
}

// ---------------------------------------------------------------------------------------------
// One piece of text, without its direction
// ---------------------------------------------------------------------------------------------

const MORNING_RE = /(?<![a-z])(?:mornings?|por la manana|en la manana|por las mananas|a primera hora)(?![a-z])/;
const AFTERNOON_RE = /(?<![a-z])(?:afternoons?|evenings?|por la tarde|en la tarde|por las tardes|after lunch|despues de comer)(?![a-z])/;
const SHIFT_RE = new RegExp(
  String.raw`(?:(?<![a-z0-9])(\d{1,3}|an?|una?|half an?|media)\s*(hours?|hrs?|horas?|minutes?|mins?|minutos?)\s+)?(?<![a-z])(later|mas tarde|earlier|mas temprano|sooner|antes(?!\s+de))(?![a-z])(?!\s+(?:this week|in the week|next week|esta semana|en la semana|than))`,
);
/** Time zone codes and phrases that are never the owner's own zone as the emails write it. */
const ZONE_CODE_RE = /(?<![a-z])(?:cet|cest|edt|pst|pdt|cst|cdt|mst|mdt|gmt|utc|bst|wet|eet|aest|jst|(?:gmt|utc)\s?[+-]\s?\d{1,2}|eastern time|pacific time|central time|mountain time)(?![a-z])/;
const ZONE_PHRASE_RE = /(?<![a-z])(?:my time|our time|local time|mi hora|nuestra hora|hora local|hora de aqui|hora peninsular|hora espanola|hora canaria|hora del este|hora del pacifico|hora central)(?![a-z])/;
/** "Madrid time", "hora de Madrid": a place, written with a capital. Read on the original text. */
const CITY_TIME_RE = /(?<![\p{L}])(\p{Lu}[\p{L}]+(?: \p{Lu}[\p{L}]+)?) time(?![\p{L}])|(?<![\p{L}])hora (?:de|del) (\p{Lu}[\p{L}]+(?: \p{Lu}[\p{L}]+)?)(?![\p{L}])/gu;
const NOT_A_PLACE = /^(?:next|any|what|this|that|same|some|which|every|each|last|first|free|meeting|lunch|dinner|your|the|a|on|in|another|other|more|no|good|best|right|start|end|full|part|long|short|exact|what's)$/i;

export interface Words {
  dates: string[];
  twoReadings: string[][];
  period: boolean;
  conflict: boolean;
  times: string[];
  part: 'morning' | 'afternoon' | null;
  from: string | null;
  to: string | null;
  /** "later" or "earlier" than the time on the table; minutes when the words say how much. */
  shift: { direction: 'later' | 'earlier'; minutes: number | null } | null;
  /** The words name a time zone that is not the owner's. */
  otherZone: boolean;
}

const noWords = (): Words => ({ dates: [], twoReadings: [], period: false, conflict: false, times: [], part: null, from: null, to: null, shift: null, otherZone: false });

/** Whether the text names a time zone other than the owner's (`ownCities`: "Dubai", "Dubái"). */
export function namesOtherZone(text: string, ownCities: readonly string[] = []): boolean {
  const folded = foldWords(text);
  if (ZONE_CODE_RE.test(folded) || ZONE_PHRASE_RE.test(folded)) return true;
  const own = ownCities.map(foldWords);
  for (const m of text.normalize('NFKC').matchAll(CITY_TIME_RE)) {
    // "5 PM Dubai time": the place is "Dubai"
    const place = (m[1] ?? m[2] ?? '').trim().replace(/^(?:AM|PM)\s+/i, '');
    const firstWord = place.split(' ')[0] ?? '';
    if (place.length === 0 || NOT_A_PLACE.test(firstWord) || NOT_A_PLACE.test(place) || /^(?:am|pm)$/i.test(place)) continue;
    const folded = foldWords(place);
    if (own.some((city) => folded === city || folded.endsWith(` ${city}`))) continue;
    return true;
  }
  return false;
}

/** What a piece of text says about when: its days, clock times, limits and the rest (no direction). */
export function readWords(text: string | null | undefined, day: string, ownCities: readonly string[] = []): Words {
  if (!text || !isLocalDate(day)) return noWords();
  const folded = plain(foldWords(text));
  const clock = readClock(folded);
  const days = readDays(clock.rest, day, clock.times.length > 0 || clock.from !== null || clock.to !== null);
  const morning = MORNING_RE.test(days.rest);
  const afternoon = AFTERNOON_RE.test(days.rest);
  const found = SHIFT_RE.exec(days.rest);
  let shift: Words['shift'] = null;
  if (found) {
    const amount = found[1];
    const half = amount !== undefined && /half|media/.test(amount);
    const count = amount === undefined ? null : /^\d+$/.test(amount) ? Number(amount) : half ? 0.5 : 1;
    const perUnit = half || /^(?:hour|hr|hora)/.test(found[2] ?? '') ? 60 : 1;
    const minutes = count === null ? null : Math.round(count * perUnit);
    shift = { direction: /later|mas tarde/.test(found[3] ?? '') ? 'later' : 'earlier', minutes: minutes !== null && minutes > 0 && minutes <= 480 ? minutes : null };
  }
  return {
    dates: days.dates,
    twoReadings: days.twoReadings,
    period: days.period,
    conflict: days.conflict,
    times: clock.times,
    part: morning && !afternoon ? 'morning' : afternoon && !morning ? 'afternoon' : null,
    from: clock.from,
    to: clock.to,
    shift,
    otherZone: namesOtherZone(text, ownCities),
  };
}

// ---------------------------------------------------------------------------------------------
// The reply, clause by clause, with its direction
// ---------------------------------------------------------------------------------------------

/**
 * Friendly words that hold a "no" or a "not" and turn nothing down. A question that starts with
 * the negative is a wish: "Couldn't we do Tuesday at 10 instead?", "Why don't we meet on Friday?".
 */
const HARMLESS_NO =
  /(?<![a-z])(?:can'?t (?:we|you)|couldn'?t (?:we|you)|shouldn'?t we|wouldn'?t it be|why don'?t (?:we|you)|no problem|not a problem|no worries|not at all|why not|no hay problema|no hay ningun problema|sin problema|ningun problema|no hay inconveniente|ningun inconveniente|sin inconveniente|por que no|como no|no te preocupes|no se preocupe)(?![a-z])/g;
/** A clause that turns something down. */
const REFUSAL_RE =
  /(?<![a-z])(?:no|nope|not|cannot|cant|wont|unable|never|neither|nor|none|unavailable|busy|booked|out of (?:the )?office|on leave|on vacation|on holiday|travell?ing|too (?:early|late|soon|tight)|ni|nunca|tampoco|imposible|ningun[oa]?|ocupad[oa]|fuera de la oficina|de viaje|de vacaciones|complicad[oa]|dificil|demasiado (?:pronto|temprano|tarde)|muy (?:pronto|temprano|tarde))(?![a-z])|n't(?![a-z])/;
/** A refusal written after its day: "el lunes no", "Monday no", "lunes imposible". */
const REFUSAL_LAST_RE = /(?:no|not|imposible|nunca|tampoco)$/;
/** A short "not X": what comes after the comma is the wish ("Not Monday, Tuesday"). */
const SHORT_NOT_RE = new RegExp(`^\\W*(?:not|no)\\s+(?:on\\s+|el\\s+|la\\s+)?(?:${WD}|tomorrow|today|manana|hoy)(?![a-z])`);
/** An exception: what follows is left out ("any day except Wednesday", "cualquier dia menos el lunes"). */
const EXCEPTION_SOURCE = `(?<![a-z])(?:except(?: for)?|excepto|salvo|other than|apart from|aparte de|a excepcion de|excluding|excluyendo|menos(?=\\s+(?:el|la|los|las)\\s)|menos(?=\\s+(?:${WD})(?![a-z])))`;
/** A contrast: what follows goes the other way ("but Friday works", "pero el martes si"). */
const CONTRAST_SOURCE = String.raw`(?<![a-z])(?:but|pero|however|although|though|aunque|sino|yet|instead|en cambio|mejor)(?![a-z])`;
const HAS_EXCEPTION = new RegExp(EXCEPTION_SOURCE);
const HAS_CONTRAST = new RegExp(CONTRAST_SOURCE);
/** Words that agree. */
const AGREE_RE =
  /(?<![a-z])(?:yes|yeah|yep|sure|ok|okay|okey|confirmed?|confirming|agreed?|perfect|great|good|fine|works|work for me|suits|sounds good|see you|i can|can do|claro|vale|perfecto|confirmo|confirmado|confirmada|de acuerdo|acepto|me funciona|me va bien|me viene bien|me parece bien|me sirve|genial|alli estare|ahi estare|nos vemos|por supuesto|listo|excelente|bien|si)(?![a-z])/;
/** Words that make it less than a plain statement. */
const TENTATIVE_RE = /(?<![a-z])(?:maybe|perhaps|possibly|probably|might|may work|may be|could work|i think|i guess|quiza|quizas|tal vez|a lo mejor|puede que|creo que|supongo|en principio|if possible|si es posible)(?![a-z])/;
/** A condition. A Spanish "si" before a word is "if" ("si puedes"); "sí" was written out as "yes" before folding. */
const CONDITION_RE = /(?<![a-z])(?:if|unless|provided|as long as|only if|depends|depending|siempre que|siempre y cuando|a menos que|solo si|depende|dependiendo|a no ser que)(?![a-z])|(?<![a-z])si(?=\s+[a-z])/;
const ALTERNATIVE_RE = /(?<![a-z])(?:another|other|different|else|otra|otro|otras|otros|distint[oa]s?|diferentes?|cambiar|change|reschedule|move|postpone|reprogramar|mover|aplazar|posponer)(?![a-z])/;

/** A stretch of one day that is turned down: from `from` (null: the start of the day) to `to` (null: its end). */
export interface DeclinedSpan {
  date: string;
  from: string | null;
  to: string | null;
}

/** Where a morning ends and an afternoon starts, as availability.ts offers them. */
const MIDDAY = '12:00';

export interface OrdinalWords {
  /** Numbers of offered times named without being turned down (1-based; -1: the last one). */
  yes: number[];
  no: number[];
}

const ORDINALS: readonly (readonly [RegExp, number])[] = [
  [/(?<![a-z0-9])(?:first|1st|primer[oa]?|1[ao]|option 1|opcion 1|number 1|numero 1|#\s?1|former)(?![a-z0-9])/, 1],
  [/(?<![a-z0-9])(?:second|2nd|segund[oa]|2[ao]|option 2|opcion 2|number 2|numero 2|#\s?2|middle|de en medio|del medio)(?![a-z0-9])/, 2],
  [/(?<![a-z0-9])(?:third|3rd|tercer[oa]?|3[ao]|option 3|opcion 3|number 3|numero 3|#\s?3)(?![a-z0-9])/, 3],
  [/(?<![a-z0-9])(?:last|latter|ultim[oa])(?![a-z0-9])/, -1],
];

export interface ReplyReading {
  /** What the reply asks for (clauses that turn nothing down). */
  asked: Words;
  /**
   * What it turns down: whole days ("not Monday"), clock times on any day ("not at 10"), one time on
   * one day ("Friday at 9 is too early": only that time, Friday itself may still do), a part of the
   * day on any day ("I can't do mornings"), and a part of ONE day ("I can't do Monday morning",
   * "not Monday before 3": `spans`, the rest of that day may still do).
   */
  declined: Pick<Words, 'dates' | 'times' | 'part'> & { slots: { date: string; time: string }[]; spans: DeclinedSpan[] };
  /** It turns down what is on the table without naming a day or a time ("none of those work", "no puedo"). */
  refuses: boolean;
  /** It turns something down at all. */
  turnsDown: boolean;
  /** Agreeing words in a clause that turns nothing down. */
  agrees: boolean;
  tentative: boolean;
  condition: boolean;
  /** It asks for something else than what is on the table ("another time", "instead", "but", "mejor"). */
  wantsOther: boolean;
  question: boolean;
  ordinals: OrdinalWords;
  /** The clause that holds an asked clock time also limits it, is unsure, or names another time zone. */
  timeInDoubt: boolean;
}

/** Splits the new text into sentences; a dot inside "17.30", "p.m." or "Dec. 7" does not end one. */
function sentencesOf(folded: string): string[] {
  const guarded = folded
    .replace(/(?<![a-z])([ap])\.\s?m\.?/g, '$1m')
    .replace(new RegExp(`(?<![a-z])(${MONTH_ALT}|sr|sra|srta|dr|dra|mr|mrs|ms|approx|aprox|etc)\\.`, 'g'), '$1')
    .replace(/(\d)\.(\d)/g, `$1${DOT_MARK}$2`);
  return guarded
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((sentence) => sentence.split(DOT_MARK).join('.').trim())
    .filter((sentence) => sentence.length > 0);
}

interface Clause {
  text: string;
  contrast: boolean;
  exception: boolean;
}

/** The clauses of a sentence that turns something down or leaves something out; else the sentence itself. */
function clausesOf(sentence: string): Clause[] {
  if (!REFUSAL_RE.test(sentence) && !HAS_EXCEPTION.test(sentence)) return [{ text: sentence, contrast: false, exception: false }];
  // a mark in front of each cut: C a contrast, X an exception, P a comma or a semicolon
  const marked = sentence
    .replace(new RegExp(EXCEPTION_SOURCE, 'g'), (found) => `${CUT_MARK}X${found}`)
    .replace(new RegExp(CONTRAST_SOURCE, 'g'), (found) => `${CUT_MARK}C${' '.repeat(found.length)}`)
    .replace(/[,;]/g, `${CUT_MARK}P`);
  return marked
    .split(CUT_MARK)
    .map((piece, index) => (index === 0 ? { text: piece, contrast: false, exception: false } : { text: piece.slice(1), contrast: piece[0] === 'C', exception: piece[0] === 'X' }))
    .filter((clause) => clause.text.trim().length > 0);
}

/** Day words and small words that a list of days is made of ("Tuesday or Wednesday", "el martes 17 de noviembre"). */
const LIST_WORDS = new RegExp(`(?<![a-z])(?:${WD}|${MONTH_ALT}|today|tomorrow|tonight|hoy|manana|pasado|next|proxim[oa]|week|semana|or|and|o|y|u|e|el|la|los|las|on|at|a|the|de|del|al|ni|either|st|nd|rd|th)(?![a-z])`, 'g');

/** Whether a clause holds only days and times (a list item), nothing that says a wish or a refusal. */
function bareList(text: string, day: string): boolean {
  const clock = readClock(text);
  const days = readDays(clock.rest, day, clock.times.length > 0);
  const rest = days.rest.replace(/(\d)(st|nd|rd|th)(?![a-z])/g, '$1 ').replace(LIST_WORDS, ' ').replace(/[^a-z]+/g, '');
  return rest.length === 0 && (clock.times.length > 0 || days.dates.length > 0);
}

/** Whether a clause names again a day of the clause before it ("Monday, December 7"). */
function namesSameDay(previous: Words, current: Words): boolean {
  return previous.dates.length > 0 && current.dates.length > 0 && current.dates.every((date) => previous.dates.some((p) => p === date || weekdayOf(p) === weekdayOf(date)));
}

/**
 * The reply's new words, read clause by clause (see the module comment). `day` is the day the email
 * was written (in the sender's place when the email says it, else in the owner's zone).
 */
export function readReply(text: string, day: string, ownCities: readonly string[] = []): ReplyReading {
  // "sí" is a yes; without its accent, a "si" before a word is "if"
  const fresh = plain(foldWords(freshText(text).normalize('NFC').replace(/(?<![\p{L}])[sS][íÍ](?![\p{L}])/gu, 'yes'))).replace(HARMLESS_NO, (found) => ' '.repeat(found.length));
  const asked = noWords();
  const declined: ReplyReading['declined'] = { dates: [], times: [], slots: [], spans: [], part: null };
  const ordinals: OrdinalWords = { yes: [], no: [] };
  let refuses = false;
  let turnsDown = false;
  let agrees = false;
  let timeInDoubt = false;
  /** Limits turned down without a day, as the limit they leave open. */
  const otherSide: { from: string | null; to: string | null } = { from: null, to: null };
  for (const sentence of sentencesOf(fresh)) {
    let previous: { negative: boolean; words: Words; turnsAfter: boolean; partOfDay: boolean } | null = null;
    for (const clause of clausesOf(sentence)) {
      const words = readWords(clause.text, day, ownCities);
      const refusal = clause.exception || REFUSAL_RE.test(clause.text);
      let negative = refusal;
      // a bare list after a refusal keeps it ("I can't do Monday, Tuesday or Wednesday"), also the
      // same day named again ("I can't do Monday, December 7"); "el lunes no, el martes" and "not
      // Monday, Tuesday" turn
      if (!refusal && !clause.contrast && previous?.negative && bareList(clause.text, day)) negative = namesSameDay(previous.words, words) || !previous.turnsAfter;
      let numbered = false;
      for (const [re, number] of ORDINALS) {
        if (!re.test(clause.text)) continue;
        numbered = true;
        (negative ? ordinals.no : ordinals.yes).push(number);
      }
      if (negative) {
        turnsDown = true;
        const bounded = words.part !== null || words.from !== null || words.to !== null;
        // a day WITH its clock time is that one time; a day with a part or a limit is that stretch
        // of it ("I can't do Monday morning": Monday afternoon may still do); a day alone is the whole day
        if (words.dates.length > 0 && words.times.length > 0) for (const date of words.dates) for (const time of words.times) declined.slots.push({ date, time });
        else if (words.dates.length > 0 && bounded && !words.period) {
          const from = words.from ?? (words.part === 'afternoon' ? MIDDAY : null);
          const to = words.to ?? (words.part === 'morning' ? MIDDAY : null);
          for (const date of words.dates) declined.spans.push({ date, from, to });
        } else {
          declined.dates.push(...words.dates);
          declined.times.push(...words.times);
          declined.part = declined.part ?? words.part;
          // a limit that is turned down with no day is the other side of it: "I can't before 3" is "from 3"
          if (words.dates.length === 0 && words.times.length === 0) {
            otherSide.from = otherSide.from ?? words.to;
            otherSide.to = otherSide.to ?? words.from;
          }
        }
        // nothing named: it turns down what is on the table ("that does not work", "no puedo")
        if (words.dates.length === 0 && words.times.length === 0 && !bounded && !numbered) refuses = true;
      } else {
        const limited = words.from !== null || words.to !== null || words.shift !== null;
        if (words.times.length > 0 && (limited || TENTATIVE_RE.test(clause.text) || CONDITION_RE.test(clause.text))) timeInDoubt = true;
        // the rest of a day whose part was just turned down: "Friday morning no, afternoon yes", "I
        // can't do Monday morning, but the afternoon works", "Friday at 9 is too early, 11 works"
        const sameDay = words.dates.length === 0 && (words.times.length > 0 || words.part !== null) && previous?.negative === true && previous.partOfDay ? previous.words.dates : [];
        asked.dates.push(...words.dates, ...sameDay);
        asked.twoReadings.push(...words.twoReadings);
        asked.period = asked.period || words.period;
        asked.conflict = asked.conflict || words.conflict;
        asked.times.push(...words.times);
        asked.part = asked.part ?? words.part;
        asked.from = asked.from ?? words.from;
        asked.to = asked.to ?? words.to;
        asked.shift = asked.shift ?? words.shift;
        if (AGREE_RE.test(clause.text.replace(/(?<![a-z])si(?=\s+[a-z])/g, ' '))) agrees = true;
      }
      const trimmed = clause.text.trim().replace(/[.!?]+$/, '').trim();
      // a refusal of a part or a time of ONE day (not the whole day)
      const partOfDay = negative && words.dates.length === 1 && !words.period && (words.times.length > 0 || words.part !== null || words.from !== null || words.to !== null);
      previous = { negative, words, turnsAfter: refusal && (REFUSAL_LAST_RE.test(trimmed) || SHORT_NOT_RE.test(trimmed)), partOfDay };
    }
  }
  const unique = (values: string[]): string[] => [...new Set(values)].sort();
  asked.dates = unique(asked.dates);
  asked.times = [...new Set(asked.times)];
  // only when they name no clock time of their own (a time they ask for says more than a limit they turn down)
  if (asked.times.length === 0) {
    asked.from = asked.from ?? otherSide.from;
    asked.to = asked.to ?? otherSide.to;
  }
  asked.otherZone = namesOtherZone(freshText(text), ownCities);
  if (asked.otherZone && asked.times.length > 0) timeInDoubt = true;
  // a day that is asked for with a time stays asked even when another time on it is turned down ("not Monday at 9, Monday at 11")
  declined.dates = unique(declined.dates).filter((date) => !(asked.dates.includes(date) && asked.times.length > 0));
  declined.times = [...new Set(declined.times)];
  return {
    asked,
    declined,
    refuses,
    turnsDown,
    agrees,
    tentative: TENTATIVE_RE.test(fresh),
    condition: CONDITION_RE.test(fresh),
    wantsOther: ALTERNATIVE_RE.test(fresh) || HAS_CONTRAST.test(fresh),
    question: /[?\u00bf]/.test(fresh),
    ordinals,
    timeInDoubt,
  };
}

/**
 * A yes and nothing else (client tests of November 29 and December 1; the audit of December 3
 * made it strict): agreeing words, and no refusal, no "but" or "pero", no condition, no question,
 * no "later" or "another", nothing unsure, and no day or time of its own. "Yes, but can we make it
 * 30 minutes later?", "Yes. Where will it be?", "None of them works" and "Ninguna me va bien" are
 * not one.
 */
export function isPlainYes(text: string, day: string): boolean {
  const reading = readReply(text, day);
  if (!reading.agrees || reading.turnsDown || reading.condition || reading.question || reading.wantsOther || reading.tentative) return false;
  const asked = reading.asked;
  if (asked.dates.length > 0 || asked.times.length > 0 || asked.part !== null || asked.from !== null || asked.to !== null || asked.shift !== null) return false;
  return reading.ordinals.yes.length === 0 && reading.ordinals.no.length === 0;
}
