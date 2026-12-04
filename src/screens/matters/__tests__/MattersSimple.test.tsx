/**
 * The simple assistant (client feedback of December 1, 2026): one plain line per request, the
 * short "Check and send" summary, the emails as a chat, the home card and the request page's
 * status box and menu.
 */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { PaperProvider } from 'react-native-paper';

import { I18nProvider, i18n } from '../../../i18n';
import { nextReminder } from '../../../services/matters/matterRecords';
import { AssistantCard } from '../../home/AssistantCard';
import { MattersScreen } from '../MattersScreen';
import { asksAboutRequests, asksEndDate, chatText, matterLine, mayBeAboutRequests, summarizePlan, type MatterCard } from '../matterStatus';

jest.mock('expo-localization', () => ({
  getLocales: jest.fn(() => [{ languageCode: 'en', languageTag: 'en-US' }]),
  getCalendars: jest.fn(() => [{ timeZone: 'Europe/Madrid', uses24hourClock: false }]),
}));
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn() }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => ({}));
jest.mock('../../../config/firebase', () => ({ functions: null, db: null, auth: null, isFirebaseReady: false }));
jest.mock('../../assistant/useVoice', () => ({ useVoiceInput: () => ({ status: 'idle', toggle: jest.fn() }) }));

const mockReadRecord = jest.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve(null));
const mockListMessages = jest.fn((..._args: unknown[]): Promise<unknown[]> => Promise.resolve([]));
const mockListFinished = jest.fn((..._args: unknown[]): Promise<unknown[]> => Promise.resolve([]));
jest.mock('../../../services/matters/matterRecords', () => ({
  ...jest.requireActual<object>('../../../services/matters/matterRecords'),
  readMatterRecord: (...args: unknown[]) => mockReadRecord(...args),
  listMatterMessages: (...args: unknown[]) => mockListMessages(...args),
  listFinishedMatters: (...args: unknown[]) => mockListFinished(...args),
}));

const mockService = {
  listOpen: jest.fn(),
  getPage: jest.fn(),
  decide: jest.fn(),
  ask: jest.fn(),
  streamAsk: jest.fn(),
  draft: jest.fn(),
  message: jest.fn(),
};
jest.mock('../../../services/matters', () => ({
  matterService: new Proxy(
    { isEnabled: () => true },
    {
      get: (target: Record<string, unknown>, key: string) =>
        key in target ? target[key] : (...args: unknown[]): unknown => ((mockService as Record<string, jest.Mock | undefined>)[key] ?? jest.fn(() => Promise.reject(new Error('off'))))(...args),
    },
  ),
  rememberDigest: jest.fn(),
  scheduleBriefings: jest.fn(),
}));

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options);
const NOW = new Date('2026-12-01T12:00:00');
const TODAY_6PM = new Date('2026-12-01T18:00:00').toISOString();

const CARD: MatterCard = {
  id: 't1',
  kind: 'time_proposal',
  status: 'pending',
  reason: 'ask_before_booking',
  quote: 'Friday at 10 works.',
  from: 'Carlos Ruiz <carlos@example.com>',
  draft: null,
  draftHash: null,
  guardFlags: [],
  sendOutcome: null,
  auto: false,
  createdAt: '2026-12-01T10:00:00.000Z',
  slot: { start: new Date('2026-12-04T10:00:00').toISOString(), end: new Date('2026-12-04T10:30:00').toISOString() },
};
const ITEM = { matterId: 'm1', title: 'Invite Vicente', status: 'active' as const, pendingApprovals: 0, meeting: null, contacts: ['Vicente Maldonado'] };

function record(extra: Record<string, unknown> = {}): Parameters<typeof nextReminder>[0] {
  return {
    status: 'active',
    title: 'Invite Vicente',
    updatedAt: '',
    firstSentAt: '2026-12-01T10:00:00.000Z',
    lastOutboundAt: '2026-12-01T10:00:00.000Z',
    lastInboundAt: null,
    resumedAt: null,
    followUpsSent: 0,
    booking: null,
    mandate: { contacts: [{ name: 'Vicente Maldonado', email: 'v@example.com' }], endsAt: '2026-12-20T10:00:00.000Z', followUp: { everyDays: 2, maxCount: 3 }, meeting: null },
    ...extra,
  } as Parameters<typeof nextReminder>[0];
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockService.listOpen.mockResolvedValue([]);
  mockReadRecord.mockResolvedValue(null);
  mockListMessages.mockResolvedValue([]);
  mockListFinished.mockResolvedValue([]);
  // no stream in these tests: the panel asks the callable instead (the fallback)
  mockService.streamAsk.mockRejectedValue(Object.assign(new Error('no stream'), { details: { stream: 'unavailable' } }));
  await i18n.changeLanguage('en');
});

describe('one plain line per request', () => {
  it('a time to book, a booked meeting, waiting with the next reminder, paused, finished', () => {
    const proposed = matterLine({ item: { ...ITEM, pendingApprovals: 1 }, cards: [CARD], language: 'en', t, now: NOW });
    expect(proposed).toMatchObject({ tone: 'need', title: 'Carlos proposed Fri, Dec 4, 10:00 AM', text: 'Needs you: book this time?' });
    expect(proposed.book?.id).toBe('t1');

    const booked = matterLine({ item: { ...ITEM, meeting: { start: TODAY_6PM, end: TODAY_6PM } }, cards: [], language: 'en', t, now: NOW });
    expect(booked).toMatchObject({ tone: 'done', title: 'Vicente accepted: today, 6:00 PM', text: 'The meeting is in your calendar' });

    const waiting = matterLine({
      item: ITEM,
      cards: [],
      record: { matterId: 'm1', status: 'active', title: '', updatedAt: '', endedAt: null, contacts: [], booking: null, durationMinutes: null, nextReminderAt: new Date('2026-12-03T10:00:00').toISOString(), answered: false },
      language: 'en',
      t,
      now: NOW,
    });
    expect(waiting).toMatchObject({ tone: 'wait', title: "Waiting for Vicente's answer", text: 'Invite Vicente. Next reminder on Thursday' });

    expect(matterLine({ item: { ...ITEM, status: 'paused' }, cards: [], language: 'en', t, now: NOW })).toMatchObject({ tone: 'paused', title: 'Paused: Invite Vicente' });
    expect(matterLine({ item: { ...ITEM, status: 'done' }, cards: [], language: 'en', t, now: NOW })).toMatchObject({ tone: 'ended', text: 'Finished' });
  });

  it('Dec 3 (user test): a day without a clock time names the day the assistant understood, and why', () => {
    const dayCard: MatterCard = { ...CARD, slot: null, day: '2026-12-07', reason: 'outside_windows', quote: 'What about next Monday?' };
    const line = matterLine({ item: { ...ITEM, pendingApprovals: 1 }, cards: [dayCard], language: 'en', t, now: NOW });
    expect(line).toMatchObject({ tone: 'need', title: 'Carlos asked for Mon, Dec 7', text: 'That day is outside the days this request allows.' });
    expect(line.book).toBeNull();
    const after = matterLine({ item: { ...ITEM, pendingApprovals: 1 }, cards: [{ ...dayCard, reason: 'after_end' }], language: 'es', t: (key, options) => i18n.t(key, { ...options, lng: 'es' }), now: NOW });
    expect(after).toMatchObject({ title: 'Carlos pidió el lun, 7 dic', text: 'Ese día es posterior a la fecha límite de este encargo.' });
  });

  it('a busy time is information, not a booking; the goal card of a booked meeting reads as done', () => {
    const busy = matterLine({ item: ITEM, cards: [{ ...CARD, reason: 'slot_busy' }], language: 'en', t, now: NOW });
    expect(busy.book).toBeNull();
    expect(busy.text).toBe('That time is not free in your calendar.');
    const goal = { ...CARD, id: 'g1', kind: 'goal_reached' as const, slot: null, reason: null };
    const done = matterLine({ item: { ...ITEM, meeting: { start: TODAY_6PM, end: TODAY_6PM } }, cards: [goal], language: 'en', t, now: NOW });
    expect(done.title).toBe('Vicente accepted: today, 6:00 PM');
  });

  it('in Spanish', async () => {
    await i18n.changeLanguage('es');
    const booked = matterLine({ item: { ...ITEM, meeting: { start: TODAY_6PM, end: TODAY_6PM } }, cards: [], language: 'es', t, now: NOW });
    expect(booked.title).toBe('Vicente aceptó: hoy, 18:00');
    expect(matterLine({ item: ITEM, cards: [], language: 'es', t, now: NOW }).title).toBe('Esperando la respuesta de Vicente');
  });
});

describe('the short summary before sending', () => {
  const EN = [
    'I will email Vicente Maldonado (vicente@example.com) from my own address, as your AI assistant.',
    'Goal: Invite Vicente to meet today at 6:00 pm.',
    'Meeting: 30 minutes, at a free time in your calendar: Tue, Dec 1, 6:00 PM to 6:30 PM. When they pick a free time, I book it in your calendar and send the confirmation.',
    'Follow-ups: if there is no answer, every 2 days, at most 3 times.',
    'Until: Fri, Dec 4, 6:00 PM (Europe/Madrid).',
    'Your copy: one summary a day.',
    'The emails are in Spanish.',
    'I never pay or negotiate money, agree to anything contractual or contact anyone else. Anything outside this, I ask you first.',
    'Nothing is sent until you confirm.',
  ].join('\n');

  it('reads the end date with the zone as a city (December 2) or as its code', () => {
    expect(summarizePlan('Until: Fri, Dec 4, 11:59 PM (Mexico City time).').until).toBe('Fri, Dec 4, 11:59 PM');
    expect(summarizePlan('Hasta: vie, 4 dic, 23:59 (hora de Ciudad de México).').until).toBe('vie, 4 dic, 23:59');
    expect(summarizePlan('Hasta: vie, 4 dic, 23:59 (America/Mexico_City).').until).toBe('vie, 4 dic, 23:59');
  });

  it('reads the plan in English and Spanish', () => {
    expect(summarizePlan(EN)).toEqual({
      to: [{ name: 'Vicente Maldonado', email: 'vicente@example.com' }],
      meeting: { when: 'Tue, Dec 1, 6:00 PM to 6:30 PM', minutes: 30, autoBook: true },
      followUp: { every: 2, max: 3 },
      until: 'Fri, Dec 4, 6:00 PM',
      copy: 'summary',
      emailLanguage: 'Spanish',
    });
    const es = [
      'Voy a escribir a Ana López (ana@example.com) y Luis Gil (luis@example.com) desde mi propia dirección, como tu asistente de IA.',
      'Reunión: 45 minutos, en un hueco libre de tu agenda antes de la fecha límite. Antes de reservarla te pido confirmación.',
      'Seguimiento: ninguno.',
      'Tu copia: cada correo con copia a yo@example.com.',
      'Los correos van en español.',
    ].join('\n');
    expect(summarizePlan(es)).toEqual({
      to: [
        { name: 'Ana López', email: 'ana@example.com' },
        { name: 'Luis Gil', email: 'luis@example.com' },
      ],
      meeting: { when: null, minutes: 45, autoBook: false }, followUp: 'none', until: null, copy: 'cc', emailLanguage: 'español' });
  });

  it('knows the end-date question, which gets quick answers', () => {
    expect(asksEndDate('Until when should I keep working on this?')).toBe(true);
    expect(asksEndDate('¿Hasta cuándo debo seguir con este encargo?')).toBe(true);
    expect(asksEndDate('What is the email address of Carlos?')).toBe(false);
  });
});

describe('the emails as a chat', () => {
  it('leaves out our footer and the quoted earlier emails', () => {
    expect(chatText('Hello Vicente,\n\nSee you at 6.\n\n--\nI am the AI assistant for Ana.')).toBe('Hello Vicente,\n\nSee you at 6.');
    expect(chatText('Yes, perfect.\n\nOn Tue, Dec 1, 2026 at 12:35 PM Ana wrote:\n> Hello')).toBe('Yes, perfect.');
    expect(chatText('Sí, perfecto.\n> antes')).toBe('Sí, perfecto.');
  });
});

describe('the next reminder (as the server counts it)', () => {
  it('every N days after our last email, never after a reply, a booking or the last one', () => {
    expect(nextReminder(record()).at).toBe('2026-12-03T10:00:00.000Z');
    expect(nextReminder(record({ resumedAt: '2026-12-02T09:00:00.000Z' })).at).toBe('2026-12-04T09:00:00.000Z');
    expect(nextReminder(record({ lastInboundAt: '2026-12-01T11:00:00.000Z' }))).toEqual({ at: null, answered: true });
    expect(nextReminder(record({ followUpsSent: 3 })).at).toBeNull();
    expect(nextReminder(record({ booking: { start: TODAY_6PM, end: TODAY_6PM } })).at).toBeNull();
    expect(nextReminder(record({ mandate: { ...record().mandate!, endsAt: '2026-12-02T10:00:00.000Z' } })).at).toBeNull();
  });
});

describe('the AI Assistant card on the home screen', () => {
  function wrap(node: ReactElement): ReactElement {
    return (
      <I18nProvider>
        <PaperProvider>{node}</PaperProvider>
      </I18nProvider>
    );
  }

  it('is not there without requests', async () => {
    await render(wrap(<AssistantCard onOpen={jest.fn()} />));
    expect(screen.queryByTestId('assistant-card')).toBeNull();
  });

  it('shows one line per request, books a time right there, and opens the assistant', async () => {
    const onOpen = jest.fn();
    mockService.listOpen.mockResolvedValue([
      { ...ITEM, matterId: 'm2', title: 'Proposal from Carlos', pendingApprovals: 1, contacts: ['Carlos Ruiz'], updatedAt: '' },
      { ...ITEM, meeting: { start: TODAY_6PM, end: TODAY_6PM }, updatedAt: '' },
    ]);
    mockService.getPage.mockResolvedValue({ matter: {}, approvals: [CARD], proposals: [] });
    mockService.decide.mockResolvedValue({ matterId: 'm2', id: 't1', status: 'approved', outcome: null, taskId: null, matterStatus: 'active' });
    await render(wrap(<AssistantCard onOpen={onOpen} />));
    expect(screen.getByTestId('assistant-card')).toBeTruthy();
    expect(screen.getByTestId('assistant-card-line-m2-title')).toHaveTextContent(/^Carlos proposed /);
    expect(screen.getByTestId('assistant-card-line-m1-title')).toHaveTextContent(/^Vicente accepted: /);
    expect(screen.getByTestId('assistant-card')).toHaveTextContent(/^.*Requests/);
    expect(screen.getByTestId('assistant-card-all')).toHaveTextContent(/See all \(2\)/);
    await act(async () => {
      fireEvent.press(screen.getByTestId('assistant-card-line-m2-book'));
    });
    expect(mockService.decide).toHaveBeenCalledWith({ matterId: 'm2', target: 'approval', id: 't1', action: 'approve' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('assistant-card-line-m1'));
    });
    expect(onOpen).toHaveBeenCalledWith({ matterId: 'm1' });
    await act(async () => {
      fireEvent.press(screen.getByTestId('assistant-card-new'));
    });
    expect(onOpen).toHaveBeenLastCalledWith();
  });
});

describe('the request page', () => {
  // the page says "today" from the real clock: pin it to NOW (timers still advance)
  beforeAll(() => jest.useFakeTimers({ now: NOW, advanceTimers: true }));
  afterAll(() => jest.useRealTimers());

  const PAGE = {
    matter: { ...ITEM, updatedAt: '', meeting: { start: TODAY_6PM, end: new Date('2026-12-01T18:30:00').toISOString() } },
    approvals: [],
    proposals: [],
    events: [{ type: 'meeting_booked', at: '2026-12-01T11:57:00.000Z', detail: 'Tue, Dec 1, 6:00 PM (Europe/Madrid)' }],
    usage: null,
    address: 'm-abc@assistant.meetingguard.ai',
  };

  it('says the result first, shows the emails like a chat, and keeps the rest in the menu', async () => {
    mockService.listOpen.mockResolvedValue([PAGE.matter]);
    mockService.getPage.mockResolvedValue(PAGE);
    mockReadRecord.mockResolvedValue({ matterId: 'm1', status: 'active', title: '', updatedAt: '', endedAt: null, contacts: [], booking: { start: TODAY_6PM, end: TODAY_6PM, meetingId: 'meet1', bookedAt: '2026-12-01T11:57:00.000Z' }, durationMinutes: 30, nextReminderAt: null, answered: true });
    // the reply, then the confirmation that went out when the meeting was booked (Dec 3 audit: "got a
    // confirmation" is said only when that email is there)
    mockListMessages.mockResolvedValue([
      { id: 'b', direction: 'inbound', fromName: 'Vicente Maldonado', fromEmail: 'v@example.com', text: 'Yes, perfect, I will be there.\n> Hello', at: '2026-12-01T11:56:00.000Z', autoReply: false, senderRole: 'contact', failed: false },
      { id: 'c', direction: 'outbound', fromName: null, fromEmail: 'assistant@x', text: 'Hello Vicente, the meeting is confirmed: today at 6 pm.\n\n--\nI am the AI assistant.', at: '2026-12-01T11:57:03.000Z', autoReply: false, senderRole: null, failed: false },
    ]);
    const options: { headerRight?: () => ReactElement<{ onPress(): void }> }[] = [];
    const navigation = { goBack: jest.fn(), setParams: jest.fn(), navigate: jest.fn(), setOptions: (o: (typeof options)[number]) => options.push(o), addListener: jest.fn(() => jest.fn()) };
    await render(
      <I18nProvider>
        <PaperProvider>
          <MattersScreen route={{ params: { matterId: 'm1' } }} navigation={navigation} />
        </PaperProvider>
      </I18nProvider>,
    );
    expect(screen.getByTestId('matters-page-box-title')).toHaveTextContent('Meeting confirmed');
    expect(screen.getByTestId('matters-page-meeting')).toHaveTextContent('today, 6:00 PM (30 min)');
    expect(screen.getByTestId('matters-page-box-text')).toHaveTextContent('It is in your calendar and Vicente got a confirmation.');
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-page-see-calendar'));
    });
    expect(navigation.navigate).toHaveBeenCalledWith('MeetingDetails', { meetingId: 'meet1' });
    expect(screen.getByText('Hello Vicente, the meeting is confirmed: today at 6 pm.')).toBeTruthy();
    expect(screen.getByText('Yes, perfect, I will be there.')).toBeTruthy();
    expect(screen.getByText(/^Your assistant · /)).toBeTruthy();
    expect(screen.getByText(/^Vicente · /)).toBeTruthy();
    // the history is folded; the header's three dots open the menu
    expect(screen.queryByTestId('matters-timeline')).toBeNull();
    const more = options.filter((o) => o.headerRight).pop()!.headerRight!();
    await act(async () => {
      more.props.onPress();
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-page-menu-history'));
    });
    expect(screen.getByTestId('matters-timeline')).toBeTruthy();
  });

  it('Finished (folded) holds the ended requests and the completed ones (meeting booked)', async () => {
    mockService.listOpen.mockResolvedValue([
      { ...ITEM, meeting: { start: TODAY_6PM, end: TODAY_6PM }, updatedAt: '' },
      { ...ITEM, matterId: 'm3', title: 'Brochure', contacts: ['Ana'], updatedAt: '' },
    ]);
    mockListFinished.mockResolvedValue([{ matterId: 'm9', status: 'done', title: 'Brochure for Ana', updatedAt: '', endedAt: null, contacts: [{ name: 'Ana', email: 'a@example.com' }], booking: null, durationMinutes: null, nextReminderAt: null, answered: false }]);
    await render(
      <I18nProvider>
        <PaperProvider>
          <MattersScreen />
        </PaperProvider>
      </I18nProvider>,
    );
    // the request still waiting stays in progress
    expect(screen.getByTestId('matters-open-m3')).toBeTruthy();
    expect(screen.queryByTestId('matters-open-m1')).toBeNull();
    expect(screen.getByTestId('matters-finished-toggle')).toHaveTextContent(/Finished \(2\)/);
    expect(screen.queryByTestId('matters-finished-m9')).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-finished-toggle'));
    });
    expect(screen.getByTestId('matters-finished-m1-title')).toHaveTextContent(/^Vicente accepted: /);
    expect(screen.getByTestId('matters-finished-m9-title')).toHaveTextContent('Brochure for Ana');
  });
});

describe("the entry point for the floating bubble's chat (Dusko's AssistantScreen)", () => {
  it('mayBeAboutRequests: only words that may be about the requests', () => {
    expect(mayBeAboutRequests('Create a meeting tomorrow at 3 pm', [])).toBe(false);
    expect(mayBeAboutRequests('Add a task to call the bank', ['Carlos Ruiz'])).toBe(false);
    expect(mayBeAboutRequests('Ask ana@example.com for the brochure', [])).toBe(true);
    expect(mayBeAboutRequests('Email Lucia about the invoice', [])).toBe(true);
    expect(mayBeAboutRequests('Did Carlos reply?', [])).toBe(true);
    expect(mayBeAboutRequests('What about Vicente?', ['Vicente Maldonado'])).toBe(true);
    expect(mayBeAboutRequests('¿Ha respondido Lucía?', [])).toBe(true);
    expect(mayBeAboutRequests('Escríbele a Ana', [])).toBe(true);
  });

  it("navigate('Matters', { request }) drafts the request at once", async () => {
    mockService.draft.mockResolvedValue({ matterId: 'm5', status: 'draft', title: 'Brochure', readBack: '', questions: ['Until when should I keep working on this?'], firstEmail: null, draftHash: null });
    const navigation = { goBack: jest.fn(), setParams: jest.fn(), navigate: jest.fn(), setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) };
    await render(
      <I18nProvider>
        <PaperProvider>
          <MattersScreen route={{ params: { request: 'Email ana@example.com for the brochure' } }} navigation={navigation} />
        </PaperProvider>
      </I18nProvider>,
    );
    expect(mockService.draft).toHaveBeenCalledWith(expect.objectContaining({ text: 'Email ana@example.com for the brochure', source: 'text' }));
    expect(navigation.setParams).toHaveBeenCalledWith({ request: undefined });
    // quick answers for the end date
    expect(screen.getByTestId('matters-quick-week')).toBeTruthy();
  });
});

describe('the decision in the status box, and "Other time"', () => {
  const PROPOSED = {
    matter: { ...ITEM, pendingApprovals: 1, updatedAt: '', contacts: ['Carlos Ruiz'] },
    approvals: [CARD],
    proposals: [],
    events: [],
    usage: null,
    address: null,
  };

  async function openPage(params: Record<string, string>, page: unknown = PROPOSED): Promise<void> {
    mockService.listOpen.mockResolvedValue([PROPOSED.matter]);
    mockService.getPage.mockResolvedValue(page);
    await render(
      <I18nProvider>
        <PaperProvider>
          <MattersScreen route={{ params }} navigation={{ goBack: jest.fn(), setParams: jest.fn(), setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) }} />
        </PaperProvider>
      </I18nProvider>,
    );
  }

  it('"Carlos proposed Fri 10:00" with Book, Other time and No right in the box', async () => {
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 't1', status: 'declined', outcome: null, taskId: null, matterStatus: 'active' });
    await openPage({ matterId: 'm1' });
    expect(screen.getByTestId('matters-page-box-title')).toHaveTextContent(/^Carlos proposed /);
    expect(screen.getByTestId('matters-page-box-book')).toBeTruthy();
    expect(screen.getByTestId('matters-page-box-other')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-page-box-no'));
    });
    expect(mockService.decide).toHaveBeenCalledWith({ matterId: 'm1', target: 'approval', id: 't1', action: 'decline' });
  });

  it('"Other time" opens the email asking for another time; once written, the proposed time is declined', async () => {
    mockService.message.mockResolvedValue({ matterId: 'm1', id: 'c9', question: null });
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 't1', status: 'declined', outcome: null, taskId: null, matterStatus: 'active' });
    // from the home card or the list: the route names the proposed time
    await openPage({ matterId: 'm1', otherTime: 't1' });
    expect(screen.getByTestId('matters-contact-input').props.value).toBe('That time does not work for me. Please suggest another day and time.');
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-contact-write'));
    });
    expect(mockService.message).toHaveBeenCalledWith('m1', 'That time does not work for me. Please suggest another day and time.');
    expect(mockService.decide).toHaveBeenCalledWith({ matterId: 'm1', target: 'approval', id: 't1', action: 'decline' });
  });

  it('a goal that looks reached is closed from the box', async () => {
    const goal = { ...CARD, id: 'g1', kind: 'goal_reached' as const, slot: null, reason: null };
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 'g1', status: 'approved', outcome: null, taskId: null, matterStatus: 'done' });
    await openPage({ matterId: 'm1' }, { ...PROPOSED, approvals: [goal] });
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-page-box-close'));
    });
    expect(mockService.decide).toHaveBeenCalledWith({ matterId: 'm1', target: 'approval', id: 'g1', action: 'approve' });
  });
});

describe('the box: a new request unless the words ask or instruct (client test of December 2)', () => {
  it('reads a question or an instruction about a running request; anything else is new', () => {
    const contacts = ['Carlos Ruiz'];
    // the client's case: a meeting like a booked one is still a NEW request
    expect(asksAboutRequests('Set meeting next week with Carlos', contacts)).toBe(false);
    expect(asksAboutRequests('Invite Ana at ana@example.com to meet on Friday', contacts)).toBe(false);
    expect(asksAboutRequests('Organiza una reunión con Carlos la semana que viene', contacts)).toBe(false);
    expect(asksAboutRequests('Did Carlos reply?', contacts)).toBe(true);
    expect(asksAboutRequests('¿Ha respondido Carlos?', contacts)).toBe(true);
    expect(asksAboutRequests('Pause Carlos', contacts)).toBe(true);
    expect(asksAboutRequests('Move the deadline to Monday', contacts)).toBe(true);
    expect(asksAboutRequests('Follow up every 3 days', contacts)).toBe(true);
    expect(asksAboutRequests('Tell Carlos I am late', contacts)).toBe(true);
    // telling someone who is not in a running request is a new request
    expect(asksAboutRequests('Tell Lucia the invoice is due', contacts)).toBe(false);
  });

  it('a new request is drafted at once, even with a request running', async () => {
    mockService.listOpen.mockResolvedValue([{ ...ITEM, contacts: ['Carlos Ruiz'], updatedAt: '' }]);
    mockService.draft.mockResolvedValue({ matterId: 'm7', status: 'draft', title: 'Meeting next week', readBack: '', questions: ['Until when should I keep working on this?'], firstEmail: null, draftHash: null });
    await render(
      <I18nProvider>
        <PaperProvider>
          <MattersScreen />
        </PaperProvider>
      </I18nProvider>,
    );
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('matters-request'), 'Set meeting next week with Carlos');
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-prepare'));
    });
    expect(mockService.ask).not.toHaveBeenCalled();
    expect(mockService.draft).toHaveBeenCalledWith(expect.objectContaining({ text: 'Set meeting next week with Carlos' }));
  });

  it('a proposed change also offers "No, it is a new request"', async () => {
    mockService.listOpen.mockResolvedValue([{ ...ITEM, contacts: ['Carlos Ruiz'], updatedAt: '' }]);
    mockService.ask.mockResolvedValue({ intent: 'change', matterId: 'm1', title: 'Set meeting next week', answer: 'I will draft the change to "Set meeting next week" and show you the new plan before it applies.' });
    mockService.draft.mockResolvedValue({ matterId: 'm8', status: 'draft', title: 'Move it', readBack: '', questions: ['Until when should I keep working on this?'], firstEmail: null, draftHash: null });
    await render(
      <I18nProvider>
        <PaperProvider>
          <MattersScreen />
        </PaperProvider>
      </I18nProvider>,
    );
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('matters-request'), 'Move the meeting with Carlos to next week');
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-prepare'));
    });
    expect(screen.getByTestId('matters-ask-yes')).toHaveTextContent('Prepare the change');
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-ask-new-instead'));
    });
    expect(mockService.draft).toHaveBeenCalledWith(expect.objectContaining({ text: 'Move the meeting with Carlos to next week' }));
  });
});

describe('the chat names the contact of the request (client test of December 2)', () => {
  beforeAll(() => jest.useFakeTimers({ now: NOW, advanceTimers: true }));
  afterAll(() => jest.useRealTimers());

  it("a reply from the contact's address shows the contact's name, not the name on that mail account", async () => {
    const page = { matter: { ...ITEM, updatedAt: '' }, approvals: [], proposals: [], events: [], usage: null, address: 'm-abc@assistant.meetingguard.ai' };
    mockService.listOpen.mockResolvedValue([page.matter]);
    mockService.getPage.mockResolvedValue(page);
    mockReadRecord.mockResolvedValue({ matterId: 'm1', status: 'active', title: '', updatedAt: '', endedAt: null, contacts: [{ name: 'Vicente Maldonado', email: 'vicente@example.com' }], booking: null, durationMinutes: 30, nextReminderAt: null, answered: true });
    mockListMessages.mockResolvedValue([
      { id: 'in1', direction: 'inbound', fromName: 'Francisco Vicente Maldonado', fromEmail: 'Vicente@Example.com', text: 'Puede ser el próximo viernes a las 12 del día', at: '2026-12-01T11:40:00.000Z', autoReply: false, senderRole: 'contact', failed: false },
      { id: 'in2', direction: 'inbound', fromName: 'Lucia Perez', fromEmail: 'lucia@example.com', text: 'Hola', at: '2026-12-01T11:45:00.000Z', autoReply: false, senderRole: 'contact', failed: false },
    ]);
    const navigation = { goBack: jest.fn(), setParams: jest.fn(), navigate: jest.fn(), setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) };
    await render(
      <I18nProvider>
        <PaperProvider>
          <MattersScreen route={{ params: { matterId: 'm1' } }} navigation={navigation} />
        </PaperProvider>
      </I18nProvider>,
    );
    expect(screen.getByTestId('matters-chat-in1')).toHaveTextContent(/^Vicente · /);
    // someone who is not a contact of the request keeps the name on their email
    expect(screen.getByTestId('matters-chat-in2')).toHaveTextContent(/^Lucia · /);
  });

  it("Dec 3 (Dusko's test): the conversation shows the latest 2 emails, and managing stays outside History", async () => {
    const page = { matter: { ...ITEM, updatedAt: '' }, approvals: [], proposals: [], events: [{ type: 'created', at: '2026-12-01T11:30:00.000Z' }], usage: null, address: 'm-abc@assistant.meetingguard.ai' };
    mockService.listOpen.mockResolvedValue([page.matter]);
    mockService.getPage.mockResolvedValue(page);
    mockReadRecord.mockResolvedValue({ matterId: 'm1', status: 'active', title: '', updatedAt: '', endedAt: null, contacts: [{ name: 'Sven', email: 'sven@example.com' }], booking: null, durationMinutes: 30, nextReminderAt: null, answered: true });
    const email = (id: string, minute: number, text: string, inbound: boolean) => ({
      id,
      direction: inbound ? 'inbound' : 'outbound',
      fromName: inbound ? 'Sven' : null,
      fromEmail: inbound ? 'sven@example.com' : 'assistant@x',
      text,
      at: `2026-12-01T11:${minute}:00.000Z`,
      autoReply: false,
      senderRole: inbound ? 'contact' : null,
      failed: false,
    });
    mockListMessages.mockResolvedValue([email('e1', 30, 'First email', false), email('e2', 35, 'Not tomorrow', true), email('e3', 40, 'Free times', false), email('e4', 45, 'Monday works', true)]);
    const navigation = { goBack: jest.fn(), setParams: jest.fn(), navigate: jest.fn(), setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) };
    await render(
      <I18nProvider>
        <PaperProvider>
          <MattersScreen route={{ params: { matterId: 'm1' } }} navigation={navigation} />
        </PaperProvider>
      </I18nProvider>,
    );
    // folded: only the latest two emails
    expect(screen.queryByTestId('matters-chat-e1')).toBeNull();
    expect(screen.queryByTestId('matters-chat-e2')).toBeNull();
    expect(screen.getByTestId('matters-chat-e3')).toBeTruthy();
    expect(screen.getByTestId('matters-chat-e4')).toBeTruthy();
    expect(screen.getByTestId('matters-chat-toggle')).toHaveTextContent(/Show all 4 emails$/);
    await act(async () => {
      fireEvent.press(screen.getByTestId('matters-chat-toggle'));
    });
    expect(screen.getByTestId('matters-chat-e1')).toBeTruthy();
    expect(screen.getByTestId('matters-chat-e2')).toBeTruthy();
    expect(screen.getByTestId('matters-chat-toggle')).toHaveTextContent(/Show only the latest$/);
    // History folded: Pause, Add an email, Cancel and Delete are still on the page
    expect(screen.queryByTestId('matters-history')).toBeNull();
    for (const id of ['matters-page-status', 'matters-page-add-email', 'matters-page-cancel', 'matters-page-delete']) expect(screen.getByTestId(id)).toBeTruthy();
  });
});
