/**
 * A3: which time a contact picked or proposed, read by CODE from their own words (docs/v1/
 * ARCHITECTURE.md section 36). Pure.
 *
 * The model only points: the words of the reply that say the time (time_words, which must be in
 * the email verbatim) and, when it was one of the offered times, its number (offered_choice). Code
 * then decides:
 * - a number that names an offered time is that time, unless the words name another day or clock
 *   time (then nothing: the owner decides);
 * - otherwise the words must give exactly ONE date (commitments/due.ts resolveDue, counted from the
 *   day the email arrived in the mandate's zone) and exactly ONE clock time (readMeetingTimes);
 *   "Tuesday or Wednesday" or "in the morning" give nothing. "Next Friday" has two readings: only
 *   the one inside the plan's days counts, when only one is. A bare hour ("at 3", "a las 12") is
 *   read as a working-day hour (client test of December 2: "el próximo viernes a las 12 del día");
 * - a time equal to an offered one is that offered slot; any other gets the mandate's duration;
 * - a yes to the ONE time offered ("Sí, perfecto", no number, no day, no clock time) is that time.
 * Anything else is null, and the reply becomes a card (unclear_time). A time read here is still
 * checked against the mandate and the calendar (availability.ts fitSlot) before anything is booked.
 *
 * readRange reads WHEN the contact would like to meet, for the offer: "next week" or "this week"
 * (EN and ES), the dates resolveDue reads ("Tuesday", "Tuesday or Wednesday", "November 24"), and
 * mornings or afternoons. The offer keeps to it (availability.ts offerSlots). readRangeOf reads
 * the model's time words and the contact's whole sentence, so "Any afternoon next week?" keeps
 * the afternoon even when the time words are only "next week".
 *
 * proposedSlots: the exact times a confirmed plan proposes itself ("today at 6 pm"). They count as
 * offered from the first email on, so a plain yes to them is read like a pick of an offered time.
 */
import { readClockTimes, resolveDue, weekdayOf } from '../commitments/due';
import { addDaysToLocalDate, isLocalDate, todayInZone, toLocalDateTime, zonedDateTimeToUtcIso } from '../shared/time';
import type { TimeRange } from './availability';
import { MATTER_LIMITS, type Mandate, type Slot } from './model';

const NEXT_WEEK = /\b(?:next week|la semana que viene|la proxima semana|la semana proxima)\b/;
const THIS_WEEK = /\b(?:this week|esta semana)\b/;
const MORNING = /\b(?:mornings?|por la manana|en la manana|por las mananas)\b/;
const AFTERNOON = /\b(?:afternoons?|por la tarde|en la tarde|por las tardes)\b/;

/** Lower case, accents folded ("mañana" -> "manana"). */
function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** When the contact would like to meet, from their own words; null when the words do not say. */
export function readRange(words: string | null, emailAt: string, zone: string): TimeRange | null {
  if (!words) return null;
  const text = fold(words);
  const day = todayInZone(zone, new Date(emailAt));
  const morning = MORNING.test(text);
  const afternoon = AFTERNOON.test(text);
  const part = morning && !afternoon ? 'morning' : afternoon && !morning ? 'afternoon' : null;
  let dates: string[] | null = null;
  if (NEXT_WEEK.test(text)) {
    const monday = addDaysToLocalDate(day, (8 - weekdayOf(day)) % 7 || 7);
    dates = Array.from({ length: 7 }, (_, i) => addDaysToLocalDate(monday, i));
  } else if (THIS_WEEK.test(text)) {
    const untilSunday = (7 - weekdayOf(day)) % 7;
    dates = Array.from({ length: untilSunday + 1 }, (_, i) => addDaysToLocalDate(day, i));
  } else {
    const reading = resolveDue(words, day);
    const found = [...new Set(reading.dates.filter(isLocalDate))].sort();
    if (reading.kind !== 'none' && found.length >= 1 && found.length <= 7) dates = found;
  }
  return dates || part ? { dates, part } : null;
}

/** readRange of several texts (the time words first, then the sentence): the first dates and the first part found. */
export function readRangeOf(texts: readonly (string | null)[], emailAt: string, zone: string): TimeRange | null {
  let dates: string[] | null = null;
  let part: TimeRange['part'] = null;
  for (const text of texts) {
    const range = readRange(text, emailAt, zone);
    dates = dates ?? range?.dates ?? null;
    part = part ?? range?.part ?? null;
  }
  return dates || part ? { dates, part } : null;
}

const SMALL_NUMBERS: Readonly<Record<string, number>> = {
  una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12,
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
};
const NUMBER_WORD = Object.keys(SMALL_NUMBERS).join('|');
const NOON = /\b(?:noon|midday|mediodia)\b/;
/**
 * "a las 12 del día", "a las 4 y media de la tarde", "a la una", "at 3", "around 10 in the morning":
 * an hour after a time word, never one that readClockTimes reads itself ("at 10:30", "at 3 pm").
 */
const SPOKEN_HOUR = new RegExp(
  String.raw`\b(?:a las|a la|sobre las|hacia las|at|around)\s+(\d{1,2}|${NUMBER_WORD})\b(?![:.h]\d|\s*(?:am|pm|a\.\s?m|p\.\s?m)\b)` +
    String.raw`(\s+(?:y media|y cuarto|o'?clock|en punto))?` +
    String.raw`(?:\s+(de la manana|de la tarde|de la noche|del mediodia|del dia|in the morning|in the afternoon|in the evening|at night|tonight))?`,
  'g',
);

const clock = (hour: number, minute: number): string => `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

/**
 * The clock times in a contact's words (EN and ES; client test of December 2): what readClockTimes
 * reads ("16:00", "4 pm"), plus the ways people say a meeting time without them: "noon",
 * "mediodía", "a las 12 del día", "a las 4 de la tarde", "a las 10 de la mañana", "a las 5 y media".
 * A bare hour ("a las 12", "at 3") is read the way a working day reads it: 1 to 7 in the afternoon,
 * 8 to 11 in the morning, 12 at noon. Whatever is read is still checked against the plan's hours
 * and the calendar before anything is booked, and the confirmation email states the exact time.
 */
export function readMeetingTimes(words: string): string[] {
  const found = new Set(readClockTimes(words));
  const text = fold(words);
  if (NOON.test(text)) found.add('12:00');
  for (const match of text.matchAll(SPOKEN_HOUR)) {
    const raw = match[1]!;
    let hour = /^\d+$/.test(raw) ? Number(raw) : SMALL_NUMBERS[raw]!;
    const extra = (match[2] ?? '').trim();
    const minute = extra === 'y media' ? 30 : extra === 'y cuarto' ? 15 : 0;
    const part = match[3] ?? '';
    if (hour > 23 || (hour === 0 && !part)) continue;
    if (/tarde|noche|afternoon|evening|night|tonight/.test(part)) hour = hour < 12 ? hour + 12 : hour;
    else if (/mediodia|del dia/.test(part)) hour = hour <= 5 ? hour + 12 : hour;
    else if (!/manana|morning/.test(part) && hour >= 1 && hour <= 7) hour += 12;
    found.add(clock(hour, minute));
  }
  return [...found];
}

export function resolvePick(input: {
  /** The contact's words for the time, verbatim from the email; null when the model gave none. */
  words: string | null;
  /** The number of the offered time (1-based); null when none. */
  choice: number | null;
  offered: readonly Slot[];
  /** When the email arrived ("Tuesday" counts from that day). */
  emailAt: string;
  zone: string;
  durationMinutes: number;
  /**
   * The plan's days (local dates, inclusive). Words with two readings ("next Friday", "el próximo
   * viernes": this Friday or the one after) keep the ONE reading inside them, if only one is.
   */
  within?: { from: string; to: string };
}): Slot | null {
  const { words, offered, zone } = input;
  const day = todayInZone(zone, new Date(input.emailAt));
  const reading = words ? resolveDue(words, day) : null;
  let dates = reading ? [...new Set(reading.dates.filter(isLocalDate))] : [];
  if (dates.length > 1 && input.within) {
    const { from, to } = input.within;
    const inside = dates.filter((date) => date >= from && date <= to);
    if (inside.length === 1) dates = inside;
  }
  const times = words ? readMeetingTimes(words) : [];

  const choice = input.choice;
  if (choice !== null && Number.isInteger(choice) && choice >= 1 && choice <= offered.length) {
    const slot = offered[choice - 1]!;
    const local = toLocalDateTime(new Date(slot.start), zone);
    // the words may confirm the offered time, never contradict it
    if (dates.length > 1 || (dates.length === 1 && dates[0] !== local.date)) return null;
    if (times.length > 1 || (times.length === 1 && times[0] !== local.time)) return null;
    return slot;
  }
  // a yes to the one time offered, without a day or a clock time of its own
  if (choice === null && offered.length === 1 && dates.length === 0 && times.length === 0) return offered[0]!;
  if (dates.length !== 1 || times.length !== 1) return null;
  let startIso: string;
  try {
    startIso = zonedDateTimeToUtcIso(dates[0]!, times[0]!, zone);
  } catch {
    return null;
  }
  const start = Date.parse(startIso);
  const same = offered.find((slot) => Date.parse(slot.start) === start);
  if (same) return same;
  return { start: new Date(start).toISOString(), end: new Date(start + input.durationMinutes * 60_000).toISOString() };
}

/**
 * The exact times a plan proposes: each meeting window that holds the meeting once and is shorter
 * than two meetings ("today at 6 pm" drafted as 18:00 to 18:30) is that one time, from its start
 * for the meeting's duration. Only when EVERY window is such a time (at most
 * MATTER_LIMITS.maxOfferedSlots): a window with room for a choice ("Tuesday afternoon") proposes
 * nothing, and the assistant offers free times as before. Empty without a meeting.
 */
export function proposedSlots(meeting: Mandate['meeting']): Slot[] {
  if (!meeting || meeting.windows.length === 0 || meeting.windows.length > MATTER_LIMITS.maxOfferedSlots) return [];
  const length = meeting.durationMinutes * 60_000;
  const slots: Slot[] = [];
  for (const window of meeting.windows) {
    const start = Date.parse(window.start);
    const span = Date.parse(window.end) - start;
    if (!Number.isFinite(span) || span < length || span >= 2 * length) return [];
    slots.push({ start: new Date(start).toISOString(), end: new Date(start + length).toISOString() });
  }
  return slots.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}
