/**
 * Dec 3 audit: nothing on the Requests screens changed when a reply arrived; the owner had to leave
 * and open the screen again. This reloads:
 * - when a server notification about a request arrives or is tapped ('push:assistant', emitted by
 *   src/services/push; the digest listens to the same event in services/matters/digestRefresh.ts);
 * - when the app comes back to the foreground, at most every RESUME_REFRESH_MIN_MS.
 * The caller's reload decides what to read (the lists, the open request, the home card).
 */
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { appEvents } from '../../core/events';

/** Coming back to the app reloads at most this often. */
export const RESUME_REFRESH_MIN_MS = 30_000;

export function useMatterRefresh(reload: () => void, enabled = true): void {
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  });
  useEffect(() => {
    if (!enabled) return undefined;
    // the screen has just read everything when it mounts
    let last = Date.now();
    const offPush = appEvents.on('push:assistant', () => {
      last = Date.now();
      latest.current();
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' || Date.now() - last < RESUME_REFRESH_MIN_MS) return;
      last = Date.now();
      latest.current();
    });
    return () => {
      offPush();
      subscription.remove();
    };
  }, [enabled]);
}
