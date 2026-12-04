/**
 * The owner's own matter records, read straight from Firestore for the simple assistant screens
 * (client feedback of December 1: the result first, the emails as a chat, a "Finished" list).
 * firestore.rules let the owner READ users/{uid}/matters/** (never write), so nothing here needs a
 * server change. Every read is a convenience: no Firebase or no user gives null or an empty list,
 * and the screens fall back to what matterView shows. Dec 3 audit: a FAILED read of the emails or
 * of the finished requests answers null, so the screens keep what they had and say it could not
 * load (an empty list would read as "nothing there"). Nothing is logged.
 */
import { collection, doc, getDoc, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { z } from 'zod';

import { auth, db } from '../../config/firebase';

const DAY_MS = 86_400_000;
/** The newest requests read to find the finished ones (at most 20 can run at once). */
const FINISHED_SCAN = 80;
const isoOrNull = z.string().nullable().optional().catch(null);

const recordSchema = z.object({
  status: z.string().catch('active'),
  title: z.string().catch(''),
  updatedAt: z.string().catch(''),
  endedAt: isoOrNull,
  stopReason: isoOrNull,
  firstSentAt: isoOrNull,
  // Dec 3 audit: a first email that failed or could not be confirmed (the lists say so)
  firstSendState: isoOrNull,
  firstSendUnknownCause: isoOrNull,
  lastOutboundAt: isoOrNull,
  lastInboundAt: isoOrNull,
  resumedAt: isoOrNull,
  followUpsSent: z.number().catch(0).optional(),
  scheduling: z.string().catch('ask').optional(),
  booking: z
    .object({ start: z.string(), end: z.string(), meetingId: z.string().optional(), bookedAt: z.string().optional().catch(undefined) })
    .nullable()
    .optional()
    .catch(null),
  mandate: z
    .object({
      contacts: z.array(z.object({ name: z.string().catch(''), email: z.string().catch('') })).catch([]),
      endsAt: z.string().catch(''),
      followUp: z.object({ everyDays: z.number(), maxCount: z.number() }).nullable().catch(null),
      meeting: z.object({ durationMinutes: z.number() }).nullable().optional().catch(null),
      copyOwner: z.string().optional().catch(undefined),
    })
    .nullable()
    .optional()
    .catch(null),
});

/** What the simple screens need from users/{uid}/matters/{matterId}. */
export interface MatterRecord {
  matterId: string;
  status: string;
  title: string;
  updatedAt: string;
  endedAt: string | null;
  contacts: { name: string; email: string }[];
  booking: { start: string; end: string; meetingId: string | null; bookedAt?: string | null } | null;
  durationMinutes: number | null;
  /** When the next reminder goes out (as the server's followUpDueAt), or null when none will. */
  nextReminderAt: string | null;
  /** The contact answered after our last email. */
  answered: boolean;
  /**
   * Dec 3 audit: the first email of a running request did not go out ('failed') or its send could
   * not be confirmed ('unknown'; inactiveRecipient: the address refused it). Absent or null: sent.
   */
  firstSend?: { state: 'failed' | 'unknown'; inactiveRecipient: boolean } | null;
  /** The owner gets a copy of every email (mandate.copyOwner 'cc'). */
  copy?: boolean;
}

/** One email of the conversation (users/{uid}/matters/{matterId}/messages). */
export interface MatterChatMessage {
  id: string;
  direction: 'outbound' | 'inbound';
  fromName: string | null;
  fromEmail: string;
  text: string;
  at: string;
  /** An automatic reply (out of office): shown, never acted on. */
  autoReply: boolean;
  /** Who wrote an inbound email: one of the contacts, the owner, or someone else. */
  senderRole: 'contact' | 'owner' | 'other' | null;
  failed: boolean;
}

const messageSchema = z.object({
  direction: z.enum(['outbound', 'inbound']),
  status: z.string().catch('sent'),
  from: z.object({ name: z.string().nullable().catch(null), email: z.string().catch('') }).catch({ name: null, email: '' }),
  text: z.string().catch(''),
  at: z.string().catch(''),
  autoReply: z.boolean().catch(false).optional(),
  senderRole: z.enum(['contact', 'owner', 'other']).nullable().catch(null).optional(),
});

function ms(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : null;
}

/** The server's followUpDueAt (functions/src/matters/schedule.ts), from the fields the owner reads. */
export function nextReminder(record: z.infer<typeof recordSchema>): { at: string | null; answered: boolean } {
  const inbound = ms(record.lastInboundAt);
  const outbound = ms(record.lastOutboundAt);
  const answered = inbound !== null && (outbound === null || inbound >= outbound);
  const mandate = record.mandate;
  if (record.status !== 'active' || !mandate?.followUp || !record.firstSentAt || record.booking || answered) return { at: null, answered };
  if ((record.followUpsSent ?? 0) >= mandate.followUp.maxCount) return { at: null, answered };
  const sent = outbound ?? ms(record.firstSentAt);
  if (sent === null) return { at: null, answered };
  const resumed = ms(record.resumedAt);
  const last = resumed !== null && resumed > sent ? resumed : sent;
  const due = last + mandate.followUp.everyDays * DAY_MS;
  const end = ms(mandate.endsAt);
  return { at: end !== null && due >= end ? null : new Date(due).toISOString(), answered };
}

function toRecord(matterId: string, raw: unknown): MatterRecord | null {
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) return null;
  const data = parsed.data;
  const reminder = nextReminder(data);
  const firstState = data.status === 'active' && (data.firstSendState === 'failed' || data.firstSendState === 'unknown') ? data.firstSendState : null;
  return {
    matterId,
    status: data.status,
    title: data.title,
    updatedAt: data.updatedAt,
    endedAt: data.endedAt ?? null,
    contacts: (data.mandate?.contacts ?? []).filter((contact) => contact.name || contact.email),
    booking: data.booking ? { start: data.booking.start, end: data.booking.end, meetingId: data.booking.meetingId ?? null, bookedAt: data.booking.bookedAt ?? null } : null,
    durationMinutes: data.mandate?.meeting?.durationMinutes ?? null,
    nextReminderAt: reminder.at,
    answered: reminder.answered,
    firstSend: firstState ? { state: firstState, inactiveRecipient: data.firstSendUnknownCause === 'inactive_recipient' } : null,
    copy: data.mandate?.copyOwner === 'cc',
  };
}

function ownerPath(): string | null {
  const uid = auth?.currentUser?.uid;
  return db && uid ? `users/${uid}/matters` : null;
}

/** One matter's record; null when it cannot be read. */
export async function readMatterRecord(matterId: string): Promise<MatterRecord | null> {
  const path = ownerPath();
  if (!path || !db) return null;
  try {
    const snapshot = await getDoc(doc(db, path, matterId));
    return snapshot.exists() ? toRecord(matterId, snapshot.data()) : null;
  } catch {
    return null;
  }
}

/** The emails of a matter, oldest first (the newest `max`); null when the read failed. */
export async function listMatterMessages(matterId: string, max = 40): Promise<MatterChatMessage[] | null> {
  const path = ownerPath();
  if (!path || !db) return [];
  try {
    const snapshot = await getDocs(query(collection(db, path, matterId, 'messages'), orderBy('at', 'desc'), limit(max)));
    const list: MatterChatMessage[] = [];
    snapshot.forEach((item) => {
      const parsed = messageSchema.safeParse(item.data());
      if (!parsed.success || !parsed.data.text.trim()) return;
      const data = parsed.data;
      list.push({
        id: item.id,
        direction: data.direction,
        fromName: data.from.name,
        fromEmail: data.from.email,
        text: data.text,
        at: data.at,
        autoReply: data.autoReply ?? false,
        senderRole: data.senderRole ?? null,
        failed: data.status === 'failed',
      });
    });
    return list.reverse();
  } catch {
    return null;
  }
}

/** The finished matters (done or cancelled), newest first; null when the read failed. */
export async function listFinishedMatters(max = 20): Promise<MatterRecord[] | null> {
  const path = ownerPath();
  if (!path || !db) return [];
  try {
    // Dec 3 audit: the most recently changed requests, then the ended ones among them. A filter on
    // the status with a limit and no order gave an arbitrary 60 once more than 60 had ended; one
    // order on one field needs no composite index (ending a request stamps its updatedAt).
    const snapshot = await getDocs(query(collection(db, path), orderBy('updatedAt', 'desc'), limit(FINISHED_SCAN)));
    const list: MatterRecord[] = [];
    snapshot.forEach((item) => {
      const record = toRecord(item.id, item.data());
      if (record && (record.status === 'done' || record.status === 'cancelled')) list.push(record);
    });
    const at = (record: MatterRecord): number => ms(record.endedAt) ?? ms(record.updatedAt) ?? 0;
    return list.sort((a, b) => at(b) - at(a)).slice(0, max);
  } catch {
    return null;
  }
}
