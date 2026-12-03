/**
 * A8: pushTick, every 15 minutes (docs/v2/A8-DESIGN.md section 6):
 * 1. held pushes that are due (the quiet hours ended, a failed send waited 15 minutes) are sent;
 *    one held longer than STALE_MS (push was off for a while) is dropped, not sent late;
 * 2. tickets at least PUSH_RULES.receiptAfterMinutes old get their receipts: an address Apple or
 *    Google no longer knows (DeviceNotRegistered) is removed; a ticket with a receipt, or older than
 *    PUSH_RULES.ticketMaxAgeHours, is deleted;
 * 3. expired collapse markers and log rows older than PUSH_RULES.logDays are deleted;
 * 4. the morning digests that are due (./morning.ts).
 */
import { PUSH_RULES } from '../config';
import type { PushIntent } from './decide';
import { deliverPush, type DeliverOutcome, type PushPorts } from './deliver';
import { isGoneError, type ExpoReceipt } from './expo';
import { runDigests, type DigestPorts } from './morning';
import type { DueTicket } from './store';

const STALE_MS = 12 * 3_600_000;

export interface HeldPushDue {
  uid: string;
  intent: PushIntent;
  releaseAt: string;
}

export interface PushTickPorts {
  takeDueHeld(nowIso: string): Promise<HeldPushDue[]>;
  dueTickets(beforeIso: string): Promise<DueTicket[]>;
  receipts(ids: string[]): Promise<Map<string, ExpoReceipt>>;
  removeTokenHash(hash: string): Promise<void>;
  deleteTicket(id: string): Promise<void>;
  cleanUp(nowIso: string, logBeforeIso: string): Promise<number>;
  /** The morning digest (absent: no digests). */
  digests?: DigestPorts;
}

export interface PushTickResult {
  held: number;
  sent: number;
  dropped: number;
  receipts: number;
  gone: number;
  cleaned: number;
  digestsChecked: number;
  digestsSent: number;
}

export async function runPushTick(ports: PushPorts, tick: PushTickPorts, now: Date): Promise<PushTickResult> {
  const nowIso = now.toISOString();
  const result: PushTickResult = { held: 0, sent: 0, dropped: 0, receipts: 0, gone: 0, cleaned: 0, digestsChecked: 0, digestsSent: 0 };
  if (!ports.enabled()) return result;

  for (const held of await tick.takeDueHeld(nowIso)) {
    result.held += 1;
    if (now.getTime() - Date.parse(held.releaseAt) > STALE_MS) {
      result.dropped += 1;
      continue;
    }
    const outcome: DeliverOutcome = await deliverPush(held.uid, held.intent, ports, now, { released: true });
    if (outcome === 'sent') result.sent += 1;
  }

  const tickets = await tick.dueTickets(new Date(now.getTime() - PUSH_RULES.receiptAfterMinutes * 60_000).toISOString());
  if (tickets.length > 0) {
    const receipts = await tick.receipts(tickets.map((ticket) => ticket.id));
    const tooOld = now.getTime() - PUSH_RULES.ticketMaxAgeHours * 3_600_000;
    for (const ticket of tickets) {
      const receipt = receipts.get(ticket.id);
      if (receipt !== undefined) {
        result.receipts += 1;
        if (receipt.status === 'error' && isGoneError(receipt.error)) {
          result.gone += 1;
          await tick.removeTokenHash(ticket.tokenHash);
        }
        await tick.deleteTicket(ticket.id);
      } else if (Date.parse(ticket.at) < tooOld) {
        await tick.deleteTicket(ticket.id);
      }
    }
  }

  result.cleaned = await tick.cleanUp(nowIso, new Date(now.getTime() - PUSH_RULES.logDays * 86_400_000).toISOString());

  if (tick.digests) {
    const digests = await runDigests(ports, tick.digests, now);
    result.digestsChecked = digests.checked;
    result.digestsSent = digests.sent;
  }
  return result;
}
