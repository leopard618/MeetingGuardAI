/**
 * A8: the push addresses (docs/v2/A8-DESIGN.md sections 2 and 5). Server only, no client access:
 *   pushDevices/{uid}/devices/{installationId}  one per installation of the app: the Expo token,
 *                                               platform, app version, app language, times
 *   pushTokens/{sha256(token)}                  which account and installation hold a token, so a
 *                                               token never sends for two accounts
 * - register: one transaction. The same token under another account or installation (signed out
 *   and in as someone else on the same phone) is moved here; this installation's previous token
 *   is released. Then at most PUSH_TUNING.maxDevicesPerUser addresses stay (oldest out).
 * - unregister: sign-out on that phone; removeToken / removeTokenHash: Expo said DeviceNotRegistered.
 * - deleteUser: deleteAccount; every address of the account and its token index rows.
 * Nothing here logs a token.
 */
import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';

import { PUSH_TUNING } from '../config';
import { APP_LANGUAGES, type RegisterPushDeviceRequest } from '../shared/aiContract';

export const PUSH_DEVICES_COLLECTION = 'pushDevices';
export const PUSH_TOKENS_COLLECTION = 'pushTokens';

export interface PushDevice {
  installationId: string;
  token: string;
  platform: 'ios' | 'android';
  appVersion: string;
  language: (typeof APP_LANGUAGES)[number];
  createdAt: string;
  updatedAt: string;
}

const deviceSchema = z.object({
  token: z.string().min(1),
  platform: z.enum(['ios', 'android']),
  appVersion: z.string().catch(''),
  language: z.enum(APP_LANGUAGES).catch('en'),
  createdAt: z.string().catch(''),
  updatedAt: z.string().catch(''),
});

const tokenIndexSchema = z.object({ uid: z.string().min(1), installationId: z.string().min(1) });

export function tokenHashOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function deviceFromDoc(installationId: string, raw: unknown): PushDevice | null {
  const parsed = deviceSchema.safeParse(raw);
  return parsed.success ? { installationId, ...parsed.data } : null;
}

/** The installations to drop so that at most `max` stay: the least recently updated first. */
export function overCap(devices: readonly Pick<PushDevice, 'installationId' | 'updatedAt'>[], max: number): string[] {
  if (devices.length <= max) return [];
  return [...devices]
    .sort((a, b) => (a.updatedAt < b.updatedAt ? -1 : a.updatedAt > b.updatedAt ? 1 : a.installationId < b.installationId ? -1 : 1))
    .slice(0, devices.length - max)
    .map((device) => device.installationId);
}

export interface PushDeviceStore {
  register(uid: string, request: RegisterPushDeviceRequest, nowIso: string): Promise<void>;
  unregister(uid: string, installationId: string): Promise<void>;
  list(uid: string): Promise<PushDevice[]>;
  removeToken(token: string): Promise<void>;
  removeTokenHash(hash: string): Promise<void>;
  deleteUser(uid: string): Promise<void>;
}

export function firestorePushDeviceStore(db: Firestore): PushDeviceStore {
  const deviceRef = (uid: string, installationId: string) => db.doc(`${PUSH_DEVICES_COLLECTION}/${uid}/devices/${installationId}`);
  const tokenRef = (token: string) => db.doc(`${PUSH_TOKENS_COLLECTION}/${tokenHashOf(token)}`);
  const devicesOf = (uid: string) => db.collection(`${PUSH_DEVICES_COLLECTION}/${uid}/devices`);

  async function list(uid: string): Promise<PushDevice[]> {
    const snapshot = await devicesOf(uid).get();
    return snapshot.docs.map((doc) => deviceFromDoc(doc.id, doc.data())).filter((device): device is PushDevice => device !== null);
  }

  /** Removes the index row and the address holding the token (when `token` is known, only if it still holds it). */
  async function dropTokenHash(hash: string, token: string | null): Promise<void> {
    const index = db.doc(`${PUSH_TOKENS_COLLECTION}/${hash}`);
    await db.runTransaction(async (tx) => {
      const indexSnap = await tx.get(index);
      if (!indexSnap.exists) return;
      const holder = tokenIndexSchema.safeParse(indexSnap.data());
      if (holder.success) {
        const device = deviceRef(holder.data.uid, holder.data.installationId);
        const snap = await tx.get(device);
        const current = snap.exists ? deviceFromDoc(device.id, snap.data()) : null;
        if (current !== null && tokenHashOf(current.token) === hash && (token === null || current.token === token)) tx.delete(device);
      }
      tx.delete(index);
    });
  }

  return {
    async register(uid, request, nowIso) {
      const mine = deviceRef(uid, request.installationId);
      const index = tokenRef(request.token);
      await db.runTransaction(async (tx) => {
        const [mineSnap, indexSnap] = await Promise.all([tx.get(mine), tx.get(index)]);
        const current = mineSnap.exists ? deviceFromDoc(mine.id, mineSnap.data()) : null;
        const holder = indexSnap.exists ? tokenIndexSchema.safeParse(indexSnap.data()) : null;
        const elsewhere = holder?.success && (holder.data.uid !== uid || holder.data.installationId !== request.installationId) ? deviceRef(holder.data.uid, holder.data.installationId) : null;
        // all reads before the first write (a Firestore transaction rule)
        const elsewhereSnap = elsewhere ? await tx.get(elsewhere) : null;
        // the token sat with another account or installation: it is this one's now (that address
        // is removed only while it still holds this very token)
        if (elsewhere && elsewhereSnap?.exists && deviceFromDoc(elsewhere.id, elsewhereSnap.data())?.token === request.token) tx.delete(elsewhere);
        // this installation had another token before: that one is no longer ours
        if (current && current.token !== request.token) tx.delete(tokenRef(current.token));
        tx.set(mine, {
          token: request.token,
          platform: request.platform,
          appVersion: request.appVersion,
          language: request.language,
          createdAt: current?.createdAt || nowIso,
          updatedAt: nowIso,
        });
        tx.set(index, { uid, installationId: request.installationId, updatedAt: nowIso });
      });
      const devices = await list(uid);
      for (const installationId of overCap(devices, PUSH_TUNING.maxDevicesPerUser)) {
        const device = devices.find((d) => d.installationId === installationId);
        await deviceRef(uid, installationId).delete();
        if (device) await tokenRef(device.token).delete();
      }
    },

    async unregister(uid, installationId) {
      const mine = deviceRef(uid, installationId);
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(mine);
        const current = snap.exists ? deviceFromDoc(mine.id, snap.data()) : null;
        if (!current) return;
        const index = tokenRef(current.token);
        const indexSnap = await tx.get(index);
        const holder = indexSnap.exists ? tokenIndexSchema.safeParse(indexSnap.data()) : null;
        tx.delete(mine);
        if (holder?.success && holder.data.uid === uid && holder.data.installationId === installationId) tx.delete(index);
      });
    },

    list,

    async removeToken(token) {
      await dropTokenHash(tokenHashOf(token), token);
    },

    /** The receipt check knows only the hash. */
    async removeTokenHash(hash) {
      await dropTokenHash(hash, null);
    },

    async deleteUser(uid) {
      const devices = await devicesOf(uid).get();
      for (const doc of devices.docs) await doc.ref.delete();
      const indexRows = await db.collection(PUSH_TOKENS_COLLECTION).where('uid', '==', uid).get();
      for (const doc of indexRows.docs) await doc.ref.delete();
      await db.doc(`${PUSH_DEVICES_COLLECTION}/${uid}`).delete();
    },
  };
}
