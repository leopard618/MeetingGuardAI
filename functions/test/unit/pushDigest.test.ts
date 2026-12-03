/**
 * A8 step (e): the morning digest push (push/morning.ts), its texts, the digest flag the phone gets
 * from registerPushDevice and pushSettings, and the Requests block of WhatsApp "See my day".
 */
import { handleRegisterPushDevice, handlePushSettings } from '../../src/push';
import { goodMorningLink, intentForDigest } from '../../src/push/decide';
import { DEFAULT_PUSH_SETTINGS, type PushPorts, type PushSettings } from '../../src/push/deliver';
import type { PushDevice, PushDeviceStore } from '../../src/push/devices';
import type { ExpoPushMessage } from '../../src/push/expo';
import { digestPlan, runDigests, type BriefingPrefs, type DigestCounts, type DigestPorts } from '../../src/push/morning';
import { renderPush } from '../../src/push/texts';
import { assistantDayBlock, renderDayList } from '../../src/whatsapp/outbound';
import { APP_LANGUAGES } from '../../src/shared/aiContract';

jest.mock('firebase-functions/logger', () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const ZONE = 'Europe/Madrid';
// 2026-12-04 is a Friday; Madrid is UTC+1 in December, so 08:00 local = 07:00 UTC
const AT_0805 = new Date('2026-12-04T07:05:00.000Z');
const PREFS: BriefingPrefs = { enabled: true, time: '08:00', zone: ZONE };
const TYPOGRAPHIC = /[\u2013\u2014\u2026\u2018\u2019\u201c\u201d]/;

function device(language: PushDevice['language']): PushDevice {
  return { installationId: `install-${language}1`, token: `ExponentPushToken[${language}xxxxxxxxxxxx]`, platform: 'android', appVersion: '1.8.0', language, createdAt: 'x', updatedAt: 'x' };
}

function fakePorts(settings: PushSettings = DEFAULT_PUSH_SETTINGS) {
  const sent: ExpoPushMessage[][] = [];
  const markers = new Set<string>();
  const ports: PushPorts = {
    enabled: () => true,
    pilot: () => '*',
    settings: async () => settings,
    preferredZone: async () => ZONE,
    listDevices: async () => [device('es')],
    removeToken: async () => undefined,
    claim: async (id) => {
      if (markers.has(id)) return false;
      markers.add(id);
      return true;
    },
    countToday: async () => 1,
    hold: async () => undefined,
    send: async (messages) => {
      sent.push(messages);
      return messages.map((_, i) => ({ status: 'ok' as const, id: `t${i}` }));
    },
    saveTickets: async () => undefined,
    log: async () => undefined,
  };
  return { ports, sent };
}

function fakeDigest(options: { prefs?: BriefingPrefs; counts?: DigestCounts | null } = {}) {
  const next = new Map<string, string>();
  const counts = jest.fn(async () => (options.counts === undefined ? { needsYou: 2, moved: 1 } : options.counts));
  const digest: DigestPorts = {
    due: async () => ['u1'],
    briefing: async () => options.prefs ?? PREFS,
    counts,
    setNext: async (uid, iso) => {
      next.set(uid, iso);
    },
  };
  return { digest, next, counts };
}

describe('digestPlan', () => {
  it('sends within the grace after the briefing time and looks again tomorrow (or in 6 hours)', () => {
    expect(digestPlan(AT_0805, PREFS)).toEqual({ sendDay: '2026-12-04', nextIso: '2026-12-04T13:05:00.000Z' });
  });

  it('waits for the briefing time when it is still ahead', () => {
    expect(digestPlan(new Date('2026-12-04T05:00:00.000Z'), PREFS)).toEqual({ sendDay: null, nextIso: '2026-12-04T07:00:00.000Z' });
  });

  it('never sends late: after the grace it waits for the next day', () => {
    const plan = digestPlan(new Date('2026-12-04T08:00:00.000Z'), PREFS);
    expect(plan.sendDay).toBeNull();
    expect(plan.nextIso).toBe('2026-12-04T14:00:00.000Z');
  });

  it('sends nothing with the briefing off or no known zone, and looks again in 6 hours', () => {
    expect(digestPlan(AT_0805, { ...PREFS, enabled: false })).toEqual({ sendDay: null, nextIso: '2026-12-04T13:05:00.000Z' });
    expect(digestPlan(AT_0805, { ...PREFS, zone: null }).sendDay).toBeNull();
    expect(digestPlan(AT_0805, { ...PREFS, time: '8am' }).sendDay).toBeNull();
  });
});

describe('runDigests', () => {
  it('pushes the counts at the briefing time, opening Good morning', async () => {
    const { ports, sent } = fakePorts();
    const { digest, next } = fakeDigest();
    expect(await runDigests(ports, digest, AT_0805)).toEqual({ checked: 1, sent: 1 });
    expect(sent[0]![0]).toMatchObject({
      title: 'Encargos',
      body: 'Esperan tu respuesta: 2. Novedades desde ayer: 1.',
      data: { url: 'meetingguardai://good-morning?assistant=2', kind: 'digest' },
      channelId: 'mg-assistant-v1',
    });
    expect(next.get('u1')).toBe('2026-12-04T13:05:00.000Z');
  });

  it('sends nothing when nothing moved and nothing waits, or Requests is off', async () => {
    for (const counts of [{ needsYou: 0, moved: 0 }, null]) {
      const { ports, sent } = fakePorts();
      const { digest, next } = fakeDigest({ counts });
      expect(await runDigests(ports, digest, AT_0805)).toEqual({ checked: 1, sent: 0 });
      expect(sent).toHaveLength(0);
      expect(next.has('u1')).toBe(true);
    }
  });

  it('does not even read the digest with the assistant switch off', async () => {
    const { ports, sent } = fakePorts({ ...DEFAULT_PUSH_SETTINGS, assistant: false });
    const { digest, counts } = fakeDigest();
    await runDigests(ports, digest, AT_0805);
    expect(counts).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it('sends one digest per day even when the account comes up twice', async () => {
    const { ports, sent } = fakePorts();
    const { digest } = fakeDigest();
    await runDigests(ports, digest, AT_0805);
    await runDigests(ports, digest, new Date('2026-12-04T07:20:00.000Z'));
    expect(sent).toHaveLength(1);
  });
});

describe('the digest push text', () => {
  it('leaves out a count of 0 and has no typographic characters in any language', () => {
    expect(renderPush('digest', { needs: '0', moved: '3' }, 'en', ZONE).body).toBe('Updates since yesterday: 3.');
    expect(renderPush('digest', { needs: '1', moved: '0' }, 'de', ZONE)).toEqual({ title: 'Aufträge', body: 'Warten auf Ihre Antwort: 1.' });
    for (const language of APP_LANGUAGES) {
      const { title, body } = renderPush('digest', { needs: '2', moved: '1' }, language, ZONE);
      expect(`${title} ${body}`).not.toMatch(TYPOGRAPHIC);
      expect(body).toMatch(/2.*1/);
    }
  });

  it('opens Good morning, with the count only when something waits', () => {
    expect(intentForDigest({ needsYou: 0, moved: 2 }, '2026-12-04')).toMatchObject({ url: 'meetingguardai://good-morning', key: 'd_2026-12-04', category: 'assistant' });
    expect(goodMorningLink(3)).toBe('meetingguardai://good-morning?assistant=3');
  });
});

describe('the digest flag for the phone', () => {
  const store: PushDeviceStore = {
    register: jest.fn(async () => undefined),
    unregister: jest.fn(async () => undefined),
    list: jest.fn(async () => []),
    removeToken: jest.fn(async () => undefined),
    removeTokenHash: jest.fn(async () => undefined),
    deleteUser: jest.fn(async () => undefined),
  };
  const request = { installationId: 'install-1111', token: 'ExponentPushToken[abcdefghijkl]', platform: 'android', appVersion: '1.8.0', language: 'es' };
  const now = () => new Date('2026-12-04T07:00:00.000Z');

  it('registration starts the digest schedule and says whether the digest push is on', async () => {
    const startDigest = jest.fn(async () => undefined);
    expect(await handleRegisterPushDevice('u1', request, { store, now, startDigest, digestActive: async () => true })).toEqual({ ok: true, assistantDigest: true });
    expect(startDigest).toHaveBeenCalledWith('u1', '2026-12-04T07:00:00.000Z');
  });

  it('a failed check says false, so the phone keeps its own line', async () => {
    const digestActive = async () => {
      throw new Error('firestore down');
    };
    expect(await handleRegisterPushDevice('u1', request, { store, now, digestActive })).toEqual({ ok: true, assistantDigest: false });
  });

  it('turning the assistant switch off says false at once', async () => {
    const off = { ...DEFAULT_PUSH_SETTINGS, assistant: false };
    const result = await handlePushSettings('u1', { assistant: false }, { read: async () => off, update: async () => off, now, digestActive: async () => true });
    expect(result).toEqual({ settings: off, assistantDigest: false });
  });
});

describe('WhatsApp "See my day": the Requests block', () => {
  const texts = { header: 'Requests:', waiting: 'Waiting for your answer: {count}' };
  const when = (iso: string) => `at ${iso.slice(11, 16)}`;

  it('says what waits and the meetings it arranged (at most 3)', () => {
    const meetings = [1, 2, 3, 4].map((n) => ({ title: `Call ${n}`, start: `2026-12-0${n + 4}T10:00:00.000Z` }));
    expect(assistantDayBlock({ needsYou: 2, meetings }, texts, when)).toEqual([
      'Requests:',
      '- Waiting for your answer: 2',
      '- Call 1: at 10:00',
      '- Call 2: at 10:00',
      '- Call 3: at 10:00',
    ]);
  });

  it('is empty with Requests off or nothing to say', () => {
    expect(assistantDayBlock(null, texts, when)).toEqual([]);
    expect(assistantDayBlock({ needsYou: 0, meetings: [] }, texts, when)).toEqual([]);
  });

  it('comes after the tasks in the list', () => {
    const text = renderDayList({
      date: '2026-12-04',
      zone: ZONE,
      language: 'en',
      meetingBlocks: ['*Standup* 9:00'],
      tasks: [],
      texts: { header: 'Your day ({date}):', empty: 'No meetings today.', tasksHeader: 'Tasks:', dueAt: 'due {time}', overdue: 'overdue', more: 'and {count} more in the app' },
      maxChars: 4000,
      assistantBlock: ['Requests:', '- Waiting for your answer: 1'],
    });
    expect(text.endsWith('*Standup* 9:00\n\nRequests:\n- Waiting for your answer: 1')).toBe(true);
  });
});
