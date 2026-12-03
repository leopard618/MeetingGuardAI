/**
 * A8: server notifications (docs/v2/A8-DESIGN.md).
 * Callables (no secret, nothing sent, they run while PUSH_ENABLED is false):
 * - registerPushDevice: the phone sends its Expo push token, platform, app version and language
 *   after the notification permission is granted (once per session when something changed).
 * - unregisterPushDevice: sign-out on that phone.
 * - pushSettings: reads or changes the user's switches (assistant, guests, summaries).
 * Senders (bind EXPO_ACCESS_TOKEN, return at once while PUSH_ENABLED is false, then only for
 * PUSH_PILOT_UIDS):
 * - matterEventPush: a new event of an assistant matter (Sven's code writes it, unchanged).
 * - guestAnswerPush: a guest answered a reply link (M14).
 * - summaryPush: a meeting summary arrived (M10).
 * - pushTick: every 15 minutes, held pushes, receipts, clean-up, and the morning digests
 *   (./morning.ts; the digest counts come from Sven's buildDigest through matters/index.ts).
 */
import * as logger from 'firebase-functions/logger';
import { onDocumentCreated, onDocumentWritten } from 'firebase-functions/firestore';
import { HttpsError, onCall } from 'firebase-functions/https';
import { onSchedule } from 'firebase-functions/scheduler';

import { EXPO_ACCESS_TOKEN, FUNCTIONS_REGION, PUSH_ENABLED, PUSH_PILOT_UIDS } from '../config';
import { adminDb } from '../firebase';
import { assistantDigestFor, mattersOnFor } from './assistantDigest';
import {
  pushSettingsRequestSchema,
  registerPushDeviceRequestSchema,
  unregisterPushDeviceRequestSchema,
  type PushDeviceResponse,
  type PushSettingsResponse,
} from '../shared/aiContract';
import { intentForGuestResponse, intentForMatterEvent, intentForSummary, pilotAllows, type PushIntent } from './decide';
import { deliverPush, type PushPorts, type PushSettings } from './deliver';
import { firestorePushDeviceStore, type PushDeviceStore } from './devices';
import { getReceipts, sendPushes } from './expo';
import { firestorePushStore } from './store';
import { runPushTick } from './tick';

export interface PushCallableDeps {
  store: PushDeviceStore;
  now: () => Date;
  /** Starts the morning digest schedule of the account (absent in tests that do not need it). */
  startDigest?: (uid: string, nowIso: string) => Promise<void>;
  /** Whether the server sends this account the morning digest push. */
  digestActive?: (uid: string) => Promise<boolean>;
}

/** The answer's digest flag; a failed read says false (the phone then keeps its own line). */
async function digestFlag(uid: string, digestActive: ((uid: string) => Promise<boolean>) | undefined): Promise<boolean> {
  if (!digestActive) return false;
  try {
    return await digestActive(uid);
  } catch (error) {
    logger.warn('push.digest_flag_failed', { uid, errorName: error instanceof Error ? error.name : typeof error });
    return false;
  }
}

export async function handleRegisterPushDevice(uid: string | null, data: unknown, deps: PushCallableDeps): Promise<PushDeviceResponse> {
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in first.');
  const parsed = registerPushDeviceRequestSchema.safeParse(data ?? {});
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid registerPushDevice request.');
  try {
    const nowIso = deps.now().toISOString();
    await deps.store.register(uid, parsed.data, nowIso);
    if (deps.startDigest) await deps.startDigest(uid, nowIso);
  } catch (error) {
    logger.error('push.register_failed', { uid, errorName: error instanceof Error ? error.name : typeof error });
    throw new HttpsError('internal', 'The push address could not be saved. Please try again.');
  }
  return { ok: true, assistantDigest: await digestFlag(uid, deps.digestActive) };
}

export async function handleUnregisterPushDevice(uid: string | null, data: unknown, deps: PushCallableDeps): Promise<PushDeviceResponse> {
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in first.');
  const parsed = unregisterPushDeviceRequestSchema.safeParse(data ?? {});
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid unregisterPushDevice request.');
  try {
    await deps.store.unregister(uid, parsed.data.installationId);
  } catch (error) {
    logger.error('push.unregister_failed', { uid, errorName: error instanceof Error ? error.name : typeof error });
    throw new HttpsError('internal', 'The push address could not be removed. Please try again.');
  }
  return { ok: true };
}

const OPTIONS = { region: FUNCTIONS_REGION, enforceAppCheck: false, timeoutSeconds: 15, memory: '256MiB', maxInstances: 10 } as const;

/** Push on, the pilot list, the assistant switch and Requests on for the account. */
async function liveDigestActive(uid: string): Promise<boolean> {
  if (!PUSH_ENABLED.value() || !pilotAllows(PUSH_PILOT_UIDS.value(), uid)) return false;
  if (!(await firestorePushStore(adminDb()).settings(uid)).assistant) return false;
  return mattersOnFor(uid);
}

function liveDeps(): PushCallableDeps {
  const store = firestorePushStore(adminDb());
  return { store: firestorePushDeviceStore(adminDb()), now: () => new Date(), startDigest: store.startDigestSchedule, digestActive: liveDigestActive };
}

export const registerPushDevice = onCall(OPTIONS, (request) => handleRegisterPushDevice(request.auth?.uid ?? null, request.data, liveDeps()));

export const unregisterPushDevice = onCall(OPTIONS, (request) => handleUnregisterPushDevice(request.auth?.uid ?? null, request.data, liveDeps()));

// ---- the user's switches -------------------------------------------------------------------------

export interface PushSettingsDeps {
  read(uid: string): Promise<PushSettings>;
  update(uid: string, patch: Partial<PushSettings>, nowIso: string): Promise<PushSettings>;
  now: () => Date;
  digestActive?: (uid: string) => Promise<boolean>;
}

export async function handlePushSettings(uid: string | null, data: unknown, deps: PushSettingsDeps): Promise<PushSettingsResponse> {
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in first.');
  const parsed = pushSettingsRequestSchema.safeParse(data ?? {});
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid pushSettings request.');
  const patch: Partial<PushSettings> = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => typeof value === 'boolean'));
  try {
    const settings = Object.keys(patch).length === 0 ? await deps.read(uid) : await deps.update(uid, patch, deps.now().toISOString());
    return { settings, assistantDigest: settings.assistant && (await digestFlag(uid, deps.digestActive)) };
  } catch (error) {
    logger.error('push.settings_failed', { uid, errorName: error instanceof Error ? error.name : typeof error });
    throw new HttpsError('internal', 'The notification settings could not be saved. Please try again.');
  }
}

export const pushSettings = onCall(OPTIONS, (request) => {
  const store = firestorePushStore(adminDb());
  return handlePushSettings(request.auth?.uid ?? null, request.data, {
    read: store.settings,
    update: store.updateSettings,
    now: () => new Date(),
    digestActive: liveDigestActive,
  });
});

// ---- the senders ---------------------------------------------------------------------------------

/** Sven's event types that may push (decide.ts says which ones do); the rest exit before any read. */
const PUSH_EVENT_TYPES: ReadonlySet<string> = new Set(['approval_requested', 'meeting_booked', 'booking_refused', 'email_bounced', 'email_failed', 'status_changed']);

const SENDER_OPTIONS = {
  region: FUNCTIONS_REGION,
  secrets: [EXPO_ACCESS_TOKEN],
  timeoutSeconds: 60,
  memory: '256MiB' as const,
  maxInstances: 10,
  // no platform retry: the collapse marker makes a retry a no-op anyway, and a failed send is held
  retry: false,
};

function livePorts(): PushPorts {
  const db = adminDb();
  const store = firestorePushStore(db);
  const devices = firestorePushDeviceStore(db);
  return {
    enabled: () => PUSH_ENABLED.value(),
    pilot: () => PUSH_PILOT_UIDS.value(),
    settings: store.settings,
    preferredZone: store.preferredZone,
    listDevices: devices.list,
    removeToken: devices.removeToken,
    claim: store.claim,
    countToday: store.countToday,
    hold: store.hold,
    send: (messages) => sendPushes(messages, { fetch, accessToken: EXPO_ACCESS_TOKEN.value() || null }),
    saveTickets: store.saveTickets,
    log: store.log,
  };
}

async function deliverLogged(uid: string, intent: PushIntent): Promise<void> {
  try {
    const outcome = await deliverPush(uid, intent, livePorts(), new Date());
    logger.info('push.delivered', { uid, kind: intent.kind, outcome });
  } catch (error) {
    logger.error('push.deliver_failed', { uid, kind: intent.kind, errorName: error instanceof Error ? error.name : typeof error });
  }
}

async function meetingTitle(uid: string, meetingId: unknown): Promise<string | null> {
  if (typeof meetingId !== 'string' || meetingId.length === 0 || meetingId.includes('/')) return null;
  const snapshot = await adminDb().doc(`users/${uid}/meetings/${meetingId}`).get();
  const title = snapshot.exists ? (snapshot.data() as Record<string, unknown>).title : null;
  return typeof title === 'string' && title.trim().length > 0 ? title.trim() : null;
}

export const matterEventPush = onDocumentCreated({ document: 'users/{uid}/matters/{matterId}/events/{eventId}', ...SENDER_OPTIONS }, async (event) => {
  if (!PUSH_ENABLED.value()) return;
  const raw = event.data?.data();
  if (!raw || !PUSH_EVENT_TYPES.has(String(raw.type))) return;
  const { uid, matterId } = event.params;
  const matter = await adminDb().doc(`users/${uid}/matters/${matterId}`).get();
  const intent = intentForMatterEvent(raw, matter.exists ? matter.data() : null, matterId);
  if (intent !== null) await deliverLogged(uid, intent);
});

export const guestAnswerPush = onDocumentWritten({ document: 'users/{uid}/guestResponses/{responseId}', ...SENDER_OPTIONS }, async (event) => {
  if (!PUSH_ENABLED.value()) return;
  const before = event.data?.before.exists ? event.data.before.data() : null;
  const after = event.data?.after.exists ? event.data.after.data() : null;
  const { uid, responseId } = event.params;
  if (intentForGuestResponse(before, after, responseId, null) === null) return;
  const intent = intentForGuestResponse(before, after, responseId, await meetingTitle(uid, after?.meetingId));
  if (intent !== null) await deliverLogged(uid, intent);
});

export const summaryPush = onDocumentCreated({ document: 'users/{uid}/meetingSummaries/{summaryId}', ...SENDER_OPTIONS }, async (event) => {
  if (!PUSH_ENABLED.value()) return;
  const raw = event.data?.data();
  const { uid, summaryId } = event.params;
  if (intentForSummary(raw, summaryId, null) === null) return;
  const match = raw?.match as Record<string, unknown> | null | undefined;
  const intent = intentForSummary(raw, summaryId, await meetingTitle(uid, match?.meetingId));
  if (intent !== null) await deliverLogged(uid, intent);
});

export const pushTick = onSchedule(
  {
    schedule: 'every 15 minutes',
    timeZone: 'Etc/UTC',
    region: FUNCTIONS_REGION,
    secrets: [EXPO_ACCESS_TOKEN],
    timeoutSeconds: 300,
    memory: '256MiB',
    maxInstances: 1,
    retryCount: 0,
  },
  async () => {
    if (!PUSH_ENABLED.value()) return;
    const db = adminDb();
    const store = firestorePushStore(db);
    const devices = firestorePushDeviceStore(db);
    const accessToken = EXPO_ACCESS_TOKEN.value() || null;
    const result = await runPushTick(
      livePorts(),
      {
        takeDueHeld: store.takeDueHeld,
        dueTickets: store.dueTickets,
        receipts: (ids) => getReceipts(ids, { fetch, accessToken }),
        removeTokenHash: devices.removeTokenHash,
        deleteTicket: store.deleteTicket,
        cleanUp: store.cleanUp,
        digests: {
          due: store.dueDigests,
          briefing: store.briefing,
          counts: async (uid, timeZone) => {
            const digest = await assistantDigestFor(uid, 'en', timeZone);
            return digest === null ? null : { needsYou: digest.needsYou, moved: digest.sections.moved.length };
          },
          setNext: store.setDigestNext,
        },
      },
      new Date(),
    );
    logger.info('push.tick', { ...result });
  },
);
