/**
 * A5: the assistant complete in the app. The consent before first use, "Today" (the morning
 * digest), the settings page, a briefing notification opening its matter and starting the
 * briefing, a first email that did not go out, "Add an email to this matter", and the voice that
 * speaks an answer while it is still being written.
 */
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import * as Speech from 'expo-speech';
import { Alert, BackHandler, type AlertButton } from 'react-native';
import { PaperProvider } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { DEFAULT_MATTER_PREFS, MATTER_CONSENT_VERSION } from '../../../core/aiContract';
import { AppError } from '../../../core/errors';
import { I18nProvider, i18n } from '../../../i18n';
import { MattersScreen, type MattersScreenProps } from '../MattersScreen';
import { addSpoken, spokenAddresses, typedPart } from '../matterVoice';
import { sentenceEnd, useMatterVoice } from '../useMatterVoice';

jest.mock('expo-localization', () => ({
  getLocales: jest.fn(() => [{ languageCode: 'en', languageTag: 'en-US' }]),
  getCalendars: jest.fn(() => [{ timeZone: 'Europe/Madrid', uses24hourClock: false }]),
}));
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));
// the owner's records (Firestore): nothing by default
const mockReadRecord = jest.fn((..._args: unknown[]): Promise<unknown> => Promise.resolve(null));
const mockListMessages = jest.fn((..._args: unknown[]): Promise<unknown[]> => Promise.resolve([]));
const mockListFinished = jest.fn((..._args: unknown[]): Promise<unknown[]> => Promise.resolve([]));
jest.mock('../../../services/matters/matterRecords', () => ({
  readMatterRecord: (...args: unknown[]) => mockReadRecord(...args),
  listMatterMessages: (...args: unknown[]) => mockListMessages(...args),
  listFinishedMatters: (...args: unknown[]) => mockListFinished(...args),
}));
jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn() }));
jest.mock('firebase/functions', () => ({ httpsCallable: jest.fn() }));
jest.mock('../../../config/firebase', () => ({ functions: null, isFirebaseReady: false, auth: null }));
// the dictation: the test plays what the microphone hears through the handlers it was given
const mockVoiceInput: { handlers: { onTranscript(text: string): void; onFinal(text: string, meta: { autoSend: boolean }): void } | null } = { handlers: null };
jest.mock('../../assistant/useVoice', () => ({
  useVoiceInput: (handlers: typeof mockVoiceInput.handlers) => {
    mockVoiceInput.handlers = handlers;
    return { status: 'idle', toggle: jest.fn() };
  },
}));
const mockCopy = jest.fn((_text: string) => true);
jest.mock('../../settings/whatsappConnectModel', () => ({
  ...jest.requireActual('../../settings/whatsappConnectModel'),
  copyText: (text: string) => mockCopy(text),
}));
// the phone's time picker: the test answers it the way the native one does
const mockPickers: Record<string, unknown>[] = [];
jest.mock('@react-native-community/datetimepicker', () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    mockPickers.push(props);
    return null;
  },
}));

const mockService = {
  listOpen: jest.fn(),
  usage: jest.fn(),
  mailboxStatus: jest.fn(),
  watchList: jest.fn(),
  settings: jest.fn(),
  digest: jest.fn(),
  giveConsent: jest.fn(),
  saveSettings: jest.fn(),
  getPage: jest.fn(),
  confirm: jest.fn(),
  streamBriefing: jest.fn(),
  draft: jest.fn(),
};
const mockRemember = jest.fn();
const mockSchedule = jest.fn();
jest.mock('../../../services/matters', () => ({
  matterService: new Proxy(
    { isEnabled: () => true },
    { get: (target: Record<string, unknown>, key: string) => (key in target ? target[key] : (...args: unknown[]): unknown => (mockService as Record<string, jest.Mock>)[key]!(...args)) },
  ),
  openMailboxSignIn: jest.fn(),
  rememberDigest: (...args: unknown[]): unknown => mockRemember(...args),
  scheduleBriefings: (...args: unknown[]): unknown => mockSchedule(...args),
}));

const CONSENTED = { prefs: DEFAULT_MATTER_PREFS, consent: { version: MATTER_CONSENT_VERSION, at: '2026-11-25T10:00:00.000Z' }, consentVersion: MATTER_CONSENT_VERSION, address: 'assistant@assistant.meetingguard.ai' };
const DIGEST = {
  generatedAt: '2026-11-25T07:00:00.000Z',
  needsYou: 2,
  sections: {
    moved: [{ matterId: 'm1', title: 'Proposal from Carlos', text: 'Email received from Carlos Ruiz.' }],
    needsYou: [{ matterId: 'm1', title: 'Proposal from Carlos', text: '2 cards wait for your decision.' }],
    followUps: [],
    meetings: [{ matterId: 'm1', title: 'Proposal from Carlos', text: 'Meeting: Thu, Nov 26, 10:00 AM.' }],
  },
  spoken: 'Needs you today. Proposal from Carlos: 2 cards wait for your decision.',
  briefings: [{ matterId: 'm1', title: 'Proposal from Carlos', start: '2026-11-26T09:00:00.000Z' }],
  briefingMinutes: 30,
};
const PAGE = {
  matter: { matterId: 'm1', status: 'active', title: 'Proposal from Carlos', updatedAt: '2026-11-25T10:00:00.000Z', pendingApprovals: 0, contacts: ['Carlos Ruiz'], meeting: null },
  approvals: [],
  proposals: [],
  events: [],
  usage: null,
  address: 'm-0123456789abcdef01234567@assistant.meetingguard.ai',
  firstSend: { state: 'failed', draftHash: 'c'.repeat(64) },
};

async function renderScreen(props: MattersScreenProps = {}): Promise<void> {
  await render(
    <I18nProvider>
      <PaperProvider>
        <MattersScreen {...props} />
      </PaperProvider>
    </I18nProvider>,
  );
}

async function press(testID: string): Promise<void> {
  await act(async () => {
    fireEvent.press(screen.getByTestId(testID));
  });
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockService.listOpen.mockResolvedValue([]);
  mockService.usage.mockResolvedValue(null);
  mockService.mailboxStatus.mockResolvedValue({ available: false, connected: false, address: null });
  mockService.watchList.mockResolvedValue({ available: false, address: null, items: [] });
  mockService.settings.mockResolvedValue(CONSENTED);
  mockService.digest.mockResolvedValue(null);
  mockService.getPage.mockResolvedValue(PAGE);
  await i18n.changeLanguage('en');
});

describe('the consent before first use', () => {
  it('is shown until the owner agrees; "Not now" leaves', async () => {
    const navigation = { goBack: jest.fn() };
    mockService.settings.mockResolvedValue({ ...CONSENTED, consent: null });
    mockService.giveConsent.mockResolvedValue(CONSENTED);
    await renderScreen({ navigation });
    expect(screen.getByText('Before you start')).toBeTruthy();
    expect(screen.queryByTestId('matters-request')).toBeNull();
    await press('matters-consent-later');
    expect(navigation.goBack).toHaveBeenCalled();
    await press('matters-consent-agree');
    expect(mockService.giveConsent).toHaveBeenCalledWith(MATTER_CONSENT_VERSION, 'Europe/Madrid');
    expect(screen.getByTestId('matters-request')).toBeTruthy();
  });

  it('a consent_required answer shows the consent, also when the settings could not be read', async () => {
    mockService.settings.mockRejectedValue(new AppError('offline', 'x'));
    mockService.draft.mockRejectedValue(new AppError('permission_denied', 'x', { details: { reason: 'consent_required' } }));
    mockService.giveConsent.mockResolvedValue(CONSENTED);
    await renderScreen();
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('matters-request'), 'Contact Carlos at carlos@example.com');
    });
    await press('matters-prepare');
    expect(Toast.show).toHaveBeenCalledWith({ type: 'error', text1: 'Agree to how the assistant uses your data first.' });
    expect(screen.getByTestId('matters-consent')).toBeTruthy();
    await press('matters-consent-agree');
    expect(screen.queryByTestId('matters-consent')).toBeNull();
    expect(screen.getByTestId('matters-request')).toBeTruthy();
  });

  it('nothing is shown before the first load answers', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mockService.settings.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await renderScreen();
    expect(screen.getByTestId('matters-loading')).toBeTruthy();
    expect(screen.queryByTestId('matters-request')).toBeNull();
    await act(async () => {
      answer({ ...CONSENTED, consent: null });
    });
    expect(screen.getByTestId('matters-consent')).toBeTruthy();
  });

  it('an older consent is asked again, in Spanish too', async () => {
    await i18n.changeLanguage('es');
    mockService.settings.mockResolvedValue({ ...CONSENTED, consentVersion: MATTER_CONSENT_VERSION + 1 });
    await renderScreen();
    expect(screen.getByText('Antes de empezar')).toBeTruthy();
  });
});

describe('the daily summary (the morning digest)', () => {
  it('lives in the settings: shows the sections, reads it aloud, and feeds the notifications', async () => {
    mockService.digest.mockResolvedValue(DIGEST);
    await renderScreen();
    // the main screen keeps one box and the lists
    expect(screen.queryByTestId('matters-digest')).toBeNull();
    await press('matters-settings-open');
    expect(screen.getByText('Daily summary')).toBeTruthy();
    expect(screen.getByText('Needs you today')).toBeTruthy();
    expect(screen.getByText('2 cards wait for your decision.')).toBeTruthy();
    expect(screen.getByText('Meetings it arranged')).toBeTruthy();
    expect(screen.queryByTestId('matters-digest-followUps')).toBeNull();
    expect(mockService.digest).toHaveBeenCalledWith('en', 'Europe/Madrid');
    expect(mockRemember).toHaveBeenCalledWith(DIGEST);
    expect(mockSchedule).toHaveBeenCalledWith(DIGEST, expect.objectContaining({ body: 'Your meeting is coming up. Tap to hear the briefing.' }));
    const text = mockSchedule.mock.calls[0]![1] as { title(title: string): string };
    expect(text.title('Proposal from Carlos')).toBe('Briefing: Proposal from Carlos');
    await press('matters-digest-read');
    expect(Speech.speak).toHaveBeenCalledWith(DIGEST.spoken, expect.anything());
    // a line opens its request
    await press('matters-digest-needsYou-0');
    expect(screen.getByTestId('matters-page')).toBeTruthy();
  });
});

describe('Assistant settings', () => {
  it('opens from the matters screen and saves what was changed', async () => {
    mockService.saveSettings.mockImplementation(async (prefs: unknown) => ({ ...CONSENTED, prefs }));
    await renderScreen();
    await press('matters-settings-open');
    expect(screen.getByText('assistant@assistant.meetingguard.ai')).toBeTruthy();
    // Save shows once something changed
    expect(screen.queryByTestId('matters-settings-save')).toBeNull();
    await press('matters-settings-every-plus');
    expect(screen.getByText('Every 3 days, at most 3 times.')).toBeTruthy();
    await press('matters-settings-day-6');
    await press('matters-settings-length-7');
    await press('matters-settings-briefing-60');
    await act(async () => {
      fireEvent.changeText(screen.getByTestId('matters-settings-signature'), 'Sales, Acme Ltd');
    });
    await press('matters-settings-save');
    expect(mockService.saveSettings).toHaveBeenCalledWith(
      { ...DEFAULT_MATTER_PREFS, followUpEveryDays: 3, workDays: [1, 2, 3, 4, 5, 6], defaultDays: 7, briefingMinutes: 60, signature: 'Sales, Acme Ltd' },
      'Europe/Madrid',
      false,
    );
    expect(Toast.show).toHaveBeenCalledWith({ type: 'success', text1: 'Settings saved.' });
    // saved: nothing left to save
    expect(screen.queryByTestId('matters-settings-save')).toBeNull();
  });

  it('times come from the time picker; hours that end before they start are not saved', async () => {
    await renderScreen();
    await press('matters-settings-open');
    await press('matters-settings-start');
    const picker = mockPickers[mockPickers.length - 1]!;
    await act(async () => {
      (picker.onChange as (event: { type: string }, value?: Date) => void)({ type: 'set' }, new Date(2026, 10, 25, 19, 30));
    });
    expect(screen.getByText('19:30')).toBeTruthy();
    expect(screen.getByTestId('matters-settings-hours-invalid')).toBeTruthy();
    await press('matters-settings-save');
    expect(mockService.saveSettings).not.toHaveBeenCalled();
    expect(Toast.show).toHaveBeenCalledWith({ type: 'error', text1: 'Working hours must end after they start.' });
  });

  it('"also change my running matters" asks first, then saves with it', async () => {
    mockService.settings.mockResolvedValue({ ...CONSENTED, openMatters: 2 });
    mockService.saveSettings.mockImplementation(async (prefs: unknown) => ({ ...CONSENTED, prefs, openMatters: 2, applied: 2 }));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await renderScreen();
    await press('matters-settings-open');
    expect(screen.getByText('Also change my 2 running requests')).toBeTruthy();
    await press('matters-settings-max-minus');
    await act(async () => {
      fireEvent(screen.getByTestId('matters-settings-apply-open'), 'valueChange', true);
    });
    await press('matters-settings-save');
    expect(alert).toHaveBeenCalledWith('Change your running requests?', expect.stringContaining('your 2 running requests'), expect.anything());
    expect(mockService.saveSettings).not.toHaveBeenCalled();
    const buttons = alert.mock.calls[0]![2] as AlertButton[];
    await act(async () => {
      buttons.find((b) => b.text === 'Save and change')!.onPress!();
    });
    expect(mockService.saveSettings).toHaveBeenCalledWith({ ...DEFAULT_MATTER_PREFS, followUpMaxCount: 2 }, 'Europe/Madrid', true);
    expect(Toast.show).toHaveBeenCalledWith({ type: 'success', text1: 'Settings saved. 2 running requests changed.' });
    alert.mockRestore();
  });

  it('the Android back button goes back like the arrow, and asks first when something is not saved', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const handlers: ((...args: never[]) => boolean | null | undefined)[] = [];
    const add = jest.spyOn(BackHandler, 'addEventListener').mockImplementation((_event, handler) => {
      handlers.push(handler);
      return { remove: () => handlers.splice(handlers.indexOf(handler), 1) };
    });
    const hardwareBack = async (): Promise<boolean | null | undefined> => {
      let handled: boolean | null | undefined;
      await act(async () => {
        handled = handlers[handlers.length - 1]?.();
      });
      return handled;
    };
    await renderScreen();
    await press('matters-settings-open');
    await press('matters-settings-day-6');
    expect(await hardwareBack()).toBe(true);
    expect(alert).toHaveBeenCalledWith('Leave without saving?', 'Your changes to the settings will be lost.', expect.anything());
    expect(screen.getByTestId('matters-settings')).toBeTruthy();
    const buttons = alert.mock.calls[0]![2] as AlertButton[];
    await act(async () => {
      buttons.find((b) => b.text === 'Leave')!.onPress!();
    });
    expect(screen.queryByTestId('matters-settings')).toBeNull();
    // nothing changed: straight back to the assistant
    await press('matters-settings-open');
    expect(await hardwareBack()).toBe(true);
    expect(screen.queryByTestId('matters-settings')).toBeNull();
    expect(alert).toHaveBeenCalledTimes(1);
    add.mockRestore();
    alert.mockRestore();
  });

  it('leaving the screen another way with changes not saved asks first', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    let listener: ((event: { preventDefault(): void; data: { action: unknown } }) => void) | null = null;
    const navigation = {
      goBack: jest.fn(),
      dispatch: jest.fn(),
      addListener: jest.fn((_event: 'beforeRemove', next: NonNullable<typeof listener>) => {
        listener = next;
        return () => {
          listener = null;
        };
      }),
    };
    await renderScreen({ navigation });
    await press('matters-settings-open');
    expect(listener).toBeNull();
    await press('matters-settings-day-6');
    const preventDefault = jest.fn();
    await act(async () => {
      listener!({ preventDefault, data: { action: { type: 'POP' } } });
    });
    expect(preventDefault).toHaveBeenCalled();
    const buttons = alert.mock.calls[0]![2] as AlertButton[];
    await act(async () => {
      buttons.find((b) => b.text === 'Leave')!.onPress!();
    });
    expect(navigation.dispatch).toHaveBeenCalledWith({ type: 'POP' });
    alert.mockRestore();
  });

  it('leaving with changes not saved asks first', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await renderScreen();
    await press('matters-settings-open');
    await press('matters-settings-back');
    expect(alert).not.toHaveBeenCalled();
    expect(screen.queryByTestId('matters-settings')).toBeNull();
    await press('matters-settings-open');
    await press('matters-settings-day-6');
    await press('matters-settings-back');
    expect(alert).toHaveBeenCalledWith('Leave without saving?', 'Your changes to the settings will be lost.', expect.anything());
    expect(screen.getByTestId('matters-settings')).toBeTruthy();
    alert.mockRestore();
  });
});

describe('the matter page (A5)', () => {
  it('a briefing notification opens the matter and starts the briefing', async () => {
    mockService.streamBriefing.mockImplementation(async (_input: unknown, onText: (piece: string) => void) => {
      onText('You meet Carlos. ');
      onText('He sent the proposal.');
      return { text: 'You meet Carlos. He sent the proposal.', matterId: 'm1', title: 'Proposal from Carlos' };
    });
    const navigation = { goBack: jest.fn(), setParams: jest.fn() };
    await renderScreen({ route: { params: { matterId: 'm1', brief: true } }, navigation });
    expect(screen.getByTestId('matters-page')).toBeTruthy();
    expect(mockService.streamBriefing).toHaveBeenCalledWith({ language: 'en', matterId: 'm1', timeZone: 'Europe/Madrid' }, expect.any(Function));
    expect(screen.getByText('You meet Carlos. He sent the proposal.')).toBeTruthy();
    expect(Speech.speak).toHaveBeenCalledWith('You meet Carlos.', expect.anything());
    expect(navigation.setParams).toHaveBeenCalledWith({ matterId: undefined, brief: undefined });
  });

  it('a first email that did not go out: try again with its hash; the address to forward to', async () => {
    mockService.confirm.mockResolvedValue({ matterId: 'm1', status: 'active', outcome: 'sent' });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByText('The first email was not sent. You can try again, or cancel the request.')).toBeTruthy();
    // client feedback: the request's own address stays out of sight until asked for, then one tap copies it
    expect(screen.queryByText(PAGE.address)).toBeNull();
    // Dec 3: the manage rows are at the end of the page, outside History
    expect(screen.queryByTestId('matters-history')).toBeNull();
    await press('matters-page-add-email');
    expect(screen.getByText(PAGE.address)).toBeTruthy();
    // Dec 3 audit: a small dialog, and it says that it only works from the connected mailbox
    expect(screen.getByText('Forward the email to this address from your connected Outlook mailbox. The assistant adds it to this request and prepares a reply for you to approve. It only works from that mailbox.')).toBeTruthy();
    await press('matters-page-address-copy');
    expect(mockCopy).toHaveBeenCalledWith(PAGE.address);
    expect(Toast.show).toHaveBeenCalledWith({ type: 'success', text1: 'Address copied.' });
    await press('matters-page-add-email-close');
    expect(screen.queryByText(PAGE.address)).toBeNull();
    await press('matters-page-first-retry');
    expect(mockService.confirm).toHaveBeenCalledWith('m1', 'c'.repeat(64));
    expect(mockService.streamBriefing).not.toHaveBeenCalled();
  });
});

describe('voice adds to what was typed (client feedback)', () => {
  it('adds the words, and writes a spoken email address as an address', () => {
    expect(addSpoken('Meet Emilio on Tuesday.', 'his email is emilio')).toBe('Meet Emilio on Tuesday. his email is emilio');
    expect(addSpoken('  ', 'hello')).toBe('hello');
    expect(addSpoken('typed', '')).toBe('typed');
    expect(spokenAddresses('emilio arroba gmail punto com')).toBe('emilio@gmail.com');
    expect(spokenAddresses('ana at acme dot com')).toBe('ana@acme.com');
    expect(spokenAddresses('meet at 5. Then at the office')).toBe('meet at 5. Then at the office');
    // after a spoken yes or no was used, the box keeps only what was typed
    expect(typedPart('Reunión con Emilio. sí', 'sí')).toBe('Reunión con Emilio.');
    expect(typedPart('sí', 'sí')).toBe('');
    expect(typedPart('changed by hand', 'sí')).toBe('');
  });

  it('the box keeps the typed text; a yes or no is read from what was said only', async () => {
    const onTranscript = jest.fn();
    const onFinal = jest.fn();
    const { result } = await renderHook(() => useMatterVoice({ language: 'es', typed: () => 'Reunión con Emilio el martes.', onTranscript, onFinal, onProblem: jest.fn() }));
    await act(async () => {
      result.current.toggleMic();
    });
    await act(async () => {
      mockVoiceInput.handlers!.onTranscript('su correo es emilio arroba gmail punto com');
      mockVoiceInput.handlers!.onFinal('su correo es emilio arroba gmail punto com', { autoSend: true });
    });
    expect(onTranscript).toHaveBeenLastCalledWith('Reunión con Emilio el martes. su correo es emilio@gmail.com');
    expect(onFinal).toHaveBeenCalledWith('Reunión con Emilio el martes. su correo es emilio@gmail.com', { autoSend: true, spoken: 'su correo es emilio@gmail.com' });
  });

  it('a "Book this meeting?" card when the owner confirmed a time in their own email', async () => {
    mockService.getPage.mockResolvedValue({
      ...PAGE,
      firstSend: null,
      approvals: [
        {
          id: 'o1',
          kind: 'time_proposal',
          status: 'pending',
          reason: 'owner_confirmed',
          quote: 'Monday at 9:00 works.',
          from: 'Ana <ana@example.com>',
          draft: null,
          draftHash: null,
          guardFlags: [],
          sendOutcome: null,
          auto: false,
          createdAt: '2026-11-25T10:00:00.000Z',
          slot: { start: '2026-11-30T08:00:00.000Z', end: '2026-11-30T08:30:00.000Z' },
        },
      ],
    });
    await renderScreen({ route: { params: { matterId: 'm1' } } });
    expect(screen.getByText('Book this meeting?')).toBeTruthy();
    expect(screen.getByText('You confirmed this time in your email. Book it with one tap, and I let them know.')).toBeTruthy();
    // the decision sits in the status box: Book, Other time, No
    expect(screen.getByTestId('matters-page-box-book')).toHaveTextContent(/Book$/);
    expect(screen.getByTestId('matters-page-box-other')).toBeTruthy();
    expect(screen.getByTestId('matters-page-box-no')).toBeTruthy();
    expect(screen.queryByTestId('matters-card-approve-o1')).toBeNull();
  });
});

describe('the voice says an answer while it is written', () => {
  const handlers = { language: 'en' as const, onTranscript: jest.fn(), onFinal: jest.fn(), onProblem: jest.fn() };

  it('each sentence as soon as it is complete, then the rest', async () => {
    expect(sentenceEnd('Hello there. How')).toBe(12);
    expect(sentenceEnd('No end yet')).toBe(-1);
    const { result } = await renderHook(() => useMatterVoice(handlers));
    let spoken!: ReturnType<typeof result.current.speakStream>;
    await act(async () => {
      spoken = result.current.speakStream();
      spoken.push('Carlos has not replied. A follow');
    });
    expect((Speech.speak as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['Carlos has not replied.']);
    await act(async () => {
      spoken.push('-up goes out Saturday.');
      spoken.finish('Carlos has not replied. A follow-up goes out Saturday.');
    });
    expect((Speech.speak as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['Carlos has not replied.', 'A follow-up goes out Saturday.']);
  });

  it('one voice at a time: a new one silences the answer still being written', async () => {
    const first = (await renderHook(() => useMatterVoice(handlers))).result;
    const second = (await renderHook(() => useMatterVoice(handlers))).result;
    let spoken!: ReturnType<typeof first.current.speakStream>;
    await act(async () => {
      spoken = first.current.speakStream();
      spoken.push('Carlos has not replied. ');
    });
    await act(async () => {
      second.current.speak('Needs you today.');
      spoken.push('A follow-up goes out Saturday. ');
      spoken.finish();
    });
    expect((Speech.speak as jest.Mock).mock.calls.map((c) => c[0])).toEqual(['Carlos has not replied.', 'Needs you today.']);
  });

  it('when code decided another answer, that one is said instead', async () => {
    const { result } = await renderHook(() => useMatterVoice(handlers));
    await act(async () => {
      const spoken = result.current.speakStream();
      spoken.push('Carlos has. ');
      spoken.finish('Which matter do you mean?');
    });
    expect(Speech.stop).toHaveBeenCalled();
    expect((Speech.speak as jest.Mock).mock.calls.at(-1)![0]).toBe('Which matter do you mean?');
  });
});
