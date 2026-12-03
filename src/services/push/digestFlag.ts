/**
 * A8: whether the server sends this account the morning digest push (registerPushDevice and
 * pushSettings say so in `assistantDigest`). While it does, the phone's own daily briefing leaves
 * out its assistant line ("2 things need you"), so the morning never says it twice
 * (docs/v2/A8-DESIGN.md section 2.6). The answer is trusted for TRUST_MS: the registration is sent
 * again every day, so a stale "yes" (push turned off on the server) costs at most two mornings of
 * that line, and anything unreadable counts as "no" (the line stays). Small module on purpose: the
 * alert engine reads it without loading the push service.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

import { GLOBAL_STORAGE_KEYS } from '../../core/identifiers';

export const DIGEST_FLAG_TRUST_MS = 48 * 3_600_000;

type FlagStorage = Pick<typeof AsyncStorage, 'getItem' | 'setItem'>;

export async function rememberServerDigest(active: boolean, now: number = Date.now(), storage: FlagStorage = AsyncStorage): Promise<void> {
  try {
    await storage.setItem(GLOBAL_STORAGE_KEYS.pushDigest, JSON.stringify({ active, at: now }));
  } catch {
    // the line simply stays in the briefing
  }
}

export async function serverDigestActive(now: number = Date.now(), storage: FlagStorage = AsyncStorage): Promise<boolean> {
  try {
    const raw = await storage.getItem(GLOBAL_STORAGE_KEYS.pushDigest);
    if (!raw) return false;
    const value = JSON.parse(raw) as { active?: unknown; at?: unknown };
    return value.active === true && typeof value.at === 'number' && now - value.at >= 0 && now - value.at < DIGEST_FLAG_TRUST_MS;
  } catch {
    return false;
  }
}
