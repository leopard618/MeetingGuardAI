/**
 * Audit of December 3: every conversation of the audit list (C:/deliver/A4-A7-Audit-2026-12-03.md,
 * sections A, B and C), replayed end to end on the in-memory fakes. Each one did the wrong thing
 * before: a declined time was booked, a false "no free time" went out, a reply that needed the
 * owner was dropped. The rule they pin down is in replies.ts planScheduling.
 */
import { handleInboundEmail, handleMatterCancel, handleMatterConfirm, handleMatterDraft, type MatterDeps } from '../../src/matters/handlers';
import { EmailSendError } from '../../src/matters/email';
import { handleMatterSetStatus } from '../../src/matters/manage';
import { type EmailAuth } from '../../src/matters/model';
import { READ_STALE_MS } from '../../src/matters/model';
import { bookSlot, handleInboundRead, handleMatterDecide, handleMatterView, runMatterTick } from '../../src/matters/replies';
import { asksOtherTimes } from '../../src/matters/draft';
import { handleMatterMove } from '../../src/matters/write';
import { CALLER, DOMAIN, FakeCalendar, NOW, REQUEST, inboundPayload, makeDeps, proposal } from './mattersFakes';

jest.mock('firebase-functions/logger', () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const TRUSTED: EmailAuth = { verdict: 'trusted', fromAligned: true, spf: 'pass', arcTrusted: false, reason: null };
const HOUR = 3_600_000;
const ZONE = 'Europe/Madrid';
const DUBAI = 'Asia/Dubai';

type Ctx = Awaited<ReturnType<typeof activeMatter>>;

/** A confirmed matter with a 30 minute meeting, first email out at NOW (Thu 2026-11-12, 10:00 Madrid). */
async function activeMatter(overrides: Partial<MatterDeps> = {}, proposalOverrides: Record<string, unknown> = {}, options: { now?: Date; zone?: string; text?: string } = {}) {
  const clock = { now: options.now ?? NOW };
  let seq = 0;
  const calendar = new FakeCalendar();
  const ctx = makeDeps({ now: () => clock.now, random: () => `r${++seq}`, meetings: calendar, prices: { inPerM: 0.4, outPerM: 1.6 }, autoSchedule: true, ...overrides });
  ctx.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00', ...proposalOverrides }));
  const draft = await handleMatterDraft(CALLER, { text: options.text ?? REQUEST, source: 'text', language: 'en', timeZone: options.zone ?? ZONE }, ctx.deps);
  await handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps);
  return { ...ctx, clock, calendar, draft, matterId: draft.matterId };
}

let providerSeq = 0;
async function reply(ctx: Ctx, text: string, overrides: Record<string, unknown> = {}) {
  providerSeq += 1;
  await handleInboundEmail(inboundPayload({ MessageID: `audit-${providerSeq}`, StrippedTextReply: text, TextBody: text, ...overrides }), {
    store: ctx.store,
    now: ctx.deps.now,
    domain: DOMAIN,
    markerTtlDays: 7,
    checkSender: async () => TRUSTED,
  });
  return ctx.store.lastAddedId!;
}

const assess = (overrides: Record<string, unknown> = {}) => ({ intent: 'picks_time', reason: 'none', quote: null, reply: null, commitments: [], time_words: null, offered_choice: null, ...overrides });

/** The contact writes `text`, and the model answers with `answer` (by default: picks_time, the whole text as the quote). */
async function says(ctx: Ctx, text: string, answer: Record<string, unknown> = {}, emailOverrides: Record<string, unknown> = {}) {
  const id = await reply(ctx, text, emailOverrides);
  ctx.llm.queue.push(assess({ quote: text, ...answer }));
  return handleInboundRead({ uid: 'u1', matterId: ctx.matterId, messageId: id }, ctx.deps);
}

const matter = async (ctx: Ctx) => (await ctx.store.getMatter('u1', ctx.matterId))!;
const pending = (ctx: Ctx) => ctx.store.cardList('u1', ctx.matterId).filter((c) => c.status === 'pending');
const reasons = (ctx: Ctx) => pending(ctx).map((c) => c.reason);
const lastEmail = (ctx: Ctx) => ctx.sender.sent.at(-1)!.text;
const starts = async (ctx: Ctx) => (await matter(ctx)).offeredSlots.map((slot) => slot.start);

// Thursday 2026-11-12, Madrid (UTC+1). The offer made at 11:00 local: Thu 15:00, Fri 9:00, Mon 9:00.
const SLOT_THU = { start: '2026-11-12T14:00:00.000Z', end: '2026-11-12T14:30:00.000Z' };
const SLOT_FRI = { start: '2026-11-13T08:00:00.000Z', end: '2026-11-13T08:30:00.000Z' };
const SLOT_MON = { start: '2026-11-16T08:00:00.000Z', end: '2026-11-16T08:30:00.000Z' };

/** Three times offered and sent (at 11:00 Madrid); then the clock moves on an hour. */
async function offered(ctx: Ctx) {
  ctx.clock.now = new Date(NOW.getTime() + HOUR);
  await says(ctx, 'When would suit Ana for a call?', { intent: 'asks_for_times' });
  expect(await starts(ctx)).toEqual([SLOT_THU.start, SLOT_FRI.start, SLOT_MON.start]);
  ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
}

/** A meeting booked for Friday 9:00 (the second offered time). */
async function booked(ctx: Ctx) {
  await offered(ctx);
  await says(ctx, 'The second one works.', { time_words: 'The second one', offered_choice: 2 });
  expect((await matter(ctx)).booking).toMatchObject({ start: SLOT_FRI.start });
  ctx.calendar.add(SLOT_FRI.start, 30);
  ctx.clock.now = new Date(NOW.getTime() + 3 * HOUR);
}

/** The plan proposes one exact time: today at 6 pm (17:00 UTC). */
const atSix = { meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-12T18:00', end: '2026-11-12T18:30' }] } };
const SIX = '2026-11-12T17:00:00.000Z';

/** Dusko's request: Dubai, written at 00:19 on Friday Dec 4 local; "tomorrow at 5 PM" is Sat Dec 5, 17:00 (13:00 UTC), and next week is open too. */
async function dubaiMatter(text = 'Arrange a meeting with Sven at carlos@example.com tomorrow at 5 PM, and ask his availability for next week.', endsAt = '2026-12-11T23:59') {
  const ctx = await activeMatter(
    {},
    { title: 'Meeting with Sven', contacts: [{ name: 'Sven', email: 'carlos@example.com' }], meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-12-05T17:00', end: '2026-12-05T17:30' }] }, ends_at: endsAt },
    { now: new Date('2026-12-03T20:19:19.000Z'), zone: DUBAI, text },
  );
  ctx.clock.now = new Date('2026-12-03T20:24:06.000Z');
  return ctx;
}
const SAT_FIVE = '2026-12-05T13:00:00.000Z';

describe('A. a booked meeting: the assistant changes nothing by itself, and hides nothing', () => {
  it('a plain yes needs nothing; a yes with a "but", a question, or a pick of a new time reaches the owner', async () => {
    const ctx = await activeMatter();
    await booked(ctx);
    const emails = ctx.sender.sent.length;
    expect(await says(ctx, 'Yes, it works for me.')).toBe('nothing_to_do');
    expect(pending(ctx)).toEqual([]);

    await says(ctx, 'Yes, but can we make it 30 minutes later?', { time_words: '30 minutes later' });
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'booked_change', quote: 'Yes, but can we make it 30 minutes later?' })]);

    await says(ctx, 'Sure, what times do you have?', { intent: 'asks_for_times' });
    expect(reasons(ctx)).toEqual(['booked_change']);

    await says(ctx, 'The second one works for me.', { time_words: 'The second one', offered_choice: 2 });
    expect(reasons(ctx)).toEqual(['booked_change']);

    // nothing was offered, moved or sent on the way
    expect(ctx.sender.sent).toHaveLength(emails);
    expect((await matter(ctx)).booking).toMatchObject({ start: SLOT_FRI.start });
    expect(ctx.store.meetings.size).toBe(1);
  });

  it('a yes with a question that the model cannot place is a card, not silence', async () => {
    const ctx = await activeMatter();
    await booked(ctx);
    await says(ctx, 'Yes. Where will it be?', { intent: 'unclear' });
    expect(pending(ctx).map((c) => c.kind)).toEqual(['unclear']);
  });

  it('naming the booked time while cancelling it is a card; naming it to agree needs nothing', async () => {
    const ctx = await activeMatter();
    await booked(ctx);
    await says(ctx, 'Friday at 9 no longer works for me, can we reschedule?', { intent: 'asks_for_times' });
    expect(reasons(ctx)).toEqual(['booked_change']);
    // also when the model calls it "nothing to do"
    const other = await activeMatter();
    await booked(other);
    await says(other, 'Sorry, Friday at 9 is not possible for me any more.', { intent: 'nothing_to_do' });
    expect(reasons(other)).toEqual(['booked_change']);
    const fine = await activeMatter();
    await booked(fine);
    await says(fine, 'Great, see you on Friday November 13 at 9:00.', { time_words: 'Friday November 13 at 9:00' });
    expect(pending(fine)).toEqual([]);
  });

  it('a new time they ask for is a card with it; approving moves the meeting and tells them', async () => {
    const ctx = await activeMatter();
    await booked(ctx);
    await says(ctx, 'Can we do Monday November 16 at 10:00 instead?', { time_words: 'Monday November 16 at 10:00' });
    const [card] = pending(ctx);
    expect(card).toMatchObject({ kind: 'time_proposal', reason: 'booked_change', slot: { start: '2026-11-16T09:00:00.000Z', end: '2026-11-16T09:30:00.000Z' } });
    const emails = ctx.sender.sent.length;
    await expect(handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve' }, ctx.deps)).resolves.toMatchObject({ status: 'approved' });
    expect((await matter(ctx)).booking).toMatchObject({ start: '2026-11-16T09:00:00.000Z' });
    expect(ctx.store.meetings.size).toBe(1);
    expect(ctx.sender.sent).toHaveLength(emails + 1);
    expect(lastEmail(ctx)).toContain('The meeting is moved: it is now Mon, Nov 16, 10:00 AM to 10:30 AM (Madrid time), instead of Fri, Nov 13, 9:00 AM to 9:30 AM.');
    expect(pending(ctx)).toEqual([]);
  });

  it('a second meeting is never booked next to the first', async () => {
    const ctx = await activeMatter();
    await booked(ctx);
    await expect(bookSlot({ uid: 'u1', matterId: ctx.matterId, slot: SLOT_MON, by: 'owner', contactEmail: 'carlos@example.com', deps: ctx.deps })).resolves.toBe('other_booked');
    await expect(bookSlot({ uid: 'u1', matterId: ctx.matterId, slot: SLOT_FRI, by: 'owner', contactEmail: 'carlos@example.com', deps: ctx.deps })).resolves.toBe('already');
    expect(ctx.store.meetings.size).toBe(1);
  });
});

describe('A. times on the table, and what the reply turns down', () => {
  it('"I can\'t do 9. Friday afternoon works.": free times on Friday afternoon, never "no free time"', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, "I can't do 9. Friday afternoon works.", { time_words: 'Friday afternoon' });
    const now = await starts(ctx);
    expect(now.length).toBeGreaterThan(0);
    expect(now.every((start) => start.startsWith('2026-11-13') && start >= '2026-11-13T11:00:00.000Z')).toBe(true);
    expect(lastEmail(ctx)).not.toContain('no free time');
    expect((await matter(ctx)).booking).toBeNull();
  });

  it('a day that holds one offered time, accepted, is that time: "Not Monday, but Friday works", "Monday works for me."', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'Not Monday, but Friday works', { time_words: 'Friday' });
    expect((await matter(ctx)).booking).toMatchObject({ start: SLOT_FRI.start, by: 'auto' });
    const other = await activeMatter();
    await offered(other);
    await says(other, 'Monday works for me.', { time_words: 'Monday' });
    expect((await matter(other)).booking).toMatchObject({ start: SLOT_MON.start });
  });

  it('"None of those work for me." gets three other times, none of the three on the table', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'None of those work for me.', { intent: 'asks_for_times' });
    const now = await starts(ctx);
    expect(now.length).toBe(3);
    expect(now.some((start) => [SLOT_THU.start, SLOT_FRI.start, SLOT_MON.start].includes(start))).toBe(false);
    expect((await matter(ctx)).booking).toBeNull();
  });

  it('"Is there another time on Monday?" gets Monday, with nothing false in the email', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'Is there another time on Monday?', { intent: 'asks_for_times', time_words: 'Monday' });
    expect((await starts(ctx)).every((start) => start.startsWith('2026-11-16'))).toBe(true);
    expect(lastEmail(ctx)).toContain('These times work for');
  });

  it('the day the plan proposed, accepted, is booked ("Saturday works for me.")', async () => {
    const ctx = await dubaiMatter();
    await says(ctx, 'Saturday works for me.', { time_words: 'Saturday' });
    expect((await matter(ctx)).booking).toMatchObject({ start: SAT_FIVE });
    expect(lastEmail(ctx)).toContain('The meeting is confirmed: Sat, Dec 5, 5:00 PM to 5:30 PM (Dubai time).');
  });

  it('"What about Saturday morning?" when the plan proposed Saturday at 5 PM never says the owner does not meet on Saturday', async () => {
    const ctx = await dubaiMatter();
    await says(ctx, 'What about Saturday morning?', { time_words: 'Saturday morning' });
    expect(lastEmail(ctx)).not.toContain('does not have meetings');
    expect(lastEmail(ctx)).toContain('no free time then');
    expect(await starts(ctx)).toContain(SAT_FIVE);
  });

  it('"next Monday" is the coming Monday whichever words the model marks', async () => {
    const said = 'Tomorrow is not available for me.\nWhat about next Monday?';
    const answers: Record<string, unknown>[] = [
      { time_words: 'next Monday', quote: 'What about next Monday?' },
      { time_words: null, quote: said },
      { intent: 'asks_for_times', time_words: null, quote: said },
      // it marks the whole reply as what they want, or as what they turn down: the words keep their own direction
      { time_words: said, quote: said },
      { time_words: 'next Monday', declined_words: said, quote: said },
      { time_words: said, declined_words: 'Tomorrow', quote: said },
    ];
    for (const answer of answers) {
      const ctx = await dubaiMatter('Meeting with Sven at carlos@example.com tomorrow at 5 PM, and ask his availability over the next two weeks', '2026-12-18T23:59');
      await says(ctx, said, answer);
      const now = await starts(ctx);
      expect([answer, now.length, now.every((start) => start.startsWith('2026-12-07'))]).toEqual([answer, 3, true]);
    }
  });

  it('two days named outright are never booked for them: both times are offered', async () => {
    const ctx = await dubaiMatter('Meeting with Sven at carlos@example.com tomorrow at 5 PM, and ask his availability over the next two weeks', '2026-12-18T23:59');
    await says(ctx, 'I can do December 7 or December 14 at 10:00.', { time_words: 'December 7 or December 14 at 10:00' });
    expect((await matter(ctx)).booking).toBeNull();
    expect(await starts(ctx)).toEqual(['2026-12-07T06:00:00.000Z', '2026-12-14T06:00:00.000Z']);
  });

  it('"today" late in the day, or a part of the day the plan leaves out: the nearest free times, said as they are', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date('2026-11-12T15:30:00.000Z'); // Thu 16:30 Madrid
    await says(ctx, 'Can we do it today?', { time_words: 'today' });
    expect(pending(ctx)).toEqual([]);
    expect(lastEmail(ctx)).toContain('no free time then');

    const afternoon = await activeMatter({}, { meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-13T14:00', end: '2026-11-13T18:00' }] } });
    afternoon.clock.now = new Date(NOW.getTime() + HOUR);
    await says(afternoon, 'Tomorrow morning would be better for me.', { time_words: 'Tomorrow morning' });
    expect(pending(afternoon)).toEqual([]);
    expect(lastEmail(afternoon)).toContain('no free time then');
    expect((await starts(afternoon)).every((start) => start.startsWith('2026-11-13') && start >= '2026-11-13T13:00:00.000Z')).toBe(true);
  });

  it('a day the plan leaves out is a card that names the day, and the view sends the day to the apps', async () => {
    const ctx = await activeMatter({}, { meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-13T14:00', end: '2026-11-13T18:00' }] } });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await says(ctx, 'What about Monday?', { time_words: 'Monday' });
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'outside_windows', day: '2026-11-16', slot: null })]);
    const view = await handleMatterView(CALLER, { matterId: ctx.matterId }, ctx.deps);
    expect(view.page!.approvals[0]).toMatchObject({ reason: 'outside_windows', day: '2026-11-16' });
    expect(ctx.sender.sent).toHaveLength(1);
  });
});

describe('A. the plan is as wide as the owner said', () => {
  it('only words that ask the contact for other times widen it', () => {
    for (const text of ['Meeting tomorrow at 5 PM, and ask his availability next week', 'Reunión mañana a las 5 y pregunta su disponibilidad la próxima semana', 'Invite him tomorrow at 10, or another day if he cannot']) {
      expect([text, asksOtherTimes(text)]).toEqual([text, true]);
    }
    for (const text of [
      'Invite Vicente to meet tomorrow at 10 am, and follow up until next week',
      'Meet Carlos on Friday at 4 pm; I need the proposal before next week',
      'Invita a Vicente a reunirse mañana a las 10, haz seguimiento hasta la próxima semana',
      'Schedule a 30 minute call with Carlos next week, Tuesday at 10 am',
      'Do not offer other times',
      'Ask Carlos for his availability tomorrow at 5 pm',
    ]) {
      expect([text, asksOtherTimes(text)]).toEqual([text, false]);
    }
  });

  it('a deadline word keeps the plan to its exact time; another time then needs the owner', async () => {
    const ctx = await dubaiMatter('Invite Sven at carlos@example.com to meet tomorrow at 5 PM, and follow up until next week');
    expect((await matter(ctx)).mandate!.meeting!.windows).toEqual([{ start: SAT_FIVE, end: '2026-12-05T13:30:00.000Z' }]);
    await says(ctx, 'Monday December 7 at 10:00 would be better.', { time_words: 'Monday December 7 at 10:00' });
    expect((await matter(ctx)).booking).toBeNull();
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'outside_windows', slot: expect.objectContaining({ start: '2026-12-07T06:00:00.000Z' }) })]);
  });

  it('a long window of whole days still works after its first month', async () => {
    const ctx = await activeMatter({}, { meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-12T00:00', end: '2027-01-29T23:59' }] }, ends_at: '2027-01-29T23:59' });
    ctx.clock.now = new Date('2027-01-11T09:00:00.000Z');
    await says(ctx, 'When are you free?', { intent: 'asks_for_times' });
    expect((await starts(ctx)).length).toBe(3);
  });
});

describe('B. a time the contact turns down is never booked', () => {
  it('"Friday at 9 is too early for me, anything later?": later on Friday, nothing booked', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'Friday at 9 is too early for me, anything later?', { intent: 'asks_for_times' });
    expect((await matter(ctx)).booking).toBeNull();
    const now = await starts(ctx);
    expect(now.length).toBeGreaterThan(0);
    expect(now.every((start) => start.startsWith('2026-11-13') && start > SLOT_FRI.start)).toBe(true);
  });

  it('"No puedo el lunes a las 9, ¿me propone otras horas?": other times, never Monday at 9', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'No puedo el lunes a las 9, ¿me propone otras horas?', { intent: 'asks_for_times' });
    expect((await matter(ctx)).booking).toBeNull();
    const now = await starts(ctx);
    expect(now.length).toBeGreaterThan(0);
    expect(now).not.toContain(SLOT_MON.start);
  });

  it('with ONE proposed time, a reply the code cannot read as a yes never books it', async () => {
    for (const [said, words] of [
      ["I can't do today at 6 pm, could you propose other times?", null],
      ['How about the 15th instead?', 'the 15th'],
      ['Could we do it a bit later?', 'a bit later'],
      ['Mejor la semana siguiente', 'la semana siguiente'],
      ['No, that does not work for me.', null],
    ] as const) {
      const ctx = await activeMatter({}, atSix);
      expect(await starts(ctx)).toEqual([SIX]);
      ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
      await says(ctx, said, { time_words: words });
      // the plan allows only that one time, so the owner decides: a card, and no email to the contact
      expect([said, (await matter(ctx)).booking, pending(ctx).length, ctx.sender.sent.length]).toEqual([said, null, 1, 1]);
      expect(pending(ctx)[0]!.kind).toBe('time_proposal');
    }
  });

  it('when the plan has no other time, the card says so and shows their words (never "your calendar has no free time")', async () => {
    const ctx = await activeMatter({}, atSix);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await says(ctx, 'Could we do it a bit later?', { time_words: 'a bit later' });
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'outside_windows', quote: 'Could we do it a bit later?', slot: null })]);
  });

  it('"Can we do 7 pm instead?" with one time on the table: a card with 7 pm that day, never booked by itself', async () => {
    const ctx = await activeMatter({}, atSix);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await says(ctx, 'Can we do 7 pm instead?', { time_words: '7 pm' });
    expect((await matter(ctx)).booking).toBeNull();
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', slot: { start: '2026-11-12T18:00:00.000Z', end: '2026-11-12T18:30:00.000Z' } })]);
    // a plan with room that day (only Thursday evening) still asks first: the day was not said
    const wide = await activeMatter({}, { meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-12T17:00', end: '2026-11-12T20:00' }] } });
    wide.clock.now = new Date(NOW.getTime() + HOUR);
    await says(wide, 'When would suit Ana?', { intent: 'asks_for_times' });
    const table = await starts(wide);
    expect(table.length).toBeGreaterThan(0);
    expect(table.every((start) => start.startsWith('2026-11-12'))).toBe(true);
    expect(table).not.toContain('2026-11-12T18:00:00.000Z');
    await says(wide, 'Can we do 7 pm instead?', { time_words: '7 pm' });
    expect((await matter(wide)).booking).toBeNull();
    expect(pending(wide)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'ask_before_booking', slot: { start: '2026-11-12T18:00:00.000Z', end: '2026-11-12T18:30:00.000Z' } })]);
  });

  it('after a booking, "Can we do 11 am instead?" is a card with 11 am on the booked day', async () => {
    const ctx = await activeMatter();
    await booked(ctx);
    await says(ctx, 'Can we do 11 am instead?', { time_words: '11 am' });
    expect(pending(ctx)).toEqual([expect.objectContaining({ reason: 'booked_change', slot: { start: '2026-11-13T10:00:00.000Z', end: '2026-11-13T10:30:00.000Z' } })]);
    expect((await matter(ctx)).booking).toMatchObject({ start: SLOT_FRI.start });
  });

  it('the plain yes still books it', async () => {
    const ctx = await activeMatter({}, atSix);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await says(ctx, 'Confirmo', { intent: 'nothing_to_do', quote: null });
    expect((await matter(ctx)).booking).toMatchObject({ start: SIX, by: 'auto' });
  });
});

describe('B. days and clock times are read as they are written', () => {
  const freshMatter = async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    return ctx;
  };

  it.each([
    ['el martes 24 a las 10', '2026-11-24T09:00:00.000Z'],
    ['Tuesday the 24th at 10 am', '2026-11-24T09:00:00.000Z'],
    ['How about Tuesday at 3:30?', '2026-11-17T14:30:00.000Z'],
    ['el martes a las 5:00 de la tarde', '2026-11-17T16:00:00.000Z'],
    ['el martes a las 17,30', '2026-11-17T16:30:00.000Z'],
    ['Tuesday at 10 works for me.', '2026-11-17T09:00:00.000Z'],
  ])('"%s" is booked at the time it says', async (said, start) => {
    const ctx = await freshMatter();
    await says(ctx, said, { time_words: said.replace(/[.?]$/, '') });
    expect((await matter(ctx)).booking).toMatchObject({ start, by: 'auto' });
  });

  it('a limit, a range or an excluded time is never booked: free times inside it', async () => {
    const before = await freshMatter();
    await says(before, 'I am free Tuesday before 3 pm', { time_words: 'Tuesday before 3 pm' });
    expect((await matter(before)).booking).toBeNull();
    expect((await matter(before)).offeredSlots.every((slot) => slot.start.startsWith('2026-11-17') && slot.end <= '2026-11-17T14:00:00.000Z')).toBe(true);
    expect((await starts(before)).length).toBeGreaterThan(0);

    const hasta = await freshMatter();
    await says(hasta, 'el martes hasta las 3 pm', { time_words: 'el martes hasta las 3 pm' });
    expect((await matter(hasta)).booking).toBeNull();
    expect((await starts(hasta)).length).toBeGreaterThan(0);
    expect((await matter(hasta)).offeredSlots.every((slot) => slot.start.startsWith('2026-11-17') && slot.end <= '2026-11-17T14:00:00.000Z')).toBe(true);

    const range = await freshMatter();
    await says(range, 'Tuesday 2-4 pm', { time_words: 'Tuesday 2-4 pm' });
    expect((await matter(range)).booking).toBeNull();
    expect((await matter(range)).offeredSlots.every((slot) => slot.start >= '2026-11-17T13:00:00.000Z' && slot.end <= '2026-11-17T15:00:00.000Z')).toBe(true);
    expect((await starts(range)).length).toBeGreaterThan(0);

    const not = await freshMatter();
    await says(not, 'Tuesday, but not at 10', { time_words: 'Tuesday' });
    expect((await matter(not)).booking).toBeNull();
    const offeredNow = await starts(not);
    expect(offeredNow.length).toBe(3);
    expect(offeredNow.every((start) => start.startsWith('2026-11-17') && start !== '2026-11-17T09:00:00.000Z')).toBe(true);
  });

  it('what is left out is never offered: "except Wednesday", "I can\'t do mornings.", "Not Monday. Any other day next week?"', async () => {
    const except = await freshMatter();
    await says(except, 'Any day except Wednesday', { intent: 'asks_for_times', time_words: 'Any day except Wednesday' });
    expect((await starts(except)).some((start) => start.startsWith('2026-11-18'))).toBe(false);
    expect((await starts(except)).length).toBe(3);

    const mornings = await freshMatter();
    await says(mornings, "I can't do mornings.", { intent: 'asks_for_times' });
    expect((await starts(mornings)).length).toBe(3);
    expect((await starts(mornings)).every((start) => start.slice(11, 16) >= '11:00')).toBe(true);

    const week = await freshMatter();
    await says(week, 'Not Monday. Any other day next week?', { intent: 'asks_for_times', time_words: 'next week' });
    const now = await starts(week);
    expect(now.length).toBe(3);
    expect(now.every((start) => start > '2026-11-17' && start < '2026-11-23')).toBe(true);
  });

  it('a time said with a doubt, or one the model reads differently, is a card with the time, never a booking', async () => {
    const maybe = await freshMatter();
    await says(maybe, 'Tuesday at 10 may work for me', { time_words: 'Tuesday at 10' });
    expect((await matter(maybe)).booking).toBeNull();
    expect(pending(maybe)).toEqual([expect.objectContaining({ reason: 'ask_before_booking', slot: expect.objectContaining({ start: '2026-11-17T09:00:00.000Z' }) })]);

    // the model reads 5:20 pm, the code cannot read "y 20 pasadas": they do not agree
    const differs = await freshMatter();
    await says(differs, 'Tuesday at 5 works', { time_words: 'Tuesday at 5', proposed_time: { weekday: 'tue', day: null, hour: 17, minute: 20 } });
    expect((await matter(differs)).booking).toBeNull();
    expect(reasons(differs)).toEqual(['ask_before_booking']);

    // the model says there is no single time
    const none = await freshMatter();
    await says(none, 'Tuesday at 5 works', { time_words: 'Tuesday at 5', proposed_time: null });
    expect((await matter(none)).booking).toBeNull();

    // both agree: booked
    const agree = await freshMatter();
    await says(agree, 'Tuesday at 5 works', { time_words: 'Tuesday at 5', proposed_time: { weekday: 'tue', day: 17, hour: 17, minute: 0 } });
    expect((await matter(agree)).booking).toMatchObject({ start: '2026-11-17T16:00:00.000Z' });
  });

  it('a time in another time zone is the owner\'s to read', async () => {
    const ctx = await freshMatter();
    await says(ctx, 'Monday at 10 am CET works for me', { time_words: 'Monday at 10 am CET' });
    expect((await matter(ctx)).booking).toBeNull();
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'other_zone', slot: null })]);
  });
});

describe('B. the owner\'s own time, old cards and a late yes', () => {
  it('"today at 6 pm" written at 3 pm and confirmed at 3:30 is booked: the lead time is for times the assistant picks', async () => {
    const ctx = await activeMatter({}, atSix, { now: new Date('2026-11-12T14:00:00.000Z') });
    ctx.clock.now = new Date('2026-11-12T14:30:00.000Z');
    await says(ctx, 'Confirmo', { intent: 'nothing_to_do', quote: null });
    expect((await matter(ctx)).booking).toMatchObject({ start: SIX, by: 'auto' });
    expect(pending(ctx)).toEqual([]);
  });

  it('a time the assistant offered stays bookable until it starts', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    ctx.clock.now = new Date('2026-11-12T12:30:00.000Z'); // 13:30 Madrid: the first offered time is 90 minutes away
    await says(ctx, 'The first one works.', { time_words: 'The first one', offered_choice: 1 });
    expect((await matter(ctx)).booking).toMatchObject({ start: SLOT_THU.start });
  });

  it('a time they proposed before does not stay as a card once another one is booked', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await says(ctx, 'Can we do Saturday November 14 at 20:00?', { time_words: 'Saturday November 14 at 20:00' });
    expect(reasons(ctx)).toEqual(['outside_windows']);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await says(ctx, 'Actually, Monday November 16 at 10:00 is better.', { time_words: 'Monday November 16 at 10:00' });
    expect((await matter(ctx)).booking).toMatchObject({ start: '2026-11-16T09:00:00.000Z' });
    expect(pending(ctx)).toEqual([]);
    expect((await matter(ctx)).pendingApprovals).toBe(0);
  });

  it('a yes that comes after the proposed time has passed gets new times, and the email says why', async () => {
    const ctx = await dubaiMatter();
    ctx.clock.now = new Date('2026-12-06T08:00:00.000Z'); // Sunday: Saturday 5 PM is over
    await says(ctx, 'Yes, that works for me.', { intent: 'goal_reached' });
    expect((await matter(ctx)).booking).toBeNull();
    expect(pending(ctx)).toEqual([]);
    expect(lastEmail(ctx)).toContain('That time has already passed, so these are the nearest free times');
    expect((await starts(ctx)).length).toBe(3);
  });
});

describe('C. nothing gets lost', () => {
  it('a reply whose send is refused comes back as a card, its send is given back, and it can be sent again', async () => {
    const ctx = await activeMatter({ autoSchedule: false });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await says(ctx, 'When would suit Ana for a call?', { intent: 'asks_for_times' });
    const [card] = pending(ctx);
    expect(card).toMatchObject({ kind: 'reply_draft' });
    const day = NOW.toISOString().slice(0, 10);
    const sendsBefore = ctx.store.sends.get(`u1/${day}`) ?? 0;
    ctx.sender.failWith = new EmailSendError('rejected', 300);
    await expect(handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve', draftHash: card!.draftHash! }, ctx.deps)).resolves.toMatchObject({ outcome: 'failed' });
    expect(pending(ctx)).toEqual([expect.objectContaining({ id: card!.id, sendOutcome: 'failed', sendState: 'failed' })]);
    expect((await matter(ctx)).pendingApprovals).toBe(1);
    expect(ctx.store.sends.get(`u1/${day}`) ?? 0).toBe(sendsBefore);
    const view = await handleMatterView(CALLER, { matterId: ctx.matterId }, ctx.deps);
    expect(view.page!.approvals.map((c) => [c.id, c.sendOutcome])).toEqual([[card!.id, 'failed']]);

    ctx.sender.failWith = null;
    await expect(handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve', draftHash: card!.draftHash! }, ctx.deps)).resolves.toMatchObject({ outcome: 'sent' });
    expect(pending(ctx)).toEqual([]);
    expect(ctx.sender.sent).toHaveLength(2);
  });

  it('an automatic reply that is refused is not lost either: a card "could not be sent"', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    ctx.sender.failWith = new EmailSendError('rejected', 300);
    await says(ctx, 'When would suit Ana for a call?', { intent: 'asks_for_times' });
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'reply_draft', reason: 'send_failed', auto: false, sendOutcome: 'failed' })]);
    expect((await matter(ctx)).pendingApprovals).toBe(1);
    expect(ctx.store.eventTypes('u1', ctx.matterId)).toEqual(expect.arrayContaining(['email_failed', 'approval_requested']));
  });

  it('the owner\'s "the meeting moved" email survives a new email of the contact', async () => {
    const ctx = await activeMatter();
    await booked(ctx);
    await handleMatterMove(CALLER, { matterId: ctx.matterId, start: '2026-11-17T10:00:00.000Z' }, ctx.deps);
    expect(reasons(ctx)).toEqual(['meeting_moved']);
    await says(ctx, 'Thanks, by the way, I will bring the contract draft.', { intent: 'nothing_to_do' });
    expect(reasons(ctx)).toEqual(['meeting_moved']);
  });

  it('"Mark as done" ends a running request, and an ended or cancelled request keeps no card waiting', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await says(ctx, 'Can we do Saturday November 14 at 20:00?', { time_words: 'Saturday November 14 at 20:00' });
    expect(pending(ctx)).toHaveLength(1);
    await expect(handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'finish' }, ctx.deps)).resolves.toEqual({ matterId: ctx.matterId, status: 'done' });
    expect(await matter(ctx)).toMatchObject({ status: 'done', stopReason: 'goal_reached', pendingApprovals: 0 });
    expect(pending(ctx)).toEqual([]);

    const cancelled = await activeMatter();
    cancelled.clock.now = new Date(NOW.getTime() + HOUR);
    await says(cancelled, 'Can we do Saturday November 14 at 20:00?', { time_words: 'Saturday November 14 at 20:00' });
    await handleMatterCancel(CALLER, { matterId: cancelled.matterId }, cancelled.deps);
    expect(pending(cancelled)).toEqual([]);
    expect((await matter(cancelled)).pendingApprovals).toBe(0);
  });
});

describe('C. replies are never left unread, and never read twice', () => {
  const intake = (ctx: Ctx) => ({ store: ctx.store, now: ctx.deps.now, domain: DOMAIN, markerTtlDays: 7, checkSender: async () => TRUSTED });

  it('a reply that arrives while the request is paused is read after Resume', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'pause' }, ctx.deps);
    const id = await reply(ctx, 'Tuesday at 10 works for me.');
    expect(await ctx.store.getMessage('u1', ctx.matterId, id)).toMatchObject({ readState: 'skipped', readOutcome: 'paused' });
    expect(ctx.store.readQueue.size).toBe(0);
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR);
    await handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'resume' }, ctx.deps);
    expect(await ctx.store.getMessage('u1', ctx.matterId, id)).toMatchObject({ readState: 'none', readOutcome: null });
    // matterTick's next run reads it
    ctx.llm.queue.push(assess({ quote: 'Tuesday at 10 works for me.', time_words: 'Tuesday at 10' }));
    await expect(runMatterTick(ctx.deps)).resolves.toMatchObject({ reads: 1 });
    expect((await matter(ctx)).booking).toMatchObject({ start: '2026-11-17T09:00:00.000Z', by: 'auto' });
    expect(ctx.store.readQueue.size).toBe(0);
  });

  it('after Resume nothing is read again when the owner already wrote to them after that reply, or when it was read before', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await says(ctx, 'When would suit Ana for a call?', { intent: 'asks_for_times' });
    // the reply was read and answered (the offer is our last email); then a pause and a resume
    await handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'pause' }, ctx.deps);
    await handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'resume' }, ctx.deps);
    expect(ctx.store.readQueue.size).toBe(0);
    const calls = ctx.llm.requests.length;
    await runMatterTick(ctx.deps);
    expect(ctx.llm.requests).toHaveLength(calls);
  });

  it('a reply is on the read queue from the moment it is stored: matterTick reads it when the trigger never ran', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const id = await reply(ctx, 'When would suit Ana for a call?');
    expect([...ctx.store.readQueue.values()]).toEqual([expect.objectContaining({ messageId: id, attempts: 0 })]);
    ctx.clock.now = new Date(NOW.getTime() + HOUR + READ_STALE_MS + 60_000);
    ctx.llm.queue.push(assess({ intent: 'asks_for_times', quote: 'When would suit Ana for a call?' }));
    await expect(runMatterTick(ctx.deps)).resolves.toMatchObject({ reads: 1 });
    expect(await ctx.store.getMessage('u1', ctx.matterId, id)).toMatchObject({ readState: 'done' });
    expect(ctx.store.readQueue.size).toBe(0);
    expect(lastEmail(ctx)).toContain('These times work for');
  });

  it('the same email delivered again under another provider id is stored, read and answered once', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    const headers = [{ Name: 'Message-ID', Value: '<the-same-1@mail.example>' }];
    const email = (providerId: string) => inboundPayload({ MessageID: providerId, Headers: headers, StrippedTextReply: 'Monday at 10 works.', TextBody: 'Monday at 10 works.' });
    await expect(handleInboundEmail(email('again-1'), intake(ctx))).resolves.toBe('stored');
    await expect(handleInboundEmail(email('again-2'), intake(ctx))).resolves.toBe('duplicate');
    expect((await ctx.store.listMessages('u1', ctx.matterId, 30)).filter((m) => m.direction === 'inbound')).toHaveLength(1);
    // another email of theirs is stored as usual
    await expect(handleInboundEmail(inboundPayload({ MessageID: 'again-3', Headers: [{ Name: 'Message-ID', Value: '<another-2@mail.example>' }] }), intake(ctx))).resolves.toBe('stored');
  });

  it('an account taken off the tester list is stopped in the background too; back on it, the reply is read', async () => {
    let allowed = true;
    const ctx = await activeMatter({ allowed: () => allowed });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    allowed = false;
    const id = await reply(ctx, 'Tuesday at 10 works for me.');
    const calls = ctx.llm.requests.length;
    await expect(handleInboundRead({ uid: 'u1', matterId: ctx.matterId, messageId: id }, ctx.deps)).resolves.toBe('deferred');
    expect(ctx.llm.requests).toHaveLength(calls);
    expect([(await matter(ctx)).booking, pending(ctx).length, ctx.sender.sent.length]).toEqual([null, 0, 1]);
    // looked at again an hour later, not on every tick
    ctx.clock.now = new Date(NOW.getTime() + HOUR + 20 * 60_000);
    await expect(runMatterTick(ctx.deps)).resolves.toMatchObject({ reads: 0 });
    allowed = true;
    ctx.clock.now = new Date(NOW.getTime() + 2 * HOUR + 60_000);
    ctx.llm.queue.push(assess({ quote: 'Tuesday at 10 works for me.', time_words: 'Tuesday at 10' }));
    await expect(runMatterTick(ctx.deps)).resolves.toMatchObject({ reads: 1 });
    expect((await matter(ctx)).booking).toMatchObject({ start: '2026-11-17T09:00:00.000Z' });
  });

  it('no follow-up goes out for an account off the tester list; the end date still closes the request', async () => {
    let allowed = true;
    const ctx = await activeMatter({ allowed: () => allowed });
    allowed = false;
    ctx.clock.now = new Date('2026-11-16T08:05:00.000Z'); // Monday morning: the follow-up is due
    await expect(runMatterTick(ctx.deps)).resolves.toMatchObject({ followUps: 0 });
    expect(ctx.sender.sent).toHaveLength(1);
    allowed = true;
    ctx.clock.now = new Date('2026-11-16T09:10:00.000Z');
    await expect(runMatterTick(ctx.deps)).resolves.toMatchObject({ followUps: 1 });
    allowed = false;
    ctx.clock.now = new Date('2026-11-30T17:05:00.000Z');
    await expect(runMatterTick(ctx.deps)).resolves.toMatchObject({ ended: 1 });
    expect(await matter(ctx)).toMatchObject({ status: 'done', stopReason: 'ended' });
  });
});

describe('C. emails that do not go out', () => {
  it('a follow-up that is clearly refused uses no allowance and waits as ONE card the owner can send', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date('2026-11-16T08:05:00.000Z');
    ctx.sender.failWith = new EmailSendError('mailbox', null);
    await runMatterTick(ctx.deps);
    expect(ctx.store.sends.get('u1/2026-11-16') ?? 0).toBe(0);
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'reply_draft', reason: 'send_failed', sendOutcome: 'failed' })]);
    expect(pending(ctx)[0]!.draft!.text).toContain('I am following up on my email below about "Updated proposal"');
    expect((await matter(ctx)).pendingApprovals).toBe(1);
    // not tried again every hour, and never a second card
    ctx.clock.now = new Date('2026-11-16T10:05:00.000Z');
    const attempts = ctx.sender.attempts;
    await runMatterTick(ctx.deps);
    expect([ctx.sender.attempts, pending(ctx).length]).toEqual([attempts, 1]);
    // the owner sends it once the mailbox works again
    ctx.sender.failWith = null;
    const [card] = pending(ctx);
    await expect(handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card!.id, action: 'approve', draftHash: card!.draftHash! }, ctx.deps)).resolves.toMatchObject({ outcome: 'sent' });
    expect(ctx.sender.sent).toHaveLength(2);
    expect(pending(ctx)).toEqual([]);
  });

  it('that card goes out of date when the contact writes', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date('2026-11-16T08:05:00.000Z');
    ctx.sender.failWith = new EmailSendError('mailbox', null);
    await runMatterTick(ctx.deps);
    expect(reasons(ctx)).toEqual(['send_failed']);
    ctx.sender.failWith = null;
    await says(ctx, 'Sorry for the delay, I will send it this week.', { intent: 'nothing_to_do' });
    expect(pending(ctx)).toEqual([]);
  });

  it('a follow-up the provider slows down is tried again an hour later, and its send is given back', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date('2026-11-16T08:05:00.000Z');
    ctx.sender.failWith = new EmailSendError('rate_limited', 429);
    await runMatterTick(ctx.deps);
    expect([ctx.store.sends.get('u1/2026-11-16') ?? 0, pending(ctx).length]).toEqual([0, 0]);
    ctx.sender.failWith = null;
    ctx.clock.now = new Date('2026-11-16T09:10:00.000Z');
    await expect(runMatterTick(ctx.deps)).resolves.toMatchObject({ followUps: 1 });
    expect(ctx.sender.sent).toHaveLength(2);
  });

  it('a first email that is clearly refused does not use the month\'s emails; sending it again counts it once', async () => {
    const ctx = makeDeps({ monthly: { matters: 20, emails: 100, voiceMinutes: 30 } });
    ctx.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00' }));
    const draft = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    ctx.sender.failWith = new EmailSendError('rejected', 300);
    await expect(handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps)).resolves.toMatchObject({ outcome: 'failed' });
    expect(ctx.store.monthly.get('u1/2026-11')).toMatchObject({ matters: 1, emails: 0 });
    ctx.sender.failWith = null;
    await expect(handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps)).resolves.toMatchObject({ outcome: 'sent' });
    expect(ctx.store.monthly.get('u1/2026-11')).toMatchObject({ matters: 1, emails: 1 });
  });

  it('a first email whose send could not be confirmed keeps its end date, and counts as sent once the contact answers it', async () => {
    const clock = { now: NOW };
    let seq = 0;
    const calendar = new FakeCalendar();
    const made = makeDeps({ now: () => clock.now, random: () => `r${++seq}`, meetings: calendar, prices: { inPerM: 0.4, outPerM: 1.6 }, autoSchedule: true });
    made.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00' }));
    const draft = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, made.deps);
    made.sender.failWith = new EmailSendError('timeout', null);
    await expect(handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, made.deps)).resolves.toMatchObject({ outcome: 'unknown' });
    const ctx: Ctx = { ...made, clock, calendar, draft, matterId: draft.matterId };
    // the end date is scheduled, so the request closes then whatever happened to that email
    expect(ctx.store.schedules.get(ctx.matterId)!.nextActionAt).toBe(new Date(Date.parse((await matter(ctx)).mandate!.endsAt)).toISOString());
    expect(await matter(ctx)).toMatchObject({ firstSendState: 'unknown', firstSentAt: null });
    ctx.sender.failWith = null;
    clock.now = new Date(NOW.getTime() + HOUR);
    // the contact answers: only that email carried this address, so it did go out, and they get their answer
    await says(ctx, 'When would suit Ana for a call?', { intent: 'asks_for_times' });
    expect(await matter(ctx)).toMatchObject({ firstSendState: 'sent', firstSentAt: NOW.toISOString() });
    expect(pending(ctx)).toEqual([]);
    expect(lastEmail(ctx)).toContain('These times work for');
  });

  it('a first email that was clearly refused is not taken as sent because somebody writes to the address', async () => {
    const made = makeDeps({});
    made.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00' }));
    const draft = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, made.deps);
    made.sender.failWith = new EmailSendError('rejected', 300);
    await handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, made.deps);
    await handleInboundEmail(inboundPayload({ MessageID: 'refused-1' }), { store: made.store, now: made.deps.now, domain: DOMAIN, markerTtlDays: 7, checkSender: async () => TRUSTED });
    expect(await made.store.getMatter('u1', draft.matterId)).toMatchObject({ firstSendState: 'failed', firstSentAt: null });
  });
});

describe('C. what is kept, and for how long', () => {
  it('a draft nobody confirms or cancels is deleted after the retention period; one that was confirmed is not', async () => {
    const clock = { now: NOW };
    const ctx = makeDeps({ now: () => clock.now });
    ctx.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00' }));
    const abandoned = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    ctx.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00' }));
    const kept = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    await handleMatterConfirm(CALLER, { matterId: kept.matterId, draftHash: kept.draftHash }, ctx.deps);
    expect(ctx.store.retention.get(abandoned.matterId)).toEqual({ uid: 'u1', matterId: abandoned.matterId, endedAt: NOW.toISOString() });
    // day 89: nothing is due yet; the confirmed one ended meanwhile, so its emails are kept from that day on
    clock.now = new Date(NOW.getTime() + 89 * 86_400_000);
    await runMatterTick(ctx.deps);
    expect(await ctx.store.getMatter('u1', abandoned.matterId)).not.toBeNull();
    expect(ctx.store.retention.get(kept.matterId)).toMatchObject({ endedAt: clock.now.toISOString() });
    clock.now = new Date(NOW.getTime() + 91 * 86_400_000);
    await runMatterTick(ctx.deps);
    expect(await ctx.store.getMatter('u1', abandoned.matterId)).toBeNull();
    const still = (await ctx.store.getMatter('u1', kept.matterId))!;
    expect([still.status, still.purgedAt, still.firstEmail !== null]).toEqual(['done', null, true]);
    expect([...ctx.store.retention.keys()]).toEqual([kept.matterId]);
  });

  it('a draft that was revised waits the retention period again from its last change', async () => {
    const clock = { now: NOW };
    const ctx = makeDeps({ now: () => clock.now });
    ctx.llm.queue.push(proposal({ ends_at: '2027-06-30T18:00' }));
    const draft = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    // revised on day 80 (its last change)
    const revisedAt = new Date(NOW.getTime() + 80 * 86_400_000).toISOString();
    await ctx.store.updateMatter('u1', draft.matterId, () => ({ result: null, patch: { updatedAt: revisedAt } }));
    clock.now = new Date(NOW.getTime() + 91 * 86_400_000);
    await runMatterTick(ctx.deps);
    expect(await ctx.store.getMatter('u1', draft.matterId)).toMatchObject({ status: 'draft' });
    expect(ctx.store.retention.get(draft.matterId)).toMatchObject({ endedAt: revisedAt });
    clock.now = new Date(NOW.getTime() + 171 * 86_400_000);
    await runMatterTick(ctx.deps);
    expect(await ctx.store.getMatter('u1', draft.matterId)).toBeNull();
  });

  it('older drafts of the owner, written before drafts had a retention entry, go when they start a new request', async () => {
    const clock = { now: NOW };
    const ctx = makeDeps({ now: () => clock.now });
    ctx.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00' }));
    const old = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    ctx.store.retention.clear();
    clock.now = new Date(NOW.getTime() + 100 * 86_400_000);
    ctx.llm.queue.push(proposal({ ends_at: '2027-03-30T18:00' }));
    const fresh = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
    expect(await ctx.store.getMatter('u1', old.matterId)).toBeNull();
    expect(await ctx.store.getMatter('u1', fresh.matterId)).toMatchObject({ status: 'draft' });
  });
});

describe('B. the two readers must agree', () => {
  const freshMatter = async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    return ctx;
  };

  it('a day the code reads as turned down and the model marks as wanted is the owner\'s to read: nothing is offered or booked on it', async () => {
    const ctx = await freshMatter();
    await says(ctx, 'Tuesday is not a bad day for me.', { time_words: 'Tuesday' });
    expect((await matter(ctx)).booking).toBeNull();
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'unclear_time', quote: 'Tuesday is not a bad day for me.' })]);
    expect(ctx.sender.sent).toHaveLength(1);
  });

  it('with one offered time on that day, the card carries it: one tap books it', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'Monday is not bad for me.', { time_words: 'Monday' });
    expect((await matter(ctx)).booking).toBeNull();
    expect(pending(ctx)).toEqual([expect.objectContaining({ kind: 'time_proposal', reason: 'ask_before_booking', slot: SLOT_MON })]);
  });

  it('"I can\'t do Monday morning, but Monday afternoon works": Monday afternoon, whichever words the model marks', async () => {
    const said = "I can't do Monday morning, but Monday afternoon works";
    for (const answer of [{ time_words: 'Monday afternoon' }, { time_words: 'Monday afternoon', declined_words: 'Monday morning' }, { time_words: said }, { intent: 'asks_for_times', time_words: null }]) {
      const ctx = await freshMatter();
      await says(ctx, said, answer);
      const now = await starts(ctx);
      expect([answer, pending(ctx).length, now.length > 0, now.every((start) => start.startsWith('2026-11-16') && start >= '2026-11-16T11:00:00.000Z')]).toEqual([answer, 0, true, true]);
    }
  });

  it('a question that starts with the negative is a wish: "Couldn\'t we do Tuesday at 10 instead?" is booked', async () => {
    const ctx = await freshMatter();
    await says(ctx, "Couldn't we do Tuesday at 10 instead?", { time_words: 'Tuesday at 10' });
    expect((await matter(ctx)).booking).toMatchObject({ start: '2026-11-17T09:00:00.000Z', by: 'auto' });
  });

  it('"not before Monday" is Monday or later, never a refusal of Monday', async () => {
    const ctx = await freshMatter();
    await says(ctx, 'Not before Monday, please.', { intent: 'asks_for_times', time_words: 'Not before Monday' });
    const now = await starts(ctx);
    expect(now.length).toBe(3);
    expect(now[0]!.startsWith('2026-11-16')).toBe(true);
  });
});

describe('a refusal says why, so the apps can', () => {
  const approve = (ctx: Ctx, card: { id: string; draftHash?: string | null }) =>
    handleMatterDecide(CALLER, { matterId: ctx.matterId, target: 'approval', id: card.id, action: 'approve', ...(card.draftHash ? { draftHash: card.draftHash } : {}) }, ctx.deps);
  /** A card "They proposed Tuesday at 10: book it?" (the owner books: scheduling 'ask'). */
  const proposedCard = async () => {
    const ctx = await activeMatter({ autoSchedule: false });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await says(ctx, 'Tuesday at 10 works for me.', { time_words: 'Tuesday at 10' });
    const [card] = pending(ctx);
    expect(card).toMatchObject({ kind: 'time_proposal', reason: 'ask_before_booking', slot: { start: '2026-11-17T09:00:00.000Z' } });
    return { ctx, card: card! };
  };

  it('the time is no longer free', async () => {
    const { ctx, card } = await proposedCard();
    ctx.calendar.add('2026-11-17T09:00:00.000Z', 30);
    await expect(approve(ctx, card)).rejects.toMatchObject({ details: { reason: 'not_allowed', why: 'slot_busy' } });
    expect(pending(ctx)).toHaveLength(1);
  });

  it('the time has passed', async () => {
    const { ctx, card } = await proposedCard();
    ctx.clock.now = new Date('2026-11-17T09:30:00.000Z');
    await expect(approve(ctx, card)).rejects.toMatchObject({ details: { reason: 'not_allowed', why: 'slot_passed' } });
  });

  it('the request is paused', async () => {
    const { ctx, card } = await proposedCard();
    await handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'pause' }, ctx.deps);
    await expect(approve(ctx, card)).rejects.toMatchObject({ details: { reason: 'not_allowed', why: 'not_active' } });
    expect((await matter(ctx)).booking).toBeNull();
  });

  it('a reply cannot be sent while the request is paused', async () => {
    const ctx = await activeMatter({ autoSchedule: false });
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await says(ctx, 'When would suit Ana for a call?', { intent: 'asks_for_times' });
    const [card] = pending(ctx);
    await handleMatterSetStatus(CALLER, { matterId: ctx.matterId, action: 'pause' }, ctx.deps);
    await expect(approve(ctx, card!)).rejects.toMatchObject({ details: { reason: 'not_allowed', why: 'not_active' } });
    expect(ctx.sender.sent).toHaveLength(1);
  });

  it('moving to a time that is taken meanwhile, or when no meeting is booked any more', async () => {
    const ctx = await activeMatter();
    await booked(ctx);
    await says(ctx, 'Can we do Monday November 16 at 10:00 instead?', { time_words: 'Monday November 16 at 10:00' });
    const [card] = pending(ctx);
    ctx.calendar.add('2026-11-16T09:00:00.000Z', 30);
    await expect(approve(ctx, card!)).rejects.toMatchObject({ details: { reason: 'not_allowed', why: 'slot_busy' } });
    expect((await matter(ctx)).booking).toMatchObject({ start: SLOT_FRI.start });
    expect(pending(ctx)).toHaveLength(1);
  });
});

describe('more replies, read with care', () => {
  it('the clock time of exactly one offered time, accepted, is that time; a time two offers share is not', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, '3 pm works for me.', { time_words: '3 pm' });
    expect((await matter(ctx)).booking).toMatchObject({ start: SLOT_THU.start, by: 'auto' });

    // Fri 9:00 and Mon 9:00 are both at 9: which one is not known
    const both = await activeMatter();
    await offered(both);
    await says(both, '9 am works for me.', { time_words: '9 am' });
    expect((await matter(both)).booking).toBeNull();
    expect(pending(both)).toHaveLength(1);
  });

  it('"Monday I cannot", whatever the model marks, never books Monday', async () => {
    for (const answer of [{ time_words: 'Monday' }, { time_words: null }, { intent: 'asks_for_times', time_words: null }, { time_words: null, declined_words: 'Monday' }]) {
      const ctx = await activeMatter();
      await offered(ctx);
      await says(ctx, 'Monday I cannot.', answer);
      expect([answer, (await matter(ctx)).booking]).toEqual([answer, null]);
      expect((await starts(ctx)).includes(SLOT_MON.start) && ctx.sender.sent.length > 2).toBe(false);
    }
  });

  it('"Friday morning no, afternoon yes" offers Friday afternoon; "Friday at 9 is too early for me, 11 am works" books Friday at 11', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'Friday morning no, afternoon yes.', { intent: 'asks_for_times', time_words: 'afternoon' });
    const now = await starts(ctx);
    expect(now.length).toBeGreaterThan(0);
    expect(now.every((start) => start.startsWith('2026-11-13') && start >= '2026-11-13T11:00:00.000Z')).toBe(true);

    const eleven = await activeMatter();
    await offered(eleven);
    await says(eleven, 'Friday at 9 is too early for me, 11 am works.', { time_words: '11 am' });
    expect((await matter(eleven)).booking).toMatchObject({ start: '2026-11-13T10:00:00.000Z', by: 'auto' });

    // a bare "11" is not read as a time: nothing is booked, and Friday at 9 is not offered again
    const bare = await activeMatter();
    await offered(bare);
    await says(bare, 'Friday at 9 is too early for me, 11 works.', { time_words: '11' });
    expect((await matter(bare)).booking).toBeNull();
    expect(await starts(bare)).not.toContain(SLOT_FRI.start);
  });

  it('"Ni el lunes ni el martes" offers neither day', async () => {
    const ctx = await activeMatter();
    ctx.clock.now = new Date(NOW.getTime() + HOUR);
    await says(ctx, 'Ni el lunes ni el martes, lo siento.', { intent: 'asks_for_times' });
    const now = await starts(ctx);
    expect(now.length).toBe(3);
    expect(now.some((start) => start.startsWith('2026-11-16') || start.startsWith('2026-11-17'))).toBe(false);
  });

  it('a yes with a signature and the quoted offer below it, with three times on the table, books nothing by itself', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'Yes, see you then!\n\n-- \nCarlos Ruiz\nAvailable Mon-Fri, 9 to 5\n\nOn Thu, Nov 12, Ana Lopez AI assistant wrote:\n> 1. Thu, Nov 12, 3:00 PM\n> 2. Fri, Nov 13, 9:00 AM', { intent: 'goal_reached', quote: null });
    expect((await matter(ctx)).booking).toBeNull();
    expect(pending(ctx)).toHaveLength(1);
  });

  it('"The 2 of us can join on Tuesday at 10" is not the second offered time', async () => {
    const ctx = await activeMatter();
    await offered(ctx);
    await says(ctx, 'The 2 of us can join on Tuesday at 10.', { time_words: 'Tuesday at 10' });
    expect((await matter(ctx)).booking).toMatchObject({ start: '2026-11-17T09:00:00.000Z' });
  });
});
