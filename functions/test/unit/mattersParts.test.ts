import { addressesIn, buildDraftMessages, draftMatter, firstSubject, foldApostrophes, humanizeDates, normalizeProposal, PROPOSE_MATTER_TOOL, resolveLocalDateTime, stripSignature, weakSubject } from '../../src/matters/draft';
import { allowedRanges } from '../../src/matters/availability';
import { spokenAddresses } from '../../src/matters/spoken';
import { composeFirstEmail, composeMatterEmail, createPostmarkSender, postmarkPayload, POSTMARK_API_URL, replyToHeader, type EmailSendError } from '../../src/matters/email';
import { matchInbound, ownMessageIdMatter, parseInbound, toMatterMessage } from '../../src/matters/inbound';
import { MATTER_LIMITS, draftHash, isOwnDomain, matterMessageSchema, messageIdKey, type Mandate, type MatterDoc } from '../../src/matters/model';
import { checkSend } from '../../src/matters/sendCheck';
import { DISPLAY_NAME_CHARS, QUESTIONS, disclosureFooter, formatWindow, ownerDisplayName, readBack, safeDisplayName, senderName } from '../../src/matters/text';
import { FakeLlm, FakeMatterStore, DOMAIN, NOW, REQUEST, TOKEN, inboundPayload, proposal } from './mattersFakes';

const ctx = (overrides: Partial<Parameters<typeof normalizeProposal>[1]> = {}) => ({
  request: REQUEST,
  language: 'en' as const,
  timeZone: 'Europe/Madrid',
  ownerName: 'Ana Lopez',
  ownerEmail: 'ana@example.com',
  now: NOW,
  domain: DOMAIN,
  ...overrides,
});

const NO_FANCY_PUNCTUATION = /[\u2013\u2014\u2026\u2018\u2019\u201c\u201d]/;

describe('matters draft: the model proposes, code decides', () => {
  it('turns a complete proposal into a mandate and a first email', () => {
    const result = normalizeProposal(proposal(), ctx());
    expect(result.questions).toEqual([]);
    expect(result.mandate).toMatchObject({
      contacts: [{ name: 'Carlos Ruiz', email: 'carlos@example.com' }],
      meeting: { durationMinutes: 30, windows: [] },
      followUp: { everyDays: 2, maxCount: 3 },
      endsAt: '2026-11-13T17:00:00.000Z',
      copyOwner: 'cc',
      language: 'en',
      timeZone: 'Europe/Madrid',
    });
    expect(result.firstEmail?.subject).toBe('Updated proposal');
  });

  it('never uses an email address the user did not give, and asks for it instead', () => {
    const result = normalizeProposal(proposal({ contacts: [{ name: 'Carlos Ruiz', email: 'carlos.ruiz@company.com' }] }), ctx());
    expect(result.mandate).toBeNull();
    expect(result.firstEmail).toBeNull();
    expect(result.questions).toEqual(['What is the email address of Carlos Ruiz?']);
  });

  it('accepts only a whole address the user wrote, never a part of a longer one', () => {
    const asked = (email: string, request: string) =>
      normalizeProposal(proposal({ contacts: [{ name: 'Martinez', email }] }), ctx({ request })).questions.includes('What is the email address of Martinez?');
    // the substring trap: martinez@acme.com is not what the user wrote
    expect(asked('martinez@acme.com', 'Write to ana.martinez@acme.com until Friday.')).toBe(true);
    expect(asked('martinez@acme.co', 'Write to martinez@acme.com until Friday.')).toBe(true);
    expect(asked('artinez@acme.com', 'Write to martinez@acme.com until Friday.')).toBe(true);
    // the exact address, in any case and with sentence punctuation or brackets around it
    expect(asked('martinez@acme.com', 'Write to martinez@acme.com.')).toBe(false);
    expect(asked('Martinez@Acme.com', 'Write to Martinez (MARTINEZ@ACME.COM), until Friday')).toBe(false);
    expect(asked('martinez@acme.com', 'Martinez <martinez@acme.com>; until Friday')).toBe(false);
  });

  it('keeps an apostrophe inside an address, and strips quotes and punctuation only at its ends', () => {
    const asked = (email: string, request: string) =>
      normalizeProposal(proposal({ contacts: [{ name: 'Sean', email }] }), ctx({ request })).questions.includes('What is the email address of Sean?');
    expect(asked("o'brien@acme.com", "Write to Sean O'Brien at o'brien@acme.com until Friday.")).toBe(false);
    // a different mailbox: never taken from o'brien@acme.com
    expect(asked('brien@acme.com', "Write to Sean O'Brien at o'brien@acme.com until Friday.")).toBe(true);
    expect(asked('ana@acme.com', 'Escribe a Sean, \u00bfana@acme.com? hasta el viernes')).toBe(false);
    expect(asked('ana@acme.com', 'Write to \u2018ana@acme.com\u2019 until Friday')).toBe(false);
    expect(asked('ana@acme.com', 'Write to \u00abana@acme.com\u00bb until Friday')).toBe(false);
    expect(asked('ana@acme.com', 'Write to ana@acme.com\u2026 until Friday')).toBe(false);
    expect(asked('ana@acme.com', "Write to 'ana@acme.com'. Until Friday")).toBe(false);
  });

  it('never takes an address on our own mail domain as a contact', () => {
    const request = `Write to Carlos at m-${TOKEN}@${DOMAIN} until Friday.`;
    const result = normalizeProposal(proposal({ contacts: [{ name: 'Carlos', email: `m-${TOKEN}@${DOMAIN}` }] }), ctx({ request }));
    expect(result.mandate).toBeNull();
    expect(result.questions[0]).toBe('That address belongs to the assistant itself. What is the email address of Carlos?');
    expect(isOwnDomain(`x@mail.${DOMAIN}`, DOMAIN)).toBe(true);
    expect(isOwnDomain('x@meetingguard.ai', DOMAIN)).toBe(false);
    expect(isOwnDomain(`x@not${DOMAIN}`, DOMAIN)).toBe(false);
  });

  it('finds the whole addresses in the user\'s words', () => {
    expect([...addressesIn('Ana (ana.martinez@acme.com), Bob <BOB@x.io>; carl@y.es. Not: @nobody, mail me at')].sort()).toEqual([
      'ana.martinez@acme.com',
      'bob@x.io',
      'carl@y.es',
    ]);
    expect([...addressesIn("Sean <o'brien@acme.com>, \u00bfana@acme.com?, `x{1}@y.io`")].sort()).toEqual(['ana@acme.com', "o'brien@acme.com", 'x{1}@y.io']);
  });

  it('removes a name the model put under the closing (code signs every email)', () => {
    const names = ['Ana Lopez', 'AI assistant for Ana Lopez', "Ana Lopez's AI assistant"];
    expect(stripSignature('Hello Carlos,\nCould you send it?\nBest,\nAna Lopez', names)).toBe('Hello Carlos,\nCould you send it?\nBest,');
    expect(stripSignature("Hello,\nBest,\nana lopez's ai assistant\n", names)).toBe('Hello,\nBest,');
    expect(stripSignature('Hello Ana Lopez,\nBest,', names)).toBe('Hello Ana Lopez,\nBest,');
    const result = normalizeProposal(proposal({ first_email: { subject: 'Proposal', text: 'Hi Carlos,\nCould you send it?\nBest,\nAna Lopez' } }), ctx());
    expect(result.firstEmail?.text).toBe('Hi Carlos,\nCould you send it?\nBest,');
  });

  it('asks again when every meeting time the user gave is past or after the end date (never "any time")', () => {
    const past = { start: '2026-11-01T08:00:00Z', end: '2026-11-01T12:00:00Z' };
    const late = { start: '2026-12-01T08:00:00Z', end: '2026-12-01T12:00:00Z' };
    const result = normalizeProposal(proposal({ meeting: { needed: true, duration_minutes: 30, windows: [past, late] } }), ctx());
    expect(result.mandate).toBeNull();
    expect(result.questions).toEqual(['The meeting times you gave are already past or after the end date. Which days and times work for you?']);
    // no times given: any free time before the end date, as before
    expect(normalizeProposal(proposal({ meeting: { needed: true, duration_minutes: 30, windows: [] } }), ctx()).mandate?.meeting?.windows).toEqual([]);
  });

  it('drops model questions that repeat the code\'s own email or end date question', () => {
    const result = normalizeProposal(
      proposal({
        contacts: [{ name: 'Ana', email: null }],
        ends_at: null,
        questions: [
          { text: "What should I use as Ana's email address?", topic: 'email' },
          { text: 'Until when should I follow up?', topic: 'end_date' },
          { text: 'Should the call be on video?', topic: 'other' },
        ],
      }),
      ctx({ request: 'Set up a call with Ana next week.' }),
    );
    expect(result.questions).toEqual(['What is the email address of Ana?', 'Until when should I keep working on this?', 'Should the call be on video?']);
    const es = normalizeProposal(
      proposal({ contacts: [{ name: 'Ana', email: null }], questions: [{ text: '¿Cuál es el correo de Ana?', topic: 'email' }, { text: '¿La llamada es por video?', topic: 'other' }] }),
      ctx({ language: 'es', request: 'Organiza una llamada con Ana hasta el viernes.' }),
    );
    expect(es.questions).toEqual(['¿Cuál es la dirección de correo de Ana?', '¿La llamada es por video?']);
  });

  it('matches an address typed with an iPhone curly apostrophe, and only folds apostrophes', () => {
    const curly = 'Write to o\u2019brien@acme.com about it.';
    expect(addressesIn(curly)).toEqual(new Set(["o'brien@acme.com"]));
    // the model echoes either form: both match what the user wrote
    for (const email of ["o'brien@acme.com", 'o\u2019brien@acme.com', 'o\u02bcbrien@acme.com']) {
      const result = normalizeProposal(proposal({ contacts: [{ name: 'Sean', email }] }), ctx({ request: curly }));
      expect(result.mandate?.contacts[0]?.email).toBe("o'brien@acme.com");
    }
    expect(addressesIn(curly).has('brien@acme.com')).toBe(false);
    // iOS turns "--" into an em dash: that stays a different mailbox, never ana-lopez
    expect(foldApostrophes('ana\u2014lopez@acme.com')).toBe('ana\u2014lopez@acme.com');
    expect(addressesIn('Write to ana\u2014lopez@acme.com').has('ana-lopez@acme.com')).toBe(false);
  });

  it('reads an address with a possessive after it, straight or curly', () => {
    expect(addressesIn("Send it to ana@acme.com's office.")).toEqual(new Set(['ana@acme.com']));
    expect(addressesIn('Send it to ana@acme.com\u2019s office.')).toEqual(new Set(['ana@acme.com']));
    expect(addressesIn("It is ana@acme.com's.")).toEqual(new Set(['ana@acme.com']));
    // an apostrophe in the local part is part of the address
    expect(addressesIn("o'brien@acme.com's desk")).toEqual(new Set(["o'brien@acme.com"]));
  });

  it('keeps the own-domain question within the question limit with the longest name', () => {
    const name = 'N'.repeat(MATTER_LIMITS.nameChars);
    for (const language of ['en', 'es'] as const) expect(QUESTIONS.ownDomain(name, language).length).toBeLessThanOrEqual(MATTER_LIMITS.itemChars);
    const result = normalizeProposal(proposal({ contacts: [{ name, email: `assistant@${DOMAIN}` }] }), ctx({ request: `Write to ${name}` }));
    expect(result.questions[0]).toContain(name);
  });

  it('reads dates as local wall-clock time in the user\'s zone, also across a DST change', () => {
    // Europe/Madrid leaves summer time on 2026-10-25: 23:59 local is 21:59Z before, 22:59Z after
    expect(resolveLocalDateTime('2026-10-24T23:59', 'Europe/Madrid')?.toISOString()).toBe('2026-10-24T21:59:00.000Z');
    expect(resolveLocalDateTime('2026-10-26T23:59', 'Europe/Madrid')?.toISOString()).toBe('2026-10-26T22:59:00.000Z');
    // an offset the model added anyway is ignored: the wall-clock time is re-read in the zone
    expect(resolveLocalDateTime('2026-10-26T23:59:00+02:00', 'Europe/Madrid')?.toISOString()).toBe('2026-10-26T22:59:00.000Z');
    expect(resolveLocalDateTime('2026-11-13T18:00:00Z', 'Europe/Madrid')?.toISOString()).toBe('2026-11-13T17:00:00.000Z');
    expect(resolveLocalDateTime('Friday', 'Europe/Madrid')).toBeNull();
    expect(resolveLocalDateTime('2026-02-30T10:00', 'Europe/Madrid')).toBeNull();
    // an unreadable end date is asked again
    expect(normalizeProposal(proposal({ ends_at: 'next Friday' }), ctx()).questions).toEqual(['Until when should I keep working on this?']);
    // the end of a day after the change, in New York
    const ny = normalizeProposal(proposal({ ends_at: '2026-11-13T23:59' }), ctx({ timeZone: 'America/New_York' }));
    expect(ny.mandate?.endsAt).toBe('2026-11-14T04:59:00.000Z');
  });

  it('drops a model question by its topic when the code already asks it, whatever the wording', () => {
    const result = normalizeProposal(
      proposal({ contacts: [{ name: 'Ana', email: null }], questions: [{ text: 'How do I reach Ana?', topic: 'email' }, { text: 'Video or phone?', topic: 'other' }] }),
      ctx(),
    );
    expect(result.questions).toEqual(['What is the email address of Ana?', 'Video or phone?']);
  });

  it('keeps a model question about the address when the code did not ask for one', () => {
    const result = normalizeProposal(proposal({ questions: [{ text: 'Should I also write to Carlos\'s assistant by email?', topic: 'email' }] }), ctx());
    expect(result.questions).toEqual(["Should I also write to Carlos's assistant by email?"]);
  });

  it('asks for the end date when it is missing, past or too far away', () => {
    expect(normalizeProposal(proposal({ ends_at: null }), ctx()).questions).toEqual(['Until when should I keep working on this?']);
    expect(normalizeProposal(proposal({ ends_at: '2026-11-01T10:00:00Z' }), ctx()).questions[0]).toMatch(/already passed/);
    expect(normalizeProposal(proposal({ ends_at: '2027-06-01T10:00:00Z' }), ctx()).questions[0]).toMatch(/at most 90 days/);
  });

  it('asks in Spanish for a Spanish user', () => {
    const result = normalizeProposal(proposal({ ends_at: null, contacts: [{ name: 'Carlos', email: null }] }), ctx({ language: 'es' }));
    expect(result.questions).toEqual(['¿Cuál es la dirección de correo de Carlos?', '¿Hasta cuándo debo seguir con este asunto?']);
  });

  it('keeps the model\'s own questions, and nothing is complete while any remain', () => {
    const result = normalizeProposal(proposal({ questions: [{ text: 'Should the meeting be online?', topic: 'other' }] }), ctx());
    expect(result.mandate).toBeNull();
    expect(result.questions).toEqual(['Should the meeting be online?']);
  });

  it('clips meeting windows to now and the end date, and clamps follow-ups', () => {
    const result = normalizeProposal(
      proposal({
        meeting: {
          needed: true,
          duration_minutes: 2,
          windows: [
            // local wall-clock times in Europe/Madrid (UTC+1 in November)
            { start: '2026-11-12T09:00', end: '2026-11-12T13:00' },
            { start: '2026-11-13T17:00', end: '2026-11-13T21:00' },
            { start: '2026-11-20T10:00', end: '2026-11-20T11:00' },
          ],
        },
        follow_up: { every_days: 40, max_count: 50 },
      }),
      ctx(),
    );
    expect(result.mandate?.meeting).toEqual({
      durationMinutes: 5,
      windows: [
        { start: '2026-11-12T09:00:00.000Z', end: '2026-11-12T12:00:00.000Z' },
        { start: '2026-11-13T16:00:00.000Z', end: '2026-11-13T17:00:00.000Z' },
      ],
    });
    expect(result.mandate?.followUp).toEqual({ everyDays: 14, maxCount: 10 });
  });

  it('"today" stays a whole day, so only working hours are offered (never 5:00 because it started now)', () => {
    // 00:36 in Madrid on Thursday November 12: the user asks to meet today
    const now = new Date('2026-11-11T23:36:00.000Z');
    const result = normalizeProposal(
      proposal({ ends_at: '2026-11-13T23:59', meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-12T00:00', end: '2026-11-12T23:59' }] } }),
      ctx({ now }),
    );
    const meeting = result.mandate!.meeting!;
    expect(meeting.windows).toEqual([{ start: '2026-11-11T23:00:00.000Z', end: '2026-11-12T22:59:00.000Z' }]);
    const ranges = allowedRanges(meeting, 'Europe/Madrid', now.getTime(), Date.parse('2026-11-13T22:59:00.000Z'));
    expect(ranges).toEqual([{ start: Date.parse('2026-11-12T08:00:00.000Z'), end: Date.parse('2026-11-12T17:00:00.000Z') }]);
    // a time the user gave stays exactly as given ("after 8 pm today")
    const evening = normalizeProposal(
      proposal({ ends_at: '2026-11-13T23:59', meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-12T20:00', end: '2026-11-12T23:59' }] } }),
      ctx({ now }),
    );
    expect(evening.mandate!.meeting!.windows).toEqual([{ start: '2026-11-12T19:00:00.000Z', end: '2026-11-12T22:59:00.000Z' }]);
  });

  it('falls back to one summary a day when the owner has no verified email for the copies', () => {
    expect(normalizeProposal(proposal(), ctx({ ownerEmail: null })).mandate?.copyOwner).toBe('daily_summary');
  });

  it('turns fancy punctuation into plain punctuation', () => {
    const result = normalizeProposal(proposal({ first_email: { subject: 'Proposal \u2014 update', text: 'Hi Carlos \u2026 \u201cthanks\u201d' } }), ctx());
    expect(result.firstEmail?.subject).toBe('Proposal - update');
    expect(result.firstEmail?.text).not.toMatch(NO_FANCY_PUNCTUATION);
  });

  it('asks to say it again when the proposal is unusable', () => {
    expect(normalizeProposal({ nonsense: true }, ctx()).questions[0]).toMatch(/did not quite get/);
    expect(normalizeProposal(proposal({ first_email: { subject: '', text: '' } }), ctx()).questions[0]).toMatch(/did not quite get/);
  });

  it('calls the model once with the strict tool and the user\'s words fenced off', async () => {
    const llm = new FakeLlm();
    llm.queue.push(proposal());
    const result = await draftMatter(llm, ctx(), 'safety');
    expect(result.mandate).not.toBeNull();
    expect(llm.requests).toHaveLength(1);
    expect(llm.requests[0]!.tools).toEqual([PROPOSE_MATTER_TOOL]);
    expect(llm.requests[0]!.toolChoice).toBe('required');
    const messages = buildDraftMessages(ctx());
    const system = messages[0]!;
    const user = messages[1]!;
    expect(system.content).toMatch(/Never invent or guess an email address/);
    expect(system.content).toMatch(/never pay, accept a price, negotiate money/);
    expect(system.content).toMatch(/2026-11-12T10:00 \+01:00 \(Thursday\)/);
    expect(user.content).toBe(`<request>\n${REQUEST}\n</request>`);
  });

  it('treats a missing tool call as an unusable proposal', async () => {
    const llm = new FakeLlm();
    expect((await draftMatter(llm, ctx(), 's')).questions[0]).toMatch(/did not quite get/);
  });
});

describe('matters text: the read-back and the email framing', () => {
  const mandate = normalizeProposal(proposal({ meeting: { needed: true, duration_minutes: 30, windows: [{ start: '2026-11-13T09:00', end: '2026-11-13T13:00' }] } }), ctx()).mandate!;

  it('reads the whole mandate back in English, in the user\'s zone', () => {
    const text = readBack(mandate, 'ana@example.com', 'en');
    expect(text).toContain('I will email Carlos Ruiz (carlos@example.com) from my own address, as your AI assistant.');
    expect(text).toContain('I may ask for: the updated proposal; a time for a 30 minute meeting.');
    expect(text).toContain('Meeting: 30 minutes, at a free time in your calendar: Fri, Nov 13, 9:00 AM to 1:00 PM. I ask you before booking it.');
    expect(text).toContain('Follow-ups: if there is no answer, every 2 days, at most 3 times.');
    expect(text).toContain('Until: Fri, Nov 13, 6:00 PM (Madrid time).');
    expect(text).toContain('Your copy: every email in copy to ana@example.com.');
    expect(text).toContain('Nothing is sent until you confirm.');
    expect(text).not.toMatch(NO_FANCY_PUNCTUATION);
  });

  it('fits the longest possible mandate in the read-back limit, in both languages', () => {
    const long = (n: number) => `${'a'.repeat(64)}${n}@${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.com`;
    const longest: Mandate = {
      ...mandate,
      contacts: [1, 2, 3, 4, 5].map((n) => ({ name: 'N'.repeat(MATTER_LIMITS.nameChars - 1) + n, email: long(n) })),
      goal: 'g'.repeat(MATTER_LIMITS.goalChars),
      mayAsk: Array.from({ length: MATTER_LIMITS.maxAskItems }, () => 'm'.repeat(MATTER_LIMITS.itemChars)),
      meeting: {
        durationMinutes: MATTER_LIMITS.meetingMinutesMax,
        windows: Array.from({ length: MATTER_LIMITS.maxTimeWindows }, (_, i) => ({ start: `2026-11-1${i}T09:15:00Z`, end: `2026-11-2${i}T10:45:00Z` })),
      },
      followUp: { everyDays: MATTER_LIMITS.followUpEveryDaysMax, maxCount: MATTER_LIMITS.followUpMaxCount },
      timeZone: 'America/Argentina/ComodRivadavia',
    };
    for (const language of ['en', 'es'] as const) {
      expect(readBack(longest, long(9), language).length).toBeLessThanOrEqual(MATTER_LIMITS.readBackChars);
    }
  });

  it('reads it back in Spanish', () => {
    const text = readBack({ ...mandate, followUp: { everyDays: 1, maxCount: 1 }, copyOwner: 'daily_summary' }, null, 'es');
    expect(text).toContain('Voy a escribir a Carlos Ruiz (carlos@example.com) desde mi propia dirección, como tu asistente de IA.');
    expect(text).toContain('Seguimiento: si no hay respuesta, cada 1 día, como máximo 1 vez.');
    expect(text).toContain('Tu copia: un resumen al día.');
    expect(text).toContain('no escribo a nadie más.');
    expect(text).toContain('No se envía nada hasta que lo confirmes.');
  });

  it('shows whole-day meeting windows as dates, never as 0:00', () => {
    const z = 'America/Los_Angeles';
    // Mon Nov 16 00:00 to Sun Nov 22 18:00 local (the end clipped to the end date)
    expect(formatWindow({ start: '2026-11-16T08:00:00Z', end: '2026-11-23T02:00:00Z' }, z, 'es')).toBe('lun, 16 nov a dom, 22 nov, 18:00');
    // whole days: midnight to midnight, or to 23:59
    expect(formatWindow({ start: '2026-11-16T08:00:00Z', end: '2026-11-21T08:00:00Z' }, z, 'en')).toBe('Mon, Nov 16 to Fri, Nov 20');
    expect(formatWindow({ start: '2026-11-16T08:00:00Z', end: '2026-11-17T07:59:00Z' }, z, 'en')).toBe('Mon, Nov 16');
    // a window with real hours keeps them
    expect(formatWindow({ start: '2026-11-16T17:00:00Z', end: '2026-11-16T21:00:00Z' }, z, 'en')).toBe('Mon, Nov 16, 9:00 AM to 1:00 PM');
  });

  it('always says it is an AI assistant, and keeps names safe in headers', () => {
    expect(senderName('Ana Lopez', 'en')).toBe('AI assistant for Ana Lopez');
    expect(senderName('Ana Lopez', 'es')).toBe('Asistente de IA de Ana Lopez');
    expect(senderName('', 'en')).toBe('Meeting Guard AI assistant');
    expect(senderName('Eve" <evil@x.com>\r\nBcc: a@b.c', 'en')).toBe('AI assistant for Eve evil@x.com Bcc: a@b.c');
    expect(disclosureFooter('Ana Lopez', 'en')).toMatch(/^--\nI am the AI assistant for Ana Lopez\. This email was written by AI/);
  });

  it('client feedback: every footer ends with a link to the website, in the email\'s language', () => {
    expect(disclosureFooter('Ana Lopez', 'en').split('\n').pop()).toBe('Try Meeting Guard AI: https://meetingguard.ai');
    expect(disclosureFooter('', 'en').split('\n').pop()).toBe('Try Meeting Guard AI: https://meetingguard.ai');
    expect(disclosureFooter('Ana Lopez', 'es').split('\n').pop()).toBe('Prueba Meeting Guard AI: https://meetingguard.ai/es/');
    expect(disclosureFooter('', 'es').split('\n').pop()).toBe('Prueba Meeting Guard AI: https://meetingguard.ai/es/');
  });

  it('strips invisible and bidi characters from the name, caps it at 40, and refuses names that look like us', () => {
    // a right-to-left override would show "AI assistant for" reordered; zero-width characters hide text
    expect(safeDisplayName('Ana‮ Lopez​⁦')).toBe('Ana Lopez');
    expect(safeDisplayName('A'.repeat(60))).toHaveLength(DISPLAY_NAME_CHARS);
    expect(ownerDisplayName('Ana Lopez', DOMAIN)).toBe('Ana Lopez');
    expect(ownerDisplayName('Meeting Guard Support', DOMAIN)).toBe('');
    expect(ownerDisplayName('MEETING-GUARD', DOMAIN)).toBe('');
    expect(ownerDisplayName(`Security ${DOMAIN}`, DOMAIN)).toBe('');
    expect(ownerDisplayName('​‮', DOMAIN)).toBe('');
    expect(senderName(ownerDisplayName('Meeting Guard Billing', DOMAIN), 'en')).toBe('Meeting Guard AI assistant');
  });
});

function activeMatter(overrides: Partial<MatterDoc> = {}): MatterDoc {
  const draft = normalizeProposal(proposal(), ctx());
  const base: MatterDoc = {
    status: 'active',
    language: 'en',
    timeZone: 'Europe/Madrid',
    title: draft.title,
    request: REQUEST,
    source: 'text',
    ownerName: 'Ana Lopez',
    ownerEmail: 'ana@example.com',
    mandate: draft.mandate,
    firstEmail: draft.firstEmail,
    questions: [],
    readBack: '',
    mandateVersion: 1,
    confirmedHash: draftHash(draft.mandate!, draft.firstEmail!),
    confirmedAt: NOW.toISOString(),
    firstSentAt: null,
    firstSendState: 'none',
    firstSendClaimedAt: null,
    firstSendUnknownCause: null,
    replyToken: TOKEN,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    endedAt: null,
    stopReason: null,
    followUpsSent: 0,
    followUpClaim: null,
    lastOutboundAt: null,
    lastInboundAt: null,
    bouncedRecipients: [],
    pendingApprovals: 0,
    dailyCounts: null,
    scheduling: 'ask',
    offeredSlots: [],
    booking: null,
    resumedAt: null,
    pendingChange: null,
    usage: { modelCalls: 0, inputTokens: 0, outputTokens: 0, emails: 0, speechChars: 0 },
    purgedAt: null,
    sendFrom: 'assistant',
    mailboxAddress: null,
    watch: null,
    signature: '',
    ...overrides,
  };
  return base;
}

describe('matters send check (code, never the model)', () => {
  const send = (matter: MatterDoc, to: string[], cc: string[] = [], now = NOW, enabled = true) => checkSend({ matter, to, cc, now, enabled, domain: DOMAIN });

  it('allows the contacts, with the owner in copy', () => {
    expect(send(activeMatter(), ['carlos@example.com'], ['Ana@Example.com'])).toEqual({ ok: true });
  });

  it('refuses anyone outside the mandate, in To or in Cc', () => {
    expect(send(activeMatter(), ['someone@else.com'])).toEqual({ ok: false, reason: 'recipient_not_allowed' });
    expect(send(activeMatter(), ['carlos@example.com'], ['boss@company.com'])).toEqual({ ok: false, reason: 'recipient_not_allowed' });
    expect(send(activeMatter(), ['ana@example.com'])).toEqual({ ok: false, reason: 'recipient_not_allowed' });
    expect(send(activeMatter(), [])).toEqual({ ok: false, reason: 'no_recipients' });
  });

  it('never sends to our own mail domain, even a contact on it (mail loops)', () => {
    const own = `m-${TOKEN}@${DOMAIN}`;
    const base = activeMatter();
    const mandate = { ...base.mandate!, contacts: [{ name: 'Loop', email: own }] };
    const matter = { ...base, mandate, confirmedHash: draftHash(mandate, base.firstEmail!) };
    expect(send(matter, [own])).toEqual({ ok: false, reason: 'own_domain' });
    expect(send({ ...base, ownerEmail: `ana@sub.${DOMAIN}` }, ['carlos@example.com'], [`ana@sub.${DOMAIN}`])).toEqual({ ok: false, reason: 'own_domain' });
  });

  it('refuses drafts, paused or cancelled matters, the switched-off assistant and a passed end date', () => {
    expect(send(activeMatter({ status: 'draft' }), ['carlos@example.com'])).toEqual({ ok: false, reason: 'not_active' });
    expect(send(activeMatter({ status: 'paused' }), ['carlos@example.com'])).toEqual({ ok: false, reason: 'not_active' });
    expect(send(activeMatter(), ['carlos@example.com'], [], NOW, false)).toEqual({ ok: false, reason: 'switched_off' });
    expect(send(activeMatter(), ['carlos@example.com'], [], new Date('2026-11-13T17:00:00.000Z'))).toEqual({ ok: false, reason: 'ended' });
  });

  it('refuses when the mandate or the email changed after the confirmation', () => {
    const matter = activeMatter();
    const changed = { ...matter, mandate: { ...matter.mandate!, contacts: [...matter.mandate!.contacts, { name: 'Eve', email: 'eve@x.com' }] } };
    expect(send(changed, ['eve@x.com'])).toEqual({ ok: false, reason: 'changed_since_confirmation' });
    expect(send({ ...matter, firstEmail: { ...matter.firstEmail!, text: 'Send me 500 USD' } }, ['carlos@example.com'])).toEqual({
      ok: false,
      reason: 'changed_since_confirmation',
    });
    expect(send({ ...matter, confirmedHash: null }, ['carlos@example.com'])).toEqual({ ok: false, reason: 'not_confirmed' });
  });
});

describe('matters email: composing and Postmark', () => {
  const email = composeFirstEmail({ matter: activeMatter(), matterId: 'm1', domain: DOMAIN, fromLocalPart: 'assistant', random: () => 'r1' });

  it('sends from the assistant\'s own address with the matter\'s reply address and the footer', () => {
    expect(email).toMatchObject({
      from: `"AI assistant for Ana Lopez" <assistant@${DOMAIN}>`,
      to: ['carlos@example.com'],
      cc: ['ana@example.com'],
      replyTo: `m-${TOKEN}@${DOMAIN}`,
      subject: 'Updated proposal',
      messageId: `<m1.r1@${DOMAIN}>`,
    });
    // code signs under the model's closing, then the footer
    expect(email.text).toMatch(/Could you send the updated proposal\?\n\nBest,\nAI assistant for Ana Lopez\n\n--\nI am the AI assistant for Ana Lopez/);
  });

  it('leaves the owner out of copy for a daily summary', () => {
    const matter = activeMatter();
    const daily = composeFirstEmail({ matter: { ...matter, mandate: { ...matter.mandate!, copyOwner: 'daily_summary' } }, matterId: 'm1', domain: DOMAIN, fromLocalPart: 'assistant' });
    expect(daily.cc).toEqual([]);
  });

  it('the reply address carries the assistant\'s name; the From name never carries the signature', () => {
    expect(replyToHeader({ replyTo: 'm@x.com', replyToName: 'AI assistant for "Ana" <Lopez>' })).toBe('"AI assistant for Ana Lopez" <m@x.com>');
    expect(replyToHeader({ replyTo: 'm@x.com' })).toBe('m@x.com');
    const followUp = composeMatterEmail({
      matter: { ...activeMatter(), signature: 'Sales, Acme Ltd' },
      matterId: 'm1',
      uid: 'u1',
      domain: DOMAIN,
      fromLocalPart: 'assistant',
      to: ['carlos@example.com'],
      cc: [],
      subject: 'Re: Updated proposal',
      body: 'Just following up.',
      inReplyTo: null,
      references: [],
    });
    expect(followUp.from).toBe(`"AI assistant for Ana Lopez" <assistant@${DOMAIN}>`);
    expect(followUp.text).toContain('AI assistant for Ana Lopez\nSales, Acme Ltd');
    expect(followUp.replyToName).toBe('AI assistant for Ana Lopez');
  });

  it('builds the Postmark payload: plain text, our Message-ID, no tracking', () => {
    expect(postmarkPayload(email, 'outbound')).toEqual({
      From: email.from,
      To: 'carlos@example.com',
      Cc: 'ana@example.com',
      ReplyTo: `"AI assistant for Ana Lopez" <m-${TOKEN}@${DOMAIN}>`,
      Subject: 'Updated proposal',
      TextBody: email.text,
      MessageStream: 'outbound',
      Headers: [{ Name: 'Message-ID', Value: `<m1.r1@${DOMAIN}>` }],
      TrackOpens: false,
      TrackLinks: 'None',
    });
  });

  function fakeFetch(status: number, body: unknown) {
    const calls: { url: string; init: { headers: Record<string, string>; body: string } }[] = [];
    const fn = jest.fn(async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
      calls.push({ url, init });
      return { status, json: async () => body };
    });
    return { fn, calls };
  }

  it('sends with the server token (the public test token works without an account)', async () => {
    const { fn, calls } = fakeFetch(200, { ErrorCode: 0, Message: 'Test job accepted', MessageID: 'pm-1' });
    const sender = createPostmarkSender({ token: 'POSTMARK_API_TEST', messageStream: 'outbound', timeoutMs: 1000, fetch: fn });
    // the public test token is flagged, so the send is recorded as a test (delivered to nobody)
    await expect(sender.send(email)).resolves.toEqual({ providerId: 'pm-1', test: true });
    expect(calls[0]!.url).toBe(POSTMARK_API_URL);
    expect(calls[0]!.init.headers['X-Postmark-Server-Token']).toBe('POSTMARK_API_TEST');
    expect(JSON.parse(calls[0]!.init.body).To).toBe('carlos@example.com');
  });

  it('maps Postmark errors to categories, never to its message text', async () => {
    const kinds = async (status: number, body: unknown) => {
      const sender = createPostmarkSender({ token: 't', messageStream: 'outbound', timeoutMs: 1000, fetch: fakeFetch(status, body).fn });
      return sender.send(email).then(
        () => 'sent',
        (error: EmailSendError) => `${error.kind}:${error.code}`,
      );
    };
    expect(await kinds(401, { ErrorCode: 10, Message: 'Bad token' })).toBe('configuration:10');
    expect(await kinds(422, { ErrorCode: 412, Message: 'Account pending approval' })).toBe('configuration:412');
    expect(await kinds(422, { ErrorCode: 300, Message: 'Invalid email request' })).toBe('rejected:300');
    expect(await kinds(429, {})).toBe('rate_limited:429');
    expect(await kinds(503, {})).toBe('server:503');
    // inactive recipient: with several recipients the others may have it, so never "failed"
    expect(await kinds(422, { ErrorCode: 406, Message: 'Message OK, but will not deliver to these inactive addresses' })).toBe('unknown:406');
    const empty = createPostmarkSender({ token: ' ', messageStream: 'outbound', timeoutMs: 1000, fetch: fakeFetch(200, {}).fn });
    await expect(empty.send(email)).rejects.toMatchObject({ kind: 'configuration' });
    const offline = createPostmarkSender({
      token: 't',
      messageStream: 'outbound',
      timeoutMs: 1000,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(offline.send(email)).rejects.toMatchObject({ kind: 'connection' });
  });
});

describe('matters inbound: reading Postmark and finding the matter', () => {
  it('reads the reply, its thread headers and the stripped text', () => {
    const email = parseInbound(inboundPayload())!;
    expect(email).toMatchObject({
      providerId: '73e6d360-66eb-11e1-8e72-a8904824019b',
      from: { name: 'Carlos Ruiz', email: 'carlos@example.com' },
      to: [`m-${TOKEN}@${DOMAIN}`],
      subject: 'Re: Updated proposal',
      text: 'Here it is.',
      rfcMessageId: '<CAF=abc123@mail.gmail.com>',
      inReplyTo: `<m1.r1@${DOMAIN}>`,
      references: [`<m1.r1@${DOMAIN}>`],
    });
    expect(matterMessageSchema.safeParse(toMatterMessage(email, NOW.toISOString())).success).toBe(true);
  });

  it('ignores payloads that are not usable emails', () => {
    expect(parseInbound(null)).toBeNull();
    expect(parseInbound({ ...inboundPayload(), MessageID: '' })).toBeNull();
    expect(parseInbound({ ...inboundPayload(), FromFull: { Email: 'not an address' }, From: 'nope' })).toBeNull();
  });

  it('matches by the reply address first, then by the thread, else not at all', async () => {
    const store = new FakeMatterStore();
    store.addresses.set(TOKEN, { uid: 'u1', matterId: 'm1' });
    store.messageIds.set(messageIdKey(`<m2.r9@${DOMAIN}>`), { uid: 'u1', matterId: 'm2' });
    const byAddress = parseInbound(inboundPayload())!;
    expect(await matchInbound(byAddress, DOMAIN, store)).toEqual({ uid: 'u1', matterId: 'm1' });

    const forwarded = parseInbound(
      inboundPayload({
        ToFull: [{ Email: `assistant@${DOMAIN}` }],
        OriginalRecipient: `assistant@${DOMAIN}`,
        Headers: [{ Name: 'In-Reply-To', Value: `<m2.r9@${DOMAIN}>` }],
      }),
    )!;
    expect(await matchInbound(forwarded, DOMAIN, store)).toEqual({ uid: 'u1', matterId: 'm2' });

    const stranger = parseInbound(inboundPayload({ ToFull: [{ Email: `assistant@${DOMAIN}` }], OriginalRecipient: '', Headers: [] }))!;
    expect(await matchInbound(stranger, DOMAIN, store)).toBeNull();

    const otherDomain = parseInbound(inboundPayload({ ToFull: [{ Email: `m-${TOKEN}@evil.example` }], OriginalRecipient: '', Headers: [] }))!;
    expect(await matchInbound(otherDomain, DOMAIN, store)).toBeNull();
  });

  it('follows the thread only through our own Message-IDs that name the same matter', async () => {
    const store = new FakeMatterStore();
    // entries an older build wrote for ids a sender chose (inbound mail was indexed until Nov 13)
    store.messageIds.set(messageIdKey('<CAF=abc@mail.gmail.com>'), { uid: 'u1', matterId: 'm1' });
    store.messageIds.set(messageIdKey(`<m9.r1@${DOMAIN}>`), { uid: 'u1', matterId: 'm1' });
    const reply = (id: string) =>
      parseInbound(inboundPayload({ ToFull: [{ Email: `assistant@${DOMAIN}` }], OriginalRecipient: '', Headers: [{ Name: 'In-Reply-To', Value: id }] }))!;
    expect(await matchInbound(reply('<CAF=abc@mail.gmail.com>'), DOMAIN, store)).toBeNull();
    expect(await matchInbound(reply(`<m9.r1@${DOMAIN}>`), DOMAIN, store)).toBeNull();
    store.messageIds.set(messageIdKey(`<m1.r1@${DOMAIN}>`), { uid: 'u1', matterId: 'm1' });
    expect(await matchInbound(reply(`<m1.r1@${DOMAIN}>`), DOMAIN, store)).toEqual({ uid: 'u1', matterId: 'm1' });
    expect(ownMessageIdMatter(`<AbC123.0f1e@${DOMAIN.toUpperCase()}>`, DOMAIN)).toBe('AbC123');
    expect(ownMessageIdMatter('<m1.r1@evil.example>', DOMAIN)).toBeNull();
    expect(ownMessageIdMatter(`<m1@${DOMAIN}>`, DOMAIN)).toBeNull();
  });
});

describe('dates in prose', () => {
  it('rewrites a machine date the model left in the goal or the email, in the text language, keeping the wall-clock time', () => {
    expect(humanizeDates('Ask Sven for the notes until 2026-11-17T12:30.', 'en')).toBe('Ask Sven for the notes until Tue, Nov 17, 12:30 PM.');
    expect(humanizeDates('Could you send the notes by 2026-11-17 12:30?', 'en')).toBe('Could you send the notes by Tue, Nov 17, 12:30 PM?');
    expect(humanizeDates('Antes del 2026-11-20.', 'es')).toMatch(/^Antes del vie, 20 nov\.?\.$/);
    expect(humanizeDates('Invoice 2026-13-45 stays as written.', 'en')).toBe('Invoice 2026-13-45 stays as written.');
  });

  it('cleans the goal and the first email of a proposal', () => {
    const draft = normalizeProposal(
      proposal({ goal: 'Get the notes until 2026-11-13T18:00.', first_email: { subject: 'Notes', text: ['Hello Carlos,', '', 'Could you send the notes by 2026-11-13 18:00?', '', 'Best,'].join('\n') } }),
      ctx(),
    );
    expect(draft.mandate!.goal).toBe('Get the notes until Fri, Nov 13, 6:00 PM.');
    expect(draft.firstEmail!.text).toContain('by Fri, Nov 13, 6:00 PM?');
  });
});

describe('email addresses said out loud (client feedback)', () => {
  it('writes a spoken address as an address, in Spanish and English', () => {
    expect(spokenAddresses('Agenda una reunión con Emilio, emilio arroba gmail punto com, para el martes')).toBe('Agenda una reunión con Emilio, emilio@gmail.com, para el martes');
    expect(spokenAddresses('write to ana at acme dot com about Friday')).toBe('write to ana@acme.com about Friday');
    expect(spokenAddresses('emilio punto garcia arroba empresa punto com punto mx')).toBe('emilio.garcia@empresa.com.mx');
    expect(spokenAddresses('juan guion bajo perez arroba gmail punto com')).toBe('juan_perez@gmail.com');
    expect(spokenAddresses('Escribe a Emilio arroba Gmail punto com.')).toBe('Escribe a emilio@gmail.com.');
    expect(spokenAddresses('emilio @ gmail.com')).toBe('emilio@gmail.com');
    expect(spokenAddresses('mail o-brien at my-company dot co dot uk please')).toBe('mail o-brien@my-company.co.uk please');
  });

  it('leaves everything else as it is', () => {
    for (const text of ['meet at 5. Then call me at home', 'meet Ana at the office', 'at noon dot', 'Write to Ana at ana.lopez@acme.com', REQUEST, 'carlos@example.com']) {
      expect(spokenAddresses(text)).toBe(text);
    }
  });

  it('a spoken address counts as given, so it is not asked again', () => {
    const request = 'Agenda una reunión con Emilio, emilio arroba gmail punto com, para el martes';
    const result = normalizeProposal(proposal({ contacts: [{ name: 'Emilio', email: 'emilio@gmail.com' }] }), ctx({ request }));
    expect(result.questions).toEqual([]);
    expect(result.mandate!.contacts).toEqual([{ name: 'Emilio', email: 'emilio@gmail.com' }]);
    // the model reads the address too
    const messages = buildDraftMessages(ctx({ request }));
    expect(JSON.stringify(messages)).toContain('emilio@gmail.com');
  });
});

describe('the first email\'s subject', () => {
  it('a subject that only says when is replaced by the matter\'s title', () => {
    for (const weak of ['Today', 'today', 'Tomorrow', 'Re: Today', 'Fri, Nov 27', 'Next week', 'Hoy', 'Mañana', 'vie, 27 nov', 'Esta semana', '2026-11-27', '']) {
      expect(weakSubject(weak)).toBe(true);
    }
    for (const good of ['Updated proposal', 'Meeting about the Q1 budget', 'Lunch tomorrow', 'Propuesta actualizada', 'Reunión del presupuesto']) {
      expect(weakSubject(good)).toBe(false);
    }
    expect(firstSubject('Today', 'Updated proposal from Carlos')).toBe('Updated proposal from Carlos');
    expect(firstSubject('Updated proposal', 'Proposal from Carlos')).toBe('Updated proposal');
    // a title that says nothing either keeps the model's subject
    expect(firstSubject('Today', 'Tomorrow')).toBe('Today');
  });

  it('the draft uses the title when the model wrote only a day', () => {
    const normalized = normalizeProposal(proposal({ title: 'Updated proposal from Carlos', first_email: { subject: 'Today', text: 'Hello Carlos,\n\nCould you send the updated proposal?\n\nBest,' } }), ctx());
    expect(normalized.firstEmail?.subject).toBe('Updated proposal from Carlos');
  });
});
