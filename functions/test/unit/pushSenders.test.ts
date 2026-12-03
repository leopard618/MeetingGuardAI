/**
 * A8 part 2 (docs/v2/A8-DESIGN.md sections 3, 4 and 6): the texts, what is pushed and when, the
 * sender, the tick, the Firestore side and the switches callable. No network, no Firestore: fake
 * ports and the in-memory Firestore fake.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/https';

import { PUSH_RULES } from '../../src/config';
import {
  collapseWindow,
  intentForGuestResponse,
  intentForMatterEvent,
  intentForSummary,
  isQuiet,
  nextMorning,
  pilotAllows,
  zoneOf,
  type PushIntent,
} from '../../src/push/decide';
import { DEFAULT_PUSH_SETTINGS, deliverPush, type PushLogRow, type PushPorts, type PushSettings, type PushTicketRow } from '../../src/push/deliver';
import type { PushDevice } from '../../src/push/devices';
import { ExpoPushError, type ExpoPushMessage, type ExpoReceipt, type ExpoTicket } from '../../src/push/expo';
import { handlePushSettings } from '../../src/push';
import { PUSH_HELD_COLLECTION, PUSH_LOG_COLLECTION, PUSH_SENT_COLLECTION, PUSH_TICKETS_COLLECTION, firestorePushStore, readPushSettings } from '../../src/push/store';
import { PUSH_KINDS, cleanPart, renderPush } from '../../src/push/texts';
import { runPushTick, type PushTickPorts } from '../../src/push/tick';
import { APP_LANGUAGES } from '../../src/shared/aiContract';
import { FakeFirestore } from './summariesFakeFirestore';

jest.mock('firebase-functions/logger', () => ({
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
}));

const TYPOGRAPHIC = /[\u2013\u2014\u2026\u2018\u2019\u201c\u201d]/;
// 15:00 in Madrid (winter, UTC+1)
const DAY = new Date('2026-12-02T14:00:00.000Z');
const MATTER = {
  title: 'Meeting with Vicente',
  timeZone: 'Europe/Madrid',
  mandate: { contacts: [{ name: 'Vicente Ruiz', email: 'v@example.com' }] },
  pendingApprovals: 1,
  firstSendState: 'sent',
  booking: { start: '2026-12-04T17:00:00.000Z' },
};

function event(type: string, detail = '') {
  return { type, at: DAY.toISOString(), messageId: null, detail };
}

describe('push texts', () => {
  it('renders every kind in every language without typographic characters', () => {
    for (const language of APP_LANGUAGES) {
      for (const kind of PUSH_KINDS) {
        const { title, body } = renderPush(kind, { title: 'Budget', contact: 'Ana', guest: 'Luis', meeting: 'Weekly sync', when: '2026-12-04T17:00:00.000Z', needs: '2', moved: '1' }, language, 'Europe/Madrid');
        expect(title.length).toBeGreaterThan(0);
        expect(body.length).toBeGreaterThan(0);
        expect(body.length).toBeLessThan(160);
        expect(`${title} ${body}`).not.toMatch(TYPOGRAPHIC);
        expect(body).not.toContain('undefined');
      }
    }
  });

  it('writes the booked time in the language and zone of the user', () => {
    expect(renderPush('booked', { contact: 'Vicente', when: '2026-12-04T17:00:00.000Z' }, 'en', 'Europe/Madrid')).toEqual({
      title: 'Requests',
      body: 'Vicente accepted: Fri, Dec 4, 6:00 PM. It is in your calendar.',
    });
    expect(renderPush('needs_you', { title: 'Presupuesto' }, 'es', 'UTC')).toEqual({ title: 'Encargos', body: 'Presupuesto: necesita tu respuesta.' });
  });

  it('falls back when a name is missing and cleans user text', () => {
    expect(renderPush('guest_accepted', {}, 'de', 'UTC').body).toBe('Ein Gast hat Ihren Termin zugesagt.');
    expect(cleanPart('Line one\nline \u201ctwo\u201d \u2014 three')).toBe('Line one line "two" - three');
    expect(cleanPart('x'.repeat(100), 20)).toBe(`${'x'.repeat(17)}...`);
  });
});

describe('intentForMatterEvent', () => {
  it('asks for an answer, links the request and names the first contact', () => {
    expect(intentForMatterEvent(event('approval_requested', 'time_proposal'), MATTER, 'm1')).toEqual({
      kind: 'needs_you',
      category: 'assistant',
      key: 'm_m1_needs_you',
      url: 'meetingguardai://matters?matter=m1',
      params: { title: 'Meeting with Vicente', contact: 'Vicente Ruiz' },
      zoneHint: 'Europe/Madrid',
    });
  });

  it('sends the booked meeting time only with a booking', () => {
    expect(intentForMatterEvent(event('meeting_booked'), MATTER, 'm1')?.params.when).toBe('2026-12-04T17:00:00.000Z');
    expect(intentForMatterEvent(event('meeting_booked'), { ...MATTER, booking: null }, 'm1')).toBeNull();
  });

  it('leaves a refused booking to the card that comes with it', () => {
    expect(intentForMatterEvent(event('booking_refused', 'busy'), MATTER, 'm1')).toBeNull();
    expect(intentForMatterEvent(event('booking_refused', 'busy'), { ...MATTER, pendingApprovals: 0 }, 'm1')?.kind).toBe('booking_problem');
  });

  it('pushes a failed email only when nobody sends it again by itself', () => {
    expect(intentForMatterEvent(event('email_failed', 'timeout'), MATTER, 'm1')).toBeNull();
    expect(intentForMatterEvent(event('email_failed', 'timeout'), { ...MATTER, firstSendState: 'failed' }, 'm1')?.kind).toBe('email_problem');
    expect(intentForMatterEvent(event('email_failed', 'rejected'), MATTER, 'm1')?.kind).toBe('email_problem');
    expect(intentForMatterEvent(event('email_bounced', 'Vicente (hard)'), MATTER, 'm1')?.kind).toBe('email_problem');
  });

  it('pushes a finished request, never what the owner did', () => {
    expect(intentForMatterEvent(event('status_changed', 'goal_reached'), MATTER, 'm1')?.kind).toBe('finished');
    for (const [type, detail] of [['status_changed', 'ended'], ['status_changed', 'cancelled'], ['reply_sent', ''], ['times_offered', '3'], ['created', '']]) {
      expect(intentForMatterEvent(event(type!, detail), MATTER, 'm1')).toBeNull();
    }
    expect(intentForMatterEvent(null, MATTER, 'm1')).toBeNull();
    expect(intentForMatterEvent(event('approval_requested'), null, 'm1')).toBeNull();
  });
});

describe('intentForGuestResponse and intentForSummary', () => {
  const answer = { meetingId: 'meet1', kind: 'accepted', guestName: 'Luis', proposedStartAt: null, state: 'new', updatedAt: '2026-12-02T10:00:00.000Z' };

  it('pushes a new or changed answer once', () => {
    const intent = intentForGuestResponse(null, answer, 'r1', 'Weekly sync');
    expect(intent).toMatchObject({ kind: 'guest_accepted', category: 'guests', url: 'meetingguardai://meeting/meet1', params: { guest: 'Luis', meeting: 'Weekly sync' } });
    expect(intentForGuestResponse(answer, { ...answer, state: 'seen' }, 'r1', null)).toBeNull();
    expect(intentForGuestResponse(answer, answer, 'r1', null)).toBeNull();
    const changed = { ...answer, kind: 'proposed', proposedStartAt: '2026-12-05T09:00:00.000Z', updatedAt: '2026-12-02T11:00:00.000Z' };
    expect(intentForGuestResponse(answer, changed, 'r1', null)).toMatchObject({ kind: 'guest_proposed', params: { when: '2026-12-05T09:00:00.000Z' } });
    expect(intentForGuestResponse(null, { ...answer, kind: 'proposed' }, 'r1', null)).toBeNull();
    expect(intentForGuestResponse(answer, null, 'r1', null)).toBeNull();
  });

  it('pushes a matched summary with its meeting, an inbox one without', () => {
    expect(intentForSummary({ status: 'matched', match: { meetingId: 'meet1' } }, 's1', 'Weekly sync')).toMatchObject({ kind: 'summary_arrived', url: 'meetingguardai://meeting/meet1' });
    expect(intentForSummary({ status: 'inbox', match: null }, 's1', null)).toMatchObject({ kind: 'summary_inbox', url: '' });
    expect(intentForSummary({ status: 'refused' }, 'refused-2026-12-02', null)).toBeNull();
  });
});

describe('when', () => {
  it('holds from 21:00 to 7:00 in the user zone', () => {
    expect(isQuiet(new Date('2026-12-02T19:59:00.000Z'), 'Europe/Madrid')).toBe(false);
    expect(isQuiet(new Date('2026-12-02T20:00:00.000Z'), 'Europe/Madrid')).toBe(true);
    expect(isQuiet(new Date('2026-12-03T05:59:00.000Z'), 'Europe/Madrid')).toBe(true);
    expect(isQuiet(new Date('2026-12-03T06:00:00.000Z'), 'Europe/Madrid')).toBe(false);
    expect(nextMorning(new Date('2026-12-02T21:30:00.000Z'), 'Europe/Madrid')).toBe('2026-12-03T06:00:00.000Z');
    expect(nextMorning(new Date('2026-12-03T04:00:00.000Z'), 'Europe/Madrid')).toBe('2026-12-03T06:00:00.000Z');
  });

  it('reads the zone, the pilot list and the collapse window', () => {
    expect(zoneOf('America/Santiago', 'Europe/Madrid')).toBe('America/Santiago');
    expect(zoneOf('Not/AZone', 'Europe/Madrid')).toBe('Europe/Madrid');
    expect(zoneOf(null, null)).toBe('UTC');
    expect(pilotAllows('', 'u1')).toBe(false);
    expect(pilotAllows(' * ', 'u1')).toBe(true);
    expect(pilotAllows('u0, u1', 'u1')).toBe(true);
    expect(collapseWindow(new Date(0))).toBe(collapseWindow(new Date(PUSH_RULES.collapseMinutes * 60_000 - 1)));
  });
});

const TOKEN_EN = 'ExponentPushToken[eeeeeeeeeeeeeeeeeeee]';
const TOKEN_ES = 'ExponentPushToken[ssssssssssssssssssss]';

function device(token: string, language: PushDevice['language'], installationId: string): PushDevice {
  return { installationId, token, platform: 'android', appVersion: '1.8.0', language, createdAt: DAY.toISOString(), updatedAt: DAY.toISOString() };
}

function fakePorts(overrides: Partial<PushPorts> = {}) {
  const markers = new Set<string>();
  const held: { intent: PushIntent; releaseAt: string }[] = [];
  const sent: ExpoPushMessage[][] = [];
  const tickets: PushTicketRow[] = [];
  const removed: string[] = [];
  const logs: PushLogRow[] = [];
  let today = 0;
  let settings: PushSettings = { ...DEFAULT_PUSH_SETTINGS };
  const ports: PushPorts = {
    enabled: () => true,
    pilot: () => '*',
    settings: async () => settings,
    preferredZone: async () => 'Europe/Madrid',
    listDevices: async () => [device(TOKEN_EN, 'en', 'install-en1'), device(TOKEN_ES, 'es', 'install-es1')],
    removeToken: async (token) => {
      removed.push(token);
    },
    claim: async (id) => {
      if (markers.has(id)) return false;
      markers.add(id);
      return true;
    },
    countToday: async () => (today += 1),
    hold: async (_uid, intent, releaseAt) => {
      held.push({ intent, releaseAt });
    },
    send: async (messages) => {
      sent.push(messages);
      return messages.map((message, i): ExpoTicket => (message.to === TOKEN_ES ? { status: 'error', error: 'DeviceNotRegistered' } : { status: 'ok', id: `t${i}` }));
    },
    saveTickets: async (rows) => {
      tickets.push(...rows);
    },
    log: async (row) => {
      logs.push(row);
    },
    ...overrides,
  };
  return { ports, markers, held, sent, tickets, removed, logs, setToday: (n: number) => (today = n), setSettings: (s: PushSettings) => (settings = s) };
}

const NEEDS_YOU = intentForMatterEvent(event('approval_requested'), MATTER, 'm1')!;

describe('deliverPush', () => {
  it('sends each phone its own language, keeps the tickets and drops a gone address', async () => {
    const f = fakePorts();
    expect(await deliverPush('u1', NEEDS_YOU, f.ports, DAY)).toBe('sent');
    expect(f.sent[0]).toEqual([
      expect.objectContaining({ to: TOKEN_EN, title: 'Requests', body: 'Meeting with Vicente: your answer is needed.', channelId: 'mg-assistant-v1', data: { url: 'meetingguardai://matters?matter=m1', kind: 'needs_you' } }),
      expect.objectContaining({ to: TOKEN_ES, title: 'Encargos', body: 'Meeting with Vicente: necesita tu respuesta.' }),
    ]);
    expect(f.tickets).toEqual([expect.objectContaining({ id: 't0', uid: 'u1' })]);
    expect(f.removed).toEqual([TOKEN_ES]);
    expect(f.logs).toEqual([expect.objectContaining({ kind: 'needs_you', status: 'sent', devices: 2, accepted: 1 })]);
    expect(JSON.stringify(f.logs)).not.toContain('Vicente');
  });

  it('collapses a second push of the same request and kind in the window', async () => {
    const f = fakePorts();
    await deliverPush('u1', NEEDS_YOU, f.ports, DAY);
    expect(await deliverPush('u1', NEEDS_YOU, f.ports, new Date(DAY.getTime() + 60_000))).toBe('duplicate');
    expect(f.sent).toHaveLength(1);
  });

  it('sends nothing while off, outside the pilot or switched off', async () => {
    expect(await deliverPush('u1', NEEDS_YOU, fakePorts({ enabled: () => false }).ports, DAY)).toBe('off');
    expect(await deliverPush('u1', NEEDS_YOU, fakePorts({ pilot: () => 'u2' }).ports, DAY)).toBe('not_pilot');
    const f = fakePorts();
    f.setSettings({ ...DEFAULT_PUSH_SETTINGS, assistant: false });
    expect(await deliverPush('u1', NEEDS_YOU, f.ports, DAY)).toBe('switched_off');
    expect(f.sent).toHaveLength(0);
    expect(await deliverPush('u1', NEEDS_YOU, fakePorts({ listDevices: async () => [] }).ports, DAY)).toBe('no_devices');
  });

  it('holds a push in the quiet hours and past the daily limit', async () => {
    const night = fakePorts();
    expect(await deliverPush('u1', NEEDS_YOU, night.ports, new Date('2026-12-02T21:30:00.000Z'))).toBe('held');
    expect(night.held).toEqual([{ intent: NEEDS_YOU, releaseAt: '2026-12-03T06:00:00.000Z' }]);
    const busy = fakePorts();
    busy.setToday(PUSH_RULES.dailyLimit);
    expect(await deliverPush('u1', NEEDS_YOU, busy.ports, DAY)).toBe('held');
    expect(busy.sent).toHaveLength(0);
  });

  it('sends at night when the user turned the quiet hours off', async () => {
    const f = fakePorts();
    f.setSettings({ ...DEFAULT_PUSH_SETTINGS, quietHours: false });
    expect(await deliverPush('u1', NEEDS_YOU, f.ports, new Date('2026-12-02T21:30:00.000Z'))).toBe('sent');
    expect(f.held).toHaveLength(0);
  });

  it('still counts the daily limit without quiet hours', async () => {
    const busy = fakePorts();
    busy.setSettings({ ...DEFAULT_PUSH_SETTINGS, quietHours: false });
    busy.setToday(PUSH_RULES.dailyLimit);
    expect(await deliverPush('u1', NEEDS_YOU, busy.ports, DAY)).toBe('held');
    expect(busy.sent).toHaveLength(0);
  });

  it('tries again in 15 minutes when the push service may work later', async () => {
    const f = fakePorts({
      send: async () => {
        throw new ExpoPushError(503, true);
      },
    });
    expect(await deliverPush('u1', NEEDS_YOU, f.ports, DAY)).toBe('held');
    expect(f.held[0]?.releaseAt).toBe(new Date(DAY.getTime() + 15 * 60_000).toISOString());
    const refused = fakePorts({
      send: async () => {
        throw new ExpoPushError(401, false);
      },
    });
    expect(await deliverPush('u1', NEEDS_YOU, refused.ports, DAY)).toBe('failed');
  });

  it('sends a released push at once (no collapse, quiet hours or limit)', async () => {
    const f = fakePorts();
    f.setToday(1000);
    expect(await deliverPush('u1', NEEDS_YOU, f.ports, new Date('2026-12-02T21:30:00.000Z'), { released: true })).toBe('sent');
    expect(f.markers.size).toBe(0);
  });
});

describe('runPushTick', () => {
  function tickPorts(overrides: Partial<PushTickPorts> = {}) {
    const deletedTickets: string[] = [];
    const removedHashes: string[] = [];
    const tick: PushTickPorts = {
      takeDueHeld: async () => [],
      dueTickets: async () => [],
      receipts: async () => new Map<string, ExpoReceipt>(),
      removeTokenHash: async (hash) => {
        removedHashes.push(hash);
      },
      deleteTicket: async (id) => {
        deletedTickets.push(id);
      },
      cleanUp: async () => 2,
      ...overrides,
    };
    return { tick, deletedTickets, removedHashes };
  }

  it('sends the held pushes that are due and drops stale ones', async () => {
    const f = fakePorts();
    const t = tickPorts({
      takeDueHeld: async () => [
        { uid: 'u1', intent: NEEDS_YOU, releaseAt: DAY.toISOString() },
        { uid: 'u1', intent: NEEDS_YOU, releaseAt: new Date(DAY.getTime() - 13 * 3_600_000).toISOString() },
      ],
    });
    expect(await runPushTick(f.ports, t.tick, DAY)).toEqual({ held: 2, sent: 1, dropped: 1, receipts: 0, gone: 0, cleaned: 2, digestsChecked: 0, digestsSent: 0 });
  });

  it('removes gone addresses from the receipts and deletes answered or old tickets', async () => {
    const f = fakePorts();
    const old = new Date(DAY.getTime() - 25 * 3_600_000).toISOString();
    const recent = new Date(DAY.getTime() - 20 * 60_000).toISOString();
    const t = tickPorts({
      dueTickets: async () => [
        { id: 'ok1', tokenHash: 'h1', at: recent },
        { id: 'gone1', tokenHash: 'h2', at: recent },
        { id: 'wait1', tokenHash: 'h3', at: recent },
        { id: 'old1', tokenHash: 'h4', at: old },
      ],
      receipts: async () =>
        new Map<string, ExpoReceipt>([
          ['ok1', { status: 'ok' }],
          ['gone1', { status: 'error', error: 'DeviceNotRegistered' }],
        ]),
    });
    const result = await runPushTick(f.ports, t.tick, DAY);
    expect(result).toMatchObject({ receipts: 2, gone: 1 });
    expect(t.removedHashes).toEqual(['h2']);
    expect(t.deletedTickets.sort()).toEqual(['gone1', 'ok1', 'old1']);
  });

  it('does nothing while push is off', async () => {
    const t = tickPorts({ takeDueHeld: jest.fn(async () => []) });
    await runPushTick(fakePorts({ enabled: () => false }).ports, t.tick, DAY);
    expect(t.tick.takeDueHeld).not.toHaveBeenCalled();
  });
});

describe('firestorePushStore', () => {
  let db: FakeFirestore;
  const store = () => firestorePushStore(db as unknown as Firestore);

  beforeEach(() => {
    db = new FakeFirestore();
  });

  it('keeps the switches, on by default', async () => {
    expect(await store().settings('u1')).toEqual(DEFAULT_PUSH_SETTINGS);
    expect(await store().updateSettings('u1', { guests: false }, DAY.toISOString())).toEqual({ assistant: true, guests: false, summaries: true, quietHours: true });
    expect(await store().settings('u1')).toEqual({ assistant: true, guests: false, summaries: true, quietHours: true });
    expect(readPushSettings({ settings: { assistant: 'yes' } })).toEqual(DEFAULT_PUSH_SETTINGS);
  });

  it('claims a collapse marker once and counts the day', async () => {
    expect(await store().claim('u1_k_1', 'u1', DAY.toISOString())).toBe(true);
    expect(await store().claim('u1_k_1', 'u1', DAY.toISOString())).toBe(false);
    expect(await store().countToday('u1', '2026-12-02')).toBe(1);
    expect(await store().countToday('u1', '2026-12-02')).toBe(2);
    expect(await store().countToday('u1', '2026-12-03')).toBe(1);
  });

  it('holds one push per key and hands out the due ones once', async () => {
    const intent = intentForGuestResponse(null, { meetingId: 'meet1', kind: 'accepted', guestName: null, state: 'new', updatedAt: DAY.toISOString() }, 'r1', null)!;
    await store().hold('u1', NEEDS_YOU, '2026-12-03T06:00:00.000Z', DAY.toISOString());
    await store().hold('u1', NEEDS_YOU, '2026-12-03T06:00:00.000Z', DAY.toISOString());
    await store().hold('u1', intent, '2026-12-04T06:00:00.000Z', DAY.toISOString());
    const due = await store().takeDueHeld('2026-12-03T06:00:00.000Z');
    expect(due).toEqual([{ id: 'u1_m_m1_needs_you', uid: 'u1', intent: NEEDS_YOU, releaseAt: '2026-12-03T06:00:00.000Z' }]);
    expect(await store().takeDueHeld('2026-12-03T06:00:00.000Z')).toEqual([]);
    // the guest push without a name keeps no undefined field
    expect((await store().takeDueHeld('2026-12-04T06:00:00.000Z'))[0]?.intent).toEqual(intent);
  });

  it('keeps tickets until the receipt, cleans up and deletes one account', async () => {
    await store().saveTickets([{ id: 't1', uid: 'u1', tokenHash: 'h1', at: '2026-12-02T13:00:00.000Z' }]);
    expect(await store().dueTickets('2026-12-02T13:30:00.000Z')).toEqual([{ id: 't1', tokenHash: 'h1', at: '2026-12-02T13:00:00.000Z' }]);
    await store().deleteTicket('t1');
    expect(await store().dueTickets('2026-12-02T13:30:00.000Z')).toEqual([]);

    await store().claim('u1_old', 'u1', '2026-12-01T00:00:00.000Z');
    await store().claim('u1_new', 'u1', '2026-12-09T00:00:00.000Z');
    await store().log({ uid: 'u1', kind: 'needs_you', category: 'assistant', status: 'sent', devices: 1, accepted: 1, at: '2026-10-01T00:00:00.000Z' });
    await store().log({ uid: 'u2', kind: 'needs_you', category: 'assistant', status: 'sent', devices: 1, accepted: 1, at: DAY.toISOString() });
    expect(await store().cleanUp(DAY.toISOString(), '2026-11-02T00:00:00.000Z')).toBe(2);

    await store().hold('u1', NEEDS_YOU, DAY.toISOString(), DAY.toISOString());
    await store().saveTickets([{ id: 't2', uid: 'u1', tokenHash: 'h2', at: DAY.toISOString() }]);
    await store().deleteUserRows('u1');
    for (const collection of [PUSH_SENT_COLLECTION, PUSH_HELD_COLLECTION, PUSH_TICKETS_COLLECTION]) {
      expect((await db.collection(collection).where('uid', '==', 'u1').get()).size).toBe(0);
    }
    expect((await db.collection(PUSH_LOG_COLLECTION).where('uid', '==', 'u2').get()).size).toBe(1);
  });
});

describe('handlePushSettings', () => {
  const deps = () => {
    let settings: PushSettings = { ...DEFAULT_PUSH_SETTINGS };
    return {
      read: jest.fn(async () => settings),
      update: jest.fn(async (_uid: string, patch: Partial<PushSettings>) => (settings = { ...settings, ...patch })),
      now: () => DAY,
    };
  };

  it('reads with an empty request and changes only the switches given', async () => {
    const d = deps();
    expect(await handlePushSettings('u1', {}, d)).toEqual({ settings: DEFAULT_PUSH_SETTINGS, assistantDigest: false });
    expect(d.update).not.toHaveBeenCalled();
    expect(await handlePushSettings('u1', { summaries: false }, d)).toEqual({ settings: { assistant: true, guests: true, summaries: false, quietHours: true }, assistantDigest: false });
  });

  it('refuses a signed-out caller and an unknown field', async () => {
    await expect(handlePushSettings(null, {}, deps())).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(handlePushSettings('u1', { everything: false }, deps())).rejects.toBeInstanceOf(HttpsError);
  });
});
