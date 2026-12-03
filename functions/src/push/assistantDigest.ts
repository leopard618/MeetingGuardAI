/**
 * A8: Sven's morning digest (matters/digest.ts buildDigest, written by code from the owner's
 * matters) for the push module's morning digest, behind the Requests gate (./mattersGate.ts).
 * No secret, nothing written. The WhatsApp webhook must not load this (it loads the matter
 * handlers); "See my day" reads the matters itself (whatsapp/outboundFirestore.ts).
 */
import { adminDb } from '../firebase';
import { buildDigest } from '../matters/digest';
import { firestorePrefsStore } from '../matters/settings';
import { firestoreMatterStore } from '../matters/store';
import { firestoreWatchStore } from '../matters/watch';
import type { Language, MatterDigestResponse } from '../shared/aiContract';
import { mattersOnFor } from './mattersGate';

export { mattersOnFor };

/** The morning digest, or null when Requests is off for this account. */
export async function assistantDigestFor(uid: string, language: Language, timeZone: string): Promise<MatterDigestResponse | null> {
  if (!(await mattersOnFor(uid))) return null;
  const db = adminDb();
  return buildDigest(uid, language, timeZone, {
    now: () => new Date(),
    store: firestoreMatterStore(db),
    watches: firestoreWatchStore(db),
    prefs: firestorePrefsStore(db),
  });
}
