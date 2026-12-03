import { GLOBAL_STORAGE_KEYS } from '../../../core/identifiers';
import {
  PUSH_REGISTER_DELAY_MS,
  registerPushDeviceOnce,
  startPushRegistration,
  unregisterPushDeviceOnce,
  type PushRegistrationDeps,
} from '../pushRegistration';

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  IosAuthorizationStatus: { PROVISIONAL: 3 },
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../config/firebase', () => ({ functions: null, isFirebaseReady: false }));
jest.mock('../../auth/authService', () => ({ registerSessionCleanup: jest.fn(() => () => undefined) }));

const TOKEN = 'ExponentPushToken[abcdefghij0123456789]';

function deps(overrides: Partial<PushRegistrationDeps> = {}) {
  const store = new Map<string, string>();
  const registered: unknown[] = [];
  const unregistered: unknown[] = [];
  let now = Date.parse('2026-12-02T12:00:00.000Z');
  let language: 'en' | 'es' = 'en';
  const value: PushRegistrationDeps = {
    enabled: true,
    platform: 'android',
    appVersion: '1.8.0',
    permissionGranted: async () => true,
    getToken: async () => TOKEN,
    language: () => language,
    register: async (request) => {
      registered.push(request);
      return false;
    },
    unregister: async (request) => {
      unregistered.push(request);
    },
    storage: {
      getItem: async (key: string) => store.get(key) ?? null,
      setItem: async (key: string, item: string) => {
        store.set(key, item);
      },
    } as PushRegistrationDeps['storage'],
    now: () => now,
    newId: () => 'install-abc12345',
    ...overrides,
  };
  return {
    value,
    store,
    registered,
    unregistered,
    advance: (ms: number) => (now += ms),
    setLanguage: (next: 'en' | 'es') => (language = next),
  };
}

describe('registerPushDeviceOnce', () => {
  it('sends the address once and again only when something changed or a week passed', async () => {
    const d = deps();
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(true);
    expect(d.registered).toEqual([{ installationId: 'install-abc12345', token: TOKEN, platform: 'android', appVersion: '1.8.0', language: 'en' }]);
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(false);
    d.setLanguage('es');
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(true);
    expect(await registerPushDeviceOnce(d.value, 'u2')).toBe(true);
    d.advance(8 * 24 * 3_600_000);
    expect(await registerPushDeviceOnce(d.value, 'u2')).toBe(true);
    expect(d.registered).toHaveLength(4);
    // the installation id stays the same for the life of the install
    expect(new Set(d.registered.map((r) => (r as { installationId: string }).installationId))).toEqual(new Set(['install-abc12345']));
  });

  it('sends nothing when push is off, on the web, without permission or without a token', async () => {
    for (const overrides of [
      { enabled: false },
      { platform: 'web' as const },
      { permissionGranted: async () => false },
      {
        getToken: async () => {
          throw new Error('no token');
        },
      },
      { getToken: async () => 'not-a-token' },
    ]) {
      const d = deps(overrides);
      expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(false);
      expect(d.registered).toHaveLength(0);
    }
  });

  it('never throws and retries next time when the server call fails', async () => {
    let fail = true;
    const d = deps({
      register: async () => {
        if (fail) throw new Error('offline');
        return false;
      },
    });
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(false);
    fail = false;
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(true);
  });
});

describe('unregisterPushDeviceOnce', () => {
  it('removes the address of the account it was registered for, then registers fresh', async () => {
    const d = deps();
    await registerPushDeviceOnce(d.value, 'u1');
    expect(await unregisterPushDeviceOnce(d.value, 'u2')).toBe(false);
    expect(await unregisterPushDeviceOnce(d.value, 'u1')).toBe(true);
    expect(d.unregistered).toEqual([{ installationId: 'install-abc12345' }]);
    expect(JSON.parse(d.store.get(GLOBAL_STORAGE_KEYS.pushDevice) ?? '{}')).toMatchObject({ installationId: 'install-abc12345', uid: null });
    expect(await unregisterPushDeviceOnce(d.value, 'u1')).toBe(false);
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(true);
  });

  it('gives up after the timeout so the sign-out is never held up', async () => {
    jest.useFakeTimers();
    try {
      const d = deps({ unregister: () => new Promise<void>(() => undefined) });
      await registerPushDeviceOnce(d.value, 'u1');
      const result = unregisterPushDeviceOnce(d.value, 'u1');
      await jest.advanceTimersByTimeAsync(5_000);
      expect(await result).toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('startPushRegistration', () => {
  type Handler = (payload: unknown) => void;

  function bus() {
    const handlers = new Map<string, Handler[]>();
    return {
      on: jest.fn((name: string, handler: Handler) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
        return () => handlers.set(name, (handlers.get(name) ?? []).filter((h) => h !== handler));
      }),
      emit: (name: string, payload: unknown) => (handlers.get(name) ?? []).forEach((h) => h(payload)),
    };
  }

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('does nothing in a build without push', () => {
    const events = bus();
    const registerCleanup = jest.fn(() => () => undefined);
    startPushRegistration({ events: events as never, registerCleanup, overrides: { enabled: false } })();
    expect(events.on).not.toHaveBeenCalled();
    expect(registerCleanup).not.toHaveBeenCalled();
  });

  it('registers a while after the session starts, again on a language change, and unregisters on sign-out', async () => {
    const d = deps();
    const events = bus();
    let cleanup: ((context: { uid: string }) => Promise<void>) | null = null;
    const stop = startPushRegistration({
      events: events as never,
      registerCleanup: (name, hook) => {
        expect(name).toBe('push.device');
        cleanup = hook;
        return () => undefined;
      },
      overrides: d.value,
    });
    events.emit('session:started', { uid: 'u1', restored: true });
    await jest.advanceTimersByTimeAsync(PUSH_REGISTER_DELAY_MS - 1);
    expect(d.registered).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(1);
    expect(d.registered).toHaveLength(1);

    d.setLanguage('es');
    events.emit('language:changed', { language: 'es', source: 'user' });
    await jest.advanceTimersByTimeAsync(2_000);
    expect(d.registered).toHaveLength(2);

    expect(cleanup).not.toBeNull();
    await cleanup!({ uid: 'u1' });
    expect(d.unregistered).toEqual([{ installationId: 'install-abc12345' }]);
    events.emit('session:ended', { uid: 'u1', reason: 'signOut' });
    events.emit('language:changed', { language: 'en', source: 'user' });
    await jest.advanceTimersByTimeAsync(PUSH_REGISTER_DELAY_MS);
    expect(d.registered).toHaveLength(2);
    stop();
  });
});
