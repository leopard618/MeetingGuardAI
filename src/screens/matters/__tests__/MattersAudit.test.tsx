/**
 * The audit of December 3, 2026 (app part): the box's words are asked once, a request that is not
 * running shows its status first, true feedback on "Book it", the screens read again (a server
 * notification, back in the app, a failed action), the box answers the assistant's own questions,
 * a failed load is not "nothing there", a booked request reads the same everywhere, the status
 * line of a first email that did not go out, the add-email dialog, the voice, the texts and the
 * new cards (a day without a time, a failed send, a change of a booked meeting).
 */
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import type { ReactElement } from 'react';
import { BackHandler } from 'react-native';
import { PaperProvider } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { DEFAULT_MATTER_PREFS, MATTER_CONSENT_VERSION } from '../../../core/aiContract';
import { AppError } from '../../../core/errors';
import { appEvents } from '../../../core/events';
import { I18nProvider, i18n } from '../../../i18n';
import { mapMatterError } from '../../../services/matters/matterService';
import type { MatterRecord } from '../../../services/matters/matterRecords';
import { AssistantCard } from '../../home/AssistantCard';
import { AskPanel } from '../AskPanel';
import { MattersScreen, type MattersScreenProps } from '../MattersScreen';
import { matterErrorKey } from '../matterErrors';
import { asksAboutRequests, matterLine, mayBeAboutRequests, planWhen, reminderTime, type MatterCard } from '../matterStatus';
import { useMatterVoice } from '../useMatterVoice';

jest.mock('expo-localization', () => ({
  getLocales: jest.fn(() => [{ languageCode: 'en', languageTag: 'en-US' }]),
  getCalendars: jest.fn(() => [{ timeZone: 'Europe/Madrid', uses24hourClock: false }]),
}));
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn() }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('firebase/firestore', () => ({}));
jest.mock('../../../config/firebase', () => ({ functions: null, db: null, auth: null, isFirebaseReady: false }));
// the dictation: the first voice that registers after a reset is the screen's own (a parent renders
// before the panel under its box); the test plays what the microphone hears through it
const mockVoice: { first: { onFinal(text: string, meta: { autoSend: boolean }): void } | null } = { first: null };
jest.mock('../../assistant/useVoice', () => ({
  useVoiceInput: (handlers: { onFinal(text: string, meta: { autoSend: boolean }): void }) => {
    mockVoice.first = mockVoice.first ?? handlers;
    return { status: 'idle', toggle: jest.fn() };
  },
}));

const mockReadRecord = jest.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve(null));
const mockListMessages = jest.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve([]));
const mockListFinished = jest.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve([]));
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
  streamBriefing: jest.fn(),
  draft: jest.fn(),
  confirm: jest.fn(),
  change: jest.fn(),
  setStatus: jest.fn(),
  message: jest.fn(),
  readNewTime: jest.fn(),
  settings: jest.fn(),
  digest: jest.fn(),
  revise: jest.fn(),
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
  openMailboxSignIn: jest.fn(),
}));

const t = (key: string, options?: Record<string, unknown>): string => i18n.t(key, options);
const NOW = new Date('2026-12-01T12:00:00');
const TODAY_6PM = new Date('2026-12-01T18:00:00').toISOString();
const TODAY_630PM = new Date('2026-12-01T18:30:00').toISOString();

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
const ITEM = { matterId: 'm1', title: 'Proposal from Carlos', status: 'active' as const, pendingApprovals: 0, meeting: null, contacts: ['Carlos Ruiz'], updatedAt: '' };
const PAGE = { matter: ITEM, approvals: [] as MatterCard[], proposals: [], events: [] as { type: string; at: string; detail: string }[], usage: null, address: 'm-abc@assistant.meetingguard.ai' };
const RECORD: MatterRecord = {
  matterId: 'm1',
  status: 'active',
  title: 'Proposal from Carlos',
  updatedAt: '',
  endedAt: null,
  contacts: [{ name: 'Carlos Ruiz', email: 'carlos@example.com' }],
  booking: null,
  durationMinutes: 30,
  nextReminderAt: null,
  answered: false,
};
const CONSENTED = { prefs: DEFAULT_MATTER_PREFS, consent: { version: MATTER_CONSENT_VERSION, at: '2026-11-25T10:00:00.000Z' }, consentVersion: MATTER_CONSENT_VERSION, address: 'assistant@assistant.meetingguard.ai' };
const refused = (why: string): AppError => new AppError('permission_denied', 'matters not_allowed', { details: { reason: 'not_allowed', why } });

function wrap(node: ReactElement): ReactElement {
  return (
    <I18nProvider>
      <PaperProvider>{node}</PaperProvider>
    </I18nProvider>
  );
}

type Navigation = NonNullable<MattersScreenProps['navigation']>;
const nav = (extra: Record<string, unknown> = {}): Navigation =>
  ({ goBack: jest.fn(), setParams: jest.fn(), navigate: jest.fn(), setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()), ...extra }) as unknown as Navigation;

async function renderScreen(props: MattersScreenProps = {}): Promise<void> {
  await render(wrap(<MattersScreen navigation={nav()} {...props} />));
}

async function press(testID: string): Promise<void> {
  await act(async () => {
    fireEvent.press(screen.getByTestId(testID));
  });
}

async function typeInBox(text: string): Promise<void> {
  await act(async () => {
    fireEvent.changeText(screen.getByTestId('matters-request'), text);
  });
  await press('matters-prepare');
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockVoice.first = null;
  appEvents.clear();
  mockService.listOpen.mockResolvedValue([]);
  mockService.getPage.mockResolvedValue(PAGE);
  mockReadRecord.mockResolvedValue(null);
  mockListMessages.mockResolvedValue([]);
  mockListFinished.mockResolvedValue([]);
  // no stream in these tests: the panel asks the callable instead (the fallback)
  mockService.streamAsk.mockRejectedValue(Object.assign(new Error('no stream'), { details: { stream: 'unavailable' } }));
  await i18n.changeLanguage('en');
});

describe('D1: the words of the box are asked once', () => {
  it('opening a request and coming back does not ask the old question again', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    mockService.ask.mockResolvedValue({ intent: 'status', matterId: 'm1', title: 'Proposal from Carlos', answer: 'Carlos has not replied yet.' });
    await renderScreen();
    await typeInBox('Did Carlos reply?');
    expect(mockService.ask).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Carlos has not replied yet.')).toBeTruthy();
    await press('matters-open-m1');
    expect(screen.getByTestId('matters-page')).toBeTruthy();
    await press('matters-back');
    expect(screen.getByTestId('matters-box')).toBeTruthy();
    expect(mockService.ask).toHaveBeenCalledTimes(1);
  });

  it('"Open the request" on the Sent screen leaves the box empty', async () => {
    mockService.draft.mockResolvedValue({
      matterId: 'm5',
      status: 'draft',
      title: 'Brochure',
      readBack: 'I will email Ana (ana@example.com) from my own address, as your AI assistant.',
      questions: [],
      firstEmail: { from: 'assistant@x', to: ['ana@example.com'], cc: [], subject: 'Brochure', text: 'Hello Ana' },
      draftHash: 'a'.repeat(64),
    });
    mockService.confirm.mockResolvedValue({ matterId: 'm5', status: 'active', outcome: 'sent' });
    await renderScreen();
    await typeInBox('Email ana@example.com for the brochure');
    await press('matters-confirm');
    await press('matters-done-open');
    expect(screen.getByTestId('matters-page')).toBeTruthy();
    await press('matters-back');
    expect(screen.getByTestId('matters-request').props.value).toBe('');
  });

  it('Continue and the "Did X reply?" chip wait while the panel is asking', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    let answer: (value: unknown) => void = () => undefined;
    mockService.ask.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await renderScreen();
    await typeInBox('Did Carlos reply?');
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('matters-request'), 'Pause Carlos');
    });
    expect(screen.getByTestId('matters-prepare')).toBeDisabled();
    expect(screen.getByTestId('matters-example-did-reply')).toBeDisabled();
    await act(async () => {
      answer({ intent: 'status', matterId: 'm1', title: null, answer: 'Not yet.' });
    });
    expect(screen.getByTestId('matters-prepare')).toBeEnabled();
  });
});

describe('D2: a request that is not running says its status first', () => {
  it('the line of a paused or cancelled request never offers a booking', () => {
    const paused = matterLine({ item: { ...ITEM, status: 'paused', pendingApprovals: 1 }, cards: [CARD], language: 'en', t, now: NOW });
    expect(paused).toMatchObject({ tone: 'paused', title: 'Paused: Proposal from Carlos', book: null });
    const cancelled = matterLine({ item: { ...ITEM, status: 'cancelled', pendingApprovals: 1 }, cards: [CARD], language: 'en', t, now: NOW });
    expect(cancelled).toMatchObject({ tone: 'ended', text: 'Cancelled', book: null });
  });

  it('a cancelled request with a card left pending shows "Cancelled", no decision and no Ask', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, status: 'cancelled', pendingApprovals: 1 }, approvals: [CARD] });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-box-title')).toHaveTextContent('Cancelled');
    expect(screen.queryByTestId('matters-page-box-book')).toBeNull();
    expect(screen.queryByTestId('matters-cards')).toBeNull();
    expect(screen.queryByTestId('matters-page-quick-ask')).toBeNull();
    expect(screen.queryByTestId('matters-page-finish')).toBeNull();
  });

  it('a paused request says "Paused" with Resume; its cards wait without buttons', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, status: 'paused', pendingApprovals: 1 }, approvals: [CARD] });
    await renderScreen({ route: { params: { matterId: 'm1', otherTime: 't1' } } });
    expect(screen.getByTestId('matters-page-box-title')).toHaveTextContent('Paused');
    expect(screen.getByTestId('matters-page-box-resume')).toBeTruthy();
    expect(screen.queryByTestId('matters-page-box-book')).toBeNull();
    expect(screen.getByTestId('matters-card-t1')).toBeTruthy();
    expect(screen.getByTestId('matters-cards-paused')).toHaveTextContent('This request is paused. Resume it to decide these.');
    expect(screen.queryByTestId('matters-card-approve-t1')).toBeNull();
    // "Other time" from the list needs an active request: no write panel
    expect(screen.queryByTestId('matters-contact-input')).toBeNull();
  });

  it('"Other time" for a card that no longer waits opens nothing', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, approvals: [] });
    await renderScreen({ route: { params: { matterId: 'm1', otherTime: 't1' } } });
    expect(screen.getByTestId('matters-page')).toBeTruthy();
    expect(screen.queryByTestId('matters-contact-input')).toBeNull();
  });
});

describe('D3: true feedback on "Book it"', () => {
  const NEEDY = { ...ITEM, pendingApprovals: 1 };

  it('says why a time could not be booked, and reads the lists again', async () => {
    mockService.listOpen.mockResolvedValue([NEEDY]);
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: NEEDY, approvals: [CARD] });
    mockService.decide.mockRejectedValue(refused('slot_busy'));
    await renderScreen();
    const reads = mockService.listOpen.mock.calls.length;
    await press('matters-open-m1-book');
    expect(Toast.show).toHaveBeenCalledWith({ type: 'error', text1: 'That time is no longer free in your calendar.' });
    expect(Toast.show).not.toHaveBeenCalledWith(expect.objectContaining({ text1: 'Booked. It is in your calendar.' }));
    expect(mockService.listOpen.mock.calls.length).toBeGreaterThan(reads);
  });

  it('"Booked" only when the server booked (a card decided elsewhere answers its own status)', async () => {
    mockService.listOpen.mockResolvedValue([NEEDY]);
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: NEEDY, approvals: [CARD] });
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 't1', status: 'declined', outcome: null, taskId: null, matterStatus: 'active' });
    await renderScreen();
    await press('matters-open-m1-book');
    expect(Toast.show).not.toHaveBeenCalledWith(expect.objectContaining({ text1: 'Booked. It is in your calendar.' }));
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 't1', status: 'approved', outcome: null, taskId: null, matterStatus: 'active' });
    await press('matters-open-m1-book');
    expect(Toast.show).toHaveBeenCalledWith({ type: 'success', text1: 'Booked. It is in your calendar.' });
  });

  it('the home card: the same', async () => {
    mockService.listOpen.mockResolvedValue([NEEDY]);
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: NEEDY, approvals: [CARD] });
    mockService.decide.mockRejectedValue(refused('slot_passed'));
    await render(wrap(<AssistantCard onOpen={jest.fn()} />));
    await press('assistant-card-line-m1-book');
    expect(Toast.show).toHaveBeenCalledWith({ type: 'error', text1: 'That time has already passed.' });
    expect(Toast.show).not.toHaveBeenCalledWith(expect.objectContaining({ text1: 'Booked. It is in your calendar.' }));
  });

  it('every reason of a refusal has its own words (EN and ES), and an unknown one the general ones', async () => {
    const key = (why: string): string => matterErrorKey(refused(why));
    expect(t(key('already_booked'))).toBe('A meeting is already booked for this request. Use Move to change its time.');
    expect(t(key('not_active'))).toBe('This request is not running, so nothing was done.');
    expect(t(key('first_email_not_sent'))).toBe('The first email of this request has not gone out yet, so nothing else can be sent.');
    expect(t(key('meeting_missing'))).toBe('The booked meeting is no longer in your calendar.');
    expect(key('something_new')).toBe('matters:errors.notAllowed');
    await i18n.changeLanguage('es');
    expect(t(key('slot_busy'))).toBe('Esa hora ya no está libre en tu agenda.');
    expect(t(key('slot_passed'))).toBe('Esa hora ya ha pasado.');
  });

  it('the service keeps why the server refused', () => {
    const mapped = mapMatterError({ code: 'functions/permission-denied', details: { reason: 'not_allowed', why: 'already_booked' } });
    expect(mapped.details).toMatchObject({ reason: 'not_allowed', why: 'already_booked' });
    // a value this build does not know is dropped, never a failed parse
    expect(mapMatterError({ code: 'functions/permission-denied', details: { reason: 'not_allowed', why: 'later_value' } }).details).toMatchObject({ reason: 'not_allowed' });
  });

  it('on the page: Book waits while the "other time" email is being written', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, pendingApprovals: 1 }, approvals: [CARD] });
    let written: (value: unknown) => void = () => undefined;
    mockService.message.mockReturnValue(new Promise((resolve) => (written = resolve)));
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 't1', status: 'declined', outcome: null, taskId: null, matterStatus: 'active' });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    await press('matters-page-box-other');
    await press('matters-contact-write');
    expect(screen.getByTestId('matters-page-box-book')).toBeDisabled();
    await act(async () => {
      written({ matterId: 'm1', id: 'c9', question: null });
    });
  });
});

describe('D4: the screens read again', () => {
  it('a server notification about a request reads the lists again', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    await renderScreen();
    const reads = mockService.listOpen.mock.calls.length;
    await act(async () => {
      appEvents.emit('push:assistant', { kind: 'needs_you' });
    });
    expect(mockService.listOpen.mock.calls.length).toBe(reads + 1);
  });

  it('an open request reads itself again on a notification, and after an action that failed', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, pendingApprovals: 1 }, approvals: [CARD] });
    mockService.decide.mockRejectedValue(refused('slot_busy'));
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(mockService.getPage).toHaveBeenCalledTimes(1);
    await act(async () => {
      appEvents.emit('push:assistant', { kind: 'needs_you' });
    });
    expect(mockService.getPage).toHaveBeenCalledTimes(2);
    // the refused card is gone on the server: the page shows it no more
    mockService.getPage.mockResolvedValue({ ...PAGE, approvals: [] });
    await press('matters-page-box-book');
    expect(Toast.show).toHaveBeenCalledWith({ type: 'error', text1: 'That time is no longer free in your calendar.' });
    expect(mockService.getPage).toHaveBeenCalledTimes(3);
    expect(screen.queryByTestId('matters-page-box-book')).toBeNull();
  });

  it('a refresh that fails keeps the page that is on screen', async () => {
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    mockService.getPage.mockRejectedValue(new AppError('offline', 'offline'));
    await act(async () => {
      appEvents.emit('push:assistant', { kind: 'needs_you' });
    });
    expect(screen.getByTestId('matters-page-box')).toBeTruthy();
    expect(screen.queryByTestId('matters-page-error')).toBeNull();
  });

  it('a tapped notification for the request that is already open reads it again', async () => {
    const navigation = nav();
    await render(wrap(<MattersScreen navigation={navigation} route={{ params: { matterId: 'm1' } }} />));
    expect(mockService.getPage).toHaveBeenCalledTimes(1);
    // the screen cleared its params; the tap sets them again
    await screen.rerender(wrap(<MattersScreen navigation={navigation} route={{ params: {} }} />));
    await screen.rerender(wrap(<MattersScreen navigation={navigation} route={{ params: { matterId: 'm1' } }} />));
    expect(mockService.getPage).toHaveBeenCalledTimes(2);
  });

  it('the home card reads again on a notification, and keeps its content when that read fails', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    await render(wrap(<AssistantCard onOpen={jest.fn()} />));
    expect(screen.getByTestId('assistant-card-line-m1')).toBeTruthy();
    mockService.listOpen.mockRejectedValue(new AppError('offline', 'offline'));
    await act(async () => {
      appEvents.emit('push:assistant', { kind: 'needs_you' });
    });
    expect(mockService.listOpen).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('assistant-card-line-m1')).toBeTruthy();
  });
});

describe('D5: the one box answers the assistant, and knows a question in Spanish', () => {
  it('Spanish questions without a question mark, and polite or infinitive instructions', () => {
    const contacts = ['Carlos Ruiz'];
    for (const words of ['Qué pasó con Carlos', 'Está confirmado lo de Carlos', 'Por qué no contesta Carlos', 'Cuándo responde Carlos', 'Pon en pausa lo de Carlos', 'Cancelar el encargo de Carlos', 'Can you pause the request with Carlos', 'Por favor, mueve la reunión al lunes']) {
      expect([words, asksAboutRequests(words, contacts)]).toEqual([words, true]);
    }
    // still a new request
    expect(asksAboutRequests('Organiza una reunión con Carlos la semana que viene', contacts)).toBe(false);
    expect(asksAboutRequests('Invita a Ana a comer el viernes', contacts)).toBe(false);
    expect(mayBeAboutRequests('Respondió Carlos', [])).toBe(true);
    expect(mayBeAboutRequests('Contestó Ana ayer', [])).toBe(true);
    expect(mayBeAboutRequests('Compra pan mañana', [])).toBe(false);
  });

  it('the answer to a question about a change goes to that change, never to a new request', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    mockService.ask.mockResolvedValue({ intent: 'change', matterId: 'm1', title: 'Proposal from Carlos', answer: 'I will draft the change and show you the new plan before it applies.' });
    mockService.change.mockResolvedValueOnce({ matterId: 'm1', status: 'active', title: 'Proposal from Carlos', readBack: '', questions: ['Until when should I keep working on this?'], firstEmail: null, draftHash: null });
    mockService.change.mockResolvedValueOnce({ matterId: 'm1', status: 'active', title: 'Proposal from Carlos', readBack: 'Until: Mon, Dec 7.', questions: [], firstEmail: null, draftHash: 'b'.repeat(64) });
    await renderScreen();
    await typeInBox('Move the deadline of Carlos');
    await press('matters-ask-yes');
    expect(screen.getByText('Until when should I keep working on this?')).toBeTruthy();
    // the box has Continue, not Ask: the hint names the right button
    expect(screen.getByTestId('matters-ask-change-hint')).toHaveTextContent('Answer in the box above and tap Continue.');
    await typeInBox('Until Monday');
    expect(mockService.change).toHaveBeenLastCalledWith('m1', 'Until Monday');
    expect(mockService.draft).not.toHaveBeenCalled();
    expect(mockService.ask).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('matters-ask-change-confirm')).toBeTruthy();
  });

  it('"Which request do you mean?": the next words name it', async () => {
    mockService.listOpen.mockResolvedValue([ITEM, { ...ITEM, matterId: 'm2', title: 'Brochure for Ana', contacts: ['Ana'] }]);
    mockService.ask.mockResolvedValueOnce({ intent: 'unclear', matterId: null, title: null, answer: 'Which request do you mean? Proposal from Carlos, Brochure for Ana' });
    mockService.ask.mockResolvedValueOnce({ intent: 'pause', matterId: 'm1', title: 'Proposal from Carlos', answer: 'Pause "Proposal from Carlos"?' });
    await renderScreen();
    await typeInBox('Pause it');
    expect(screen.getByTestId('matters-ask-answer-hint')).toHaveTextContent('Answer in the box above and tap Continue.');
    // words that would be a new request on their own are the answer here
    await typeInBox('the one with Carlos');
    expect(mockService.ask).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'Pause it\nthe one with Carlos' }));
    expect(mockService.draft).not.toHaveBeenCalled();
    expect(screen.getByTestId('matters-ask-yes')).toHaveTextContent('Pause it');
  });

  it('"What should I tell them?": the answer becomes the email', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    mockService.ask.mockResolvedValue({ intent: 'message', matterId: 'm1', title: 'Proposal from Carlos', answer: 'I will write that to Carlos and show you the email.' });
    mockService.message.mockResolvedValueOnce({ matterId: 'm1', id: null, question: 'What should I tell them?' });
    mockService.message.mockResolvedValueOnce({ matterId: 'm1', id: 'c1', question: null });
    await renderScreen();
    await typeInBox('Tell Carlos something');
    await press('matters-ask-yes');
    expect(screen.getByText('What should I tell them?')).toBeTruthy();
    await typeInBox('I am running 10 minutes late');
    expect(mockService.message).toHaveBeenLastCalledWith('m1', 'I am running 10 minutes late');
    expect(mockService.draft).not.toHaveBeenCalled();
    expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
  });

  it('a question that could not be sent shows the error and comes back to the box', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    mockService.ask.mockRejectedValue(new AppError('offline', 'offline'));
    await renderScreen();
    await typeInBox('Did Carlos reply?');
    expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
    expect(screen.getByTestId('matters-request').props.value).toBe('Did Carlos reply?');
  });
});

describe('D6: a failed load is not "nothing there"', () => {
  it('the first load failed: it says so, with Try again, and not "No requests yet"', async () => {
    mockService.listOpen.mockRejectedValueOnce(new AppError('offline', 'offline'));
    await renderScreen();
    expect(screen.getByTestId('matters-load-failed')).toHaveTextContent(/Your requests could not be loaded right now/);
    expect(screen.queryByTestId('matters-empty')).toBeNull();
    mockService.listOpen.mockResolvedValue([ITEM]);
    await press('matters-load-failed-action');
    expect(screen.queryByTestId('matters-load-failed')).toBeNull();
    expect(screen.getByTestId('matters-open-m1')).toBeTruthy();
  });

  it('a later read that fails keeps the lists (also the finished ones)', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    mockListFinished.mockResolvedValue([{ ...RECORD, matterId: 'm9', status: 'done', title: 'Brochure for Ana' }]);
    await renderScreen();
    mockService.listOpen.mockRejectedValue(new AppError('offline', 'offline'));
    mockListFinished.mockResolvedValue(null);
    await act(async () => {
      appEvents.emit('push:assistant', { kind: 'needs_you' });
    });
    expect(screen.getByTestId('matters-load-failed')).toBeTruthy();
    expect(screen.getByTestId('matters-open-m1')).toBeTruthy();
    expect(screen.getByTestId('matters-finished-toggle')).toHaveTextContent(/Finished \(1\)/);
  });

  it('the emails could not be read: said so, with Try again', async () => {
    mockListMessages.mockResolvedValueOnce(null);
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-chat-failed')).toHaveTextContent(/The emails could not be loaded right now\./);
    expect(screen.queryByTestId('matters-chat-empty')).toBeNull();
    mockListMessages.mockResolvedValue([{ id: 'a', direction: 'outbound', fromName: null, fromEmail: 'assistant@x', text: 'Hello Carlos', at: '2026-12-01T10:00:00.000Z', autoReply: false, senderRole: null, failed: false }]);
    await press('matters-chat-retry');
    expect(screen.queryByTestId('matters-chat-failed')).toBeNull();
    expect(screen.getByText('Hello Carlos')).toBeTruthy();
  });

  it('emails deleted after the retention period are not "they show here once they go out"', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, status: 'done' }, events: [{ type: 'emails_deleted', at: '2026-12-01T10:00:00.000Z', detail: '' }] });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-chat-empty')).toHaveTextContent('The emails of this request were deleted after the retention period.');
  });
});

describe('D7: a booked request, and "Mark as done"', () => {
  const BOOKED = { ...ITEM, pendingApprovals: 1, meeting: { start: TODAY_6PM, end: TODAY_630PM } };
  const GOAL: MatterCard = { ...CARD, id: 'g1', kind: 'goal_reached', slot: null, reason: null, quote: null };

  beforeAll(() => jest.useFakeTimers({ now: NOW, advanceTimers: true }));
  afterAll(() => jest.useRealTimers());

  it('old data: the goal card of a booked request is a small choice in the box, not "Needs you"', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: BOOKED, approvals: [GOAL] });
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 'g1', status: 'approved', outcome: null, taskId: null, matterStatus: 'done' });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-box-title')).toHaveTextContent('Meeting confirmed');
    expect(screen.queryByTestId('matters-cards')).toBeNull();
    expect(screen.getByTestId('matters-page-goal')).toHaveTextContent(/Close this request\?/);
    await press('matters-page-goal-close');
    expect(mockService.decide).toHaveBeenCalledWith({ matterId: 'm1', target: 'approval', id: 'g1', action: 'approve' });
  });

  it('"Mark as done" (the page and the header menu) finishes a running request', async () => {
    mockService.listOpen.mockResolvedValue([BOOKED]);
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...BOOKED, pendingApprovals: 0 } });
    mockService.setStatus.mockResolvedValue({ matterId: 'm1', status: 'done' });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-finish')).toHaveTextContent(/Mark as done$/);
    await press('matters-page-finish');
    expect(mockService.setStatus).toHaveBeenCalledWith('m1', 'finish');
    expect(Toast.show).toHaveBeenCalledWith({ type: 'success', text1: 'Request marked as done. Nothing more will be sent.' });
    // back on the list
    expect(screen.getByTestId('matters-box')).toBeTruthy();
  });

  it('"...and Carlos got a confirmation." only when a confirmation went out', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...BOOKED, pendingApprovals: 0 }, events: [{ type: 'meeting_booked', at: '2026-12-01T11:57:00.000Z', detail: '' }] });
    mockReadRecord.mockResolvedValue({ ...RECORD, booking: { start: TODAY_6PM, end: TODAY_630PM, meetingId: 'meet1', bookedAt: '2026-12-01T11:57:00.000Z' } });
    // only the first email and the reply: the confirmation did not go out
    mockListMessages.mockResolvedValue([
      { id: 'a', direction: 'outbound', fromName: null, fromEmail: 'assistant@x', text: 'Hello Carlos', at: '2026-12-01T11:35:00.000Z', autoReply: false, senderRole: null, failed: false },
      { id: 'b', direction: 'inbound', fromName: 'Carlos Ruiz', fromEmail: 'carlos@example.com', text: 'Yes', at: '2026-12-01T11:56:00.000Z', autoReply: false, senderRole: 'contact', failed: false },
      { id: 'c', direction: 'outbound', fromName: null, fromEmail: 'assistant@x', text: 'Confirmed', at: '2026-12-01T11:57:03.000Z', autoReply: false, senderRole: null, failed: true },
    ]);
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-box-text')).toHaveTextContent('It is in your calendar.');
  });
});

describe('D8: the status line', () => {
  it('a first email that did not go out is not "Waiting for the answer"', () => {
    const failed = matterLine({ item: ITEM, cards: [], record: { ...RECORD, firstSend: { state: 'failed', inactiveRecipient: false } }, language: 'en', t, now: NOW });
    expect(failed).toMatchObject({ tone: 'need', title: 'Your email to Carlos was not sent', text: 'Open it to try again' });
    const unknown = matterLine({ item: ITEM, cards: [], record: { ...RECORD, firstSend: { state: 'unknown', inactiveRecipient: false } }, language: 'es', t: (key, options) => i18n.t(key, { ...options, lng: 'es' }), now: NOW });
    expect(unknown).toMatchObject({ tone: 'need', title: 'No se pudo confirmar tu correo a Carlos', text: 'Puede que haya salido. Nunca se envía dos veces' });
  });

  it('the page of such a request says it in the box', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, firstSend: { state: 'failed', draftHash: 'c'.repeat(64) } });
    mockService.confirm.mockResolvedValue({ matterId: 'm1', status: 'active', outcome: 'sent' });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-box-title')).toHaveTextContent('Your email to Carlos was not sent');
    // sent again: it is an email, not a reply
    await press('matters-page-first-retry');
    expect(Toast.show).toHaveBeenCalledWith({ type: 'success', text1: 'Email sent.' });
  });

  it('"your copy shows whether it arrived" only with a copy', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, firstSend: { state: 'unknown', draftHash: null } });
    mockReadRecord.mockResolvedValue({ ...RECORD, copy: false });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-first-unknown')).toHaveTextContent(/It is not clear whether the first email went out\. It is never sent twice\.$/);
    expect(screen.getByTestId('matters-page-box-title')).toHaveTextContent('Your email to Carlos could not be confirmed');
  });

  it('with a copy it says that the copy shows whether it arrived; not when the address refused it', async () => {
    mockService.getPage.mockResolvedValue({ ...PAGE, firstSend: { state: 'unknown', draftHash: null } });
    mockReadRecord.mockResolvedValue({ ...RECORD, copy: true, firstSend: { state: 'unknown', inactiveRecipient: false } });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-first-unknown')).toHaveTextContent(/your copy shows whether it arrived\.$/);
  });

  it('the next reminder respects the working days and hours, and is never in the past', () => {
    const hours = { workStart: '09:00', workEnd: '18:00', workDays: [1, 2, 3, 4, 5] };
    // due on Saturday, December 5, at 10:00: it goes out on Monday at 9:00
    expect(new Date(reminderTime(new Date('2026-12-05T10:00:00').toISOString(), hours, NOW)!)).toEqual(new Date('2026-12-07T09:00:00'));
    // due on a working day before the hours start: that morning
    expect(new Date(reminderTime(new Date('2026-12-03T07:00:00').toISOString(), hours, NOW)!)).toEqual(new Date('2026-12-03T09:00:00'));
    // due after the hours end: the next working morning
    expect(new Date(reminderTime(new Date('2026-12-04T20:00:00').toISOString(), hours, NOW)!)).toEqual(new Date('2026-12-07T09:00:00'));
    // already due: now (inside the hours), never a past date
    expect(new Date(reminderTime(new Date('2026-11-27T10:00:00').toISOString(), hours, NOW)!)).toEqual(NOW);
    expect(new Date(reminderTime(new Date('2026-11-27T10:00:00').toISOString(), null, NOW)!)).toEqual(NOW);
    expect(reminderTime(null, hours, NOW)).toBeNull();
    const line = matterLine({ item: ITEM, cards: [], record: { ...RECORD, nextReminderAt: new Date('2026-12-05T10:00:00').toISOString() }, language: 'en', t, now: NOW, hours });
    expect(line.text).toBe('Proposal from Carlos. Next reminder on Monday');
    const past = matterLine({ item: ITEM, cards: [], record: { ...RECORD, nextReminderAt: new Date('2026-11-27T10:00:00').toISOString() }, language: 'en', t, now: NOW, hours });
    expect(past.text).toBe('Proposal from Carlos. Next reminder today');
  });
});

describe('D9: "Add an email to this request" is a dialog', () => {
  it('opens from the header menu and from the row at the end of the page', async () => {
    const options: { headerRight?: () => ReactElement<{ onPress(): void }> }[] = [];
    const navigation = nav({ setOptions: (o: (typeof options)[number]) => options.push(o) });
    await render(wrap(<MattersScreen navigation={navigation} route={{ params: { matterId: 'm1' } }} />));
    expect(screen.queryByText(PAGE.address)).toBeNull();
    const more = options.filter((o) => o.headerRight).pop()!.headerRight!();
    await act(async () => {
      more.props.onPress();
    });
    await press('matters-page-menu-add-email');
    expect(screen.getByTestId('matters-page-add-email-panel')).toBeTruthy();
    expect(screen.getByText(PAGE.address)).toBeTruthy();
    expect(screen.getByText(/It only works from that mailbox\./)).toBeTruthy();
    await press('matters-page-add-email-close');
    expect(screen.queryByText(PAGE.address)).toBeNull();
    await press('matters-page-add-email');
    expect(screen.getByText(PAGE.address)).toBeTruthy();
  });
});

describe('D10: the voice', () => {
  const handlers = { language: 'en' as const, onTranscript: jest.fn(), onFinal: jest.fn(), onProblem: jest.fn() };

  it('a voice that goes away stops only what it was saying itself', async () => {
    const quiet = await renderHook(() => useMatterVoice(handlers));
    await quiet.unmount();
    expect(Speech.stop).not.toHaveBeenCalled();
    const talking = await renderHook(() => useMatterVoice(handlers));
    await act(async () => {
      talking.result.current.speak('Hello');
    });
    jest.mocked(Speech.stop).mockClear();
    await talking.unmount();
    expect(Speech.stop).toHaveBeenCalledTimes(1);
  });

  it('the briefing of a notification starts once, not again when Ask is opened again', async () => {
    mockService.streamBriefing.mockResolvedValue({ text: 'You meet Carlos.', matterId: 'm1', title: 'Proposal from Carlos' });
    await renderScreen({ route: { params: { matterId: 'm1', brief: true } } });
    expect(mockService.streamBriefing).toHaveBeenCalledTimes(1);
    await press('matters-page-quick-ask');
    await press('matters-page-quick-ask');
    expect(screen.getByTestId('matters-page-ask-panel')).toBeTruthy();
    expect(mockService.streamBriefing).toHaveBeenCalledTimes(1);
  });

  it('"Read aloud" becomes "Stop talking" while it reads', async () => {
    mockService.settings.mockResolvedValue(CONSENTED);
    mockService.digest.mockResolvedValue({
      generatedAt: '2026-12-01T07:00:00.000Z',
      needsYou: 0,
      sections: { moved: [], needsYou: [], followUps: [], meetings: [] },
      spoken: 'Nothing new on your requests.',
      briefings: [],
      briefingMinutes: 30,
    });
    await renderScreen();
    await press('matters-settings-open');
    expect(screen.getByTestId('matters-digest-read')).toHaveTextContent(/Read aloud$/);
    await press('matters-digest-read');
    expect(Speech.speak).toHaveBeenCalledWith('Nothing new on your requests.', expect.anything());
    expect(screen.getByTestId('matters-digest-read')).toHaveTextContent(/Stop talking$/);
    await press('matters-digest-read');
    expect(Speech.stop).toHaveBeenCalled();
    expect(screen.getByTestId('matters-digest-read')).toHaveTextContent(/Read aloud$/);
  });

  it('a question dictated in the box is answered aloud; a typed one is not', async () => {
    mockService.listOpen.mockResolvedValue([ITEM]);
    mockService.ask.mockResolvedValue({ intent: 'status', matterId: 'm1', title: 'Proposal from Carlos', answer: 'Carlos has not replied yet.' });
    await renderScreen();
    await typeInBox('Did Carlos reply?');
    expect(Speech.speak).not.toHaveBeenCalled();
    await act(async () => {
      mockVoice.first!.onFinal('Did Carlos reply?', { autoSend: true });
    });
    expect(mockService.ask).toHaveBeenCalledTimes(2);
    expect(Speech.speak).toHaveBeenCalledWith('Carlos has not replied yet.', expect.anything());
  });

  it('a dictated answer to a draft question gets the next question read aloud', async () => {
    const question = (text: string) => ({ matterId: 'm5', status: 'draft', title: 'Brochure', readBack: '', questions: [text], firstEmail: null, draftHash: null });
    mockService.draft.mockResolvedValue(question('What is the email address of Ana?'));
    mockService.revise.mockResolvedValue(question('Until when should I keep working on this?'));
    await renderScreen();
    await typeInBox('Ask Ana for the brochure');
    expect(Speech.speak).not.toHaveBeenCalled();
    // the first words said in this draft: `spoken` is not set yet when the answer is sent
    await act(async () => {
      mockVoice.first!.onFinal('ana at example dot com', { autoSend: true });
    });
    expect(mockService.revise).toHaveBeenCalledWith('m5', 'ana@example.com');
    expect(Speech.speak).toHaveBeenCalledWith('Until when should I keep working on this?', expect.anything());
  });

  it('the panel says the answer aloud for words that were spoken', async () => {
    mockService.ask.mockResolvedValue({ intent: 'status', matterId: null, title: null, answer: 'Two requests are running.' });
    const taken = jest.fn();
    await render(wrap(<AskPanel hideInput incoming={{ id: 1, text: 'How are my requests', spoken: true }} onIncomingTaken={taken} onChanged={jest.fn()} />));
    expect(taken).toHaveBeenCalledWith(1);
    expect(Speech.speak).toHaveBeenCalledWith('Two requests are running.', expect.anything());
  });
});

describe('D11: the Android back button of the settings', () => {
  it('is handled only while the Requests screen is the one on top', async () => {
    const backHandlers: ((...args: never[]) => boolean | null | undefined)[] = [];
    const add = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      backHandlers.push(handler);
      return { remove: () => backHandlers.splice(backHandlers.indexOf(handler), 1) };
    });
    let focused = false;
    mockService.settings.mockResolvedValue(CONSENTED);
    await renderScreen({ navigation: nav({ isFocused: () => focused }) });
    await press('matters-settings-open');
    let handled: boolean | null | undefined;
    // another screen is open over the settings: the press is not taken
    await act(async () => {
      handled = backHandlers[backHandlers.length - 1]?.();
    });
    expect(handled).toBe(false);
    expect(screen.getByTestId('matters-settings')).toBeTruthy();
    focused = true;
    await act(async () => {
      handled = backHandlers[backHandlers.length - 1]?.();
    });
    expect(handled).toBe(true);
    expect(screen.queryByTestId('matters-settings')).toBeNull();
    add.mockRestore();
  });
});

describe('D12: texts', () => {
  it('"Every day, at most once." in English and Spanish', async () => {
    mockService.settings.mockResolvedValue({ ...CONSENTED, prefs: { ...DEFAULT_MATTER_PREFS, followUpEveryDays: 1, followUpMaxCount: 1 } });
    await renderScreen();
    await press('matters-settings-open');
    expect(screen.getByTestId('matters-settings-follow-summary')).toHaveTextContent('Every day, at most once.');
    await press('matters-settings-every-plus');
    await press('matters-settings-max-plus');
    expect(screen.getByTestId('matters-settings-follow-summary')).toHaveTextContent('Every 2 days, at most 2 times.');
    expect(i18n.t('matters:settings.followUpsSummary', { lng: 'es', every: i18n.t('matters:settings.followUpsEvery', { lng: 'es', count: 1 }), max: i18n.t('matters:settings.followUpsMax', { lng: 'es', count: 1 }) })).toBe(
      'Cada día, como máximo una vez.',
    );
    expect(i18n.t('matters:settings.followUpsEvery', { lng: 'es', count: 3 })).toBe('Cada 3 días');
    expect(i18n.t('matters:settings.followUpsMax', { lng: 'es', count: 3 })).toBe('como máximo 3 veces');
  });

  it('the copy rule is chosen with chips (never cut labels)', async () => {
    mockService.settings.mockResolvedValue(CONSENTED);
    await renderScreen();
    await press('matters-settings-open');
    expect(screen.getByTestId('matters-settings-copy-cc')).toHaveTextContent(/A copy of each email$/);
    await press('matters-settings-copy-summary');
    expect(screen.getByTestId('matters-settings-save')).toBeTruthy();
    expect(screen.getByTestId('matters-settings-summary-time')).toBeTruthy();
  });

  it('the owner\'s own proposed time reads "You proposed", not the owner\'s name', () => {
    const own: MatterCard = { ...CARD, reason: 'owner_confirmed', from: 'Ana Lopez <ana@example.com>' };
    const line = matterLine({ item: { ...ITEM, pendingApprovals: 1 }, cards: [own], language: 'en', t, now: NOW });
    expect(line.title).toBe('You proposed Fri, Dec 4, 10:00 AM');
    expect(line.book?.id).toBe('t1');
  });

  it('a waiting email whose reason is the daily limit says so in its own words; "Write to them" for an address', async () => {
    const draft: MatterCard = { ...CARD, id: 'r1', kind: 'reply_draft', reason: 'cap_reached', slot: null, quote: null, draft: { to: ['carlos@example.com'], cc: [], subject: 'Re: Proposal', text: 'Hello' }, draftHash: 'd'.repeat(64) };
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, pendingApprovals: 1, contacts: ['carlos@example.com'] }, approvals: [draft] });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-card-reason-r1')).toHaveTextContent("Today's limit for automatic emails was reached, so this one waits for you to send it.");
    expect(screen.getByTestId('matters-page-quick-write')).toHaveTextContent(/Write to them$/);
  });
});

describe('D13: accessibility', () => {
  it('the buttons of a line are beside its pressable area, not inside it', async () => {
    mockService.listOpen.mockResolvedValue([{ ...ITEM, pendingApprovals: 1 }]);
    mockService.getPage.mockResolvedValue({ ...PAGE, approvals: [CARD] });
    await renderScreen();
    expect(screen.getByTestId('matters-open-m1-book')).toBeTruthy();
    expect(within(screen.getByTestId('matters-open-m1')).queryByTestId('matters-open-m1-book')).toBeNull();
  });

  it('the menu rows are not inside the scrim; the toggles say whether they are open', async () => {
    const options: { headerRight?: () => ReactElement<{ onPress(): void }> }[] = [];
    await render(wrap(<MattersScreen navigation={nav({ setOptions: (o: (typeof options)[number]) => options.push(o) })} route={{ params: { matterId: 'm1' } }} />));
    expect(screen.getByLabelText('Ask, closed')).toBeTruthy();
    await press('matters-page-quick-ask');
    expect(screen.getByLabelText('Ask, open')).toBeTruthy();
    const more = options.filter((o) => o.headerRight).pop()!.headerRight!();
    await act(async () => {
      more.props.onPress();
    });
    expect(screen.getByTestId('matters-page-menu-status')).toBeTruthy();
    expect(within(screen.getByTestId('matters-page-menu-scrim')).queryByTestId('matters-page-menu-status')).toBeNull();
  });

  it('the conversation toggle says whether it is unfolded', async () => {
    const email = (id: string, minute: number) => ({ id, direction: 'outbound', fromName: null, fromEmail: 'assistant@x', text: `Email ${id}`, at: `2026-12-01T11:${minute}:00.000Z`, autoReply: false, senderRole: null, failed: false });
    mockListMessages.mockResolvedValue([email('e1', 30), email('e2', 35), email('e3', 40)]);
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-chat-toggle').props.accessibilityState).toMatchObject({ expanded: false });
    await press('matters-chat-toggle');
    expect(screen.getByTestId('matters-chat-toggle').props.accessibilityState).toMatchObject({ expanded: true });
    expect(screen.getByText('Email e1')).toBeTruthy();
  });
});

describe('the new cards', () => {
  beforeAll(() => jest.useFakeTimers({ now: NOW, advanceTimers: true }));
  afterAll(() => jest.useRealTimers());

  it('D14: a day without a time, as the server returns it: the day, its reason, and the line', async () => {
    const dayCard = { ...CARD, slot: null, day: '2026-12-07', reason: 'outside_windows' as const, quote: 'What about next Monday?' };
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, pendingApprovals: 1 }, approvals: [dayCard] });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-box-title')).toHaveTextContent('Carlos asked for Mon, Dec 7');
    expect(screen.getByTestId('matters-page-box-text')).toHaveTextContent('That day is outside the days this request allows.');
    expect(screen.getByTestId('matters-card-day-t1')).toHaveTextContent('Day: Mon, Dec 7');
    expect(screen.getByTestId('matters-card-reason-t1')).toHaveTextContent('That day is outside the days this request allows.');
    // no time to book: "Mark as read" and "Other time", with words that fit a day
    expect(screen.queryByTestId('matters-page-box-book')).toBeNull();
    expect(screen.getByTestId('matters-page-box-ok')).toHaveTextContent('Mark as read');
    await press('matters-page-box-other');
    expect(screen.getByTestId('matters-contact-input').props.value).toBe('That day does not work for me. Please suggest another day and time.');
  });

  it('a change of a booked meeting with a time: "Move to this time" / "Keep the booked time"', async () => {
    const change: MatterCard = { ...CARD, reason: 'booked_change', quote: 'Can we do Friday at 10 instead?' };
    const booked = { ...ITEM, pendingApprovals: 1, meeting: { start: TODAY_6PM, end: TODAY_630PM } };
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: booked, approvals: [change] });
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 't1', status: 'approved', outcome: null, taskId: null, matterStatus: 'active' });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-page-box-text')).toHaveTextContent('A meeting is already booked. They ask to change it.');
    expect(screen.getByTestId('matters-page-meeting')).toHaveTextContent(/Meeting booked: today, 6:00 PM/);
    expect(screen.getByText('They ask to change the meeting')).toBeTruthy();
    expect(screen.queryByTestId('matters-page-box-book')).toBeNull();
    expect(screen.getByTestId('matters-page-box-keep')).toHaveTextContent('Keep the booked time');
    await press('matters-page-box-move-to');
    expect(mockService.decide).toHaveBeenCalledWith({ matterId: 'm1', target: 'approval', id: 't1', action: 'approve' });
    expect(Toast.show).toHaveBeenCalledWith({ type: 'success', text1: 'Moved. It is in your calendar.' });
    // never a booking from the list for such a card
    expect(matterLine({ item: booked, cards: [change], language: 'en', t, now: NOW }).book).toBeNull();
  });

  it('a change without a time, and another time zone, are information with their own words', async () => {
    const noTime: MatterCard = { ...CARD, id: 'b1', reason: 'booked_change', slot: null, quote: 'Can we reschedule?' };
    const zone: MatterCard = { ...CARD, id: 'z1', reason: 'other_zone', slot: null, quote: 'Monday at 10 am CET' };
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, pendingApprovals: 2 }, approvals: [zone, noTime] });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-card-reason-z1')).toHaveTextContent('The reply names another time zone, so I ask you first.');
    expect(screen.getByTestId('matters-card-reason-b1')).toHaveTextContent('A meeting is already booked. They ask to change it.');
    expect(matterLine({ item: ITEM, cards: [zone], language: 'en', t, now: NOW })).toMatchObject({ title: 'Carlos replied', text: 'The reply names another time zone, so I ask you first.', book: null });
    expect(i18n.t('matters:card.reason.other_zone', { lng: 'es' })).toBe('La respuesta menciona otra zona horaria, así que te pregunto primero.');
    expect(i18n.t('matters:card.approve.move', { lng: 'es' })).toBe('Mover a esta hora');
  });

  it('a reply whose send failed is back, and says so', async () => {
    const back: MatterCard = { ...CARD, id: 'r1', kind: 'reply_draft', reason: 'auto_reply_off', slot: null, quote: null, sendOutcome: 'failed', draft: { to: ['carlos@example.com'], cc: [], subject: 'Re: Proposal', text: 'Hello' }, draftHash: 'd'.repeat(64) };
    const auto: MatterCard = { ...back, id: 'r2', reason: 'send_failed' };
    mockService.getPage.mockResolvedValue({ ...PAGE, matter: { ...ITEM, pendingApprovals: 2 }, approvals: [back, auto] });
    mockService.decide.mockResolvedValue({ matterId: 'm1', id: 'r1', status: 'approved', outcome: 'sent', taskId: null, matterStatus: 'active' });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByTestId('matters-card-send-failed-r1')).toHaveTextContent('The last try to send this failed. You can send it again.');
    // the automatic reply that failed says it as its reason (not twice)
    expect(screen.getByTestId('matters-card-reason-r2')).toHaveTextContent('This email could not be sent. You can send it again.');
    expect(screen.queryByTestId('matters-card-send-failed-r2')).toBeNull();
    await press('matters-card-approve-r1');
    expect(mockService.decide).toHaveBeenCalledWith({ matterId: 'm1', target: 'approval', id: 'r1', action: 'approve', draftHash: 'd'.repeat(64) });
  });
});

describe('Check and send: an exact time plus wider days', () => {
  it('planWhen reads the read-back in English and Spanish, and leaves anything else as written', () => {
    expect(planWhen('Sat, Dec 5, 5:00 PM to 5:30 PM; Fri, Dec 4 to Fri, Dec 18')).toEqual({ times: 'Sat, Dec 5, 5:00 PM to 5:30 PM', until: 'Fri, Dec 18' });
    expect(planWhen('sáb, 5 dic, 17:00 a 17:30; vie, 4 dic a vie, 18 dic')).toEqual({ times: 'sáb, 5 dic, 17:00 a 17:30', until: 'vie, 18 dic' });
    expect(planWhen('Tue, Dec 1, 6:00 PM to 6:30 PM')).toEqual({ times: 'Tue, Dec 1, 6:00 PM to 6:30 PM', until: null });
    expect(planWhen('Mon, Nov 16 to Fri, Nov 20')).toEqual({ times: 'Mon, Nov 16 to Fri, Nov 20', until: null });
    expect(planWhen('Tue, Nov 17; Wed, Nov 18')).toEqual({ times: 'Tue, Nov 17; Wed, Nov 18', until: null });
  });

  it('the summary says the time, then "or another free time until"', async () => {
    mockService.draft.mockResolvedValue({
      matterId: 'm5',
      status: 'draft',
      title: 'Meeting with Sven',
      readBack: [
        'I will email Sven (sven@example.com) from my own address, as your AI assistant.',
        'Meeting: 30 minutes, at a free time in your calendar: Sat, Dec 5, 5:00 PM to 5:30 PM; Fri, Dec 4 to Fri, Dec 18. When they pick a free time, I book it in your calendar and send the confirmation.',
        'Follow-ups: none.',
      ].join('\n'),
      questions: [],
      firstEmail: { from: 'assistant@x', to: ['sven@example.com'], cc: [], subject: 'Meeting', text: 'Hello Sven' },
      draftHash: 'a'.repeat(64),
    });
    await renderScreen();
    await typeInBox('Meeting with Sven at sven@example.com tomorrow at 5 PM, and ask his availability over the next two weeks');
    expect(screen.getByTestId('matters-check-meeting')).toHaveTextContent(/Sat, Dec 5, 5:00 PM to 5:30 PM, or another free time until Fri, Dec 18 · 30 min/);
    expect(i18n.t('matters:simple.check.meetingOr', { lng: 'es', times: 'sáb, 5 dic, 17:00 a 17:30', until: 'vie, 18 dic' })).toBe('sáb, 5 dic, 17:00 a 17:30, u otro hueco libre hasta el vie, 18 dic');
  });
});
