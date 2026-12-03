/**
 * A8: the Firestore side of the senders. Server only (firestore.rules deny every client access):
 *   pushDevices/{uid}          settings: { assistant, guests, summaries, quietHours } (the switches),
 *                              daily: { day, count } (assistant pushes of the local day),
 *                              digestNextAt (when pushTick looks at the morning digest next)
 *   pushSent/{markerId}        collapse markers { uid, expiresAt }
 *   pushHeld/{uid_key}         a push held for the morning or a retry { uid, intent, releaseAt }
 *   pushTickets/{ticketId}     a ticket waiting for its receipt { uid, tokenHash, at }
 *   pushLog/{auto}             one row per push: kind, category, status, counts, at (no text)
 * Every row carries `uid`, so deleteAccount removes them by a single-field query, and pushTick's
 * clean-up queries need no composite index.
 */
import type { Firestore, Query } from 'firebase-admin/firestore';
import { z } from 'zod';

import { PUSH_RULES } from '../config';
import { PUSH_CATEGORIES, type PushIntent } from './decide';
import { DEFAULT_PUSH_SETTINGS, type PushLogRow, type PushSettings, type PushTicketRow } from './deliver';
import { PUSH_DEVICES_COLLECTION } from './devices';
import { PUSH_KINDS } from './texts';

export const PUSH_SENT_COLLECTION = 'pushSent';
export const PUSH_HELD_COLLECTION = 'pushHeld';
export const PUSH_TICKETS_COLLECTION = 'pushTickets';
export const PUSH_LOG_COLLECTION = 'pushLog';
/** The collections deleteAccount clears by `uid` (pushDevices is cleared by the device store). */
export const PUSH_UID_COLLECTIONS = [PUSH_SENT_COLLECTION, PUSH_HELD_COLLECTION, PUSH_TICKETS_COLLECTION, PUSH_LOG_COLLECTION] as const;

const settingsSchema = z.object({
  assistant: z.boolean().catch(true),
  guests: z.boolean().catch(true),
  summaries: z.boolean().catch(true),
  quietHours: z.boolean().catch(true),
});

const intentSchema = z.object({
  kind: z.enum(PUSH_KINDS),
  category: z.enum(PUSH_CATEGORIES),
  key: z.string().min(1).max(400),
  url: z.string().max(400),
  params: z.object({
    title: z.string().max(400).optional(),
    contact: z.string().max(400).optional(),
    guest: z.string().max(400).optional(),
    meeting: z.string().max(400).optional(),
    when: z.string().max(64).optional(),
    needs: z.string().max(8).optional(),
    moved: z.string().max(8).optional(),
  }),
  zoneHint: z.string().max(64).nullable(),
});

export interface HeldPush {
  id: string;
  uid: string;
  intent: PushIntent;
  releaseAt: string;
}

export interface DueTicket {
  id: string;
  tokenHash: string;
  at: string;
}

function heldId(uid: string, key: string): string {
  return `${uid}_${key}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 700);
}

/** Firestore drops `undefined`; the intent's optional params are left out instead. */
function storedIntent(intent: PushIntent): Record<string, unknown> {
  const params = Object.fromEntries(Object.entries(intent.params).filter(([, value]) => typeof value === 'string'));
  return { kind: intent.kind, category: intent.category, key: intent.key, url: intent.url, params, zoneHint: intent.zoneHint };
}

export function readPushSettings(raw: unknown): PushSettings {
  const settings = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).settings : undefined;
  const parsed = settingsSchema.safeParse(settings ?? {});
  return parsed.success ? parsed.data : { ...DEFAULT_PUSH_SETTINGS };
}

export function firestorePushStore(db: Firestore) {
  const root = (uid: string) => db.doc(`${PUSH_DEVICES_COLLECTION}/${uid}`);

  async function deleteDocs(query: Query): Promise<number> {
    const snapshot = await query.get();
    for (const doc of snapshot.docs) await doc.ref.delete();
    return snapshot.size;
  }

  return {
    async settings(uid: string): Promise<PushSettings> {
      const snapshot = await root(uid).get();
      return readPushSettings(snapshot.exists ? snapshot.data() : undefined);
    },

    /** Changes the switches given; returns all of them. */
    async updateSettings(uid: string, patch: Partial<PushSettings>, nowIso: string): Promise<PushSettings> {
      return db.runTransaction(async (tx) => {
        const snapshot = await tx.get(root(uid));
        const next = { ...readPushSettings(snapshot.exists ? snapshot.data() : undefined), ...patch };
        tx.set(root(uid), { settings: next, settingsUpdatedAt: nowIso }, { merge: true });
        return next;
      });
    },

    /** The first registration starts the morning digest schedule (an existing one is kept). */
    async startDigestSchedule(uid: string, nowIso: string): Promise<void> {
      const snapshot = await root(uid).get();
      const current = snapshot.exists ? (snapshot.data() as Record<string, unknown>).digestNextAt : undefined;
      if (typeof current !== 'string') await root(uid).set({ digestNextAt: nowIso }, { merge: true });
    },

    async dueDigests(nowIso: string): Promise<string[]> {
      const snapshot = await db.collection(PUSH_DEVICES_COLLECTION).where('digestNextAt', '<=', nowIso).limit(PUSH_RULES.tickBatch).get();
      return snapshot.docs.map((doc) => doc.id);
    },

    async setDigestNext(uid: string, nextIso: string): Promise<void> {
      await root(uid).set({ digestNextAt: nextIso }, { merge: true });
    },

    /** The daily briefing switch, time and zone from the user's preferences. */
    async briefing(uid: string): Promise<{ enabled: boolean; time: string; zone: string | null }> {
      const snapshot = await db.doc(`users/${uid}/settings/preferences`).get();
      const data = (snapshot.exists ? snapshot.data() : {}) as Record<string, unknown>;
      const time = typeof data.briefingTime === 'string' ? data.briefingTime : '08:00';
      const zone = typeof data.timezone === 'string' && data.timezone.length > 0 && data.timezone !== 'UTC' ? data.timezone : null;
      return { enabled: data.briefingEnabled === true, time, zone };
    },

    async preferredZone(uid: string): Promise<string | null> {
      const snapshot = await db.doc(`users/${uid}/settings/preferences`).get();
      const zone = snapshot.exists ? (snapshot.data() as Record<string, unknown>).timezone : null;
      return typeof zone === 'string' && zone.length > 0 ? zone : null;
    },

    async claim(markerId: string, uid: string, expiresAt: string): Promise<boolean> {
      try {
        await db.doc(`${PUSH_SENT_COLLECTION}/${markerId}`).create({ uid, expiresAt });
        return true;
      } catch (error) {
        // ALREADY_EXISTS: another run sent this one
        if ((error as { code?: unknown }).code === 6) return false;
        throw error;
      }
    },

    async countToday(uid: string, day: string): Promise<number> {
      return db.runTransaction(async (tx) => {
        const snapshot = await tx.get(root(uid));
        const daily = snapshot.exists ? (snapshot.data() as Record<string, unknown>).daily : null;
        const current = typeof daily === 'object' && daily !== null && (daily as Record<string, unknown>).day === day ? Number((daily as Record<string, unknown>).count) || 0 : 0;
        tx.set(root(uid), { daily: { day, count: current + 1 } }, { merge: true });
        return current + 1;
      });
    },

    async hold(uid: string, intent: PushIntent, releaseAt: string, nowIso: string): Promise<void> {
      await db.doc(`${PUSH_HELD_COLLECTION}/${heldId(uid, intent.key)}`).set({ uid, intent: storedIntent(intent), releaseAt, createdAt: nowIso });
    },

    async saveTickets(rows: PushTicketRow[]): Promise<void> {
      for (const row of rows) await db.doc(`${PUSH_TICKETS_COLLECTION}/${row.id}`).set({ uid: row.uid, tokenHash: row.tokenHash, at: row.at });
    },

    async log(row: PushLogRow): Promise<void> {
      await db.collection(PUSH_LOG_COLLECTION).doc().set(row);
    },

    /** Held pushes due now; each is removed as it is taken, so two ticks never send it twice. */
    async takeDueHeld(nowIso: string): Promise<HeldPush[]> {
      const snapshot = await db.collection(PUSH_HELD_COLLECTION).where('releaseAt', '<=', nowIso).limit(PUSH_RULES.tickBatch).get();
      const taken: HeldPush[] = [];
      for (const doc of snapshot.docs) {
        const raw = await db.runTransaction(async (tx) => {
          const current = await tx.get(doc.ref);
          if (!current.exists) return null;
          tx.delete(doc.ref);
          return current.data() as Record<string, unknown>;
        });
        if (raw === null || typeof raw.uid !== 'string' || typeof raw.releaseAt !== 'string') continue;
        const intent = intentSchema.safeParse(raw.intent);
        if (intent.success) taken.push({ id: doc.id, uid: raw.uid, intent: intent.data, releaseAt: raw.releaseAt });
      }
      return taken;
    },

    /** Tickets old enough for a receipt. */
    async dueTickets(beforeIso: string): Promise<DueTicket[]> {
      const snapshot = await db.collection(PUSH_TICKETS_COLLECTION).where('at', '<=', beforeIso).limit(PUSH_RULES.tickBatch).get();
      return snapshot.docs
        .map((doc) => {
          const data = doc.data() as Record<string, unknown>;
          return typeof data.tokenHash === 'string' && typeof data.at === 'string' ? { id: doc.id, tokenHash: data.tokenHash, at: data.at } : null;
        })
        .filter((ticket): ticket is DueTicket => ticket !== null);
    },

    async deleteTicket(id: string): Promise<void> {
      await db.doc(`${PUSH_TICKETS_COLLECTION}/${id}`).delete();
    },

    /** Expired collapse markers and old log rows; returns how many went. */
    async cleanUp(nowIso: string, logBeforeIso: string): Promise<number> {
      const markers = await deleteDocs(db.collection(PUSH_SENT_COLLECTION).where('expiresAt', '<=', nowIso).limit(PUSH_RULES.tickBatch));
      const logs = await deleteDocs(db.collection(PUSH_LOG_COLLECTION).where('at', '<', logBeforeIso).limit(PUSH_RULES.tickBatch));
      return markers + logs;
    },

    /** deleteAccount: every push row of the account outside pushDevices. */
    async deleteUserRows(uid: string): Promise<void> {
      for (const collection of PUSH_UID_COLLECTIONS) await deleteDocs(db.collection(collection).where('uid', '==', uid));
    },
  };
}

export type PushStore = ReturnType<typeof firestorePushStore>;
