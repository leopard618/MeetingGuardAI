/**
 * A3: which time a contact picked or proposed, read by CODE from their own words (docs/v1/
 * ARCHITECTURE.md section 36). Pure.
 *
 * The words themselves are read in reading.ts (audit of December 3): the days, the clock times,
 * limits, and what is turned down. This file turns one piece of text into a time or a range:
 * - resolvePick: a number that names an offered time is that time, unless the words name another
 *   day or clock time (then nothing: the owner decides). Otherwise the words must give exactly ONE
 *   day and exactly ONE clock time; "Tuesday or Wednesday", "in the morning", a limit ("before 3")
 *   or a range ("2-4 pm") give nothing. "Next Friday" has two readings: only the one inside the
 *   plan's days counts, when only one is. A time equal to an offered one is that offered slot; any
 *   other gets the mandate's duration. A plain yes to the ONE time offered is that time; words the
 *   code cannot read ("the 15th instead", "a bit later") are never a yes;
 * - readRange: WHEN the contact would like to meet, for an offer: days, a period ("next week"), a
 *   part of the day, clock limits. readRangeOf reads the model's time words and the contact's
 *   whole sentence, so "Any afternoon next week?" keeps the afternoon even when the time words are
 *   only "next week".
 * Anything read here is still checked against the mandate and the calendar (availability.ts
 * fitSlot) before anything is booked. replies.ts planScheduling reads the whole reply with its
 * directions (reading.ts readReply) before it uses these.
 *
 * proposedSlots: the exact times a confirmed plan proposes itself ("today at 6 pm"). They count as
 * offered from the first email on, so a plain yes to them is read like a pick of an offered time.
 */
import { todayInZone, toLocalDateTime, zonedDateTimeToUtcIso } from '../shared/time';
import type { TimeRange } from './availability';
import { MATTER_LIMITS, type Mandate, type Slot } from './model';
import { clockTimesIn, isPlainYes, readWords, type Words } from './reading';

/** The range a piece of read text asks for; null when it names no day, part or limit. */
export function rangeOf(words: Pick<Words, 'dates' | 'part' | 'from' | 'to'>): TimeRange | null {
  // more than a week of single days is no range any more (a long list reads as noise)
  const dates = words.dates.length >= 1 && words.dates.length <= 7 ? words.dates : null;
  if (!dates && !words.part && !words.from && !words.to) return null;
  return { dates, part: words.part, ...(words.from ? { from: words.from } : {}), ...(words.to ? { to: words.to } : {}) };
}

/** When the contact would like to meet, from their own words; null when the words do not say. */
export function readRange(words: string | null, emailAt: string, zone: string): TimeRange | null {
  if (!words) return null;
  return rangeOf(readWords(words, todayInZone(zone, new Date(emailAt))));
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

/**
 * The clock times in a contact's words (EN and ES; client test of December 2, audit of December
 * 3): "16:00", "4 pm", "noon", "mediodía", "a las 12 del día", "a las 4 de la tarde", "a las 5 y
 * media", "a las 17,30". An hour without morning or afternoon ("a las 12", "at 3", "3:30") is read
 * the way a working day reads it: 1 to 7 in the afternoon, 8 to 11 in the morning, 12 at noon. A
 * limit or a range ("before 3", "2-4 pm") is no time to meet at.
 */
export function readMeetingTimes(words: string): string[] {
  return clockTimesIn(words);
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
  /** The day the words count from, when it is not the owner's day at `emailAt` (the sender's own day). */
  day?: string;
}): Slot | null {
  const { words, offered, zone } = input;
  const day = input.day ?? todayInZone(zone, new Date(input.emailAt));
  const read = words ? readWords(words, day) : null;
  // a limit, a range, or a weekday that does not fit its day number is never one time
  if (read && (read.from !== null || read.to !== null || read.conflict)) return null;
  let dates = read ? read.dates : [];
  if (dates.length > 1 && input.within) {
    const { from, to } = input.within;
    const inside = dates.filter((date) => date >= from && date <= to);
    if (inside.length === 1) dates = inside;
  }
  const times = read ? read.times : [];

  const choice = input.choice;
  if (choice !== null && Number.isInteger(choice) && choice >= 1 && choice <= offered.length) {
    const slot = offered[choice - 1]!;
    const local = toLocalDateTime(new Date(slot.start), zone);
    // the words may confirm the offered time, never contradict it
    if (dates.length > 1 || (dates.length === 1 && dates[0] !== local.date)) return null;
    if (times.length > 1 || (times.length === 1 && times[0] !== local.time)) return null;
    return slot;
  }
  // a yes to the one time offered: no words, or words that are a plain yes. Words that say
  // something else the code cannot read ("the 15th instead", "a bit later") are no yes (Dec 3)
  if (choice === null && offered.length === 1 && dates.length === 0 && times.length === 0) return !words || isPlainYes(words, day) ? offered[0]! : null;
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
 * for the meeting's duration (at most MATTER_LIMITS.maxOfferedSlots). A window with room for a
 * choice ("Tuesday afternoon", "next week") proposes nothing itself, but does not hide an exact
 * time next to it (Dec 3: "tomorrow at 5 pm, and your availability next week"). Empty without a
 * meeting.
 */
export function proposedSlots(meeting: Mandate['meeting']): Slot[] {
  if (!meeting || meeting.windows.length === 0) return [];
  const length = meeting.durationMinutes * 60_000;
  const slots: Slot[] = [];
  for (const window of meeting.windows) {
    const start = Date.parse(window.start);
    const span = Date.parse(window.end) - start;
    if (!Number.isFinite(span) || span < length || span >= 2 * length) continue;
    slots.push({ start: new Date(start).toISOString(), end: new Date(start + length).toISOString() });
  }
  if (slots.length > MATTER_LIMITS.maxOfferedSlots) return [];
  return slots.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}
