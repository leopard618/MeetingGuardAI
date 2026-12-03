/**
 * A8: what is pushed and when (docs/v2/A8-DESIGN.md sections 3 and 4). PURE, no Firestore:
 * - intentForMatterEvent: one of Sven's matter events (users/{uid}/matters/{id}/events) to a push or
 *   nothing. Only what the owner did not do themselves and wants to know.
 * - intentForGuestResponse: a guest answered a reply link (M14), also a changed answer.
 * - intentForSummary: a meeting summary arrived (M10), matched to a meeting or waiting in the inbox.
 * - quiet hours, the local day, the collapse window and the pilot list.
 * The matter and the event are read leniently (plain field checks, not the strict model), so a
 * field Sven adds later never stops a push.
 */
import { PUSH_RULES } from '../config';
import { addDaysToLocalDate, getZonedParts, isValidTimeZone, todayInZone, zonedDateTimeToUtcIso } from '../shared/time';
import type { PushKind, PushParams } from './texts';

export const PUSH_CATEGORIES = ['assistant', 'guests', 'summaries'] as const;
export type PushCategory = (typeof PUSH_CATEGORIES)[number];

export interface PushIntent {
  kind: PushKind;
  category: PushCategory;
  /** The same key within one collapse window is one push; overnight, one held push per key. */
  key: string;
  /** meetingguardai:// link the tap opens; '' opens the app only. */
  url: string;
  params: PushParams;
  /** The zone to use when the user's preferences have none (the matter's zone). */
  zoneHint: string | null;
}

const DEEP_LINK_PREFIX = 'meetingguardai://';
/** Follow-up and reply failures that fix themselves (Sven's tick sends again later): no push. */
const TRANSIENT_SEND_ERRORS: ReadonlySet<string> = new Set(['rate_limited', 'timeout', 'connection', 'server']);

type Plain = Record<string, unknown>;

function plain(value: unknown): Plain | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Plain) : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function safeId(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128);
}

function firstContact(matter: Plain): string | null {
  const mandate = plain(matter.mandate);
  const contacts = Array.isArray(mandate?.contacts) ? mandate.contacts : [];
  for (const entry of contacts) {
    const name = text(plain(entry)?.name);
    if (name !== null) return name;
  }
  return null;
}

export function matterLink(matterId: string): string {
  return `${DEEP_LINK_PREFIX}matters?matter=${encodeURIComponent(matterId)}`;
}

export function meetingLink(meetingId: string): string {
  return `${DEEP_LINK_PREFIX}meeting/${encodeURIComponent(meetingId)}`;
}

/** One matter event to a push, or null. */
export function intentForMatterEvent(eventRaw: unknown, matterRaw: unknown, matterId: string): PushIntent | null {
  const event = plain(eventRaw);
  const matter = plain(matterRaw);
  if (event === null || matter === null) return null;
  const type = text(event.type);
  const detail = text(event.detail) ?? '';
  const base = {
    category: 'assistant' as const,
    url: matterLink(matterId),
    zoneHint: text(matter.timeZone),
  };
  const params: PushParams = { title: text(matter.title) ?? undefined, contact: firstContact(matter) ?? undefined };
  const intent = (kind: PushKind, extra: PushParams = {}): PushIntent => ({ ...base, kind, key: `m_${safeId(matterId)}_${kind}`, params: { ...params, ...extra } });
  switch (type) {
    case 'approval_requested':
      return intent('needs_you');
    case 'meeting_booked': {
      const start = text(plain(matter.booking)?.start);
      return start === null ? null : intent('booked', { when: start });
    }
    case 'booking_refused': {
      // a refused pick usually comes with a card ("pick another time"): that push says it already
      const pending = typeof matter.pendingApprovals === 'number' ? matter.pendingApprovals : 0;
      return pending > 0 ? null : intent('booking_problem');
    }
    case 'email_bounced':
      return intent('email_problem');
    case 'email_failed':
      // the first email failed: the owner must send it again; a later email that failed for a
      // passing cause is sent again by the matter tick
      if (matter.firstSendState === 'failed' || !TRANSIENT_SEND_ERRORS.has(detail)) return intent('email_problem');
      return null;
    case 'status_changed':
      return detail === 'goal_reached' ? intent('finished') : null;
    default:
      return null;
  }
}

/**
 * A guest's answer (users/{uid}/guestResponses/{id}, written by guestRespond) to a push, or null.
 * A changed answer (the guest answered again) pushes again; the owner marking it seen does not.
 */
export function intentForGuestResponse(beforeRaw: unknown, afterRaw: unknown, responseId: string, meetingTitle: string | null): PushIntent | null {
  const after = plain(afterRaw);
  if (after === null || after.state !== 'new') return null;
  const before = plain(beforeRaw);
  const updatedAt = text(after.updatedAt);
  if (updatedAt === null || (before !== null && text(before.updatedAt) === updatedAt)) return null;
  const meetingId = text(after.meetingId);
  const kind = after.kind === 'accepted' ? 'guest_accepted' : after.kind === 'declined' ? 'guest_declined' : after.kind === 'proposed' ? 'guest_proposed' : null;
  if (kind === null) return null;
  const proposed = text(after.proposedStartAt);
  if (kind === 'guest_proposed' && proposed === null) return null;
  return {
    kind,
    category: 'guests',
    key: `g_${safeId(responseId)}_${safeId(updatedAt)}`,
    url: meetingId !== null ? meetingLink(meetingId) : '',
    params: { guest: text(after.guestName) ?? undefined, meeting: meetingTitle ?? undefined, ...(proposed !== null ? { when: proposed } : {}) },
    zoneHint: null,
  };
}

/** A new users/{uid}/meetingSummaries/{id} document to a push, or null (refused rows, deletion markers). */
export function intentForSummary(docRaw: unknown, summaryId: string, meetingTitle: string | null): PushIntent | null {
  const doc = plain(docRaw);
  if (doc === null) return null;
  const meetingId = text(plain(doc.match)?.meetingId);
  if (doc.status === 'matched' && meetingId !== null) {
    return {
      kind: 'summary_arrived',
      category: 'summaries',
      key: `s_${safeId(summaryId)}`,
      url: meetingLink(meetingId),
      params: { meeting: meetingTitle ?? undefined },
      zoneHint: null,
    };
  }
  if (doc.status === 'inbox') {
    return { kind: 'summary_inbox', category: 'summaries', key: `s_${safeId(summaryId)}`, url: '', params: {}, zoneHint: null };
  }
  return null;
}

/** The Good morning screen; with a count it also shows the assistant's row (src/core/identifiers.ts goodMorningDeepLink). */
export function goodMorningLink(needsYou: number): string {
  return needsYou > 0 ? `${DEEP_LINK_PREFIX}good-morning?assistant=${needsYou}` : `${DEEP_LINK_PREFIX}good-morning`;
}

/** The morning digest of one local day: one push per day (the key carries the day). */
export function intentForDigest(counts: { needsYou: number; moved: number }, day: string): PushIntent {
  const needs = Math.max(0, Math.min(9999, Math.floor(counts.needsYou)));
  const moved = Math.max(0, Math.min(9999, Math.floor(counts.moved)));
  return {
    kind: 'digest',
    category: 'assistant',
    key: `d_${safeId(day)}`,
    url: goodMorningLink(needs),
    params: { needs: String(needs), moved: String(moved) },
    zoneHint: null,
  };
}

/** The zone to use: the preferences zone, the hint, else UTC. */
export function zoneOf(preferred: string | null, hint: string | null): string {
  if (preferred !== null && isValidTimeZone(preferred)) return preferred;
  if (hint !== null && isValidTimeZone(hint)) return hint;
  return 'UTC';
}

export function isQuiet(now: Date, timeZone: string): boolean {
  const hour = getZonedParts(now, timeZone).hour;
  return hour >= PUSH_RULES.quietStartHour || hour < PUSH_RULES.quietEndHour;
}

/** The next quiet hours end (7:00 local) after `now`. */
export function nextMorning(now: Date, timeZone: string): string {
  const hour = getZonedParts(now, timeZone).hour;
  const today = todayInZone(timeZone, now);
  const day = hour >= PUSH_RULES.quietEndHour ? addDaysToLocalDate(today, 1) : today;
  const end = String(PUSH_RULES.quietEndHour).padStart(2, '0');
  return zonedDateTimeToUtcIso(day, `${end}:00`, timeZone);
}

export function localDay(now: Date, timeZone: string): string {
  return todayInZone(timeZone, now);
}

/** The collapse window `now` falls in. */
export function collapseWindow(now: Date): number {
  return Math.floor(now.getTime() / (PUSH_RULES.collapseMinutes * 60_000));
}

/** PUSH_PILOT_UIDS: '*' = everyone, else a comma-separated list; empty = nobody. */
export function pilotAllows(list: string, uid: string): boolean {
  const trimmed = list.trim();
  if (trimmed === '*') return true;
  return trimmed
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .includes(uid);
}
