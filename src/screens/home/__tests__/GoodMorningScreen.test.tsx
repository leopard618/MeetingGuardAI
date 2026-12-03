/** 1.7.1: the "Good morning" screen the daily briefing opens. */
import { NavigationContainer } from '@react-navigation/native';
import { createStackNavigator } from '@react-navigation/stack';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { PaperProvider } from 'react-native-paper';

import type { RootStackParamList } from '../../../core/contracts';
import { goodMorningDeepLink } from '../../../core/identifiers';
import type { Meeting } from '../../../core/types';
import { I18nProvider, i18n } from '../../../i18n';
import { intentForDeepLink } from '../../../navigation/navigationService';
import { makeMeeting } from '../../insights/__fixtures__/meetings';
import { GoodMorningScreen, goodMorningSummary } from '../GoodMorningScreen';
import type { TimelineItem } from '../homeModel';

jest.mock('expo-localization', () => ({
  getLocales: jest.fn(() => [{ languageCode: 'en', languageTag: 'en-US' }]),
  getCalendars: jest.fn(() => [{ timeZone: 'UTC', uses24hourClock: true }]),
}));
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));
// A8: the assistant card reads the digest through the matter service (firebase/functions)
jest.mock('../../../services/matters', () => ({ matterService: { digest: jest.fn() } }));
jest.mock('../../../services/auth', () => ({
  useAuth: () => ({ authUser: { uid: 'u1', displayName: 'Ana López', email: null, photoURL: null, emailVerified: true, providerIds: [] } }),
}));
let mockMeetings: Meeting[] = [];
jest.mock('../../../services/data', () => ({
  usePreferences: () => {
    const { createDefaultPreferences: defaults } = jest.requireActual('../../../core/types');
    return { preferences: { ...defaults({ language: 'en', timezone: 'UTC' }), use24HourClock: true }, isLoaded: true, error: null };
  },
  useMeetings: () => ({ meetings: mockMeetings, isLoading: false, error: null, refresh: jest.fn() }),
  useTasks: () => ({ tasks: [], isLoading: false, error: null, create: jest.fn(), update: jest.fn(async () => undefined), remove: jest.fn() }),
}));

const Stack = createStackNavigator<RootStackParamList>();

function Stub({ route }: { route: { name: string } }) {
  return <Text testID={`stub-${route.name}`}>{route.name}</Text>;
}

async function renderScreen(params?: { assistant?: number }) {
  await render(
    <I18nProvider>
      <PaperProvider>
        <NavigationContainer>
          <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name="GoodMorning" component={GoodMorningScreen} initialParams={params} />
            <Stack.Screen name="Dashboard" component={Stub} />
            <Stack.Screen name="Matters" component={Stub} />
            <Stack.Screen name="MeetingDetails" component={Stub} />
            <Stack.Screen name="Tasks" component={Stub} />
          </Stack.Navigator>
        </NavigationContainer>
      </PaperProvider>
    </I18nProvider>,
  );
}

const NOW = new Date('2026-10-06T07:00:00.000Z');

beforeEach(async () => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask'] });
  await i18n.changeLanguage('en');
  mockMeetings = [];
});

afterEach(() => {
  jest.useRealTimers();
});

describe('goodMorningSummary', () => {
  const row = (meeting: Meeting): TimelineItem => ({ meeting, state: 'upcoming', overlapsWith: [], followsRightAfter: null });
  it('counts the live meetings and names the first timed one', () => {
    const first = makeMeeting({ id: 'a', startAt: '2026-10-06T09:30:00.000Z' });
    const cancelled = makeMeeting({ id: 'b', startAt: '2026-10-06T08:00:00.000Z', status: 'cancelled' });
    expect(goodMorningSummary([row(cancelled), row(first)])).toEqual({ key: 'home:goodMorning.meetings', count: 1, firstAt: first.startAt });
    expect(goodMorningSummary([])).toEqual({ key: 'home:goodMorning.noMeetings', count: 0, firstAt: null });
    const allDay = makeMeeting({ id: 'c', startAt: '2026-10-06T00:00:00.000Z', allDay: true, durationMinutes: 1440 });
    expect(goodMorningSummary([row(allDay)]).key).toBe('home:goodMorning.allDayOnly');
  });
});

describe('GoodMorningScreen', () => {
  it('greets by first name and shows the live day', async () => {
    mockMeetings = [
      makeMeeting({ id: 'm1', title: 'Kickoff', startAt: '2026-10-06T09:30:00.000Z' }),
      makeMeeting({ id: 'm2', title: 'Review', startAt: '2026-10-06T14:00:00.000Z' }),
      makeMeeting({ id: 'm3', title: 'Tomorrow', startAt: '2026-10-07T09:00:00.000Z' }),
    ];
    await renderScreen();
    expect(screen.getByTestId('good-morning-greeting').props.children).toBe('Good morning, Ana');
    expect(screen.getByTestId('good-morning-summary').props.children).toBe('You have 2 meetings today. The first one: 09:30.');
    expect(screen.getByText('Kickoff')).toBeTruthy();
    expect(screen.queryByText('Tomorrow')).toBeNull();
    expect(screen.queryByTestId('good-morning-assistant')).toBeNull();

    await act(async () => {
      fireEvent.press(screen.getByTestId('good-morning-done'));
    });
    expect(await screen.findByTestId('stub-Dashboard')).toBeTruthy();
  });

  it('shows the assistant row from the briefing link and opens the assistant', async () => {
    await renderScreen({ assistant: 2 });
    expect(screen.getByTestId('good-morning-summary').props.children).toBe('No meetings today.');
    expect(screen.getByText('The AI assistant needs you for 2 things.')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByTestId('good-morning-assistant-open'));
    });
    expect(await screen.findByTestId('stub-Matters')).toBeTruthy();
  });
});

describe('the briefing link', () => {
  it('opens Good morning, with the assistant count when there is one', () => {
    expect(goodMorningDeepLink()).toBe('meetingguardai://good-morning');
    expect(intentForDeepLink(goodMorningDeepLink(0))).toEqual({ name: 'GoodMorning', params: undefined });
    expect(intentForDeepLink(goodMorningDeepLink(3))).toEqual({ name: 'GoodMorning', params: { assistant: 3 } });
    expect(intentForDeepLink('meetingguardai://good-morning?assistant=abc')).toEqual({ name: 'GoodMorning', params: undefined });
    expect(goodMorningDeepLink(500)).toBe('meetingguardai://good-morning?assistant=99');
  });
});
