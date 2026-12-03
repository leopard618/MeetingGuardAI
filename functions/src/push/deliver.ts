/**
 * A8: one push to every phone of one user (docs/v2/A8-DESIGN.md section 4), in this order:
 * 1. PUSH_ENABLED and the pilot list (PUSH_PILOT_UIDS), then the user's switch for the category.
 * 2. Collapse: the first push of a key in a 10-minute window claims a marker; a retried trigger or
 *    a second card from the same reply finds it and sends nothing.
 * 3. Quiet hours (21:00 to 7:00 in the user's zone, unless the user turned them off): the push is
 *    held until 7:00 (one held push per key, the latest wins), and pushTick sends it then.
 * 4. At most PUSH_RULES.dailyLimit assistant pushes per local day; the rest wait for the morning.
 * 5. Each phone gets the text in its own app language. Tickets are kept for the receipt check; an
 *    address Expo calls DeviceNotRegistered is removed at once.
 * A send the push service refused as a whole is held for 15 minutes when a retry may work.
 * Logged: kind, category, status and counts, never the text or a token.
 */
import { PUSH_RULES } from '../config';
import { collapseWindow, isQuiet, localDay, nextMorning, pilotAllows, zoneOf, type PushCategory, type PushIntent } from './decide';
import { tokenHashOf, type PushDevice } from './devices';
import { ExpoPushError, isGoneError, type ExpoPushMessage, type ExpoTicket } from './expo';
import { renderPush } from './texts';

export interface PushSettings {
  assistant: boolean;
  guests: boolean;
  summaries: boolean;
  /** Hold pushes from 21:00 to 7:00 in the user's zone (the user's choice, on by default). */
  quietHours: boolean;
}

export const DEFAULT_PUSH_SETTINGS: PushSettings = { assistant: true, guests: true, summaries: true, quietHours: true };

/** Android notification channels the app creates (src/core/identifiers.ts PUSH_ANDROID_CHANNELS). */
export const PUSH_CHANNELS: Readonly<Record<PushCategory, string>> = { assistant: 'mg-assistant-v1', guests: 'mg-updates-v1', summaries: 'mg-updates-v1' };

export interface PushTicketRow {
  id: string;
  uid: string;
  tokenHash: string;
  at: string;
}

export interface PushLogRow {
  uid: string;
  kind: string;
  category: PushCategory;
  status: DeliverOutcome;
  devices: number;
  accepted: number;
  at: string;
}

export interface PushPorts {
  enabled(): boolean;
  pilot(): string;
  settings(uid: string): Promise<PushSettings>;
  /** The zone in the user's preferences, or null. */
  preferredZone(uid: string): Promise<string | null>;
  listDevices(uid: string): Promise<PushDevice[]>;
  removeToken(token: string): Promise<void>;
  /** Creates the collapse marker; false when it exists already. */
  claim(markerId: string, uid: string, expiresAt: string): Promise<boolean>;
  /** Adds one to the user's assistant pushes of `day` and returns the new count. */
  countToday(uid: string, day: string): Promise<number>;
  hold(uid: string, intent: PushIntent, releaseAt: string, nowIso: string): Promise<void>;
  send(messages: ExpoPushMessage[]): Promise<ExpoTicket[]>;
  saveTickets(rows: PushTicketRow[]): Promise<void>;
  log(row: PushLogRow): Promise<void>;
}

export type DeliverOutcome = 'off' | 'not_pilot' | 'switched_off' | 'duplicate' | 'held' | 'no_devices' | 'sent' | 'failed';

const RETRY_MS = 15 * 60_000;
const TTL_SECONDS = 24 * 3_600;

export function collapseMarkerId(uid: string, intent: PushIntent, now: Date): string {
  return `${uid}_${intent.key}_${collapseWindow(now)}`.slice(0, 700);
}

export function messagesFor(devices: readonly PushDevice[], intent: PushIntent, timeZone: string): ExpoPushMessage[] {
  return devices.map((device) => {
    const { title, body } = renderPush(intent.kind, intent.params, device.language, timeZone);
    return {
      to: device.token,
      title,
      body,
      data: { url: intent.url, kind: intent.kind },
      sound: 'default',
      channelId: PUSH_CHANNELS[intent.category],
      priority: 'high',
      interruptionLevel: 'active',
      ttl: TTL_SECONDS,
    };
  });
}

/**
 * Sends (or holds) one push. `released`: pushTick sends a held push at the end of the quiet hours
 * or after a failed try; it skips the collapse, the quiet hours and the daily limit.
 */
export async function deliverPush(uid: string, intent: PushIntent, ports: PushPorts, now: Date, options: { released?: boolean } = {}): Promise<DeliverOutcome> {
  const nowIso = now.toISOString();
  const finish = async (status: DeliverOutcome, devices = 0, accepted = 0): Promise<DeliverOutcome> => {
    if (status !== 'off' && status !== 'not_pilot') await ports.log({ uid, kind: intent.kind, category: intent.category, status, devices, accepted, at: nowIso });
    return status;
  };
  if (!ports.enabled()) return 'off';
  if (!pilotAllows(ports.pilot(), uid)) return 'not_pilot';
  const settings = await ports.settings(uid);
  if (!settings[intent.category]) return finish('switched_off');
  const zone = zoneOf(await ports.preferredZone(uid), intent.zoneHint);

  if (options.released !== true) {
    const expiresAt = new Date(now.getTime() + 2 * PUSH_RULES.collapseMinutes * 60_000).toISOString();
    if (!(await ports.claim(collapseMarkerId(uid, intent, now), uid, expiresAt))) return finish('duplicate');
    if (settings.quietHours && isQuiet(now, zone)) {
      await ports.hold(uid, intent, nextMorning(now, zone), nowIso);
      return finish('held');
    }
    if (intent.category === 'assistant' && (await ports.countToday(uid, localDay(now, zone))) > PUSH_RULES.dailyLimit) {
      await ports.hold(uid, intent, nextMorning(now, zone), nowIso);
      return finish('held');
    }
  }

  const devices = await ports.listDevices(uid);
  if (devices.length === 0) return finish('no_devices');
  let tickets: ExpoTicket[];
  try {
    tickets = await ports.send(messagesFor(devices, intent, zone));
  } catch (error) {
    if (error instanceof ExpoPushError && error.retryable && options.released !== true) {
      await ports.hold(uid, intent, new Date(now.getTime() + RETRY_MS).toISOString(), nowIso);
      return finish('held', devices.length);
    }
    return finish('failed', devices.length);
  }
  const rows: PushTicketRow[] = [];
  for (let i = 0; i < devices.length; i++) {
    const ticket = tickets[i];
    const device = devices[i];
    if (ticket === undefined || device === undefined) continue;
    if (ticket.status === 'ok') rows.push({ id: ticket.id, uid, tokenHash: tokenHashOf(device.token), at: nowIso });
    else if (isGoneError(ticket.error)) await ports.removeToken(device.token);
  }
  if (rows.length > 0) await ports.saveTickets(rows);
  return finish(rows.length > 0 ? 'sent' : 'failed', devices.length, rows.length);
}
