/**
 * A8: the morning digest push (docs/v2/A8-DESIGN.md sections 2.6 and 3), run by pushTick.
 * - Who: every account with a push address. pushDevices/{uid}.digestNextAt says when to look at it
 *   next (set at the first registration, so the query needs no other index).
 * - When: at the daily briefing time in the user's preferences zone, within
 *   PUSH_RULES.digestGraceMinutes, once per local day, only while the daily briefing is on. The
 *   briefing time is read again at least every PUSH_RULES.digestRecheckHours, so a changed time is
 *   picked up the same day.
 * - What: one Requests push with what waits for the user and what moved since yesterday (Sven's
 *   matterDigest counts, written by code), only when there is something in it. It opens the Good
 *   morning screen. The phone leaves the assistant line out of its own briefing while the server
 *   says this push is on (registerPushDevice `assistantDigest`), so the line never comes twice.
 * deliverPush applies everything else (PUSH_ENABLED, the pilot list, the assistant switch, the
 * quiet hours, the collapse marker).
 */
import { PUSH_RULES } from '../config';
import { addDaysToLocalDate, isValidTimeZone, todayInZone, zonedDateTimeToUtcIso } from '../shared/time';
import { intentForDigest } from './decide';
import { deliverPush, type DeliverOutcome, type PushPorts } from './deliver';

export interface BriefingPrefs {
  enabled: boolean;
  /** "HH:mm" */
  time: string;
  /** The preferences zone, null when unknown (then no digest: the hour would be a guess). */
  zone: string | null;
}

export interface DigestCounts {
  needsYou: number;
  moved: number;
}

export interface DigestPorts {
  /** Accounts whose digestNextAt is due. */
  due(nowIso: string): Promise<string[]>;
  briefing(uid: string): Promise<BriefingPrefs>;
  /** The digest counts, or null when Requests is off for this account. */
  counts(uid: string, timeZone: string): Promise<DigestCounts | null>;
  setNext(uid: string, nextIso: string): Promise<void>;
}

export interface DigestRunResult {
  checked: number;
  sent: number;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** When to look at an account again, and whether `now` is its digest moment. PURE. */
export function digestPlan(now: Date, prefs: BriefingPrefs): { sendDay: string | null; nextIso: string } {
  const nowMs = now.getTime();
  const recheckMs = nowMs + PUSH_RULES.digestRecheckHours * 3_600_000;
  const later = (ms: number) => new Date(Math.min(ms, recheckMs)).toISOString();
  if (!prefs.enabled || prefs.zone === null || !isValidTimeZone(prefs.zone) || !HHMM.test(prefs.time)) {
    return { sendDay: null, nextIso: new Date(recheckMs).toISOString() };
  }
  const today = todayInZone(prefs.zone, now);
  const slotMs = Date.parse(zonedDateTimeToUtcIso(today, prefs.time, prefs.zone));
  const tomorrowMs = Date.parse(zonedDateTimeToUtcIso(addDaysToLocalDate(today, 1), prefs.time, prefs.zone));
  if (nowMs < slotMs) return { sendDay: null, nextIso: later(slotMs) };
  const inGrace = nowMs <= slotMs + PUSH_RULES.digestGraceMinutes * 60_000;
  return { sendDay: inGrace ? today : null, nextIso: later(tomorrowMs) };
}

export async function runDigests(ports: PushPorts, digest: DigestPorts, now: Date): Promise<DigestRunResult> {
  const result: DigestRunResult = { checked: 0, sent: 0 };
  for (const uid of await digest.due(now.toISOString())) {
    result.checked += 1;
    const prefs = await digest.briefing(uid);
    const plan = digestPlan(now, prefs);
    let outcome: DeliverOutcome | null = null;
    if (plan.sendDay !== null && prefs.zone !== null && (await ports.settings(uid)).assistant) {
      const counts = await digest.counts(uid, prefs.zone);
      // one digest per local day, also when the next look below could not be written last time
      const dayMarker = `${uid}_digest_${plan.sendDay}`;
      const expiresAt = new Date(now.getTime() + 26 * 3_600_000).toISOString();
      if (counts !== null && (counts.needsYou > 0 || counts.moved > 0) && (await ports.claim(dayMarker, uid, expiresAt))) {
        outcome = await deliverPush(uid, intentForDigest(counts, plan.sendDay), ports, now);
      }
    }
    // the next look is written even when the send failed: a digest is never sent late
    await digest.setNext(uid, plan.nextIso);
    if (outcome === 'sent') result.sent += 1;
  }
  return result;
}
