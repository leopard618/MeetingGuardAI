/**
 * A8: the push address of this phone (docs/v2/A8-DESIGN.md section 5). The server sends Requests
 * news (approval needed, meeting booked, finished) through the Expo push service, so it needs this
 * phone's Expo push token:
 * - a short while after a session starts, when the build has push on (EXPO_PUBLIC_PUSH_ENABLED),
 *   the platform is Android or iPhone and the notification permission is already granted (this
 *   never asks; the alarms ask), the token goes to registerPushDevice with a random installation
 *   id, the platform, the app version and the app language;
 * - only when something changed (account, token, language, version) or the last call is older
 *   than RESEND_MS, so the server keeps a fresh time without a call on every open; the answer
 *   says whether the server sends the morning digest push (./digestFlag.ts);
 * - again after a language change in the session (the server writes in the phone's language);
 * - on sign-out, unregisterPushDevice removes this phone from the account. That runs as a session
 *   cleanup hook, before the sign-out ends the Firebase session, and never holds it up for long.
 * Failures are silent: the next session tries again. Nothing here logs the token.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { httpsCallable } from 'firebase/functions';
import { Platform } from 'react-native';

import {
  CALLABLES,
  pushDeviceResponseSchema,
  registerPushDeviceRequestSchema,
  type AppLanguage,
  type RegisterPushDeviceRequest,
  type UnregisterPushDeviceRequest,
} from '../../core/aiContract';
import { appEvents, type AppEventMap, type EventBus, type Unsubscribe } from '../../core/events';
import { GLOBAL_STORAGE_KEYS } from '../../core/identifiers';
import { env } from '../../config/env';
import { functions } from '../../config/firebase';
import { getLanguage } from '../../i18n';
import { registerSessionCleanup } from '../auth/authService';
import { rememberServerDigest } from './digestFlag';

/** A registration older than this is sent again even when nothing changed (daily: the digest flag stays fresh). */
const RESEND_MS = 24 * 3_600_000;
export const PUSH_REGISTER_DELAY_MS = 20_000;
/** The sign-out waits at most this long for unregisterPushDevice. */
export const PUSH_UNREGISTER_TIMEOUT_MS = 5_000;
const INSTALLATION_ID = /^[A-Za-z0-9_-]{8,64}$/;

interface StoredState {
  installationId: string;
  /** The account this phone was last registered for, null when it is not registered. */
  uid: string | null;
  lastHash: string | null;
  lastAt: number | null;
}

export interface PushRegistrationDeps {
  enabled: boolean;
  platform: 'ios' | 'android' | 'web';
  appVersion: string;
  /** Whether notifications are allowed (granted or iPhone provisional); never asks. */
  permissionGranted(): Promise<boolean>;
  /** The Expo push token of this phone; throws when there is none (no project id, no Firebase on Android). */
  getToken(): Promise<string>;
  language(): AppLanguage;
  /** Returns whether the server sends the morning digest push to this account. */
  register(request: RegisterPushDeviceRequest): Promise<boolean>;
  rememberDigest?: (active: boolean) => Promise<void>;
  unregister(request: UnregisterPushDeviceRequest): Promise<void>;
  storage: Pick<typeof AsyncStorage, 'getItem' | 'setItem'>;
  now: () => number;
  newId: () => string;
}

function randomId(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 24; i += 1) id += alphabet[Math.floor(Math.random() * alphabet.length)];
  return id;
}

function hashOf(request: RegisterPushDeviceRequest, uid: string): string {
  return JSON.stringify({ uid, token: request.token, platform: request.platform, appVersion: request.appVersion, language: request.language });
}

async function readState(deps: PushRegistrationDeps): Promise<StoredState> {
  try {
    const raw = await deps.storage.getItem(GLOBAL_STORAGE_KEYS.pushDevice);
    const parsed = raw ? (JSON.parse(raw) as Partial<StoredState>) : {};
    if (typeof parsed.installationId === 'string' && INSTALLATION_ID.test(parsed.installationId)) {
      return {
        installationId: parsed.installationId,
        uid: typeof parsed.uid === 'string' ? parsed.uid : null,
        lastHash: typeof parsed.lastHash === 'string' ? parsed.lastHash : null,
        lastAt: typeof parsed.lastAt === 'number' ? parsed.lastAt : null,
      };
    }
  } catch {
    // a fresh id below
  }
  return { installationId: deps.newId(), uid: null, lastHash: null, lastAt: null };
}

async function writeState(deps: PushRegistrationDeps, state: StoredState): Promise<void> {
  await deps.storage.setItem(GLOBAL_STORAGE_KEYS.pushDevice, JSON.stringify(state));
}

/** One registration if due. Returns whether it was sent. Never throws. */
export async function registerPushDeviceOnce(deps: PushRegistrationDeps, uid: string): Promise<boolean> {
  try {
    if (!deps.enabled || (deps.platform !== 'ios' && deps.platform !== 'android')) return false;
    if (!(await deps.permissionGranted())) return false;
    const state = await readState(deps);
    const token = await deps.getToken();
    const request = registerPushDeviceRequestSchema.parse({
      installationId: state.installationId,
      token,
      platform: deps.platform,
      appVersion: deps.appVersion.slice(0, 32) || 'unknown',
      language: deps.language(),
    });
    const hash = hashOf(request, uid);
    const now = deps.now();
    if (state.uid === uid && state.lastHash === hash && state.lastAt !== null && now - state.lastAt < RESEND_MS) return false;
    const digest = await deps.register(request);
    await writeState(deps, { installationId: state.installationId, uid, lastHash: hash, lastAt: now });
    if (deps.rememberDigest) await deps.rememberDigest(digest);
    return true;
  } catch {
    return false;
  }
}

/** Sign-out: removes this phone from the account it is registered for. Never throws, never waits long. */
export async function unregisterPushDeviceOnce(deps: PushRegistrationDeps, uid: string): Promise<boolean> {
  try {
    if (!deps.enabled) return false;
    const state = await readState(deps);
    if (state.uid !== uid) return false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), PUSH_UNREGISTER_TIMEOUT_MS);
    });
    try {
      await Promise.race([deps.unregister({ installationId: state.installationId }), timeout]);
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
    await writeState(deps, { installationId: state.installationId, uid: null, lastHash: null, lastAt: null });
    if (deps.rememberDigest) await deps.rememberDigest(false);
    return true;
  } catch {
    return false;
  }
}

function isAllowed(permission: Notifications.NotificationPermissionsStatus): boolean {
  return permission.granted || permission.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;
}

function liveDeps(): PushRegistrationDeps {
  return {
    enabled: env.pushEnabled,
    platform: Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web',
    appVersion: Constants.expoConfig?.version ?? '',
    async permissionGranted() {
      return isAllowed(await Notifications.getPermissionsAsync());
    },
    async getToken() {
      const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
      if (!projectId) throw new Error('no EAS project id');
      return (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    },
    language: getLanguage,
    async register(request) {
      if (!functions) throw new Error('not configured');
      const result = await httpsCallable(functions, CALLABLES.registerPushDevice, { timeout: 15_000 })(request);
      const parsed = pushDeviceResponseSchema.safeParse(result.data);
      return parsed.success && parsed.data.assistantDigest === true;
    },
    rememberDigest: (active) => rememberServerDigest(active),
    async unregister(request) {
      if (!functions) throw new Error('not configured');
      await httpsCallable(functions, CALLABLES.unregisterPushDevice, { timeout: PUSH_UNREGISTER_TIMEOUT_MS })(request);
    },
    storage: AsyncStorage,
    now: () => Date.now(),
    newId: randomId,
  };
}

export interface StartPushRegistrationOptions {
  events?: Pick<EventBus<AppEventMap>, 'on'>;
  registerCleanup?: (name: string, hook: (context: { uid: string }) => Promise<void>) => Unsubscribe;
  overrides?: Partial<PushRegistrationDeps>;
}

/** Starts the registration for the app's lifetime; returns the stop function. */
export function startPushRegistration(options: StartPushRegistrationOptions = {}): () => void {
  const deps: PushRegistrationDeps = { ...liveDeps(), ...options.overrides };
  if (!deps.enabled) return () => undefined;
  const events = options.events ?? appEvents;
  const registerCleanup = options.registerCleanup ?? registerSessionCleanup;
  let uid: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (delayMs: number) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (uid !== null) void registerPushDeviceOnce(deps, uid);
    }, delayMs);
  };
  const offStarted = events.on('session:started', (event) => {
    uid = event.uid;
    schedule(PUSH_REGISTER_DELAY_MS);
  });
  const offEnded = events.on('session:ended', () => {
    uid = null;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  });
  const offLanguage = events.on('language:changed', () => {
    if (uid !== null) schedule(2_000);
  });
  const offCleanup = registerCleanup('push.device', async (context) => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    await unregisterPushDeviceOnce(deps, context.uid);
  });
  return () => {
    if (timer !== null) clearTimeout(timer);
    offStarted();
    offEnded();
    offLanguage();
    offCleanup();
  };
}
