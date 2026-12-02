/**
 * A8: server notifications (docs/v2/A8-DESIGN.md). Part 1, the push address callables:
 * - registerPushDevice: the phone sends its Expo push token, platform, app version and language
 *   after the notification permission is granted (once per session when something changed).
 * - unregisterPushDevice: sign-out on that phone.
 * Both bind no secret and send nothing, so they deploy and run while PUSH_ENABLED is false. The
 * senders (part 2) bind EXPO_ACCESS_TOKEN and check PUSH_ENABLED and PUSH_PILOT_UIDS.
 */
import * as logger from 'firebase-functions/logger';
import { HttpsError, onCall } from 'firebase-functions/https';

import { FUNCTIONS_REGION } from '../config';
import { adminDb } from '../firebase';
import { registerPushDeviceRequestSchema, unregisterPushDeviceRequestSchema, type PushDeviceResponse } from '../shared/aiContract';
import { firestorePushDeviceStore, type PushDeviceStore } from './devices';

export interface PushCallableDeps {
  store: PushDeviceStore;
  now: () => Date;
}

export async function handleRegisterPushDevice(uid: string | null, data: unknown, deps: PushCallableDeps): Promise<PushDeviceResponse> {
  if (!uid) throw new HttpsError('unauthenticated', 'Sign in first.');
  const parsed = registerPushDeviceRequestSchema.safeParse(data ?? {});
  if (!parsed.success) throw new HttpsError('invalid-argument', 'Invalid registerPushDevice request.');
  try {
    await deps.store.register(uid, parsed.data, deps.now().toISOString());
  } catch (error) {
    logger.error('push.register_failed', { uid, errorName: error instanceof Error ? error.name : typeof error });
    throw new HttpsError('internal', 'The push address could not be saved. Please try again.');
  }
  return { ok: true };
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

function liveDeps(): PushCallableDeps {
  return { store: firestorePushDeviceStore(adminDb()), now: () => new Date() };
}

export const registerPushDevice = onCall(OPTIONS, (request) => handleRegisterPushDevice(request.auth?.uid ?? null, request.data, liveDeps()));

export const unregisterPushDevice = onCall(OPTIONS, (request) => handleUnregisterPushDevice(request.auth?.uid ?? null, request.data, liveDeps()));
