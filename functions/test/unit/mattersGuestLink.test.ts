/**
 * A8 (docs/v2/A8-DESIGN.md section 7): the M14 reply link in the confirmation the assistant sends
 * when it books. Added by code, never by the model; without a link (none wired, or it could not be
 * made) the confirmation is the same as before.
 */
import { handleMatterConfirm, handleMatterDraft, type MatterDeps } from '../../src/matters/handlers';
import { bookSlot, meetingIdFor } from '../../src/matters/replies';
import { confirmationText } from '../../src/matters/text';
import { GUEST_PAGE_URL, guestLinkUrl } from '../../src/guests/core';
import { CALLER, FakeCalendar, NOW, REQUEST, makeDeps, proposal } from './mattersFakes';

const ZONE = 'Europe/Madrid';
// Friday 2026-11-13, 9:00 to 9:30 in Madrid (UTC+1)
const SLOT_FRI = { start: '2026-11-13T08:00:00.000Z', end: '2026-11-13T08:30:00.000Z' };
const TOKEN = 'a'.repeat(43);
const LINK = `${GUEST_PAGE_URL}#t=${TOKEN}&l=en`;

async function activeMatter(overrides: Partial<MatterDeps> = {}) {
  let seq = 0;
  const ctx = makeDeps({ now: () => NOW, random: () => `r${++seq}`, meetings: new FakeCalendar(), ...overrides });
  ctx.llm.queue.push(proposal({ ends_at: '2026-11-30T18:00' }));
  const draft = await handleMatterDraft(CALLER, { text: REQUEST, source: 'text', language: 'en', timeZone: ZONE }, ctx.deps);
  await handleMatterConfirm(CALLER, { matterId: draft.matterId, draftHash: draft.draftHash }, ctx.deps);
  return { ...ctx, matterId: draft.matterId };
}

describe('the reply link address', () => {
  it('is the app guest page with the token and the language', () => {
    expect(guestLinkUrl(TOKEN, 'es')).toBe(`https://meetingguard-ai-app.web.app/g#t=${TOKEN}&l=es`);
    expect(guestLinkUrl(TOKEN)).toBe(`https://meetingguard-ai-app.web.app/g#t=${TOKEN}`);
  });
});

describe('confirmationText', () => {
  const base = { contactName: 'Carlos Ruiz', ownerName: 'Ana Lopez', slot: SLOT_FRI, timeZone: ZONE };

  it('adds the reply link line in English and Spanish', () => {
    const en = confirmationText({ ...base, language: 'en', guestUrl: LINK });
    expect(en).toContain(`Ana Lopez has it in the calendar.\n\nTo answer or propose another time: ${LINK}\n\nBest,`);
    const es = confirmationText({ ...base, language: 'es', guestUrl: LINK });
    expect(es).toContain(`Para responder o proponer otra hora: ${LINK}\n\nSaludos,`);
  });

  it('is unchanged without a link', () => {
    expect(confirmationText({ ...base, language: 'en', guestUrl: null })).toBe(confirmationText({ ...base, language: 'en' }));
    expect(confirmationText({ ...base, language: 'en' })).not.toContain('propose another time');
  });
});

describe('bookSlot with the reply link', () => {
  it('makes the link of the booked meeting and sends it in the confirmation', async () => {
    const guestLink = jest.fn(async () => LINK);
    const ctx = await activeMatter({ guestLink });
    await expect(bookSlot({ uid: 'u1', matterId: ctx.matterId, slot: SLOT_FRI, by: 'owner', contactEmail: 'carlos@example.com', deps: ctx.deps })).resolves.toBe('booked');
    expect(guestLink).toHaveBeenCalledWith('u1', meetingIdFor(ctx.matterId), 'en');
    const confirmation = ctx.sender.sent.at(-1)!;
    expect(confirmation.text).toContain('The meeting is confirmed');
    expect(confirmation.text).toContain(`To answer or propose another time: ${LINK}`);
  });

  it('still confirms, without the line, when the link cannot be made', async () => {
    const ctx = await activeMatter({
      guestLink: async () => {
        throw new Error('firestore down');
      },
    });
    await expect(bookSlot({ uid: 'u1', matterId: ctx.matterId, slot: SLOT_FRI, by: 'owner', contactEmail: 'carlos@example.com', deps: ctx.deps })).resolves.toBe('booked');
    const confirmation = ctx.sender.sent.at(-1)!;
    expect(confirmation.text).toContain('The meeting is confirmed');
    expect(confirmation.text).not.toContain('propose another time');
  });

  it('sends the confirmation as before when no link is wired', async () => {
    const ctx = await activeMatter();
    await bookSlot({ uid: 'u1', matterId: ctx.matterId, slot: SLOT_FRI, by: 'owner', contactEmail: 'carlos@example.com', deps: ctx.deps });
    expect(ctx.sender.sent.at(-1)!.text).not.toContain(GUEST_PAGE_URL);
  });
});
