import { assistantKindOf, startPushPhone } from '../pushPhone';

jest.mock('expo-notifications', () => ({
  setNotificationChannelAsync: jest.fn(async () => null),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  AndroidImportance: { HIGH: 4, DEFAULT: 3 },
  AndroidNotificationVisibility: { PRIVATE: 0 },
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../config/firebase', () => ({ functions: null, isFirebaseReady: false }));

type Handler = (payload: unknown) => void;

function bus() {
  const handlers = new Map<string, Handler[]>();
  return {
    emitted: [] as [string, unknown][],
    on: jest.fn((name: string, handler: Handler) => {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      return () => handlers.set(name, (handlers.get(name) ?? []).filter((h) => h !== handler));
    }),
    emit(name: string, payload: unknown) {
      this.emitted.push([name, payload]);
      (handlers.get(name) ?? []).forEach((h) => h(payload));
    },
  };
}

function notification(data: Record<string, unknown> | null) {
  return { request: { identifier: 'remote-1', content: { data } } } as never;
}

describe('assistantKindOf', () => {
  it('knows the assistant push kinds only', () => {
    expect(assistantKindOf({ kind: 'booked', url: 'meetingguardai://matters?matter=m1' })).toBe('booked');
    expect(assistantKindOf({ kind: 'guest_accepted' })).toBeNull();
    expect(assistantKindOf({ meetingId: 'm1' })).toBeNull();
    expect(assistantKindOf(null)).toBeNull();
  });
});

describe('startPushPhone', () => {
  it('does nothing in a build without push', () => {
    const events = bus();
    const setChannels = jest.fn(async () => undefined);
    startPushPhone({ enabled: false, events: events as never, setChannels })();
    expect(setChannels).not.toHaveBeenCalled();
    expect(events.on).not.toHaveBeenCalled();
  });

  it('sets the channels, renames them on a language change and re-reads the digest on an assistant push', () => {
    const events = bus();
    const setChannels = jest.fn(async () => undefined);
    let onReceived: ((n: never) => void) | null = null;
    let onResponse: ((r: never) => void) | null = null;
    const removed: string[] = [];
    const stop = startPushPhone({
      enabled: true,
      events: events as never,
      setChannels,
      addReceivedListener: (listener) => {
        onReceived = listener as never;
        return { remove: () => removed.push('received') };
      },
      addResponseListener: (listener) => {
        onResponse = listener as never;
        return { remove: () => removed.push('response') };
      },
    });
    expect(setChannels).toHaveBeenCalledTimes(1);
    events.emit('language:changed', { language: 'es', source: 'user' });
    expect(setChannels).toHaveBeenCalledTimes(2);

    onReceived!(notification({ kind: 'needs_you', url: 'meetingguardai://matters?matter=m1' }));
    onReceived!(notification({ kind: 'summary_arrived' }));
    onResponse!({ actionIdentifier: 'default', notification: notification({ kind: 'booked' }) } as never);
    expect(events.emitted.filter(([name]) => name === 'push:assistant')).toEqual([
      ['push:assistant', { kind: 'needs_you' }],
      ['push:assistant', { kind: 'booked' }],
    ]);

    stop();
    expect(removed.sort()).toEqual(['received', 'response']);
  });
});
