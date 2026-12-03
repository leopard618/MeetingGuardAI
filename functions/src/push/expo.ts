/**
 * A8: the Expo push service client (docs/v2/A8-DESIGN.md section 2). One sender for Android and
 * iPhone over HTTPS, no SDK:
 * - sendPushes: POST /push/send in batches of PUSH_TUNING.sendBatch; one ticket per message, in
 *   order. A ticket with an error says why that one message was refused (DeviceNotRegistered: the
 *   address is gone and is removed).
 * - getReceipts: POST /push/getReceipts for the ticket ids, in batches of PUSH_TUNING.receiptBatch;
 *   a receipt says whether Apple or Google took the message.
 * With enhanced push security on, every request carries the Expo access token (Bearer). A batch the
 * service refuses as a whole (HTTP error, timeout) throws ExpoPushError; `retryable` says whether a
 * later try may work (429, 5xx, network). Nothing here logs the token or the message text.
 */
import { PUSH_TUNING } from '../config';

export const EXPO_PUSH_SEND_URL = 'https://exp.host/--/api/v2/push/send';
export const EXPO_PUSH_RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';

/** One message as Expo takes it (only the fields this app uses). */
export interface ExpoPushMessage {
  to: string;
  title: string;
  body: string;
  /** Read by the app on tap: `url` is a meetingguardai:// deep link. */
  data: { url: string; kind: string };
  sound: 'default' | null;
  /** Android notification channel (created by the app). */
  channelId: string;
  priority: 'default' | 'normal' | 'high';
  /** iPhone: how the notification may break through a Focus. */
  interruptionLevel?: 'active' | 'passive' | 'time-sensitive';
  /** Seconds Expo, Apple and Google keep trying to deliver it. */
  ttl?: number;
}

export type ExpoTicket = { status: 'ok'; id: string } | { status: 'error'; error: string | null };
export type ExpoReceipt = { status: 'ok' } | { status: 'error'; error: string | null };

export interface ExpoPushDeps {
  fetch: typeof fetch;
  /** The Expo access token (enhanced push security); null sends without it. */
  accessToken: string | null;
  timeoutMs?: number;
}

export class ExpoPushError extends Error {
  constructor(
    readonly httpStatus: number | null,
    readonly retryable: boolean,
  ) {
    super(httpStatus === null ? 'Expo push request failed' : `Expo push request failed with HTTP ${httpStatus}`);
    this.name = 'ExpoPushError';
  }
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function headers(accessToken: string | null): Record<string, string> {
  return {
    Accept: 'application/json',
    'Accept-Encoding': 'gzip, deflate',
    'Content-Type': 'application/json',
    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
  };
}

async function post(url: string, body: unknown, deps: ExpoPushDeps): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? PUSH_TUNING.requestTimeoutMs);
  let response: Response;
  try {
    response = await deps.fetch(url, { method: 'POST', headers: headers(deps.accessToken), body: JSON.stringify(body), signal: controller.signal });
  } catch {
    throw new ExpoPushError(null, true);
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new ExpoPushError(response.status, response.status === 429 || response.status >= 500);
  try {
    return await response.json();
  } catch {
    throw new ExpoPushError(response.status, true);
  }
}

function errorCodeOf(entry: Record<string, unknown>): string | null {
  const details = entry.details;
  if (typeof details === 'object' && details !== null) {
    const code = (details as Record<string, unknown>).error;
    if (typeof code === 'string' && code.length > 0) return code.slice(0, 64);
  }
  return null;
}

export function parseTicket(raw: unknown): ExpoTicket {
  if (typeof raw !== 'object' || raw === null) return { status: 'error', error: null };
  const entry = raw as Record<string, unknown>;
  if (entry.status === 'ok' && typeof entry.id === 'string' && entry.id.length > 0) return { status: 'ok', id: entry.id };
  return { status: 'error', error: errorCodeOf(entry) };
}

export function parseReceipt(raw: unknown): ExpoReceipt {
  if (typeof raw !== 'object' || raw === null) return { status: 'error', error: null };
  const entry = raw as Record<string, unknown>;
  return entry.status === 'ok' ? { status: 'ok' } : { status: 'error', error: errorCodeOf(entry) };
}

/** One ticket per message, in the order given. */
export async function sendPushes(messages: readonly ExpoPushMessage[], deps: ExpoPushDeps): Promise<ExpoTicket[]> {
  const tickets: ExpoTicket[] = [];
  for (const batch of chunk(messages, PUSH_TUNING.sendBatch)) {
    const json = await post(EXPO_PUSH_SEND_URL, batch, deps);
    const data = typeof json === 'object' && json !== null ? (json as Record<string, unknown>).data : null;
    const list = Array.isArray(data) ? data : [];
    // a short answer must never shift the tickets onto the wrong messages
    for (let i = 0; i < batch.length; i++) tickets.push(list.length === batch.length ? parseTicket(list[i]) : { status: 'error', error: null });
  }
  return tickets;
}

/** The receipts Expo has for these ticket ids; an id Expo does not know yet is left out. */
export async function getReceipts(ids: readonly string[], deps: ExpoPushDeps): Promise<Map<string, ExpoReceipt>> {
  const receipts = new Map<string, ExpoReceipt>();
  for (const batch of chunk(ids, PUSH_TUNING.receiptBatch)) {
    const json = await post(EXPO_PUSH_RECEIPTS_URL, { ids: batch }, deps);
    const data = typeof json === 'object' && json !== null ? (json as Record<string, unknown>).data : null;
    if (typeof data !== 'object' || data === null) continue;
    for (const id of batch) {
      const raw = (data as Record<string, unknown>)[id];
      if (raw !== undefined) receipts.set(id, parseReceipt(raw));
    }
  }
  return receipts;
}

/** The address is gone (app removed, token replaced): delete it, never send to it again. */
export function isGoneError(error: string | null): boolean {
  return error === 'DeviceNotRegistered';
}
