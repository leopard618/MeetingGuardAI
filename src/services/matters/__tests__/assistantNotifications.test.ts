/**
 * A5: the briefing notifications follow the digest: a new "briefing before" time or a renamed matter
 * moves or rewrites the one already scheduled; sign-out removes them and the count.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';

import { assistantNeedsYou, forgetAssistant, rememberDigest, scheduleBriefings } from '../assistantNotifications';

type Scheduled = { identifier: string; content: { title: string; data: Record<string, unknown> } };
const mockScheduled: Scheduled[] = [];
jest.mock('expo-notifications', () => ({
  SchedulableTriggerInputTypes: { DATE: 'date' },
  getAllScheduledNotificationsAsync: jest.fn(async () => mockScheduled.map((n) => ({ ...n }))),
  cancelScheduledNotificationAsync: jest.fn(async (id: string) => {
    const at = mockScheduled.findIndex((n) => n.identifier === id);
    if (at >= 0) mockScheduled.splice(at, 1);
  }),
  scheduleNotificationAsync: jest.fn(async (request: Scheduled) => {
    mockScheduled.push({ identifier: request.identifier, content: request.content });
    return request.identifier;
  }),
}));

const NOW = new Date('2026-11-27T08:00:00.000Z');
const START = '2026-11-27T12:00:00.000Z';
const text = { title: (title: string) => `Briefing: ${title}`, body: 'Your meeting is coming up.' };
const digest = (briefingMinutes: number, title = 'Proposal from Carlos') => ({ briefings: [{ matterId: 'm1', title, start: START }], briefingMinutes });

beforeEach(() => {
  mockScheduled.length = 0;
  jest.clearAllMocks();
});

describe('scheduleBriefings', () => {
  it('keeps one that did not change, and moves one whose time or title changed', async () => {
    await scheduleBriefings(digest(30), text, NOW);
    expect(mockScheduled).toHaveLength(1);
    expect(mockScheduled[0]!.content.data.fireAt).toBe(Date.parse(START) - 30 * 60_000);
    await scheduleBriefings(digest(30), text, NOW);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(1);
    await scheduleBriefings(digest(15), text, NOW);
    expect(mockScheduled).toHaveLength(1);
    expect(mockScheduled[0]!.content.data.fireAt).toBe(Date.parse(START) - 15 * 60_000);
    await scheduleBriefings(digest(15, 'Budget review'), text, NOW);
    expect(mockScheduled[0]!.content.title).toBe('Briefing: Budget review');
    await scheduleBriefings(digest(0), text, NOW);
    expect(mockScheduled).toHaveLength(0);
  });
});

describe('forgetAssistant', () => {
  it('removes the count and the briefing notifications, never the others', async () => {
    await rememberDigest({ needsYou: 2, generatedAt: NOW.toISOString() });
    await scheduleBriefings(digest(30), text, NOW);
    mockScheduled.push({ identifier: 'mg:u1:meeting', content: { title: 'Meeting', data: {} } });
    expect(await assistantNeedsYou(NOW)).toBe(2);
    await forgetAssistant();
    expect(await assistantNeedsYou(NOW)).toBeNull();
    expect(mockScheduled.map((n) => n.identifier)).toEqual(['mg:u1:meeting']);
    expect(await AsyncStorage.getItem('matters.digest.v1')).toBeNull();
  });
});
