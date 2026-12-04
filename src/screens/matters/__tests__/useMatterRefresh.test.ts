/**
 * Dec 3 audit: the Requests screens read again on a server notification about a request, and when
 * the app comes back to the foreground (at most every RESUME_REFRESH_MIN_MS).
 */
import { renderHook } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';

import { appEvents } from '../../../core/events';
import { RESUME_REFRESH_MIN_MS, useMatterRefresh } from '../useMatterRefresh';

describe('useMatterRefresh', () => {
  const listeners: ((state: AppStateStatus) => void)[] = [];
  let add: jest.SpyInstance;

  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-03T10:00:00') });
    listeners.length = 0;
    appEvents.clear();
    add = jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      listeners.push(listener as (state: AppStateStatus) => void);
      return { remove: () => listeners.splice(listeners.indexOf(listener as (state: AppStateStatus) => void), 1) } as ReturnType<typeof AppState.addEventListener>;
    });
  });

  afterEach(() => {
    add.mockRestore();
    jest.useRealTimers();
  });

  it('reads again on a notification, and when the app comes back, at most every 30 seconds', async () => {
    const reload = jest.fn();
    const hook = await renderHook(() => useMatterRefresh(reload));
    // the screen has just read everything: coming back right away reads nothing
    listeners[0]!('active');
    expect(reload).not.toHaveBeenCalled();
    jest.advanceTimersByTime(RESUME_REFRESH_MIN_MS + 1);
    listeners[0]!('background');
    expect(reload).not.toHaveBeenCalled();
    listeners[0]!('active');
    expect(reload).toHaveBeenCalledTimes(1);
    listeners[0]!('active');
    expect(reload).toHaveBeenCalledTimes(1);
    // a notification about a request always reads again, and counts as a fresh read
    appEvents.emit('push:assistant', { kind: 'needs_you' });
    expect(reload).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(RESUME_REFRESH_MIN_MS - 1000);
    listeners[0]!('active');
    expect(reload).toHaveBeenCalledTimes(2);
    await hook.unmount();
    expect(listeners).toHaveLength(0);
    appEvents.emit('push:assistant', { kind: 'needs_you' });
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('does nothing while it is off (the assistant is not in this build)', async () => {
    const reload = jest.fn();
    await renderHook(() => useMatterRefresh(reload, false));
    expect(listeners).toHaveLength(0);
    appEvents.emit('push:assistant', { kind: 'needs_you' });
    expect(reload).not.toHaveBeenCalled();
  });
});
