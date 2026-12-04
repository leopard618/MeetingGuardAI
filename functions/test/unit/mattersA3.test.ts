/**
 * A3: scheduling (availability.ts, scheduling.ts and the booking in replies.ts), pause, resume and
 * change (manage.ts), questions (ask.ts), the timeline and the usage in matterView, end to end on
 * the in-memory fakes with a fake calendar.
 */
import { handleInboundEmail, handleMatterConfirm, handleMatterDraft, type MatterDeps } from '../../src/matters/handlers';
import { handleMatterAsk, handleMatterSpeak, matchMatters, plainAnswer } from '../../src/matters/ask';
import { allowedRanges, busyIntervals, fitSlot, freeSlots, offerSlots, searchBounds } from '../../src/matters/availability';
import { handleMatterChange, handleMatterSetStatus } from '../../src/matters/manage';
import { draftHash, type EmailAuth, type Mandate } from '../../src/matters/model';
import { BOOKED_MEETING_SOURCE, handleInboundRead, handleMatterDecide, handleMatterView, meetingIdFor, runMatterTick } from '../../src/matters/replies';
import { isPlainYes, withoutSchedulingWords, type ProposalSpec } from '../../src/matters/read';
import { proposedSlots, readMeetingTimes, readRange, readRangeOf, resolvePick } from '../../src/matters/scheduling';
import { checkSend } from '../../src/matters/sendCheck';
import { localDates, offerTimesText, zoneLabel } from '../../src/matters/text';
import { asksOtherTimes, withProposedTime } from '../../src/matters/draft';
import { CALLER, DOMAIN, FakeCalendar, NOW, REQUEST, inboundPayload, makeDeps, proposal } from './mattersFakes';

jest.mock('firebase-functions/logger', () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const TRUSTED: EmailAuth = { verdict: 'trusted', fromAligned: true, spf: 'pass', arcTrusted: false, reason: null };
const UNVERIFIED: EmailAuth = { verdict: 'unverified', fromAligned: false, spf: 'none', arcTrusted: false, reason: 'no_aligned_signature' };
const HOUR = 3_600_000;
const ZONE = 'Europe/Madrid';
const meeting30: NonNullable<Mandate['meeting']> = { durationMinutes: 30, windows: [] };

type Ctx = Awaited<ReturnType<typeof activeMatter>>;

/** A confirmed matter with a 30 minute meeting, first email out at NOW (Thu 2026-11-12, 10:00 Madrid). */
async function activeMatter(overrides: Partial<MatterDeps> = {}, proposalOverrides: Record<string, unknown> = {}) {
  const clock = { now: NOW };
  let seq = 0;
  const calendar = new FakeCalendar();
  const ctx = makeDeps({ now: () => clock.now, random: () => `r${++seq}`, meetings: calendar, prices: { inPerM: 0.4, outPerM: 1.6 }, ...overrides });
  ctx.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00', ...proposalOverrides }));
  const draft = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
  await handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps);
  return { ...ctx, clock, calendar, draft, matterId: draft.matterId };
}

let providerSeq = 0;
async function reply(ctx: Ctx, text: string, auth: EmailAuth = TRUSTED, overrides: Record<string, unknown> = {}) {
  providerSeq += 1;
  await handleInboundEmail(inboundPayload({ MessageID: `a3-${providerSeq}`, StrippedTextReply: text, TextBody: text, ...overrides }), {
    store: ctx.store,
    now: ctx.deps.now,
    domain: DOMAIN,
    markerTtlDays: 7,
    checkSender: async () => auth,
  });
  return ctx.store.lastAddedId!;
}

const assess = (overrides: Record<string, unknown> = {}) => ({
  intent: 'asks_for_times',
  reason: 'none',
  quote: null,
  reply: null,
  commitments: [],
  time_words: null,
  offered_choice: null,
  ...overrides,
});

async function read(ctx: Ctx, messageId: string, answer: unknown) {
  ctx.llm.queue.push(answer);
  return handleInboundRead({ uid: 'u1', matterId: ctx.matterId, messageId }, ctx.deps);
}

const matter = (ctx: Ctx) => ctx.store.getMatter('u1', ctx.matterId);
const cards = (ctx: Ctx) => ctx.store.cardList('u1', ctx.matterId);
const pending = (ctx: Ctx) => cards(ctx).filter((c) => c.status === 'pending');
const meetings = (ctx: Ctx) => [...ctx.store.meetings.values()];

// Thursday 2026-11-12, Madrid (UTC+1). From 11:00 local the first offered time is 15:00 local (4 h lead).
const SLOT_THU = { start: '2026-11-12T14:00:00.000Z', end: '2026-11-12T14:30:00.000Z' };
const SLOT_FRI = { start: '2026-11-13T08:00:00.000Z', end: '2026-11-13T08:30:00.000Z' };
const SLOT_MON = { start: '2026-11-16T08:00:00.000Z', end: '2026-11-16T08:30:00.000Z' };

/** Offers times at NOW + 1 h (Thu 11:00 Madrid) and sends them (automatic scheduling). */
async function offered(ctx: Ctx) {
  ctx.clock.now = new Date(NOW.getTime() + HOUR);
  const id = await reply(ctx, 'When would suit Ana for a call?');
  await read(ctx, id, assess());
  return id;
}

describe('availability (pure)', () => {
  const from = Date.parse('2026-11-12T13:00:00.000Z');
  const to = Date.parse('2026-11-20T23:00:00.000Z');

  it('reads one-off, recurring, cancelled, moved, all-day and deleted meetings', () => {
    const calendar = new FakeCalendar()
      .add('2026-11-13T08:00:00.000Z', 60)
      .add('2026-11-13T12:00:00.000Z', 60, { deletedAt: '2026-11-01T00:00:00.000Z' })
      .add('2026-11-13T13:00:00.000Z', 60, { status: 'cancelled' })
      .add('2026-11-14T00:00:00.000Z', 1440, { allDay: true })
      // every Monday 11:00 Madrid since October (09:00 UTC in summer time); the Nov 16 one is cancelled
      .add('2026-10-05T09:00:00.000Z', 30, {
        recurrence: { freq: 'weekly', interval: 1, byWeekday: ['MO'], byMonthDay: null, until: null, count: null },
        recurrenceOverrides: { '2026-11-16': { status: 'cancelled', startAt: null } },
      });
    const busy = busyIntervals(calendar.records, from, to);
    expect(busy.map((b) => new Date(b.start).toISOString())).toEqual(['2026-11-13T08:00:00.000Z']);
    // the cancellation removed the only Monday in range; the next one keeps 11:00 local after the
    // change to winter time (10:00 UTC)
    const later = busyIntervals(calendar.records, from, Date.parse('2026-11-24T00:00:00.000Z'));
    expect(later.map((b) => new Date(b.start).toISOString())).toContain('2026-11-23T10:00:00.000Z');
  });

  it('allows working hours on working days without windows, whole named days within working hours, timed windows as given', () => {
    const plain = allowedRanges(meeting30, ZONE, from, Date.parse('2026-11-16T23:00:00.000Z'));
    // Thu (from 14:00 local), Fri, Mon: never the weekend
    expect(plain.map((r) => new Date(r.start).toISOString())).toEqual(['2026-11-12T13:00:00.000Z', '2026-11-13T08:00:00.000Z', '2026-11-16T08:00:00.000Z']);
    const saturday = allowedRanges({ durationMinutes: 30, windows: [{ start: '2026-11-14T00:00:00+01:00', end: '2026-11-15T00:00:00+01:00' }] }, ZONE, from, to);
    expect(saturday).toEqual([{ start: Date.parse('2026-11-14T08:00:00.000Z'), end: Date.parse('2026-11-14T17:00:00.000Z') }]);
    const evening = allowedRanges({ durationMinutes: 30, windows: [{ start: '2026-11-17T19:00:00+01:00', end: '2026-11-17T21:00:00+01:00' }] }, ZONE, from, to);
    expect(evening).toEqual([{ start: Date.parse('2026-11-17T18:00:00.000Z'), end: Date.parse('2026-11-17T20:00:00.000Z') }]);
  });

  it('keeps working hours across the daylight saving change (9:00 local stays 9:00)', () => {
    // Madrid leaves summer time on Sunday 2026-10-25
    const ranges = allowedRanges(meeting30, ZONE, Date.parse('2026-10-23T00:00:00.000Z'), Date.parse('2026-10-26T23:00:00.000Z'));
    expect(ranges.map((r) => new Date(r.start).toISOString())).toEqual(['2026-10-23T07:00:00.000Z', '2026-10-26T08:00:00.000Z']);
  });

  it('offers at most one free time a day, keeping a buffer around busy meetings', () => {
    const allowed = allowedRanges(meeting30, ZONE, from, to);
    const busy = busyIntervals(new FakeCalendar().add('2026-11-13T08:00:00.000Z', 60).records, from, to);
    const slots = freeSlots({ busy, allowed, durationMinutes: 30, zone: ZONE, count: 3 });
    // Fri: 9:00 to 10:00 busy, 15 min buffer, so 10:30 local
    expect(slots).toEqual([
      { start: '2026-11-12T13:00:00.000Z', end: '2026-11-12T13:30:00.000Z' },
      { start: '2026-11-13T09:30:00.000Z', end: '2026-11-13T10:00:00.000Z' },
      { start: '2026-11-16T08:00:00.000Z', end: '2026-11-16T08:30:00.000Z' },
    ]);
  });

  it('says why a time cannot be booked', () => {
    const { fromMs } = searchBounds(new Date('2026-11-12T10:00:00.000Z'), '2026-11-20T17:00:00.000Z');
    const allowed = allowedRanges(meeting30, ZONE, fromMs, Date.parse('2026-11-20T17:00:00.000Z'));
    const busy = busyIntervals(new FakeCalendar().add('2026-11-13T08:00:00.000Z', 60).records, fromMs, Date.parse('2026-11-21T00:00:00.000Z'));
    const fit = (start: string, minutes = 30) => fitSlot({ start, end: new Date(Date.parse(start) + minutes * 60_000).toISOString() }, { busy, allowed, fromMs, endsAtMs: Date.parse('2026-11-20T17:00:00.000Z') });
    expect(fit('2026-11-16T08:00:00.000Z')).toBe('ok');
    expect(fit('2026-11-13T08:30:00.000Z')).toBe('slot_busy');
    expect(fit('2026-11-13T09:05:00.000Z')).toBe('slot_busy'); // inside the buffer
    expect(fit('2026-11-16T02:00:00.000Z')).toBe('outside_windows'); // 3:00 at night
    expect(fit('2026-11-14T10:00:00.000Z')).toBe('outside_windows'); // a Saturday
    expect(fit('2026-11-12T11:00:00.000Z')).toBe('outside_windows'); // sooner than the lead time
    expect(fit('2026-11-23T09:00:00.000Z')).toBe('after_end');
  });
});

describe('resolvePick (code reads the time)', () => {
  const offeredSlots = [SLOT_THU, SLOT_FRI, SLOT_MON];
  const pick = (words: string | null, choice: number | null = null) =>
    resolvePick({ words, choice, offered: offeredSlots, emailAt: '2026-11-12T11:00:00.000Z', zone: ZONE, durationMinutes: 30 });

  it('takes an offered time by its number, unless the words name another day or clock time', () => {
    expect(pick('The second one works', 2)).toEqual(SLOT_FRI);
    expect(pick(null, 3)).toEqual(SLOT_MON);
    expect(pick('Friday at 9:00 AM is fine', 2)).toEqual(SLOT_FRI);
    expect(pick('how about Friday at 4 pm', 1)).toBeNull();
    expect(pick('the fourth', 4)).toBeNull();
  });

  it('reads one date and one clock time in English or Spanish, and nothing less', () => {
    expect(pick('Tuesday at 10:00 AM')).toEqual({ start: '2026-11-17T09:00:00.000Z', end: '2026-11-17T09:30:00.000Z' });
    expect(pick('el martes a las 10:00')).toEqual({ start: '2026-11-17T09:00:00.000Z', end: '2026-11-17T09:30:00.000Z' });
    expect(pick('Friday 9:00')).toEqual(SLOT_FRI);
    expect(pick('Tuesday or Wednesday at 10:00')).toBeNull();
    // a bare hour is a working-day hour (client test of December 2: "a las 12")
    expect(pick('Tuesday at 10')).toEqual({ start: '2026-11-17T09:00:00.000Z', end: '2026-11-17T09:30:00.000Z' });
    expect(pick('in the morning')).toBeNull();
    expect(pick('every day at 10:00')).toBeNull();
  });
});

describe('client test (Dec 2): "I am available any day next week" gets free times, not a vague reply', () => {
  it('the read rules name it, and the times go out at once in auto mode', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const id = await reply(ctx, 'I am available any day next week.');
    await read(ctx, id, assess({ intent: 'asks_for_times', time_words: 'any day next week' }));
    const prompt = JSON.stringify(ctx.llm.requests.at(-1)!);
    expect(prompt).toContain('I am available any day next week');
    expect(prompt).toContain('Never answer such an email with a reply that only thanks them or asks for details.');
    expect(ctx.store.eventTypes('u1', ctx.matterId)).toContain('times_offered');
    expect(ctx.sender.sent).toHaveLength(2);
    expect((await matter(ctx))!.offeredSlots.length).toBeGreaterThan(0);
  });
});

describe('client feedback (Dec 1): a yes to the time the plan proposed books it', () => {
  // the plan says "today at 6 pm": Thu 2026-11-12, 18:00 Madrid = 17:00 UTC
  const SIX = { start: '2026-11-12T17:00:00.000Z', end: '2026-11-12T17:30:00.000Z' };
  const atSix = (end = '2026-11-12T18:30') => ({ meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-12T18:00', end }] } });

  it('proposedSlots: the exact times only (a wider window next to one does not hide it)', () => {
    const w = (start: string, end: string) => ({ start, end });
    expect(proposedSlots(null)).toEqual([]);
    expect(proposedSlots({ durationMinutes: 30, windows: [] })).toEqual([]);
    expect(proposedSlots({ durationMinutes: 30, windows: [w(SIX.start, SIX.end)] })).toEqual([SIX]);
    // up to just under two meetings long is still that one time
    expect(proposedSlots({ durationMinutes: 30, windows: [w(SIX.start, '2026-11-12T17:59:00.000Z')] })).toEqual([SIX]);
    // two exact times: both, earliest first
    expect(proposedSlots({ durationMinutes: 30, windows: [w(SLOT_FRI.start, SLOT_FRI.end), w(SIX.start, SIX.end)] })).toEqual([SIX, SLOT_FRI]);
    // a window with room for a choice, or too short for the meeting: nothing is proposed
    expect(proposedSlots({ durationMinutes: 30, windows: [w(SIX.start, '2026-11-12T18:00:00.000Z')] })).toEqual([]);
    // Dec 3: "today at 6 pm, or Friday morning": the exact time is still proposed
    expect(proposedSlots({ durationMinutes: 30, windows: [w(SIX.start, SIX.end), w(SLOT_FRI.start, '2026-11-13T12:00:00.000Z')] })).toEqual([SIX]);
    expect(proposedSlots({ durationMinutes: 60, windows: [w(SIX.start, SIX.end)] })).toEqual([]);
  });

  it('a yes to the one offered time is that time, with or without its number', () => {
    const yes = (words: string | null, choice: number | null) => resolvePick({ words, choice, offered: [SIX], emailAt: NOW.toISOString(), zone: ZONE, durationMinutes: 30 });
    expect(yes(null, 1)).toEqual(SIX);
    expect(yes(null, null)).toEqual(SIX);
    expect(yes('Sí, perfecto', null)).toEqual(SIX);
    // other words still decide: another day or clock time is not a yes to the offered one
    expect(yes('mejor el viernes', null)).toBeNull();
    expect(yes('a las 19:00', 1)).toBeNull();
    // with several offered times a bare yes says nothing
    expect(resolvePick({ words: null, choice: null, offered: [SIX, SLOT_FRI], emailAt: NOW.toISOString(), zone: ZONE, durationMinutes: 30 })).toBeNull();
  });

  it("the confirmed plan offers its exact time, and the contact's plain yes books it and confirms it", async () => {
    const ctx = await activeMatter({ autoSchedule: true }, atSix());
    expect((await matter(ctx))!.offeredSlots).toEqual([SIX]);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const id = await reply(ctx, 'Sí, perfecto, allí estaré.');
    await read(ctx, id, assess({ intent: 'picks_time', quote: 'Sí, perfecto, allí estaré.', offered_choice: 1 }));
    const doc = (await matter(ctx))!;
    expect(doc.booking).toMatchObject({ start: SIX.start, end: SIX.end, by: 'auto' });
    expect(meetings(ctx)).toHaveLength(1);
    expect(ctx.sender.sent[1]!.text).toContain('The meeting is confirmed');
    // audit of December 3: a booking leaves nothing waiting (no "goal looks reached" card)
    expect(pending(ctx)).toEqual([]);
    expect((await matter(ctx))!.pendingApprovals).toBe(0);
    expect(ctx.store.eventTypes('u1', ctx.matterId)).toEqual(expect.arrayContaining(['reply_read', 'meeting_booked']));
  });

  it('the yes books it also when the model gives no number', async () => {
    const ctx = await activeMatter({ autoSchedule: true }, atSix());
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const id = await reply(ctx, 'Ok, nos vemos.');
    await read(ctx, id, assess({ intent: 'picks_time', quote: 'Ok, nos vemos.' }));
    expect((await matter(ctx))!.booking).toMatchObject({ start: SIX.start });
  });

  it('ask mode: the yes is a card with that time, booked with one tap', async () => {
    const ctx = await activeMatter({}, atSix());
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const id = await reply(ctx, 'Sí, perfecto.');
    await read(ctx, id, assess({ intent: 'picks_time', quote: 'Sí, perfecto.', offered_choice: 1 }));
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'ask_before_booking', slot: SIX })]);
    expect(meetings(ctx)).toHaveLength(0);
  });

  it('one moment drafted as "18:00 to 18:00" is that time for the meeting\'s length; a range proposes nothing', async () => {
    const moment = await activeMatter({ autoSchedule: true }, atSix('2026-11-12T18:00'));
    expect((await matter(moment))!.mandate!.meeting!.windows).toEqual([SIX]);
    expect((await matter(moment))!.offeredSlots).toEqual([SIX]);
    const range = await activeMatter({ autoSchedule: true }, atSix('2026-11-12T20:00'));
    expect((await matter(range))!.offeredSlots).toEqual([]);
  });
});

describe('the read-back and the confirmed hash', () => {
  it('says the assistant books automatically only when MATTERS_AUTO_SCHEDULE is on, and puts it in the hash', async () => {
    const ask = await activeMatter();
    const auto = await activeMatter({ autoSchedule: true });
    expect(ask.draft.readBack).toContain('I ask you before booking it.');
    expect(auto.draft.readBack).toContain('When they pick a free time, I book it in your calendar and send the confirmation.');
    const doc = (await matter(auto))!;
    expect(doc.scheduling).toBe('auto');
    expect(doc.confirmedHash).toBe(draftHash(doc.mandate!, doc.firstEmail!, 'auto'));
    expect(draftHash(doc.mandate!, doc.firstEmail!, 'auto')).not.toBe(draftHash(doc.mandate!, doc.firstEmail!));
    // matters confirmed before A3 keep their hash
    expect(draftHash(doc.mandate!, doc.firstEmail!, 'ask')).toBe(draftHash(doc.mandate!, doc.firstEmail!));
    expect(checkSend({ matter: doc, to: ['carlos@example.com'], cc: [], now: NOW, enabled: true, domain: DOMAIN })).toEqual({ ok: true });
  });

  it('never books automatically without a meeting in the mandate', async () => {
    const ctx = await activeMatter({ autoSchedule: true }, { meeting: { needed: false, duration_minutes: null, windows: [] } });
    expect((await matter(ctx))!.scheduling).toBe('ask');
    const id = await reply(ctx, 'Shall we meet on Tuesday at 10:00?');
    await read(ctx, id, assess({ intent: 'picks_time', quote: 'Shall we meet on Tuesday at 10:00?', time_words: 'Tuesday at 10:00' }));
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'no_meeting' })]);
    expect(meetings(ctx)).toHaveLength(0);
  });
});

describe('offering free times', () => {
  it('ask mode: the offer is a reply draft with the numbered times, sent only on approval, then they are the offered times', async () => {
    const ctx = await activeMatter();
    ctx.calendar.add('2026-11-13T07:30:00.000Z', 90); // Fri 8:30 to 10:00 local
    await offered(ctx);
    const [card] = pending(ctx);
    expect(card).toMatchObject({ kind: 'reply_draft', reason: 'auto_reply_off', offers: [SLOT_THU, { start: '2026-11-13T09:30:00.000Z', end: '2026-11-13T10:00:00.000Z' }, SLOT_MON] });
    expect(card!.draft!.text).toContain('1. Thu, Nov 12, 3:00 PM\n2. Fri, Nov 13, 10:30 AM\n3. Mon, Nov 16, 9:00 AM');
    expect(card!.draft!.text).toContain('(Madrid time)');
    expect((await matter(ctx))!.offeredSlots).toEqual([]);
    expect(ctx.store.eventTypes('u1', ctx.matterId)).toContain('times_offered');
    await handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve', draftHash: card!.draftHash! }, ctx.deps);
    expect((await matter(ctx))!.offeredSlots).toHaveLength(3);
    expect(ctx.sender.sent).toHaveLength(2);
  });

  it('auto mode: a trusted contact gets the times at once; an unverified one gets them only on approval', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    expect(ctx.sender.sent).toHaveLength(2);
    expect((await matter(ctx))!.offeredSlots).toEqual([SLOT_THU, SLOT_FRI, SLOT_MON]);
    const other = await activeMatter({ autoSchedule: true });
    other.clock.now = new Date(NOW.getTime() + HOUR);
    await read(other, await reply(other, 'When is Ana free?', UNVERIFIED), assess());
    expect(other.sender.sent).toHaveLength(1);
    expect(pending(other)).toEqual([expect.objectContaining({ kind: 'reply_draft', reason: 'unverified_sender' })]);
  });

  it('a full calendar is a card, never an empty offer', async () => {
    const ctx = await activeMatter({ autoSchedule: true }, { ends_at: '2026-11-13T18:00' });
    ctx.calendar.add('2026-11-12T13:00:00.000Z', 240).add('2026-11-13T07:00:00.000Z', 600);
    await offered(ctx);
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'no_free_time' })]);
    expect(ctx.sender.sent).toHaveLength(1);
  });
});

describe('booking', () => {
  async function picked(ctx: Ctx, words = 'The second one works for me.', choice: number | null = 2, auth: EmailAuth = TRUSTED) {
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const id = await reply(ctx, words, auth);
    await read(ctx, id, assess({ intent: 'picks_time', quote: words, time_words: words.replace(/\.$/, ''), offered_choice: choice }));
    return id;
  }

  it('auto mode: books the picked time once, pushes it to the calendars, confirms once and stops following up', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    await picked(ctx);
    const meetingId = meetingIdFor(ctx.matterId);
    expect(ctx.store.meetings.get(`u1/${meetingId}`)).toMatchObject({
      userId: 'u1',
      startAt: SLOT_FRI.start,
      durationMinutes: 30,
      timezone: ZONE,
      date: '2026-11-13',
      time: '09:00',
      participants: [{ email: 'carlos@example.com', name: 'Carlos Ruiz', status: null }],
      source: BOOKED_MEETING_SOURCE,
      status: 'scheduled',
      pushPending: true,
      deletedAt: null,
    });
    const doc = (await matter(ctx))!;
    expect(doc.booking).toMatchObject({ meetingId, start: SLOT_FRI.start, end: SLOT_FRI.end, by: 'auto' });
    const confirmation = ctx.sender.sent[2]!;
    expect(confirmation.to).toEqual(['carlos@example.com']);
    expect(confirmation.text).toContain('The meeting is confirmed: Fri, Nov 13, 9:00 AM to 9:30 AM (Madrid time).');
    // threaded on the contact's own email (each test email has its own Message-ID)
    expect(confirmation.inReplyTo).toMatch(/^<CAF=a3-\d+@mail\.gmail\.com>$/);
    expect(pending(ctx)).toEqual([]);
    // no follow-up after the booking: the next look is the end date
    expect(ctx.store.schedules.get(ctx.matterId)!.nextActionAt).toBe(new Date(Date.parse(doc.mandate!.endsAt)).toISOString());
    ctx.clock.now = new Date(NOW.getTime() + 5 * 24 * HOUR);
    await runMatterTick(ctx.deps);
    expect(ctx.sender.sent).toHaveLength(3);
    expect(ctx.store.eventTypes('u1', ctx.matterId)).toEqual(expect.arrayContaining(['times_offered', 'meeting_booked']));
  });

  it('a second pick never books a second meeting nor sends a second confirmation', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    await picked(ctx);
    await picked(ctx, 'Actually the first one is better.', 1);
    expect(ctx.store.meetings.size).toBe(1);
    expect(ctx.sender.sent).toHaveLength(3);
    // a meeting is booked: a word about another time is the owner's, with the new time when they name it
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'booked_change', slot: null })]);
    await picked(ctx, 'Or Monday at 9:00 AM?', null);
    // the older card is out of date: one card, with the time they ask for now
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'booked_change', slot: SLOT_MON })]);
    expect(ctx.store.meetings.size).toBe(1);
    expect(ctx.sender.sent).toHaveLength(3);
  });

  it('a busy time, a time at night or after the end date is a card with the time; nothing is booked', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    ctx.calendar.add('2026-11-13T08:00:00.000Z', 30);
    await picked(ctx);
    expect(pending(ctx).map((c) => [c.kind, c.reason, c.slot])).toEqual([['time_proposal', 'slot_busy', SLOT_FRI]]);
    // each new word about the time puts the card before it out of date (Dec 3): one card at a time
    await picked(ctx, 'Monday at 3:00 AM', null);
    expect(pending(ctx).map((c) => [c.kind, c.reason])).toEqual([['time_proposal', 'outside_windows']]);
    await picked(ctx, 'Dec 3 at 10:00', null);
    expect(pending(ctx).map((c) => [c.kind, c.reason])).toEqual([['time_proposal', 'after_end']]);
    expect(ctx.store.meetings.size).toBe(0);
  });

  it('words the code cannot read as one time are a card, whatever the model says', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    await picked(ctx, 'Book it every day at 10:00 please.', null);
    expect(pending(ctx).map((c) => c.reason)).toEqual(['unclear_time']);
    // the model says "the first offered time", the words say Friday at 4 pm: the two readings
    // disagree, so nothing is booked and the owner gets the time the words name, to book with one tap
    await picked(ctx, 'None of these, how about Friday at 4 pm?', 1);
    expect(pending(ctx).map((c) => [c.reason, c.slot?.start])).toEqual([['ask_before_booking', '2026-11-13T15:00:00.000Z']]);
    expect(ctx.store.meetings.size).toBe(0);
  });

  it('an unverified sender, or ask mode, gives a card the owner books with one tap', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    await picked(ctx, 'The second one works for me.', 2, UNVERIFIED);
    const [card] = pending(ctx);
    expect(card).toMatchObject({ kind: 'time_proposal', reason: 'unverified_sender', slot: SLOT_FRI });
    expect(ctx.store.meetings.size).toBe(0);
    await expect(handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve' }, ctx.deps)).resolves.toMatchObject({ status: 'approved' });
    expect((await matter(ctx))!.booking).toMatchObject({ by: 'owner', start: SLOT_FRI.start });
    expect(ctx.sender.sent).toHaveLength(3);
    // approving again changes nothing
    await handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve' }, ctx.deps);
    expect(ctx.store.meetings.size).toBe(1);
    expect(ctx.sender.sent).toHaveLength(3);
  });

  it('re-checks the calendar right before booking: a time taken since the card is never booked', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    const [offer] = pending(ctx);
    await handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: offer!.id, action: 'approve', draftHash: offer!.draftHash! }, ctx.deps);
    await picked(ctx);
    const [card] = pending(ctx);
    expect(card).toMatchObject({ kind: 'time_proposal', reason: 'ask_before_booking', slot: SLOT_FRI });
    ctx.calendar.add('2026-11-13T08:15:00.000Z', 30);
    await expect(handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve' }, ctx.deps)).rejects.toMatchObject({ details: { reason: 'not_allowed' } });
    expect(ctx.store.meetings.size).toBe(0);
    expect(pending(ctx)[0]).toMatchObject({ id: card!.id, status: 'pending' });
  });

  it('links the accepted commitments to the booked meeting, and later ones too', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 90 * 60_000);
    const id = await reply(ctx, 'I will send the updated proposal tomorrow.');
    await read(ctx, id, assess({ intent: 'nothing_to_do', commitments: [{ title: 'Send the updated proposal', quote: 'I will send the updated proposal tomorrow.', owner: 'contact', due: 'tomorrow' }] }));
    const [first] = ctx.store.proposalList('u1', ctx.matterId);
    await handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'proposal', id: first!.id, action: 'accept' }, ctx.deps);
    await picked(ctx);
    const meetingId = meetingIdFor(ctx.matterId);
    expect(ctx.store.tasks.get(`u1/${first!.id}`)).toMatchObject({ meetingId });
  });

  it('client feedback: the owner confirming a time from their own address gets a "Book this meeting?" card, never a booking', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const words = 'Monday at 9:00 works, see you then.';
    const id = await reply(ctx, words, TRUSTED, { From: 'ana@example.com', FromFull: { Email: 'ana@example.com', Name: 'Ana', MailboxHash: '' }, FromName: 'Ana' });
    const sent = ctx.sender.sent.length;
    await expect(read(ctx, id, assess({ intent: 'picks_time', quote: words, time_words: 'Monday at 9:00' }))).resolves.toBe('owner_time');
    // the model was told the owner wrote it
    expect(JSON.stringify(ctx.llm.requests.at(-1))).toContain('The user wrote this new email in the thread themselves');
    expect(meetings(ctx)).toHaveLength(0);
    expect(ctx.sender.sent).toHaveLength(sent);
    const [card] = pending(ctx);
    expect(card).toMatchObject({ kind: 'time_proposal', reason: 'owner_confirmed', slot: SLOT_MON });
    // one tap books it
    await handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve' }, ctx.deps);
    expect((await matter(ctx))!.booking).toMatchObject({ by: 'owner', start: SLOT_MON.start });
    expect(meetings(ctx)).toHaveLength(1);
  });

  it('an owner email without a time, or in a matter without a meeting, is kept and not acted on', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const owner = { From: 'ana@example.com', FromFull: { Email: 'ana@example.com', Name: 'Ana', MailboxHash: '' }, FromName: 'Ana' };
    const id = await reply(ctx, 'Thanks, all good.', TRUSTED, owner);
    await expect(read(ctx, id, assess({ intent: 'nothing_to_do' }))).resolves.toBe('owner');
    expect(pending(ctx)).toEqual([]);
    const none = await activeMatter({ autoSchedule: true }, { meeting: { needed: false, duration_minutes: null, windows: [] } });
    const calls = none.llm.requests.length;
    const other = await reply(none, 'Monday at 9:00 works.', TRUSTED, owner);
    await expect(handleInboundRead({ uid: 'u1', matterId: none.matterId, messageId: other }, none.deps)).resolves.toBe('owner');
    expect(none.llm.requests).toHaveLength(calls);
    expect(pending(none)).toEqual([]);
  });

  it('no second card when one for that time already waits, and a failed read of the owner\'s email is only kept', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const theirs = await reply(ctx, 'Monday at 9:00?');
    await read(ctx, theirs, assess({ intent: 'picks_time', quote: 'Monday at 9:00?', time_words: 'Monday at 9:00' }));
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'ask_before_booking', slot: SLOT_MON })]);
    const owner = { From: 'ana@example.com', FromFull: { Email: 'ana@example.com', Name: 'Ana', MailboxHash: '' }, FromName: 'Ana' };
    const mine = await reply(ctx, 'Monday at 9:00 works.', TRUSTED, owner);
    await expect(read(ctx, mine, assess({ intent: 'picks_time', quote: 'Monday at 9:00 works.', time_words: 'Monday at 9:00' }))).resolves.toBe('owner');
    expect(pending(ctx)).toHaveLength(1);
    const failed = await reply(ctx, 'Or Monday at 9:00, fine.', TRUSTED, owner);
    await expect(read(ctx, failed, new Error('model down'))).resolves.toBe('owner');
    expect(pending(ctx)).toHaveLength(1);
    expect(cards(ctx).filter((c) => c.kind === 'unclear')).toEqual([]);
  });

  it('the owner forging a pick from their own address books nothing', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const id = await reply(ctx, 'The second one works.', TRUSTED, { From: 'ana@example.com', FromFull: { Email: 'ana@example.com', Name: 'Ana', MailboxHash: '' }, FromName: 'Ana' });
    await expect(handleInboundRead({ uid: 'u1', matterId: ctx.matterId, messageId: id }, ctx.deps)).resolves.toBe('owner');
    expect(ctx.store.meetings.size).toBe(0);
  });
});

describe('when the contact says when (device test fixes)', () => {
  const at = '2026-11-12T10:00:00.000Z'; // Thursday, Madrid

  it('reads a week, a day or days, and a part of the day, in English and Spanish', () => {
    const week = (from: string) => Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${from}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
    expect(readRange('Sometime next week', at, ZONE)).toEqual({ dates: week('2026-11-16'), part: null });
    expect(readRange('la semana que viene por la tarde', at, ZONE)).toEqual({ dates: week('2026-11-16'), part: 'afternoon' });
    expect(readRange('esta semana', at, ZONE)).toEqual({ dates: ['2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15'], part: null });
    expect(readRange('mañana por la mañana', at, ZONE)).toEqual({ dates: ['2026-11-13'], part: 'morning' });
    expect(readRange('Tuesday or Wednesday', at, ZONE)).toEqual({ dates: ['2026-11-17', '2026-11-18'], part: null });
    expect(readRange('any morning', at, ZONE)).toEqual({ dates: null, part: 'morning' });
    expect(readRange('What times work for you?', at, ZONE)).toBeNull();
    expect(readRange(null, at, ZONE)).toBeNull();
  });

  it('reads the time words and the whole sentence together', () => {
    const week = Array.from({ length: 7 }, (_, i) => `2026-11-${16 + i}`);
    expect(readRangeOf(['next week', 'Any afternoon next week?'], at, ZONE)).toEqual({ dates: week, part: 'afternoon' });
    expect(readRangeOf([null, 'Tuesday morning?'], at, ZONE)).toEqual({ dates: ['2026-11-17'], part: 'morning' });
    expect(readRangeOf([null, null], at, ZONE)).toBeNull();
  });

  it('"Any afternoon next week?" with the time words "next week" only: afternoons next week', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const words = 'Any afternoon next week?';
    await read(ctx, await reply(ctx, words), assess({ quote: words, time_words: 'next week' }));
    expect((await matter(ctx))!.offeredSlots).toEqual([
      { start: '2026-11-16T11:00:00.000Z', end: '2026-11-16T11:30:00.000Z' },
      { start: '2026-11-17T11:00:00.000Z', end: '2026-11-17T11:30:00.000Z' },
      { start: '2026-11-18T11:00:00.000Z', end: '2026-11-18T11:30:00.000Z' },
    ]);
  });

  it('"Sometime next week is fine": times next week only, and no task made of it', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const id = await reply(ctx, 'Sometime next week is fine');
    // the model's answer from the device test: the time in the quote only, and a "commitment"
    await read(ctx, id, assess({ quote: 'Sometime next week is fine', commitments: [{ title: 'Sometime next week is fine', quote: 'Sometime next week is fine', owner: 'contact', due: 'Sometime next week' }] }));
    expect((await matter(ctx))!.offeredSlots).toEqual([
      SLOT_MON,
      { start: '2026-11-17T08:00:00.000Z', end: '2026-11-17T08:30:00.000Z' },
      { start: '2026-11-18T08:00:00.000Z', end: '2026-11-18T08:30:00.000Z' },
    ]);
    expect(ctx.sender.sent[1]!.text).toContain('These times work');
    expect(ctx.store.proposalList('u1', ctx.matterId)).toEqual([]);
    expect(ctx.store.eventTypes('u1', ctx.matterId)).not.toContain('commitment_proposed');
  });

  it('afternoons this week; a day off gets the nearest free times, and the email says that day is off', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await read(ctx, await reply(ctx, 'Any afternoon this week?'), assess({ quote: 'Any afternoon this week?', time_words: 'Any afternoon this week' }));
    expect((await matter(ctx))!.offeredSlots).toEqual([SLOT_THU, { start: '2026-11-13T11:00:00.000Z', end: '2026-11-13T11:30:00.000Z' }]);

    const other = await activeMatter({ autoSchedule: true });
    other.clock.now = new Date(NOW.getTime() + HOUR);
    await read(other, await reply(other, 'Can we do Saturday?'), assess({ quote: 'Can we do Saturday?', time_words: 'Saturday' }));
    // Dec 3 (user test): Saturday is not busy, it is a day off: the nearest free times go out by
    // themselves, and the email says so ("no free time then" would not be true)
    expect((await matter(other))!.offeredSlots).toEqual([SLOT_THU, SLOT_FRI, SLOT_MON]);
    expect(other.sender.sent[1]!.text).toContain('does not have meetings on Sat, Nov 14, so these are the nearest free times for a 30 minute meeting (Madrid time):');
    expect(other.sender.sent[1]!.text).not.toContain('no free time');
    expect(pending(other)).toEqual([]);
  });

  it('a named day without a clock time gets a choice of times that day', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await read(ctx, await reply(ctx, 'Tuesday works for me.'), assess({ intent: 'picks_time', quote: 'Tuesday works for me.', time_words: 'Tuesday' }));
    expect(ctx.store.meetings.size).toBe(0);
    expect((await matter(ctx))!.offeredSlots).toEqual([
      { start: '2026-11-17T08:00:00.000Z', end: '2026-11-17T08:30:00.000Z' },
      { start: '2026-11-17T10:00:00.000Z', end: '2026-11-17T10:30:00.000Z' },
      { start: '2026-11-17T12:00:00.000Z', end: '2026-11-17T12:30:00.000Z' },
    ]);
  });

  it('"How about Saturday at 11:00?" labelled outside the mandate is still read as a time: a card the owner books', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const words = 'How about Saturday November 14 at 11:00?';
    await read(ctx, await reply(ctx, words), assess({ intent: 'outside_mandate', reason: 'time_proposal', quote: words }));
    const [card] = pending(ctx);
    expect(card).toMatchObject({ kind: 'time_proposal', reason: 'outside_windows', slot: { start: '2026-11-14T10:00:00.000Z', end: '2026-11-14T10:30:00.000Z' } });
    expect(ctx.store.meetings.size).toBe(0);
    await handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve' }, ctx.deps);
    expect((await matter(ctx))!.booking).toMatchObject({ start: '2026-11-14T10:00:00.000Z', by: 'owner' });
    expect(ctx.store.meetings.size).toBe(1);
  });

  it('keeps a real promise next to a time, and drops a "promise" that is only the time', () => {
    const spec = (quote: string, due: string | null): ProposalSpec => ({
      quote,
      title: quote,
      owner: { name: 'Carlos', isUser: false, guess: false },
      due: due ? { date: '2026-11-17', time: null, zone: null, quote: due, overdue: false } : null,
    });
    const promise = spec('I will send the proposal on Friday.', 'on Friday');
    expect(withoutSchedulingWords([promise, spec('Tuesday at 10 works.', 'Tuesday')], ['Tuesday at 10 works.', 'Tuesday at 10'])).toEqual([promise]);
    expect(withoutSchedulingWords([spec('I will send it, and Tuesday at 10 works.', 'Tuesday')], [null, 'Tuesday at 10'])).toEqual([]);
    expect(withoutSchedulingWords([promise], [null, null])).toEqual([promise]);
  });

  it('says in Spanish too that the times are the nearest ones', () => {
    const text = offerTimesText({ contactName: 'Lucía Pérez', ownerName: 'Ana', slots: [SLOT_FRI, SLOT_MON], durationMinutes: 30, timeZone: ZONE, language: 'es', nearest: true });
    expect(text).toContain('Ana no tiene horas libres en ese momento, así que estas son las más cercanas para una reunión de 30 minutos (hora de Madrid):');
    expect(offerTimesText({ contactName: 'Lucía', ownerName: '', slots: [SLOT_FRI, SLOT_MON], durationMinutes: 30, timeZone: ZONE, language: 'en', nearest: true })).toContain(
      'Thank you. There is no free time then, so these are the nearest free times for a 30 minute meeting (Madrid time):',
    );
  });

  it('one time is "this time", without a number (Dec 3)', () => {
    const en = offerTimesText({ contactName: 'Sven', ownerName: 'Test', slots: [SLOT_FRI], durationMinutes: 30, timeZone: ZONE, language: 'en', nearest: true });
    expect(en).toContain('Test has no free time then, so this is the nearest free time for a 30 minute meeting (Madrid time):');
    expect(en).toContain('Does it suit you? If not, tell me a time that does.');
    expect(en).not.toContain('1. ');
    expect(en).not.toContain('Which one');
    const es = offerTimesText({ contactName: 'Lucía', ownerName: 'Ana', slots: [SLOT_FRI], durationMinutes: 30, timeZone: ZONE, language: 'es' });
    expect(es).toContain('Gracias. Esta hora le viene bien a Ana para una reunión de 30 minutos (hora de Madrid):');
    expect(es).toContain('¿Le va bien? Si no, dígame una hora que sí.');
  });

  it('offerSlots: a range with no free time gets the nearest free times (whether the day is in the plan is for the caller)', () => {
    const fromMs = Date.parse('2026-11-12T14:00:00.000Z');
    const toMs = Date.parse('2026-11-13T17:00:00.000Z');
    const allowed = allowedRanges(meeting30, ZONE, fromMs, toMs);
    const result = offerSlots({ busy: [], allowed, durationMinutes: 30, zone: ZONE, count: 3, range: { dates: ['2026-11-20'], part: null }, fromMs, toMs });
    expect(result).toEqual({ slots: [SLOT_THU, SLOT_FRI], nearest: true });
  });
});

describe('pause, resume and change', () => {
  it('pause stops the schedule and every send; resume counts the interval from the resume', async () => {
    const ctx = await activeMatter();
    await expect(handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'pause' }, ctx.deps)).resolves.toEqual({ matterId: ctx.matterId, status: 'paused' });
    expect(ctx.store.schedules.has(ctx.matterId)).toBe(false);
    expect(checkSend({ matter: (await matter(ctx))!, to: ['carlos@example.com'], cc: [], now: NOW, enabled: true, domain: DOMAIN, requireFirstSent: true })).toEqual({ ok: false, reason: 'not_active' });
    // five days later: the follow-up (every 2 days) was due long ago, but it never chases at once
    ctx.clock.now = new Date(NOW.getTime() + 5 * 24 * HOUR);
    await expect(handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'resume' }, ctx.deps)).resolves.toMatchObject({ status: 'active' });
    expect(ctx.store.schedules.get(ctx.matterId)!.nextActionAt).toBe(new Date(ctx.clock.now.getTime() + 2 * 24 * HOUR).toISOString());
    await runMatterTick(ctx.deps);
    expect(ctx.sender.sent).toHaveLength(1);
    expect(ctx.store.eventTypes('u1', ctx.matterId)).toEqual(expect.arrayContaining(['paused', 'resumed']));
  });

  it('a matter resumed after its end date closes; pausing never needs the tester list, resuming does', async () => {
    const ctx = await activeMatter();
    await handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'pause' }, { ...ctx.deps, allowed: () => false });
    await expect(handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'resume' }, { ...ctx.deps, allowed: () => false })).rejects.toMatchObject({ details: { reason: 'not_configured' } });
    ctx.clock.now = new Date('2026-12-01T00:00:00.000Z');
    await expect(handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'resume' }, ctx.deps)).resolves.toMatchObject({ status: 'done' });
    expect((await matter(ctx))!.stopReason).toBe('ended');
  });

  it('a change is drafted and read back, and is in force only after its own confirmation', async () => {
    const ctx = await activeMatter();
    const before = (await matter(ctx))!;
    ctx.llm.queue.push(proposal({ ends_at: '2026-12-04T18:00' }));
    const change = await handleMatterChange(CALLER, { matterId: ctx.matterId, text: 'Move the deadline to Friday December 4.' }, ctx.deps);
    expect(change).toMatchObject({ status: 'active', firstEmail: null, questions: [] });
    expect(change.readBack).toContain('Dec 4');
    expect(change.draftHash).toMatch(/^[a-f0-9]{64}$/);
    expect((await matter(ctx))!.mandate!.endsAt).toBe(before.mandate!.endsAt);
    await expect(handleMatterChange(CALLER, { matterId: ctx.matterId, draftHash: 'a'.repeat(64) }, ctx.deps)).rejects.toMatchObject({ details: { reason: 'stale_draft' } });
    const applied = await handleMatterChange(CALLER, { matterId: ctx.matterId, draftHash: change.draftHash! }, ctx.deps);
    expect(applied.draftHash).toBeNull();
    const after = (await matter(ctx))!;
    expect(Date.parse(after.mandate!.endsAt)).toBe(Date.parse('2026-12-04T18:00:00+01:00'));
    expect(after.confirmedHash).toBe(draftHash(after.mandate!, after.firstEmail!, after.scheduling));
    expect(after.pendingChange).toBeNull();
    expect(checkSend({ matter: after, to: ['carlos@example.com'], cc: [], now: ctx.clock.now, enabled: true, domain: DOMAIN, requireFirstSent: true })).toEqual({ ok: true });
    expect(ctx.store.eventTypes('u1', ctx.matterId)).toEqual(expect.arrayContaining(['change_drafted', 'mandate_changed']));
  });

  it('a change that adds a person is refused with a question (a new person is a new matter)', async () => {
    const ctx = await activeMatter();
    ctx.llm.queue.push(proposal({ contacts: [{ name: 'Carlos Ruiz', email: 'carlos@example.com' }, { name: 'Maria', email: 'maria@example.com' }] }));
    const change = await handleMatterChange(CALLER, { matterId: ctx.matterId, text: 'Also email Maria at maria@example.com.' }, ctx.deps);
    expect(change.draftHash).toBeNull();
    expect(change.questions).toEqual(['A change keeps the same people. To write to someone new, start a new matter.']);
  });
});

describe('matterAsk', () => {
  const ask = (ctx: Ctx, text: string, answer: unknown, extra: Record<string, unknown> = {}) => {
    if (answer !== undefined) ctx.llm.queue.push(answer);
    return handleMatterAsk(CALLER, { text, language: 'en', ...extra }, ctx.deps);
  };

  it('answers a status question from the matter records, and counts the call on the matter', async () => {
    const ctx = await activeMatter();
    const before = (await matter(ctx))!.usage.modelCalls;
    const answer = await ask(ctx, 'What is happening with Carlos?', { intent: 'status', matter_ref: 'm1', answer: 'I wrote to Carlos \u2014 no reply yet.' });
    expect(answer).toEqual({ intent: 'status', matterId: ctx.matterId, title: 'Proposal from Carlos', answer: 'I wrote to Carlos - no reply yet.' });
    const request = ctx.llm.requests.at(-1)!;
    expect(request.tools[0]!.function.name).toBe('answer_question');
    expect(JSON.stringify(request.messages)).toContain('Timeline, newest first');
    expect((await matter(ctx))!.usage.modelCalls).toBe(before + 1);
  });

  it('never acts: an action is a confirmation question written by code', async () => {
    const ctx = await activeMatter();
    await expect(ask(ctx, 'Pause the Carlos matter', { intent: 'pause', matter_ref: 'm1', answer: 'Done, paused!' })).resolves.toMatchObject({
      intent: 'pause',
      answer: 'Pause "Proposal from Carlos"? Nothing is sent while it is paused.',
    });
    expect((await matter(ctx))!.status).toBe('active');
    await expect(ask(ctx, 'Resume it', { intent: 'resume', matter_ref: 'm1', answer: '' })).resolves.toMatchObject({ intent: 'status', answer: '"Proposal from Carlos" is not paused.' });
  });

  it('asks which matter when several could fit, and answers from code when the model fails', async () => {
    const ctx = await activeMatter();
    ctx.llm.queue.push(proposal({ title: 'Invoice from Lucia', contacts: [{ name: 'Lucia Gomez', email: 'lucia@example.com' }] }));
    const second = await handleMatterDraft(CALLER, { text: 'Ask Lucia Gomez (lucia@example.com) for the invoice and set up a meeting, until the end of the month.', source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    await handleMatterConfirm(CALLER, { matterId: second.matterId, draftHash: second.draftHash }, ctx.deps);
    const which = await ask(ctx, 'Pause it', { intent: 'unclear', matter_ref: null, answer: '' });
    expect(which).toMatchObject({ intent: 'unclear', matterId: null });
    expect(which.answer).toContain('"Proposal from Carlos"');
    // a status question with no answer and no matter still asks which one
    await expect(ask(ctx, 'Any news?', { intent: 'status', matter_ref: null, answer: '' })).resolves.toMatchObject({ intent: 'unclear', matterId: null });
    ctx.llm.queue.push(new Error('boom'));
    const fallback = await ask(ctx, 'What about Lucia?', undefined);
    expect(fallback).toMatchObject({ intent: 'status', matterId: second.matterId });
    expect(fallback.answer).toContain('"Invoice from Lucia" is running.');
  });

  it('answers a question about several or all matters from all their records', async () => {
    const ctx = await activeMatter();
    ctx.llm.queue.push(proposal({ title: 'Invoice from Lucia', contacts: [{ name: 'Lucia Gomez', email: 'lucia@example.com' }] }));
    const second = await handleMatterDraft(CALLER, { text: 'Ask Lucia Gomez (lucia@example.com) for the invoice and set up a meeting, until the end of the month.', source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    await handleMatterConfirm(CALLER, { matterId: second.matterId, draftHash: second.draftHash }, ctx.deps);
    const answer = await ask(ctx, 'Which of my matters has a meeting booked?', { intent: 'status', matter_ref: null, answer: 'None of your matters has a meeting booked yet.' });
    expect(answer).toEqual({ intent: 'status', matterId: null, title: null, answer: 'None of your matters has a meeting booked yet.' });
    const prompt = JSON.stringify(ctx.llm.requests.at(-1)!.messages);
    // every matter says whether a meeting is booked, so the question can be answered
    expect(prompt.match(/Meeting: /g)!.length).toBeGreaterThanOrEqual(2);
    expect(prompt).toContain('several or all matters');
    expect(prompt).not.toContain('is on the page of matter');
  });

  it('on a matter page, the words are about that matter (never "which matter do you mean?")', async () => {
    const ctx = await activeMatter();
    ctx.llm.queue.push(proposal({ title: 'Invoice from Lucia', contacts: [{ name: 'Lucia Gomez', email: 'lucia@example.com' }] }));
    const second = await handleMatterDraft(CALLER, { text: 'Ask Lucia Gomez (lucia@example.com) for the invoice and set up a meeting, until the end of the month.', source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    await handleMatterConfirm(CALLER, { matterId: second.matterId, draftHash: second.draftHash }, ctx.deps);
    const named = await ask(ctx, 'What is the status of this matter?', { intent: 'status', matter_ref: null, answer: 'I asked Lucia for the invoice; no reply yet.' }, { matterId: second.matterId });
    expect(named).toEqual({ intent: 'status', matterId: second.matterId, title: 'Invoice from Lucia', answer: 'I asked Lucia for the invoice; no reply yet.' });
    const prompt = JSON.stringify(ctx.llm.requests.at(-1)!.messages);
    expect(prompt).toMatch(/The user is on the page of matter m\d/);
    // the model still unsure: answered about the page's matter, by code when it says nothing
    const unsure = await ask(ctx, 'And now?', { intent: 'unclear', matter_ref: null, answer: '' }, { matterId: second.matterId });
    expect(unsure).toMatchObject({ intent: 'status', matterId: second.matterId, title: 'Invoice from Lucia' });
    expect(unsure.answer).toContain('"Invoice from Lucia" is running.');
  });

  it('words that are not about the matters (one assistant): nothing answered or recorded, the app hands them on', async () => {
    const ctx = await activeMatter();
    const before = (await matter(ctx))!;
    const other = await ask(ctx, 'Create a meeting with Carlos tomorrow at 3 pm', { intent: 'other', matter_ref: 'm1', answer: 'Sure!' });
    expect(other).toEqual({ intent: 'other', matterId: null, title: null, answer: '' });
    expect((await matter(ctx))!.usage.modelCalls).toBe(before.usage.modelCalls);
    expect(JSON.stringify(ctx.llm.requests.at(-1)!.tools)).toContain('other: not about the matters');
    // on a matter page the words are about that matter: a status answer
    const onPage = await ask(ctx, 'And the agenda?', { intent: 'other', matter_ref: null, answer: '' }, { matterId: ctx.matterId });
    expect(onPage).toMatchObject({ intent: 'status', matterId: ctx.matterId });
  });

  it('matches matters by contact name or title words in code', () => {
    const doc = (title: string, name: string) => ({ title, mandate: { contacts: [{ name, email: 'x@example.com' }] } }) as never;
    const listed = [
      { ref: 'm1', id: 'a', doc: doc('Proposal from Carlos', 'Carlos Ruiz') },
      { ref: 'm2', id: 'b', doc: doc('Invoice reminder', 'Lucía Gómez') },
    ];
    expect(matchMatters('what about lucia?', listed)).toEqual(['b']);
    expect(matchMatters('the invoice', listed)).toEqual(['b']);
    expect(matchMatters('hello', listed)).toEqual([]);
    expect(plainAnswer('**Yes** \u201cfine\u201d\u2026')).toBe('Yes "fine"...');
  });
});

describe('matterView (A3) and the usage', () => {
  it('shows the timeline, the booked meeting, the card time and the estimated cost', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    await offered(ctx);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await read(ctx, await reply(ctx, 'Tuesday at 3:00 AM'), assess({ intent: 'picks_time', time_words: 'Tuesday at 3:00 AM' }));
    const view = await handleMatterView(CALLER, { matterId: ctx.matterId }, ctx.deps);
    expect(view.page!.approvals[0]).toMatchObject({ kind: 'time_proposal', reason: 'outside_windows', slot: { start: '2026-11-17T02:00:00.000Z' } });
    expect(view.page!.events!.map((e) => e.at)).toEqual([...view.page!.events!.map((e) => e.at)].sort().reverse());
    expect(view.page!.events!.map((e) => e.type)).toEqual(expect.arrayContaining(['times_offered', 'reply_sent', 'email_sent', 'mandate_confirmed']));
    // 1 draft + 2 reads; 2 emails (first email and the offer); 100 in and 20 out tokens per fake call
    expect(view.page!.usage).toMatchObject({ modelCalls: 3, inputTokens: 300, outputTokens: 60, emails: 2, speechChars: 0 });
    expect(view.page!.usage!.costUsd).toBeCloseTo((300 * 0.4 + 60 * 1.6) / 1e6 + 2 * 0.0015, 6);
    const list = await handleMatterView(CALLER, {}, ctx.deps);
    expect(list.matters![0]).toMatchObject({ contacts: ['Carlos Ruiz'], meeting: null });
  });
});

describe('matterSpeak (demo only)', () => {
  it('is off unless MATTERS_NATURAL_VOICE, and counts the characters spoken on the matter', async () => {
    const ctx = await activeMatter();
    await expect(handleMatterSpeak(CALLER, { text: 'Hello', language: 'en' }, ctx.deps)).rejects.toMatchObject({ details: { reason: 'not_configured' } });
    const speech = jest.fn(async () => Buffer.from('mp3-bytes'));
    const deps = { ...ctx.deps, naturalVoice: true, speech };
    const spoken = await handleMatterSpeak(CALLER, { text: 'Carlos has not replied yet.', language: 'en', matterId: ctx.matterId }, deps);
    expect(spoken).toEqual({ audioBase64: Buffer.from('mp3-bytes').toString('base64'), chars: 27, estCostUsd: expect.any(Number) });
    expect(speech).toHaveBeenCalledWith('Carlos has not replied yet.', 'en');
    expect((await matter(ctx))!.usage.speechChars).toBe(27);
  });
});

describe('client test (Dec 2, Francisco): "Puede ser el próximo viernes a las 12 del día" books Friday at 12', () => {
  // NOW is Thu 2026-11-12, 10:00 Madrid; "el próximo viernes" reads Fri 13 or Fri 20
  const FRI_NOON = { start: '2026-11-13T11:00:00.000Z', end: '2026-11-13T11:30:00.000Z' };
  const SAID = 'Puede ser el próximo viernes a las 12 del día';

  it('reads the clock times people write, in Spanish and English', () => {
    expect(readMeetingTimes('a las 12 del día')).toEqual(['12:00']);
    expect(readMeetingTimes('a las 12')).toEqual(['12:00']);
    expect(readMeetingTimes('al mediodía')).toEqual(['12:00']);
    expect(readMeetingTimes('Friday at noon')).toEqual(['12:00']);
    expect(readMeetingTimes('a las 4 de la tarde')).toEqual(['16:00']);
    expect(readMeetingTimes('a las 4 y media de la tarde')).toEqual(['16:30']);
    expect(readMeetingTimes('mañana a las 10 de la mañana')).toEqual(['10:00']);
    expect(readMeetingTimes('a la una')).toEqual(['13:00']);
    expect(readMeetingTimes('el lunes a las 9')).toEqual(['09:00']);
    expect(readMeetingTimes('at 3')).toEqual(['15:00']);
    expect(readMeetingTimes('at 7 in the evening')).toEqual(['19:00']);
    // what was read before stays the same, and is never read twice
    expect(readMeetingTimes('a las 16:00')).toEqual(['16:00']);
    expect(readMeetingTimes('at 10:30')).toEqual(['10:30']);
    expect(readMeetingTimes('Friday at 3 pm')).toEqual(['15:00']);
    // two times, or none, say nothing exact
    expect(readMeetingTimes('a las 4 o a las 5 de la tarde')).toHaveLength(2);
    expect(readMeetingTimes('any morning next week')).toEqual([]);
    expect(readMeetingTimes('we are 3 people')).toEqual([]);
  });

  it('"next Friday" keeps the one reading inside the plan; with both inside, nothing is guessed', () => {
    const pick = (to: string) => resolvePick({ words: 'el próximo viernes a las 12 del día', choice: null, offered: [], emailAt: NOW.toISOString(), zone: ZONE, durationMinutes: 30, within: { from: '2026-11-12', to } });
    expect(pick('2026-11-16')).toEqual(FRI_NOON);
    expect(pick('2026-11-30')).toBeNull();
    // without the plan's days, as before: two readings, nothing
    expect(resolvePick({ words: 'next Friday at noon', choice: null, offered: [], emailAt: NOW.toISOString(), zone: ZONE, durationMinutes: 30 })).toBeNull();
  });

  it('read as a request for times, a day with a clock time is still booked, never answered with a list', async () => {
    const ctx = await activeMatter({ autoSchedule: true }, { ends_at: '2026-11-16T18:00' });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const id = await reply(ctx, `${SAID}\n\nGracias`);
    // the read Francisco got: asks_for_times with only the day as time words
    await read(ctx, id, assess({ intent: 'asks_for_times', time_words: 'el próximo viernes', quote: SAID }));
    const doc = (await matter(ctx))!;
    expect(doc.booking).toMatchObject({ start: FRI_NOON.start, end: FRI_NOON.end, by: 'auto' });
    expect(ctx.store.eventTypes('u1', ctx.matterId)).not.toContain('times_offered');
    expect(ctx.store.eventTypes('u1', ctx.matterId)).toContain('meeting_booked');
    expect(ctx.sender.sent.at(-1)!.text).toContain('The meeting is confirmed');
  });

  it('read as a proposed time, the same words book it too; a busy Friday becomes a card, not a list', async () => {
    const ctx = await activeMatter({ autoSchedule: true }, { ends_at: '2026-11-16T18:00' });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const id = await reply(ctx, SAID);
    await read(ctx, id, assess({ intent: 'picks_time', time_words: SAID, quote: SAID }));
    expect((await matter(ctx))!.booking).toMatchObject({ start: FRI_NOON.start });

    const busy = await activeMatter({ autoSchedule: true }, { ends_at: '2026-11-16T18:00' });
    busy.calendar.add(FRI_NOON.start, 30);
    busy.clock.now = new Date(NOW.getTime() + HOUR);
    const second = await reply(busy, SAID);
    await read(busy, second, assess({ intent: 'asks_for_times', time_words: 'el próximo viernes', quote: SAID }));
    expect((await matter(busy))!.booking).toBeNull();
    expect(pending(busy).map((c) => [c.kind, c.reason])).toEqual([['time_proposal', 'slot_busy']]);
    expect(busy.store.eventTypes('u1', busy.matterId)).not.toContain('times_offered');
  });

  it('the rules tell the read that a suggested day and time is a proposed time', async () => {
    const ctx = await activeMatter({ autoSchedule: true });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const id = await reply(ctx, SAID);
    await read(ctx, id, assess({ intent: 'picks_time', time_words: SAID, quote: SAID }));
    const prompt = JSON.stringify(ctx.llm.requests.at(-1)!);
    expect(prompt).toContain('A day with a clock time is ALWAYS picks_time');
    expect(prompt).toContain('Puede ser el próximo viernes a las 12 del día');
  });
});

describe('client test (Dec 2, Francisco): dates and the time zone in the email language', () => {
  it('a Spanish email never says "December 4"; an English one never says "4 de diciembre"', () => {
    expect(localDates('coordinar una reunión antes del viernes, December 4.', 'es')).toBe('coordinar una reunión antes del viernes, 4 de diciembre.');
    expect(localDates('Nos vemos el Friday, Dec 4th.', 'es')).toBe('Nos vemos el viernes, 4 de diciembre.');
    expect(localDates('Friday, December 4 works.', 'es')).toBe('Viernes, 4 de diciembre works.');
    expect(localDates('el 4 of December', 'es')).toBe('el 4 de diciembre');
    expect(localDates('See you on viernes 4 de diciembre.', 'en')).toBe('See you on Friday, December 4.');
    // a name, or "may", is never touched
    expect(localDates('Hello Domingo, you may reply on Friday.', 'en')).toBe('Hello Domingo, you may reply on Friday.');
    expect(localDates('Hola Domingo, el viernes 4 de diciembre.', 'es')).toBe('Hola Domingo, el viernes 4 de diciembre.');
  });

  it('the time zone is its city, in the email language', () => {
    expect(zoneLabel('America/Mexico_City', 'es')).toBe('Ciudad de México');
    expect(zoneLabel('America/Mexico_City', 'en')).toBe('Mexico City');
    expect(zoneLabel('America/Argentina/Buenos_Aires', 'es')).toBe('Buenos Aires');
    expect(zoneLabel('UTC', 'en')).toBe('UTC');
    const text = offerTimesText({ contactName: 'Vicente', ownerName: 'Francisco Maldonado', slots: [{ start: '2026-12-04T15:00:00.000Z', end: '2026-12-04T15:30:00.000Z' }], durationMinutes: 30, timeZone: 'America/Mexico_City', language: 'es' });
    expect(text).toContain('(hora de Ciudad de México)');
    expect(text).not.toContain('America/Mexico_City');
  });
});

describe("Francisco's request of December 2, replayed from its stored data", () => {
  // the stored request: Mexico City, "Hasta este viernes" (ends Fri Dec 4, 23:59), automatic
  // booking; Vicente's reply came at 17:40 UTC and was read as picks_time. The old reader saw no
  // clock time in "a las 12 del día" and two Fridays in "el próximo viernes", so it offered ONE
  // time (Fri 9:00) instead of booking Friday at 12:00.
  const MX = 'America/Mexico_City';
  const SAID = 'Puede ser el próximo viernes a las 12 del día';
  const FRI_NOON_MX = { start: '2026-12-04T18:00:00.000Z', end: '2026-12-04T18:30:00.000Z' };

  async function franciscoMatter() {
    const clock = { now: new Date('2026-12-02T17:38:14.000Z') };
    let seq = 0;
    const calendar = new FakeCalendar();
    const ctx = makeDeps({ now: () => clock.now, random: () => `r${++seq}`, meetings: calendar, prices: { inPerM: 0.4, outPerM: 1.6 }, autoSchedule: true });
    ctx.llm.queue.push(
      proposal({
        title: 'Reunión con Vicente',
        goal: 'Organizar una reunión con Vicente antes de este viernes, es decir, antes del viernes, December 4.',
        may_ask: ['confirmar disponibilidad para una reunión', 'proponer horarios disponibles'],
        ends_at: '2026-12-04T23:59',
        email_language: 'es',
        first_email: { subject: 'Reunión con Vicente', text: 'Hola Carlos,\n\nTe escribo en nombre de Francisco Maldonado para coordinar una reunión antes del viernes, December 4. ¿Podrías compartir tu disponibilidad para estos días?\n\nSaludos,' },
      }),
    );
    const draft = await handleMatterDraft(CALLER, { text: 'Organiza una reunión con Carlos\ncarlos@example.com\nHasta este viernes', source: 'text', language: 'es', timeZone: MX }, ctx.deps);
    await handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps);
    clock.now = new Date('2026-12-02T17:40:07.000Z');
    return { ...ctx, clock, calendar, draft, matterId: draft.matterId };
  }

  it('the plan and the first email say the date in Spanish, and the zone as a city', async () => {
    const ctx = await franciscoMatter();
    const doc = (await matter(ctx))!;
    expect(doc.mandate!.goal).toContain('antes del viernes, 4 de diciembre');
    expect(doc.firstEmail!.text).toContain('antes del viernes, 4 de diciembre');
    expect(ctx.sender.sent[0]!.text).not.toContain('December');
    expect(doc.readBack).toContain('(hora de Ciudad de México)');
    expect(doc.readBack).not.toContain('America/Mexico_City');
  });

  it.each([
    ['the whole sentence as time words', SAID],
    ['only the day as time words', 'el próximo viernes'],
  ])('Vicente\'s reply books Friday at 12:00 (%s)', async (_label, words) => {
    const ctx = await franciscoMatter();
    const id = await reply(ctx, `${SAID}\n\nGracias`);
    await read(ctx, id, assess({ intent: 'picks_time', time_words: words, quote: SAID }));
    const doc = (await matter(ctx))!;
    expect(doc.booking).toMatchObject({ start: FRI_NOON_MX.start, end: FRI_NOON_MX.end, by: 'auto' });
    expect(ctx.store.eventTypes('u1', ctx.matterId)).not.toContain('times_offered');
    const confirmation = ctx.sender.sent.at(-1)!.text;
    expect(confirmation).toContain('La reunión queda confirmada');
    expect(confirmation).toContain('(hora de Ciudad de México)');
  });

  it('"el próximo viernes" without a time offers a choice of times that Friday, not one', async () => {
    const ctx = await franciscoMatter();
    const id = await reply(ctx, 'Puede ser el próximo viernes');
    await read(ctx, id, assess({ intent: 'picks_time', time_words: 'el próximo viernes', quote: 'Puede ser el próximo viernes' }));
    const offered = (await matter(ctx))!.offeredSlots;
    expect(offered).toHaveLength(3);
    expect(offered.every((slot) => slot.start.startsWith('2026-12-04'))).toBe(true);
  });
});

describe('Francisco\'s requests of November 29 and December 1: a plain yes to the proposed time books it', () => {
  // the plan proposed one time ("hoy a las 6:00 pm", "el lunes a las 10"); the contact answered
  // "Confirmo" and "Francisco estoy de acuerdo", read as nothing_to_do and goal_reached: no meeting
  const SIX = { start: '2026-11-12T17:00:00.000Z', end: '2026-11-12T17:30:00.000Z' };
  const atSix = { meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-12T18:00', end: '2026-11-12T18:30' }] } };

  it('isPlainYes: agreeing words, no refusal, no day or time of its own', () => {
    const day = '2026-11-12';
    for (const yes of ['Confirmo', 'Francisco estoy de acuerdo\n\nSaludos', 'Sí, perfecto, allí estaré.', 'Ok, see you then', 'Perfect, that works', 'Claro, no hay problema']) {
      expect([yes, isPlainYes(yes, day)]).toEqual([yes, true]);
    }
    for (const no of ['Gracias', 'No puedo, lo siento', 'Unfortunately I cannot make it', 'Ok, but Tuesday is better', 'Perfecto, pero mejor a las 7', 'Si puedes, llámame', 'Thanks!']) {
      expect([no, isPlainYes(no, day)]).toEqual([no, false]);
    }
    // only the new text counts, not what it quotes
    expect(isPlainYes('Confirmo\n\nEl mié, 2 dic escribió:\n> el martes a las 10', day)).toBe(true);
  });

  it.each([
    ['Confirmo', 'nothing_to_do'],
    ['Francisco estoy de acuerdo\n\nSaludos', 'goal_reached'],
  ])('"%s" read as %s books the proposed time and confirms it', async (said, intent) => {
    const ctx = await activeMatter({ autoSchedule: true }, atSix);
    expect((await matter(ctx))!.offeredSlots).toEqual([SIX]);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const id = await reply(ctx, said);
    await read(ctx, id, assess({ intent }));
    const doc = (await matter(ctx))!;
    expect(doc.booking).toMatchObject({ start: SIX.start, end: SIX.end, by: 'auto' });
    expect(doc.status).toBe('active');
    expect(ctx.sender.sent.at(-1)!.text).toContain('The meeting is confirmed');
  });

  it('"Gracias", a refusal, or a yes with nothing proposed books nothing', async () => {
    for (const said of ['Gracias', 'No puedo, lo siento']) {
      const ctx = await activeMatter({ autoSchedule: true }, atSix);
      ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
      const id = await reply(ctx, said);
      await read(ctx, id, assess({ intent: 'nothing_to_do' }));
      expect((await matter(ctx))!.booking).toBeNull();
    }
    const open = await activeMatter({ autoSchedule: true });
    open.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    const id = await reply(open, 'Confirmo');
    await read(open, id, assess({ intent: 'nothing_to_do' }));
    expect((await matter(open))!.booking).toBeNull();
  });
});

describe("Dusko's test of December 3, replayed: \"tomorrow at 5 PM, and availability next week\"", () => {
  // the stored request: Dubai (UTC+4), drafted at 00:19 on Friday Dec 4, so "tomorrow at 5 PM" is
  // Saturday Dec 5, 17:00 (13:00 UTC); the plan ends Fri Dec 11, 23:59. The old plan held ONLY that
  // time, so "What about next Monday?" got the Saturday time again, with "no free time then".
  const DUBAI = 'Asia/Dubai';
  const SAT_FIVE = { start: '2026-12-05T13:00:00.000Z', end: '2026-12-05T13:30:00.000Z' };
  const WITH_WEEK = 'Arrange a meeting with Sven at carlos@example.com tomorrow at 5 PM, and ask his availability for next week.';
  const ONLY_TIME = 'Arrange a meeting with Sven at carlos@example.com tomorrow at 5 PM.';
  const SAID = 'I will not be available tomorrow.\nWhat about next Monday?';

  async function duskoMatter(request: string) {
    const clock = { now: new Date('2026-12-03T20:19:19.000Z') };
    let seq = 0;
    const calendar = new FakeCalendar();
    const ctx = makeDeps({ now: () => clock.now, random: () => `r${++seq}`, meetings: calendar, prices: { inPerM: 0.4, outPerM: 1.6 }, autoSchedule: true });
    ctx.llm.queue.push(
      proposal({
        title: 'Meeting with Sven',
        contacts: [{ name: 'Sven', email: 'carlos@example.com' }],
        goal: 'Arrange a meeting with Sven for tomorrow at 5 PM, and ask for availability for the next week if needed.',
        may_ask: ['confirm whether tomorrow at 5 PM works', 'share availability for next week'],
        meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-12-05T17:00', end: '2026-12-05T17:30' }] },
        ends_at: '2026-12-11T23:59',
        first_email: {
          subject: 'Meeting tomorrow at 5 PM',
          text: 'Hi Sven,\n\nI am writing on behalf of Test to arrange a meeting tomorrow at 5 PM. Please let us know if that works for you, and share your availability for next week as well.\n\nBest,',
        },
      }),
    );
    const draft = await handleMatterDraft(CALLER, { text: request, source: 'text', language: 'en', timeZone: DUBAI }, ctx.deps);
    await handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps);
    clock.now = new Date('2026-12-03T20:24:06.000Z');
    return { ...ctx, clock, calendar, draft, matterId: draft.matterId };
  }

  it('the plan keeps the exact time AND allows the working days until the end date', async () => {
    const ctx = await duskoMatter(WITH_WEEK);
    const doc = (await matter(ctx))!;
    expect(doc.mandate!.meeting!.windows).toEqual([SAT_FIVE, { start: '2026-12-03T20:00:00.000Z', end: '2026-12-11T19:59:00.000Z' }]);
    // the exact time is still the proposed one, so a plain yes books it
    expect(doc.offeredSlots).toEqual([SAT_FIVE]);
  });

  it('the first email names the proposed day, time and zone, before the closing', async () => {
    const ctx = await duskoMatter(WITH_WEEK);
    const text = ctx.sender.sent[0]!.text;
    expect(text).toContain('arrange a meeting tomorrow at 5 PM.');
    expect(text).toContain('share your availability for next week as well.\n\nProposed time: Sat, Dec 5, 5:00 PM to 5:30 PM (Dubai time).\n\nBest,');
  });

  it('"What about next Monday?" after turning tomorrow down: free times on Monday, never Saturday again', async () => {
    const ctx = await duskoMatter(WITH_WEEK);
    const id = await reply(ctx, SAID);
    await read(ctx, id, assess({ intent: 'picks_time', time_words: 'next Monday', quote: SAID }));
    const offeredNow = (await matter(ctx))!.offeredSlots;
    expect(offeredNow).toHaveLength(3);
    // Monday Dec 7, inside working hours (9:00 to 18:00 Dubai = 05:00 to 14:00 UTC)
    expect(offeredNow.every((slot) => slot.start.startsWith('2026-12-07') && slot.start >= '2026-12-07T05:00' && slot.end <= '2026-12-07T14:00:00.000Z')).toBe(true);
    const sent = ctx.sender.sent.at(-1)!.text;
    expect(sent).toContain('These times work for');
    expect(sent).not.toContain('no free time');
    expect(sent).not.toContain('Sat, Dec 5');
  });

  it('with the old plan (only Saturday at 5 PM), Monday is outside it: a card, and nothing is sent', async () => {
    const ctx = await duskoMatter(ONLY_TIME);
    expect((await matter(ctx))!.mandate!.meeting!.windows).toEqual([SAT_FIVE]);
    const id = await reply(ctx, SAID);
    await read(ctx, id, assess({ intent: 'picks_time', time_words: 'next Monday', quote: SAID }));
    expect(ctx.sender.sent).toHaveLength(1);
    // the card names the day it understood
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'outside_windows', quote: SAID, day: '2026-12-07' })]);
  });

  it('a time offered before is never offered again, and a turned-down day not either', async () => {
    const ctx = await duskoMatter(WITH_WEEK);
    const id = await reply(ctx, 'Tomorrow does not work. When else are you free?');
    await read(ctx, id, assess({ intent: 'asks_for_times', quote: 'When else are you free?' }));
    const offeredNow = (await matter(ctx))!.offeredSlots;
    expect(offeredNow.length).toBeGreaterThan(0);
    expect(offeredNow.some((slot) => slot.start.startsWith('2026-12-05'))).toBe(false);
  });

  it('asksOtherTimes and withProposedTime', () => {
    expect(asksOtherTimes(WITH_WEEK)).toBe(true);
    expect(asksOtherTimes('Reunión mañana a las 5 y pregunta su disponibilidad la próxima semana')).toBe(true);
    expect(asksOtherTimes(ONLY_TIME)).toBe(false);
    expect(asksOtherTimes('Ask if he is available tomorrow at 5 PM')).toBe(false);
    const es = withProposedTime('Hola Sven,\n\nTe escribo para una reunión mañana a las 5.\n\nSaludos,', [SAT_FIVE], DUBAI, 'es');
    expect(es).toContain('Hora propuesta: sáb, 5 dic, 17:00 a 17:30 (hora de Dubái).\n\nSaludos,');
    // already there: kept once
    expect(withProposedTime(es, [SAT_FIVE], DUBAI, 'es')).toBe(es);
    expect(withProposedTime('Hi', [], DUBAI, 'en')).toBe('Hi');
  });
});

describe("Dusko's test of December 3, replayed: \"Yes, it works for me.\" after Move", () => {
  const SAT_FIVE = { start: '2026-11-14T16:00:00.000Z', end: '2026-11-14T16:30:00.000Z' };
  const atFive = { meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-14T17:00', end: '2026-11-14T17:30' }] } };

  async function bookedMatter() {
    const ctx = await activeMatter({ autoSchedule: true }, atFive);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await read(ctx, await reply(ctx, 'Confirmo'), assess({ intent: 'nothing_to_do' }));
    expect((await matter(ctx))!.booking).toMatchObject({ start: SAT_FIVE.start });
    ctx.clock.now = new Date(NOW.getTime() + 3 * HOUR);
    return ctx;
  }

  it.each(['picks_time', 'goal_reached', 'nothing_to_do'])('a plain yes read as %s: nothing to do, no card, no email', async (intent) => {
    const ctx = await bookedMatter();
    const sentBefore = ctx.sender.sent.length;
    const cardsBefore = pending(ctx).length;
    const outcome = await read(ctx, await reply(ctx, 'Yes, it works for me.'), assess({ intent, quote: 'Yes, it works for me.', time_words: intent === 'picks_time' ? 'Yes, it works for me.' : null }));
    expect(outcome).toBe('nothing_to_do');
    expect(ctx.sender.sent).toHaveLength(sentBefore);
    expect(pending(ctx)).toHaveLength(cardsBefore);
    expect(pending(ctx).some((c) => c.kind === 'time_proposal')).toBe(false);
  });

  it('naming the booked time itself is a confirmation too', async () => {
    const ctx = await bookedMatter();
    const said = 'Saturday November 14 at 17:00 works for me.';
    await read(ctx, await reply(ctx, said), assess({ intent: 'picks_time', quote: said, time_words: 'Saturday November 14 at 17:00' }));
    expect(pending(ctx).some((c) => c.kind === 'time_proposal')).toBe(false);
  });

  it('another time after the booking still asks the owner', async () => {
    const ctx = await bookedMatter();
    const said = 'Actually, can we do Monday November 16 at 10:00 instead?';
    await read(ctx, await reply(ctx, said), assess({ intent: 'picks_time', quote: said, time_words: 'Monday November 16 at 10:00' }));
    expect(pending(ctx).some((c) => c.kind === 'time_proposal')).toBe(true);
  });
});

describe("the user's test of December 3, replayed: 'What about Tomorrow?' when tomorrow is a day off", () => {
  // the stored request: Dubai, drafted at 02:06 on Friday Dec 4 local; the plan is "next week" as one
  // whole-day window (Fri Dec 4 to Thu Dec 10). Sven's "What about Tomorrow?" is Saturday Dec 5 there,
  // not a working day: it was a card ("outside the times you allowed"); now the nearest free times
  // go out by themselves, and the email says Test does not meet on Saturday
  const DUBAI = 'Asia/Dubai';

  async function nextWeekMatter() {
    const clock = { now: new Date('2026-12-03T22:06:41.000Z') };
    let seq = 0;
    const calendar = new FakeCalendar();
    const ctx = makeDeps({ now: () => clock.now, random: () => `r${++seq}`, meetings: calendar, prices: { inPerM: 0.4, outPerM: 1.6 }, autoSchedule: true });
    ctx.llm.queue.push(
      proposal({
        title: 'Next meeting',
        contacts: [{ name: 'Sven', email: 'carlos@example.com' }],
        goal: 'Arrange the next meeting with Sven for one week.',
        may_ask: ["Sven's availability for next week"],
        meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-12-04T00:00', end: '2026-12-10T23:59' }] },
        ends_at: '2026-12-11T23:59',
        first_email: { subject: 'Meeting next week', text: 'Hi Sven,\n\nI am writing on behalf of Test to arrange the next meeting. Could you share your availability for next week?\n\nBest,' },
      }),
    );
    const draft = await handleMatterDraft(CALLER, { text: 'Arrange the next meeting with Sven at carlos@example.com for one week', source: 'text', language: 'en', timeZone: DUBAI }, ctx.deps);
    await handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps);
    clock.now = new Date('2026-12-03T22:07:35.000Z');
    return { ...ctx, clock, calendar, draft, matterId: draft.matterId };
  }

  it("'Tomorrow' counts from the sender's own day when the email says where their clock is: Friday, not Saturday", async () => {
    // the real case: the owner's phone was on Dubai time (already Friday there), the contact
    // wrote on Thursday afternoon (UTC-8). Their tomorrow is Friday, a working day
    const ctx = await nextWeekMatter();
    const id = await reply(ctx, 'What about Tomorrow?', TRUSTED, { Date: 'Thu, 3 Dec 2026 14:07:35 -0800' });
    await read(ctx, id, assess({ intent: 'picks_time', quote: 'What about Tomorrow?', time_words: 'Tomorrow' }));
    expect(pending(ctx)).toEqual([]);
    const offeredNow = (await matter(ctx))!.offeredSlots;
    expect(offeredNow).toHaveLength(3);
    expect(offeredNow.every((slot) => slot.start.startsWith('2026-12-04'))).toBe(true);
    expect(ctx.sender.sent.at(-1)!.text).toContain('These times work for');
  });

  it("without that, tomorrow is the owner's Saturday, a day off: the nearest working-day times go out, and the email names the day off", async () => {
    const ctx = await nextWeekMatter();
    // "+0000" says nothing about where the sender is: the owner's zone decides
    const id = await reply(ctx, 'What about Tomorrow?', TRUSTED, { Date: 'Thu, 3 Dec 2026 22:07:35 +0000' });
    await read(ctx, id, assess({ intent: 'picks_time', quote: 'What about Tomorrow?', time_words: 'Tomorrow' }));
    expect(pending(ctx)).toEqual([]);
    const offeredNow = (await matter(ctx))!.offeredSlots;
    expect(offeredNow).toHaveLength(3);
    // never the weekend (Sat Dec 5, Sun Dec 6)
    expect(offeredNow.some((slot) => slot.start.startsWith('2026-12-05') || slot.start.startsWith('2026-12-06'))).toBe(false);
    const sent = ctx.sender.sent.at(-1)!.text;
    expect(sent).toContain('does not have meetings on Sat, Dec 5, so these are the nearest free times for a 30 minute meeting (Dubai time):');
    expect(sent).not.toContain('no free time');
  });

  it('says it in Spanish too, and with one time in the singular', () => {
    const slot = { start: '2026-12-07T05:00:00.000Z', end: '2026-12-07T05:30:00.000Z' };
    const es = offerTimesText({ contactName: 'Sven', ownerName: 'Test', slots: [slot], durationMinutes: 30, timeZone: DUBAI, language: 'es', nearest: true, closed: { day: '2026-12-05' } });
    expect(es).toContain('Gracias. Test no tiene reuniones el sáb, 5 dic, así que esta es la hora libre más cercana para una reunión de 30 minutos (hora de Dubái):');
    const en = offerTimesText({ contactName: 'Sven', ownerName: '', slots: [slot, slot], durationMinutes: 30, timeZone: DUBAI, language: 'en', nearest: true, closed: { day: null } });
    expect(en).toContain('Thank you. There are no meetings on those days, so these are the nearest free times');
  });
});

describe("the user's test of December 3, replayed: 'What about next Monday?' said on a Friday", () => {
  // Dubai, drafted at 02:29 on Friday Dec 4 local: "tomorrow at 5 PM, and availability over the next
  // two weeks". Sven: "What about next Monday?". It offered Mon Dec 7 AND Mon Dec 14, one time each.
  const DUBAI = 'Asia/Dubai';
  const SAID = 'Tomorrow is not available for me.\nWhat about next Monday?';

  async function twoWeeksMatter() {
    const clock = { now: new Date('2026-12-03T22:29:57.000Z') };
    let seq = 0;
    const calendar = new FakeCalendar();
    const ctx = makeDeps({ now: () => clock.now, random: () => `r${++seq}`, meetings: calendar, prices: { inPerM: 0.4, outPerM: 1.6 }, autoSchedule: true });
    ctx.llm.queue.push(
      proposal({
        title: 'Meeting with Sven',
        contacts: [{ name: 'Sven', email: 'carlos@example.com' }],
        goal: 'Confirm the meeting for Saturday, December 5 at 5 PM, or find another time in the next two weeks.',
        may_ask: ['confirm the meeting for Saturday at 5 PM', 'availability over the next two weeks'],
        meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-12-05T17:00', end: '2026-12-05T17:30' }] },
        ends_at: '2026-12-18T23:59',
      }),
    );
    const draft = await handleMatterDraft(CALLER, { text: 'Meeting with Sven at carlos@example.com tomorrow at 5 PM, and ask his availability over the next two weeks', source: 'text', language: 'en', timeZone: DUBAI }, ctx.deps);
    await handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps);
    clock.now = new Date('2026-12-03T22:31:22.000Z');
    return { ...ctx, clock, calendar, draft, matterId: draft.matterId };
  }

  it('three times on the coming Monday (Dec 7), none on Dec 14', async () => {
    const ctx = await twoWeeksMatter();
    await read(ctx, await reply(ctx, SAID), assess({ intent: 'picks_time', quote: SAID, time_words: 'next Monday' }));
    const offeredNow = (await matter(ctx))!.offeredSlots;
    expect(offeredNow).toHaveLength(3);
    expect(offeredNow.every((slot) => slot.start.startsWith('2026-12-07'))).toBe(true);
    expect(ctx.sender.sent.at(-1)!.text).not.toContain('Dec 14');
  });

  it('two named days still get three times in all', () => {
    const fromMs = Date.parse('2026-11-12T10:00:00.000Z');
    const toMs = Date.parse('2026-11-30T17:00:00.000Z');
    const allowed = allowedRanges(meeting30, ZONE, fromMs, toMs);
    const result = offerSlots({ busy: [], allowed, durationMinutes: 30, zone: ZONE, count: 3, range: { dates: ['2026-11-17', '2026-11-18'], part: null }, fromMs, toMs });
    expect(result.slots).toHaveLength(3);
    expect(result.slots.filter((slot) => slot.start.startsWith('2026-11-17'))).toHaveLength(2);
  });
});
