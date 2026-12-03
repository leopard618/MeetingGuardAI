/**
 * A8: the phone side of the server notifications (docs/v2/A8-DESIGN.md section 5), in builds with
 * push on (EXPO_PUBLIC_PUSH_ENABLED) only:
 * - Android: the two channels the server names in each push (PUSH_ANDROID_CHANNELS), in the app
 *   language, renamed after a language change. Lock-screen visibility PRIVATE, as the alert
 *   channels: the phone's "hide sensitive content" setting applies.
 * - An assistant push that arrives while the app is open, or is tapped, emits 'push:assistant',
 *   so the assistant digest is read again at once (a booked meeting gets its briefing planned).
 *   Taps open `data.url` through the existing deep-link routing (src/navigation/linking.ts).
 * - pushSettings: the user's switches (assistant, guests, summaries, quiet hours), kept on the
 *   server for all phones of the account.
 */
import * as Notifications from 'expo-notifications';
import { httpsCallable } from 'firebase/functions';
import { Platform } from 'react-native';

import { CALLABLES, pushSettingsResponseSchema, type PushSettingsRequest, type PushSettingsValue } from '../../core/aiContract';
import { appEvents, type AppEventMap, type EventBus } from '../../core/events';
import { PUSH_ANDROID_CHANNELS } from '../../core/identifiers';
import { createLogger } from '../../core/logger';
import { env } from '../../config/env';
import { functions } from '../../config/firebase';
import { i18n } from '../../i18n';
import { rememberServerDigest } from './digestFlag';

const log = createLogger('push');

/** The push kinds about assistant requests (functions/src/push/texts.ts PUSH_KINDS). */
export const ASSISTANT_PUSH_KINDS: ReadonlySet<string> = new Set(['needs_you', 'booked', 'email_problem', 'booking_problem', 'finished']);

/** The assistant push kind in a notification's data, or null for any other notification. */
export function assistantKindOf(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const kind = (data as Record<string, unknown>).kind;
  return typeof kind === 'string' && ASSISTANT_PUSH_KINDS.has(kind) ? kind : null;
}

export async function setPushChannels(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const { t } = i18n;
  const specs = [
    { id: PUSH_ANDROID_CHANNELS.assistant, key: 'assistant', importance: Notifications.AndroidImportance.HIGH },
    { id: PUSH_ANDROID_CHANNELS.updates, key: 'updates', importance: Notifications.AndroidImportance.DEFAULT },
  ] as const;
  for (const spec of specs) {
    await Notifications.setNotificationChannelAsync(spec.id, {
      name: t(`alerts:push.channels.${spec.key}.name`),
      description: t(`alerts:push.channels.${spec.key}.description`),
      importance: spec.importance,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      showBadge: true,
      enableVibrate: true,
    });
  }
}

export interface PushPhoneOptions {
  enabled?: boolean;
  events?: Pick<EventBus<AppEventMap>, 'on' | 'emit'>;
  setChannels?: () => Promise<void>;
  addReceivedListener?: (listener: (notification: Notifications.Notification) => void) => { remove(): void };
  addResponseListener?: (listener: (response: Notifications.NotificationResponse) => void) => { remove(): void };
}

/** Starts the channels and the push listeners for the app's lifetime; returns the stop function. */
export function startPushPhone(options: PushPhoneOptions = {}): () => void {
  if (!(options.enabled ?? env.pushEnabled)) return () => undefined;
  const events = options.events ?? appEvents;
  const setChannels = options.setChannels ?? setPushChannels;
  const applyChannels = () => {
    setChannels().catch((error: unknown) => log.warn('the push channels were not set', error));
  };
  applyChannels();
  const offLanguage = events.on('language:changed', applyChannels);
  const emitFor = (data: unknown) => {
    const kind = assistantKindOf(data);
    if (kind !== null) events.emit('push:assistant', { kind });
  };
  const received = (options.addReceivedListener ?? Notifications.addNotificationReceivedListener)((notification) => emitFor(notification.request.content.data));
  const response = (options.addResponseListener ?? Notifications.addNotificationResponseReceivedListener)((answer) => emitFor(answer.notification.request.content.data));
  return () => {
    offLanguage();
    received.remove();
    response.remove();
  };
}

/** The switches as the server has them; with `patch`, changes those first. */
export async function callPushSettings(patch: PushSettingsRequest = {}): Promise<PushSettingsValue> {
  if (!functions) throw new Error('not configured');
  const result = await httpsCallable(functions, CALLABLES.pushSettings, { timeout: 15_000 })(patch);
  const parsed = pushSettingsResponseSchema.parse(result.data);
  // A8: the assistant switch turns the morning digest push on or off at once (./digestFlag.ts)
  await rememberServerDigest(parsed.assistantDigest === true);
  return parsed.settings;
}
