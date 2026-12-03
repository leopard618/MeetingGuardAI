/**
 * A8: whether Requests is on for an account right now, as every matter handler checks it:
 * MATTERS_ENABLED, the admin runtime switch (matterSettings/global, its own short cache here) and
 * MATTERS_ALLOWED_UIDS. Loads no matter handler code (matters/index.ts and the handlers pull in
 * code the WhatsApp webhook must never load, test/unit/summariesWhatsAppIndex.test.ts).
 */
import { MATTERS_TUNING, isMatterUserAllowed, mattersParams } from '../config';
import { adminDb } from '../firebase';
import { MATTER_SETTINGS_COLLECTION, MATTER_SETTINGS_DOC } from '../matters/model';
import { createRuntimeSwitch } from '../matters/switch';

let runtimeSwitch: ReturnType<typeof createRuntimeSwitch> | null = null;
function instanceSwitch(): ReturnType<typeof createRuntimeSwitch> {
  if (runtimeSwitch === null) {
    const ref = () => adminDb().collection(MATTER_SETTINGS_COLLECTION).doc(MATTER_SETTINGS_DOC);
    runtimeSwitch = createRuntimeSwitch(async () => {
      const snapshot = await ref().get();
      return snapshot.exists ? snapshot.data() : null;
    }, MATTERS_TUNING.switchCacheMs);
  }
  return runtimeSwitch;
}

export async function mattersOnFor(uid: string): Promise<boolean> {
  const params = mattersParams();
  if (params.MATTERS_ENABLED.value() !== true || !isMatterUserAllowed(params.MATTERS_ALLOWED_UIDS.value(), uid)) return false;
  return instanceSwitch().isOn();
}
