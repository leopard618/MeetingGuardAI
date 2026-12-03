/**
 * A8 part 1 (docs/v2/A8-DESIGN.md): the Expo push client, the push address store and the two
 * callables. No network: the client gets a fake fetch, the store the in-memory Firestore fake.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/https';

import { PUSH_TUNING } from '../../src/config';
import { EXPO_PUSH_RECEIPTS_URL, EXPO_PUSH_SEND_URL, ExpoPushError, chunk, getReceipts, isGoneError, parseTicket, sendPushes, type ExpoPushMessage } from '../../src/push/expo';
import { PUSH_DEVICES_COLLECTION, PUSH_TOKENS_COLLECTION, firestorePushDeviceStore, overCap, tokenHashOf } from '../../src/push/devices';
import { handleRegisterPushDevice, handleUnregisterPushDevice, type PushCallableDeps } from '../../src/push';
import { EXPO_PUSH_TOKEN_PATTERN, type RegisterPushDeviceRequest } from '../../src/shared/aiContract';
import { FakeFirestore } from './summariesFakeFirestore';

jest.mock('firebase-functions/logger', () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const TOKEN_A = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const TOKEN_B = 'ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]';
const NOW = '2026-12-02T20:00:00.000Z';

function message(to: string): ExpoPushMessage {
  return { to, title: 'Requests', body: 'Vicente accepted: today, 6:00 PM', data: { url: 'meetingguardai://matters?matter=m1', kind: 'booked' }, sound: 'default', channelId: 'assistant', priority: 'high' };
}

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

describe('Expo push client', () => {
  it('sends in batches of 100 with the access token and keeps the tickets in order', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchFake = jest.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const batch = JSON.parse(String(init.body)) as ExpoPushMessage[];
      return jsonResponse(200, { data: batch.map((m, i) => (m.to === TOKEN_B ? { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: `t-${calls.length}-${i}` })) });
    });
    const messages = Array.from({ length: 250 }, (_, i) => message(i === 120 ? TOKEN_B : TOKEN_A));
    const tickets = await sendPushes(messages, { fetch: fetchFake as unknown as typeof fetch, accessToken: 'secret-token' });
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.url === EXPO_PUSH_SEND_URL)).toBe(true);
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer secret-token');
    expect(JSON.parse(String(calls[2]!.init.body))).toHaveLength(50);
    expect(tickets).toHaveLength(250);
    expect(tickets[0]).toEqual({ status: 'ok', id: 't-1-0' });
    expect(tickets[120]).toEqual({ status: 'error', error: 'DeviceNotRegistered' });
    expect(tickets[249]).toEqual({ status: 'ok', id: 't-3-49' });
  });

  it('sends without Authorization when there is no access token', async () => {
    const fetchFake = jest.fn(async () => jsonResponse(200, { data: [{ status: 'ok', id: 'x' }] }));
    await sendPushes([message(TOKEN_A)], { fetch: fetchFake as unknown as typeof fetch, accessToken: null });
    const init = (fetchFake.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('never shifts tickets when Expo answers with a different count', async () => {
    const fetchFake = jest.fn(async () => jsonResponse(200, { data: [{ status: 'ok', id: 'only-one' }] }));
    const tickets = await sendPushes([message(TOKEN_A), message(TOKEN_A)], { fetch: fetchFake as unknown as typeof fetch, accessToken: null });
    expect(tickets).toEqual([
      { status: 'error', error: null },
      { status: 'error', error: null },
    ]);
  });

  it('throws a retryable error for 429, 5xx and network failures, and a final one for 4xx', async () => {
    const run = (fetchFake: unknown) => sendPushes([message(TOKEN_A)], { fetch: fetchFake as typeof fetch, accessToken: null });
    await expect(run(async () => jsonResponse(429, {}))).rejects.toMatchObject({ httpStatus: 429, retryable: true });
    await expect(run(async () => jsonResponse(503, {}))).rejects.toMatchObject({ httpStatus: 503, retryable: true });
    await expect(run(async () => jsonResponse(400, {}))).rejects.toMatchObject({ httpStatus: 400, retryable: false });
    await expect(
      run(async () => {
        throw new Error('socket hang up');
      }),
    ).rejects.toBeInstanceOf(ExpoPushError);
  });

  it('reads receipts by id and leaves out the ids Expo does not know yet', async () => {
    const fetchFake = jest.fn(async (url: string) => {
      expect(url).toBe(EXPO_PUSH_RECEIPTS_URL);
      return jsonResponse(200, { data: { r1: { status: 'ok' }, r2: { status: 'error', details: { error: 'MessageRateExceeded' } } } });
    });
    const receipts = await getReceipts(['r1', 'r2', 'r3'], { fetch: fetchFake as unknown as typeof fetch, accessToken: null });
    expect(receipts.get('r1')).toEqual({ status: 'ok' });
    expect(receipts.get('r2')).toEqual({ status: 'error', error: 'MessageRateExceeded' });
    expect(receipts.has('r3')).toBe(false);
  });

  it('knows a gone address, parses odd tickets safely and chunks', () => {
    expect(isGoneError('DeviceNotRegistered')).toBe(true);
    expect(isGoneError('MessageTooBig')).toBe(false);
    expect(parseTicket(null)).toEqual({ status: 'error', error: null });
    expect(parseTicket({ status: 'ok' })).toEqual({ status: 'error', error: null });
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('accepts only Expo push tokens', () => {
    expect(EXPO_PUSH_TOKEN_PATTERN.test(TOKEN_A)).toBe(true);
    expect(EXPO_PUSH_TOKEN_PATTERN.test('ExpoPushToken[abcdefghijkl]')).toBe(true);
    expect(EXPO_PUSH_TOKEN_PATTERN.test('fcm-raw-device-token')).toBe(false);
    expect(EXPO_PUSH_TOKEN_PATTERN.test('ExponentPushToken[short]')).toBe(false);
  });
});

function request(overrides: Partial<RegisterPushDeviceRequest> = {}): RegisterPushDeviceRequest {
  return { installationId: 'install-1111', token: TOKEN_A, platform: 'android', appVersion: '1.8.0', language: 'pt', ...overrides };
}

describe('push address store', () => {
  let db: FakeFirestore;
  const store = () => firestorePushDeviceStore(db as unknown as Firestore);
  const device = (uid: string, installationId: string) => db.docs.get(`${PUSH_DEVICES_COLLECTION}/${uid}/devices/${installationId}`);
  const index = (token: string) => db.docs.get(`${PUSH_TOKENS_COLLECTION}/${tokenHashOf(token)}`);

  beforeEach(() => {
    db = new FakeFirestore();
  });

  it('registers an installation and indexes its token (the hash, never the token as an id)', async () => {
    await store().register('u1', request(), NOW);
    expect(device('u1', 'install-1111')).toEqual({ token: TOKEN_A, platform: 'android', appVersion: '1.8.0', language: 'pt', createdAt: NOW, updatedAt: NOW });
    expect(index(TOKEN_A)).toEqual({ uid: 'u1', installationId: 'install-1111', updatedAt: NOW });
    expect([...db.docs.keys()].some((path) => path.includes(TOKEN_A))).toBe(false);
  });

  it('keeps createdAt and releases the old token when the installation gets a new one', async () => {
    await store().register('u1', request(), NOW);
    await store().register('u1', request({ token: TOKEN_B, appVersion: '1.8.1' }), '2026-12-03T08:00:00.000Z');
    expect(device('u1', 'install-1111')).toMatchObject({ token: TOKEN_B, appVersion: '1.8.1', createdAt: NOW, updatedAt: '2026-12-03T08:00:00.000Z' });
    expect(index(TOKEN_A)).toBeUndefined();
    expect(index(TOKEN_B)).toMatchObject({ uid: 'u1' });
  });

  it('moves a token to the account now signed in on that phone', async () => {
    await store().register('u1', request(), NOW);
    await store().register('u2', request({ installationId: 'install-2222' }), NOW);
    expect(device('u1', 'install-1111')).toBeUndefined();
    expect(device('u2', 'install-2222')).toMatchObject({ token: TOKEN_A });
    expect(index(TOKEN_A)).toMatchObject({ uid: 'u2', installationId: 'install-2222' });
    expect(await store().list('u1')).toEqual([]);
  });

  it('does not remove another address whose token already changed (stale index row)', async () => {
    await store().register('u1', request(), NOW);
    // u1's installation moved to TOKEN_B, but an old index row for TOKEN_A still names it
    db.docs.set(`${PUSH_DEVICES_COLLECTION}/u1/devices/install-1111`, { ...device('u1', 'install-1111'), token: TOKEN_B });
    await store().register('u2', request({ installationId: 'install-2222' }), NOW);
    expect(device('u1', 'install-1111')).toMatchObject({ token: TOKEN_B });
  });

  it('unregisters one installation and its index row only', async () => {
    await store().register('u1', request(), NOW);
    await store().register('u1', request({ installationId: 'install-3333', token: TOKEN_B, platform: 'ios' }), NOW);
    await store().unregister('u1', 'install-1111');
    expect(device('u1', 'install-1111')).toBeUndefined();
    expect(index(TOKEN_A)).toBeUndefined();
    expect((await store().list('u1')).map((d) => d.installationId)).toEqual(['install-3333']);
    await expect(store().unregister('u1', 'install-unknown')).resolves.toBeUndefined();
  });

  it('removes a token Expo reported as gone', async () => {
    await store().register('u1', request(), NOW);
    await store().removeToken(TOKEN_A);
    expect(device('u1', 'install-1111')).toBeUndefined();
    expect(index(TOKEN_A)).toBeUndefined();
    await expect(store().removeToken(TOKEN_B)).resolves.toBeUndefined();
  });

  it('deletes every address of an account (deleteAccount) and leaves other accounts alone', async () => {
    await store().register('u1', request(), NOW);
    await store().register('u1', request({ installationId: 'install-3333', token: TOKEN_B }), NOW);
    await store().register('u9', request({ installationId: 'install-9999', token: 'ExponentPushToken[zzzzzzzzzzzzzzzzzzzzzz]' }), NOW);
    await store().deleteUser('u1');
    expect(await store().list('u1')).toEqual([]);
    expect(index(TOKEN_A)).toBeUndefined();
    expect(index(TOKEN_B)).toBeUndefined();
    expect(await store().list('u9')).toHaveLength(1);
  });

  it('keeps at most maxDevicesPerUser addresses, the least recently updated go first', async () => {
    const max = PUSH_TUNING.maxDevicesPerUser;
    for (let i = 0; i <= max; i++) {
      const n = String(i).padStart(2, '0');
      await store().register('u1', request({ installationId: `install-${n}00`, token: `ExponentPushToken[token${n}aaaaaaaaaaaa]` }), `2026-12-02T20:${n}:00.000Z`);
    }
    const left = (await store().list('u1')).map((d) => d.installationId);
    expect(left).toHaveLength(max);
    expect(left).not.toContain('install-0000');
    expect(index('ExponentPushToken[token00aaaaaaaaaaaa]')).toBeUndefined();
    expect(overCap([{ installationId: 'a', updatedAt: '2' }, { installationId: 'b', updatedAt: '1' }], 1)).toEqual(['b']);
  });
});

describe('push address callables', () => {
  function deps(): PushCallableDeps & { store: { register: jest.Mock; unregister: jest.Mock } } {
    return {
      store: { register: jest.fn(async () => undefined), unregister: jest.fn(async () => undefined), list: jest.fn(), removeToken: jest.fn(), deleteUser: jest.fn() },
      now: () => new Date(NOW),
    } as never;
  }

  it('needs a signed-in caller', async () => {
    await expect(handleRegisterPushDevice(null, request(), deps())).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(handleUnregisterPushDevice(null, { installationId: 'install-1111' }, deps())).rejects.toMatchObject({ code: 'unauthenticated' });
  });

  it('refuses anything that is not an Expo token or a known language', async () => {
    const d = deps();
    await expect(handleRegisterPushDevice('u1', request({ token: 'not-a-token' }), d)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(handleRegisterPushDevice('u1', { ...request(), language: 'it' }, d)).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(handleRegisterPushDevice('u1', { ...request(), platform: 'web' }, d)).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(d.store.register).not.toHaveBeenCalled();
  });

  it('stores the address under the caller and answers ok', async () => {
    const d = deps();
    await expect(handleRegisterPushDevice('u1', request(), d)).resolves.toEqual({ ok: true, assistantDigest: false });
    expect(d.store.register).toHaveBeenCalledWith('u1', request(), NOW);
    await expect(handleUnregisterPushDevice('u1', { installationId: 'install-1111' }, d)).resolves.toEqual({ ok: true });
    expect(d.store.unregister).toHaveBeenCalledWith('u1', 'install-1111');
  });

  it('answers internal (no details) when the store fails', async () => {
    const d = deps();
    d.store.register.mockRejectedValueOnce(new Error('firestore down'));
    const failure = handleRegisterPushDevice('u1', request(), d);
    await expect(failure).rejects.toBeInstanceOf(HttpsError);
    await expect(handleRegisterPushDevice('u1', request(), { ...d, store: { ...d.store, register: jest.fn(async () => Promise.reject(new Error('x'))) } } as never)).rejects.toMatchObject({ code: 'internal' });
  });
});
