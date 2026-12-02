/**
 * Display helpers of the matters screens (A3): times in the device's zone and language, the
 * timeline lines and the cost. Pure.
 */
import type { Language, MatterEventView } from '../../core/aiContract';

const LOCALES: Readonly<Record<Language, string>> = { en: 'en-US', es: 'es-ES' };

/** "Fri, Nov 13, 9:00 AM" in the device's zone (or `timeZone`). */
export function formatWhen(iso: string, language: Language, timeZone?: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return new Intl.DateTimeFormat(LOCALES[language], {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  })
    .format(date)
    .replace(/[\u202f\u00a0]/g, ' ');
}

/** The event types the timeline names; any other type shows as a generic update. */
export const TIMELINE_TYPES = [
  'created',
  'mandate_drafted',
  'mandate_confirmed',
  'email_sent',
  'email_failed',
  'email_unconfirmed',
  'email_test',
  'email_received',
  'status_changed',
  'reply_read',
  'reply_not_acted_on',
  'approval_requested',
  'approval_decided',
  'commitment_proposed',
  'commitment_decided',
  'reply_sent',
  'follow_up_sent',
  'email_bounced',
  'spam_complaint',
  'times_offered',
  'meeting_booked',
  'booking_refused',
  'paused',
  'resumed',
  'change_drafted',
  'mandate_changed',
  'question_answered',
  // A3 feedback
  'meeting_moved',
  'message_drafted',
  // A4
  'emails_deleted',
] as const;

/** Events whose detail is meant for people (names, a time); the others carry internal categories. */
const READABLE_DETAIL = new Set(['email_sent', 'email_received', 'email_bounced', 'meeting_booked', 'meeting_moved', 'reply_sent', 'follow_up_sent', 'email_unconfirmed']);

/** What a read reply meant (the server's read outcome), so the line says the result, not only "Reply read". */
const REPLY_RESULTS = new Set(['picks_time', 'asks_for_times', 'nothing_to_do', 'answer_within_mandate', 'goal_reached', 'asks_to_stop']);
/** Read outcomes that end on a card for the owner. */
const REPLY_NEEDS_YOU = new Set(['outside_mandate', 'unclear', 'unparsed']);
/** Why a reply was kept without acting on it. */
const NOT_ACTED_REASONS = new Set(['owner', 'auto_reply', 'not_active']);

export function timelineKey(event: MatterEventView): string {
  // A4 part 2: a send refused because the owner's mailbox is not connected (or no longer allows it)
  if (event.type === 'email_failed' && event.detail === 'mailbox') return 'matters:timeline.type.email_failed_mailbox';
  if (event.type === 'reply_read') {
    if (REPLY_RESULTS.has(event.detail)) return `matters:timeline.reply.${event.detail}`;
    if (REPLY_NEEDS_YOU.has(event.detail)) return 'matters:timeline.reply.needs_you';
  }
  if (event.type === 'reply_not_acted_on' && NOT_ACTED_REASONS.has(event.detail)) return `matters:timeline.notActed.${event.detail}`;
  return (TIMELINE_TYPES as readonly string[]).includes(event.type) ? `matters:timeline.type.${event.type}` : 'matters:timeline.type.other';
}

export function timelineDetail(event: MatterEventView): string | null {
  return READABLE_DETAIL.has(event.type) && event.detail.trim() ? event.detail.trim() : null;
}

/** "$0.0042" (a matter costs fractions of a cent per step). */
export function formatCost(usd: number): string {
  return `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}
