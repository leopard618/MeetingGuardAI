import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';

import type { ActionResult, ProposedActionState } from '../../../core/contracts';
import { AppError } from '../../../core/errors';
import { createAction, deleteAction, listAction, makeMeeting, updateAction, usage } from '../../../services/ai/__fixtures__/aiTestKit';
import type { AiActionPreview, AssistantHookResult, ChatMessage } from '../../../services/ai/types';
import { AssistantScreen } from '../AssistantScreen';

jest.mock('../../../i18n', () => {
  const { createTranslator } = jest.requireActual('../../../services/ai/__fixtures__/aiTestKit');
  const t = createTranslator('en');
  return {
    t,
    useT: () => t,
    getLanguage: () => 'en',
    useLanguage: () => ({ language: 'en', setLanguage: jest.fn(), supportedLanguages: ['en', 'es'] }),
  };
});

jest.mock('../../../utils/format', () => ({
  formatMeetingTimeRange: (m: { startAt: string; durationMinutes: number }) => `${m.startAt.slice(0, 16)}+${m.durationMinutes}m`,
  formatDuration: (minutes: number) => `${minutes} min`,
  formatDateTime: (value: string) => value.slice(0, 16),
  formatTime: (value: string) => value.slice(11, 16),
  formatRelative: (value: string) => `at ${value}`,
  formatDate: (value: string) => value.slice(0, 10),
  uses24HourClock: () => true,
}));

let mockDarkMode = false;
jest.mock('../../../contexts/ThemeContext', () => ({
  useTheme: () => ({ isDarkMode: mockDarkMode, toggleTheme: jest.fn() }),
  // For useAppTheme (src/theme) in nested MG components (e.g. MeetingConfirmationModal).
  useOptionalTheme: () => ({ colorScheme: mockDarkMode ? 'dark' : 'light' }),
  resolveColorScheme: (_preference: string, system: 'light' | 'dark' | null | undefined) => system ?? 'light',
}));

jest.mock('../../../services/data', () => ({
  useEntitlement: jest.fn(() => ({ plan: 'free', isLoaded: true, entitlement: { plan: 'free' } })),
  useMeeting: jest.fn(() => ({ meeting: null, isLoading: false, error: null })),
  usePreferences: jest.fn(() => ({ preferences: { use24HourClock: true }, isLoaded: true, error: null })),
}));

jest.mock('../../../services/ai', () => ({ useAssistant: jest.fn() }));
// A8: the "Open in Requests" button exists only in builds with the matters flag
let mockMattersEnabled = false;
jest.mock('../../../config/env', () => {
  const actual = jest.requireActual('../../../config/env');
  return {
    ...actual,
    env: new Proxy(actual.env, { get: (target, key) => (key === 'mattersEnabled' ? mockMattersEnabled : target[key]) }),
  };
});

jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));

interface MockAuthUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
  emailVerified: boolean;
  providerIds: string[];
}
let mockAuthUser: MockAuthUser | null = null;
jest.mock('../../../services/auth', () => ({
  useAuth: () => ({
    authUser: mockAuthUser,
    resendVerification: jest.fn(async () => ({ success: true })),
    refreshUser: jest.fn(async () => ({ success: true })),
  }),
  authService: {
    get currentUser() {
      return mockAuthUser;
    },
  },
}));

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useAssistant } = require('../../../services/ai') as { useAssistant: jest.Mock };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { useMeeting } = require('../../../services/data') as { useMeeting: jest.Mock };

function assistantState(overrides: Partial<AssistantHookResult> = {}): AssistantHookResult {
  return {
    messages: [],
    actions: {},
    isSending: false,
    error: null,
    usage: null,
    isLoaded: true,
    canRetry: false,
    pendingActionIds: [],
    followUpInFlight: null,
    debriefInFlight: null,
    followUpsRequested: [],
    send: jest.fn(async () => undefined),
    startFollowUp: jest.fn(async () => undefined),
    startDebrief: jest.fn(async () => undefined),
    confirm: jest.fn(
      async (actionId: string): Promise<ActionResult> => ({
        status: 'done',
        actionId,
        type: 'update_meeting',
        meetingIds: ['m1'],
        duplicate: false,
      }),
    ),
    confirmAll: jest.fn(async () => []),
    confirmLatest: jest.fn(async () => []),
    reject: jest.fn(),
    retry: jest.fn(async () => undefined),
    reset: jest.fn(async () => undefined),
    ...overrides,
  };
}

function chatMessage(id: string, role: 'user' | 'assistant', content: string, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, role, content, createdAt: '2030-03-10T09:15:00.000Z', actionIds: [], suggestions: [], ...extra };
}

function previewFor(action: ProposedActionState['action'], meetings = [makeMeeting('m1', { title: 'Weekly sync' })]): AiActionPreview {
  return { action, meetings, missingMeetingIds: [], warnings: [], overlapping: [], calendarConnected: null };
}

const navigation = { navigate: jest.fn(), goBack: jest.fn(), canGoBack: jest.fn(() => true) };

type ScreenProps = Parameters<typeof AssistantScreen>[0];

function renderChat(params: { followup?: string; prefill?: string; autoStart?: boolean; debrief?: string } | undefined = {}) {
  const props = { navigation, route: { key: 'AIChat-1', name: 'AIChat', params } } as unknown as ScreenProps;
  return render(<AssistantScreen {...props} />);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockDarkMode = false;
  mockMattersEnabled = false;
  mockAuthUser = { uid: 'u1', email: 'ana@example.com', displayName: 'Ana', photoURL: null, emailVerified: true, providerIds: ['google.com'] };
  useMeeting.mockReturnValue({ meeting: null, isLoading: false, error: null });
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('AssistantScreen', () => {
  it('shows the verification banner and the same gate message on the server rejection for an unverified email account', async () => {
    mockAuthUser = { uid: 'u1', email: 'ana@example.com', displayName: null, photoURL: null, emailVerified: false, providerIds: ['password'] };
    const state = assistantState({
      error: new AppError('unauthenticated'),
      messages: [chatMessage('m1', 'user', 'Hello')],
    });
    useAssistant.mockReturnValue(state);
    await renderChat();

    expect(screen.getByTestId('verify-email-banner')).toBeTruthy();
    // The mocked translator returns non-ai keys verbatim: banner body + inline error, same key.
    expect(screen.getAllByText('auth:verify.assistantBody').length).toBeGreaterThanOrEqual(2);
  });

  it('shows no verification banner for a Google account and keeps the generic session message', async () => {
    const state = assistantState({
      error: new AppError('unauthenticated'),
      messages: [chatMessage('m1', 'user', 'Hello')],
    });
    useAssistant.mockReturnValue(state);
    await renderChat();

    expect(screen.queryByTestId('verify-email-banner')).toBeNull();
    expect(screen.queryByText('auth:verify.assistantBody')).toBeNull();
  });

  it('shows the welcome message and localized examples when the thread is empty', async () => {
    const state = assistantState({ usage: usage({ used: 3 }) });
    useAssistant.mockReturnValue(state);
    await renderChat();

    expect(screen.getByText(/Tell me what you need/)).toBeTruthy();
    expect(screen.getByText('3/10 free actions')).toBeTruthy();
    expect(screen.getByLabelText('3 of 10 free AI actions used')).toBeTruthy();

    await fireEvent.press(screen.getByText('What do I have this week?'));
    await fireEvent.press(screen.getByTestId('assistant-send'));
    expect(state.send).toHaveBeenCalledWith('What do I have this week?');
  });

  it('shows a loading state until the conversation is loaded and cannot send meanwhile', async () => {
    const state = assistantState({ isLoaded: false });
    useAssistant.mockReturnValue(state);
    await renderChat({ prefill: 'Hello' });
    expect(screen.getByTestId('assistant-loading')).toBeTruthy();
    expect(screen.getByTestId('assistant-send').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    await fireEvent.press(screen.getByTestId('assistant-send'));
    expect(state.send).not.toHaveBeenCalled();
  });

  it('never auto-starts a follow-up from an external link: the user taps "Get follow-up ideas"', async () => {
    const state = assistantState();
    useAssistant.mockReturnValue(state);
    useMeeting.mockReturnValue({ meeting: makeMeeting('meeting_7', { title: 'Budget review' }), isLoading: false, error: null });
    await renderChat({ followup: 'meeting_7', prefill: 'Draft text' });
    expect(useAssistant).toHaveBeenCalledWith({ followUpMeetingId: 'meeting_7', autoStartFollowUp: false });
    expect(screen.getByDisplayValue('Draft text')).toBeTruthy();
    expect(screen.getByText('Follow-up: Budget review')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('assistant-start-followup'));
    expect(state.startFollowUp).toHaveBeenCalledWith('meeting_7');
  });

  it('auto-starts the follow-up only when the app notification opened the chat', async () => {
    useAssistant.mockReturnValue(assistantState());
    await renderChat({ followup: 'meeting_7', autoStart: true });
    expect(useAssistant).toHaveBeenCalledWith({ followUpMeetingId: 'meeting_7', autoStartFollowUp: true });
    expect(screen.getByText('Meeting follow-up')).toBeTruthy();
    expect(screen.queryByTestId('assistant-start-followup')).toBeNull();
  });

  it('opens the debrief panel for a debrief param and sends the typed debrief (v7)', async () => {
    const state = assistantState();
    useAssistant.mockReturnValue(state);
    useMeeting.mockReturnValue({ meeting: makeMeeting('meeting_7', { title: 'Budget review' }), isLoading: false, error: null });
    await renderChat({ debrief: 'meeting_7' });
    expect(useMeeting).toHaveBeenCalledWith('meeting_7');
    expect(screen.getByTestId('assistant-debrief')).toBeTruthy();
    expect(screen.getByText('Debrief: Budget review')).toBeTruthy();
    // Nothing to send yet.
    expect(screen.getByTestId('assistant-debrief-send').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));

    await fireEvent.changeText(screen.getByTestId('assistant-debrief-input'), '  Ana sends the budget by Friday  ');
    await fireEvent.press(screen.getByTestId('assistant-debrief-send'));
    expect(state.startDebrief).toHaveBeenCalledWith('meeting_7', 'Ana sends the budget by Friday');
    // The panel closes once the debrief is sent; the proposals arrive as cards.
    expect(screen.queryByTestId('assistant-debrief')).toBeNull();
  });

  it('the follow-up banner offers a Debrief button that opens the panel, and the panel can be closed', async () => {
    const state = assistantState();
    useAssistant.mockReturnValue(state);
    await renderChat({ followup: 'meeting_7', autoStart: true });
    expect(screen.queryByTestId('assistant-debrief')).toBeNull();
    await fireEvent.press(screen.getByTestId('assistant-open-debrief'));
    expect(screen.getByTestId('assistant-debrief')).toBeTruthy();
    expect(screen.getByText('Meeting debrief')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('assistant-debrief-close'));
    expect(screen.queryByTestId('assistant-debrief')).toBeNull();
    expect(state.startDebrief).not.toHaveBeenCalled();
  });

  it('labels the debrief transcript and its reply with the meeting, and shows the debrief loading text', async () => {
    const state = assistantState({
      isSending: true,
      debriefInFlight: 'meeting_7',
      messages: [chatMessage('u1', 'user', 'Ana sends the budget by Friday', { debriefMeetingId: 'meeting_7', delivery: 'sending' })],
    });
    useAssistant.mockReturnValue(state);
    useMeeting.mockReturnValue({ meeting: makeMeeting('meeting_7', { title: 'Budget review' }), isLoading: false, error: null });
    await renderChat({ debrief: 'meeting_7' });
    expect(screen.getAllByText('Debrief: Budget review').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Turning your debrief into tasks...')).toBeTruthy();
  });

  it('shows an update proposal, reviews it as a diff and confirms it', async () => {
    const action = updateAction('a1-1', 'm1', { startAt: '2030-03-11T17:00:00.000Z' });
    const state = assistantState({
      messages: [
        chatMessage('u1', 'user', 'Move my sync to 5pm'),
        chatMessage('a1', 'assistant', 'Here is the change', { actionIds: [action.id], suggestions: ['Also add a Meet link'] }),
      ],
      actions: { [action.id]: { action, status: 'proposed', preview: previewFor(action), result: null } },
    });
    useAssistant.mockReturnValue(state);
    await renderChat();

    expect(screen.getByText('Move my sync to 5pm')).toBeTruthy();
    expect(screen.getByLabelText('You, 09:15: Move my sync to 5pm')).toBeTruthy();
    expect(screen.getByText('Needs confirmation')).toBeTruthy();
    expect(screen.getByText('Also add a Meet link')).toBeTruthy();

    await fireEvent.press(screen.getByTestId(`action-review-${action.id}`));
    expect(screen.getByText('Save these changes?')).toBeTruthy();
    // Times are shown in the device zone, named when the meeting was planned in another zone.
    expect(screen.getByText(/^2030-03-11T15:00\+60m/)).toBeTruthy();
    expect(screen.getByText(/^2030-03-11T17:00\+60m/)).toBeTruthy();

    await fireEvent.press(screen.getByTestId('confirm-submit'));
    expect(state.confirm).toHaveBeenCalledWith(action.id);
    expect(await screen.findByText('Meeting updated.')).toBeTruthy();
  });

  it('sends a server suggestion as the next message, marked as model-written', async () => {
    const state = assistantState({
      messages: [chatMessage('a1', 'assistant', 'Done', { suggestions: ['Share it with the team'] })],
    });
    useAssistant.mockReturnValue(state);
    await renderChat();
    await fireEvent.press(screen.getByText('Share it with the team'));
    expect(state.send).toHaveBeenCalledWith('Share it with the team', { origin: 'suggestion' });
  });

  it('offers an upgrade for quota errors and retry for transient ones', async () => {
    const quota = new AppError('quota_exceeded', 'x', { details: { reason: 'quota_exceeded', usage: usage({ used: 5 }) } });
    useAssistant.mockReturnValue(assistantState({ error: quota, messages: [chatMessage('u1', 'user', 'Hi', { delivery: 'failed' })] }));
    const { unmount } = await renderChat();
    expect(screen.getByText(/used all 10 free AI actions/)).toBeTruthy();
    expect(screen.getByText('Not sent')).toBeTruthy();
    await fireEvent.press(screen.getByText('See plans'));
    expect(navigation.navigate).toHaveBeenCalledWith('Pricing');
    await unmount();

    const offline = assistantState({ error: new AppError('offline'), canRetry: true });
    useAssistant.mockReturnValue(offline);
    await renderChat();
    expect(screen.getByText(/You're offline/)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('assistant-retry'));
    expect(offline.retry).toHaveBeenCalled();
  });

  it('shows the typing indicator while sending and a review-all bar for several pending actions', async () => {
    const a = createAction('a1-1');
    const b = deleteAction('a1-2', 'm1');
    useAssistant.mockReturnValue(
      assistantState({
        isSending: true,
        messages: [chatMessage('a1', 'assistant', 'Two things', { actionIds: [a.id, b.id] })],
        actions: {
          [a.id]: { action: a, status: 'proposed', preview: null, result: null },
          [b.id]: { action: b, status: 'proposed', preview: previewFor(b), result: null },
        },
        pendingActionIds: [a.id, b.id],
      }),
    );
    await renderChat();
    expect(screen.getByTestId('typing-indicator')).toBeTruthy();
    expect(screen.getByLabelText('Thinking...')).toBeTruthy();
    expect(screen.getByText('2 actions waiting for your confirmation')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('assistant-review-all'));
    expect(screen.getByText('Confirm 2 actions')).toBeTruthy();
    expect(screen.getByText('Confirm all 2')).toBeTruthy();
  });

  it('asks before clearing the conversation and clears it on confirmation', async () => {
    const state = assistantState({ messages: [chatMessage('u1', 'user', 'Hi')] });
    useAssistant.mockReturnValue(state);
    await renderChat();
    await fireEvent.press(screen.getByTestId('assistant-clear'));
    expect(Alert.alert).toHaveBeenCalledWith('Clear conversation?', expect.any(String), expect.any(Array));
    const buttons = (Alert.alert as jest.Mock).mock.calls[0]?.[2] as { style?: string; onPress?: () => void }[];
    await act(async () => {
      buttons.find((button) => button.style === 'destructive')?.onPress?.();
    });
    expect(state.reset).toHaveBeenCalled();
  });

  it('cannot clear an empty conversation', async () => {
    useAssistant.mockReturnValue(assistantState());
    await renderChat();
    expect(screen.getByTestId('assistant-clear').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
  });

  it('opens meetings from a list card and from a finished action', async () => {
    const list = listAction('l1', ['m1']);
    const done = updateAction('u1', 'm2', { title: 'Renamed' });
    useAssistant.mockReturnValue(
      assistantState({
        messages: [chatMessage('a1', 'assistant', 'Here you go', { actionIds: ['l1', 'u1'] })],
        actions: {
          l1: { action: list, status: 'done', preview: previewFor(list), result: null },
          u1: {
            action: done,
            status: 'done',
            preview: null,
            result: { status: 'done', actionId: 'u1', type: 'update_meeting', meetingIds: ['m2'], duplicate: false },
          },
        },
      }),
    );
    await renderChat();
    await fireEvent.press(screen.getByTestId('action-meeting-m1'));
    expect(navigation.navigate).toHaveBeenCalledWith('MeetingDetails', { meetingId: 'm1' });
    expect(screen.getByText('Meeting updated.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('action-open-u1'));
    expect(navigation.navigate).toHaveBeenCalledWith('MeetingDetails', { meetingId: 'm2' });
  });

  it('A8: opens Requests with the request a reply handed over', async () => {
    mockMattersEnabled = true;
    useAssistant.mockReturnValue(
      assistantState({
        messages: [
          chatMessage('u1', 'user', 'Email Carlos to find a time next week'),
          chatMessage('a1', 'assistant', 'You can open it in Requests below.', { startRequest: 'Email Carlos to find a time next week' }),
        ],
      }),
    );
    await renderChat();
    expect(screen.getByText('Open in Requests')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('start-request-a1'));
    expect(navigation.navigate).toHaveBeenCalledWith('Matters', { request: 'Email Carlos to find a time next week' });
  });

  it('A8: shows no Requests button in a build without Requests', async () => {
    useAssistant.mockReturnValue(
      assistantState({ messages: [chatMessage('a1', 'assistant', 'Open it in Requests.', { startRequest: 'Email Carlos' })] }),
    );
    await renderChat();
    expect(screen.queryByTestId('start-request-a1')).toBeNull();
  });

  it('dismisses a proposal without running it', async () => {
    const action = deleteAction('d1', 'm1');
    const state = assistantState({
      messages: [chatMessage('a1', 'assistant', 'Delete it?', { actionIds: [action.id] })],
      actions: { [action.id]: { action, status: 'proposed', preview: previewFor(action), result: null } },
    });
    useAssistant.mockReturnValue(state);
    await renderChat();
    await fireEvent.press(screen.getByTestId(`action-dismiss-${action.id}`));
    expect(state.reject).toHaveBeenCalledWith(action.id);
    expect(state.confirm).not.toHaveBeenCalled();
  });

  it('renders in dark mode', async () => {
    mockDarkMode = true;
    useAssistant.mockReturnValue(assistantState());
    await renderChat();
    expect(screen.getByTestId('assistant-welcome')).toBeTruthy();
  });
});

describe('AssistantScreen voice language checks (M12)', () => {
  // The native module mock (jest.setup.js) has no getSupportedLocales; each test adds its own.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { ExpoSpeechRecognitionModule } = require('expo-speech-recognition') as {
    ExpoSpeechRecognitionModule: { start: jest.Mock; getSupportedLocales?: jest.Mock };
  };

  afterEach(() => {
    delete ExpoSpeechRecognitionModule.getSupportedLocales;
  });

  it('says the language pack is missing instead of starting a recognizer that cannot listen', async () => {
    ExpoSpeechRecognitionModule.getSupportedLocales = jest.fn(async () => ({ locales: ['es-ES', 'pt-BR'], installedLocales: [] }));
    useAssistant.mockReturnValue(assistantState());
    await renderChat();
    await act(async () => {
      fireEvent.press(screen.getByTestId('assistant-mic'));
    });
    expect(await screen.findByText(/Speech recognition for this language is not installed/)).toBeTruthy();
    expect(ExpoSpeechRecognitionModule.start).not.toHaveBeenCalled();
  });

  it('listens in the UI language when the platform lists it, or cannot say (empty list)', async () => {
    ExpoSpeechRecognitionModule.getSupportedLocales = jest.fn(async () => ({ locales: [], installedLocales: [] }));
    useAssistant.mockReturnValue(assistantState());
    await renderChat();
    await act(async () => {
      fireEvent.press(screen.getByTestId('assistant-mic'));
    });
    expect(ExpoSpeechRecognitionModule.start).toHaveBeenCalledWith(expect.objectContaining({ lang: 'en-US' }));
  });
});
