/** 1.7.1 leave-on-time reminder: planner, notification text and payload. */
import { NOW, makeMeeting, makePrefs, minutesFrom, textDeps } from '../__fixtures__/alertFixtures';
import { parseAlertData, renderPlanItem, summarizeMeeting } from '../content';
import { computeAlertPlan, leaveReminderMinutes } from '../plan';

const PLACE = { type: 'physical' as const, address: 'Av. Paulista 1578, São Paulo', virtualUrl: null };

describe('leaveReminderMinutes', () => {
  it('uses the meeting travel time, else the default, only for a real address', () => {
    const prefs = makePrefs({ defaultTravelMinutes: 30 });
    expect(leaveReminderMinutes({ location: PLACE, travelMinutes: null }, prefs)).toBe(30);
    expect(leaveReminderMinutes({ location: PLACE, travelMinutes: 45 }, prefs)).toBe(45);
    expect(leaveReminderMinutes({ location: PLACE, travelMinutes: 0 }, prefs)).toBeNull();
    expect(leaveReminderMinutes({ location: PLACE, travelMinutes: null }, makePrefs())).toBeNull();
    expect(leaveReminderMinutes({ location: null, travelMinutes: 30 }, prefs)).toBeNull();
    expect(
      leaveReminderMinutes({ location: { type: 'physical', address: 'Microsoft Teams Meeting', virtualUrl: null }, travelMinutes: 30 }, prefs),
    ).toBeNull();
    expect(leaveReminderMinutes({ location: { type: 'virtual', address: null, virtualUrl: 'https://x.example/j' }, travelMinutes: 30 }, prefs)).toBeNull();
  });
});

describe('computeAlertPlan with a travel time', () => {
  it('adds one alert at start minus the travel time, marked leaveBy', () => {
    const meeting = makeMeeting('m1', minutesFrom(NOW, 120), { location: PLACE });
    const plan = computeAlertPlan([meeting], makePrefs({ defaultTravelMinutes: 45, followUpEnabled: false }), NOW);
    expect(plan.items.map((item) => [item.identifier, item.fireAt, item.leaveBy ?? false])).toEqual([
      ['mg:m1:45', minutesFrom(NOW, 75), true],
      ['mg:m1:15', minutesFrom(NOW, 105), false],
      ['mg:m1:5', minutesFrom(NOW, 115), false],
      ['mg:m1:0', minutesFrom(NOW, 120), false],
    ]);
  });

  it('turns an alert time equal to the travel time into that one reminder', () => {
    const meeting = makeMeeting('m1', minutesFrom(NOW, 120), { location: PLACE, travelMinutes: 15 });
    const plan = computeAlertPlan([meeting], makePrefs({ followUpEnabled: false }), NOW);
    expect(plan.items.map((item) => [item.offsetMinutes, item.leaveBy ?? false])).toEqual([
      [15, true],
      [5, false],
      [0, false],
    ]);
  });

  it('moves with the meeting and goes away when the meeting is cancelled or has no place', () => {
    const prefs = makePrefs({ defaultTravelMinutes: 30, followUpEnabled: false });
    const moved = makeMeeting('m1', minutesFrom(NOW, 240), { location: PLACE });
    expect(computeAlertPlan([moved], prefs, NOW).items[0]).toMatchObject({ identifier: 'mg:m1:30', fireAt: minutesFrom(NOW, 210), leaveBy: true });

    const cancelled = makeMeeting('m1', minutesFrom(NOW, 240), { location: PLACE, status: 'cancelled' });
    expect(computeAlertPlan([cancelled], prefs, NOW).items).toEqual([]);

    const online = makeMeeting('m1', minutesFrom(NOW, 240));
    expect(computeAlertPlan([online], prefs, NOW).items.some((item) => item.leaveBy)).toBe(false);
  });

  it('is skipped once its time has passed, and with alerts switched off', () => {
    const soon = makeMeeting('m1', minutesFrom(NOW, 20), { location: PLACE, travelMinutes: 30 });
    expect(computeAlertPlan([soon], makePrefs({ followUpEnabled: false }), NOW).items.some((item) => item.leaveBy)).toBe(false);
    const later = makeMeeting('m1', minutesFrom(NOW, 120), { location: PLACE, travelMinutes: 30 });
    expect(computeAlertPlan([later], makePrefs({ alertEnabled: false }), NOW).items).toEqual([]);
  });
});

describe('the leave reminder notification', () => {
  it('says it is time to leave, with the lead, the time and the address, and marks the payload', () => {
    const meeting = makeMeeting('m1', minutesFrom(NOW, 120), { title: 'Client visit', location: PLACE, travelMinutes: 30 });
    const item = computeAlertPlan([meeting], makePrefs({ followUpEnabled: false }), NOW).items[0]!;
    const deps = textDeps('en');
    const spec = renderPlanItem(item, summarizeMeeting(meeting, deps.t), deps);
    expect(spec.title).toBe('Time to leave for Client visit');
    expect(spec.body).toBe('Starts in 30 minutes (14:00) · Av. Paulista 1578, São Paulo');
    expect(spec.data.leaveBy).toBe(true);
    expect(parseAlertData(spec.data)?.leaveBy).toBe(true);

    const es = textDeps('es');
    expect(renderPlanItem(item, summarizeMeeting(meeting, es.t), es).title).toBe('Hora de salir para Client visit');
  });

  it('leaves the other alerts unchanged (no leaveBy in their payload)', () => {
    const meeting = makeMeeting('m1', minutesFrom(NOW, 120), { title: 'Client visit', location: PLACE, travelMinutes: 30 });
    const item = computeAlertPlan([meeting], makePrefs({ followUpEnabled: false }), NOW).items[1]!;
    const deps = textDeps('en');
    const spec = renderPlanItem(item, summarizeMeeting(meeting, deps.t), deps);
    expect(spec.title).toBe('Client visit starts in 15 minutes');
    expect('leaveBy' in spec.data).toBe(false);
  });
});
