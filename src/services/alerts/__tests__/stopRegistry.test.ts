/** 1.7.1 Stop reminders: the registry marks and the planner hook. */
import { NOW, makeMeeting, makePrefs, minutesFrom } from '../__fixtures__/alertFixtures';
import { computeAlertPlan } from '../plan';
import { emptyRegistry, isStopped, markStopped, mergeRegistries, parseRegistry, pruneRegistry, serializeRegistry, stopKey } from '../registry';

const START = '2026-10-05T14:00:00.000Z';
const END = '2026-10-05T15:00:00.000Z';

describe('stop marks', () => {
  it('match the same instant in any ISO spelling', () => {
    const state = markStopped(emptyRegistry(), 'm1', START, END);
    expect(isStopped(state, 'm1', '2026-10-05T16:00:00+02:00')).toBe(true);
    expect(isStopped(state, 'm1', Date.parse(START))).toBe(true);
    expect(isStopped(state, 'm1', '2026-10-05T14:30:00.000Z')).toBe(false);
    expect(isStopped(state, 'm2', START)).toBe(false);
    expect(stopKey('m1', START)).toBe(`m1@${Date.parse(START)}`);
  });

  it('survive serialization, merge, and are pruned once the meeting has ended', () => {
    const state = markStopped(emptyRegistry(), 'm1', START, END);
    const parsed = parseRegistry(serializeRegistry(state));
    expect(isStopped(parsed, 'm1', START)).toBe(true);
    expect(isStopped(mergeRegistries(emptyRegistry(), parsed), 'm1', START)).toBe(true);
    expect(pruneRegistry(parsed, new Date('2026-10-05T14:59:00.000Z'))).toBe(parsed);
    expect(pruneRegistry(parsed, new Date('2026-10-05T15:01:00.000Z')).stopped).toBeUndefined();
  });

  it('ignore malformed stored marks', () => {
    const raw = JSON.stringify({ v: 1, entries: {}, lastReconcileAt: null, stopped: { 'bad key': END, [`m1@${Date.parse(START)}`]: 'never' } });
    expect(parseRegistry(raw).stopped).toBeUndefined();
  });
});

describe('computeAlertPlan isStopped', () => {
  it('drops only the stopped occurrence alerts and keeps its follow-up', () => {
    const stopped = makeMeeting('m1', minutesFrom(NOW, 60));
    const other = makeMeeting('m2', minutesFrom(NOW, 60));
    const state = markStopped(emptyRegistry(), 'm1', stopped.startAt, minutesFrom(NOW, 120));
    const plan = computeAlertPlan([stopped, other], makePrefs(), NOW, { isStopped: (id, ms) => isStopped(state, id, ms) });
    expect(plan.items.filter((item) => item.meetingId === 'm1').map((item) => item.kind)).toEqual(['followup']);
    expect(plan.items.filter((item) => item.meetingId === 'm2' && item.kind === 'alert')).toHaveLength(3);
  });
});
