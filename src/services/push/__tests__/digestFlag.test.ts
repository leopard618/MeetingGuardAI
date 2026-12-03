import { GLOBAL_STORAGE_KEYS } from '../../../core/identifiers';
import { DIGEST_FLAG_TRUST_MS, rememberServerDigest, serverDigestActive } from '../digestFlag';
import { registerPushDeviceOnce, unregisterPushDeviceOnce, type PushRegistrationDeps } from '../pushRegistration';

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(),
  IosAuthorizationStatus: { PROVISIONAL: 3 },
}));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../config/firebase', () => ({ functions: null, isFirebaseReady: false }));
jest.mock('../../auth/authService', () => ({ registerSessionCleanup: jest.fn(() => () => undefined) }));

const NOW = Date.parse('2026-12-04T07:00:00.000Z');

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (key: string) => data.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      data.set(key, value);
    },
  } as unknown as Parameters<typeof serverDigestActive>[1] & { data: Map<string, string> };
}

describe('the morning digest flag (A8)', () => {
  it('is on only after the server said so, and only for a while', async () => {
    const storage = memory();
    expect(await serverDigestActive(NOW, storage)).toBe(false);
    await rememberServerDigest(true, NOW, storage);
    expect(await serverDigestActive(NOW + 3_600_000, storage)).toBe(true);
    expect(await serverDigestActive(NOW + DIGEST_FLAG_TRUST_MS, storage)).toBe(false);
    await rememberServerDigest(false, NOW, storage);
    expect(await serverDigestActive(NOW, storage)).toBe(false);
  });

  it('counts anything unreadable as off (the briefing keeps its line)', async () => {
    const storage = memory();
    storage.data.set(GLOBAL_STORAGE_KEYS.pushDigest, '{not json');
    expect(await serverDigestActive(NOW, storage)).toBe(false);
    storage.data.set(GLOBAL_STORAGE_KEYS.pushDigest, JSON.stringify({ active: 'yes', at: NOW }));
    expect(await serverDigestActive(NOW, storage)).toBe(false);
  });
});

describe('registration and the digest flag', () => {
  function deps(answer: boolean) {
    const remembered: boolean[] = [];
    const store = new Map<string, string>();
    const value: PushRegistrationDeps = {
      enabled: true,
      platform: 'ios',
      appVersion: '1.8.0',
      permissionGranted: async () => true,
      getToken: async () => 'ExponentPushToken[abcdefghij0123456789]',
      language: () => 'es',
      register: async () => answer,
      unregister: async () => undefined,
      storage: {
        getItem: async (key: string) => store.get(key) ?? null,
        setItem: async (key: string, item: string) => {
          store.set(key, item);
        },
      } as PushRegistrationDeps['storage'],
      now: () => NOW,
      newId: () => 'install-abc12345',
      rememberDigest: async (active) => {
        remembered.push(active);
      },
    };
    return { value, remembered };
  }

  it('keeps what the server answered, and forgets it on sign-out', async () => {
    const d = deps(true);
    await registerPushDeviceOnce(d.value, 'u1');
    expect(d.remembered).toEqual([true]);
    await unregisterPushDeviceOnce(d.value, 'u1');
    expect(d.remembered).toEqual([true, false]);
  });

  it('registers again after a day, so the answer stays fresh', async () => {
    let now = NOW;
    const d = deps(false);
    d.value.now = () => now;
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(true);
    now += 23 * 3_600_000;
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(false);
    now += 2 * 3_600_000;
    expect(await registerPushDeviceOnce(d.value, 'u1')).toBe(true);
  });
});
