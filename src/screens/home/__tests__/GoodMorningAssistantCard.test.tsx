/** A8: the assistant's morning digest on the Good morning screen. */
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';

import type { MatterDigestResponse } from '../../../core/aiContract';
import { I18nProvider, i18n } from '../../../i18n';
import { GoodMorningAssistantCard, digestHasNews } from '../GoodMorningAssistantCard';

jest.mock('expo-localization', () => ({
  getLocales: jest.fn(() => [{ languageCode: 'en', languageTag: 'en-US' }]),
  getCalendars: jest.fn(() => [{ timeZone: 'UTC', uses24hourClock: true }]),
}));

const EMPTY: MatterDigestResponse = {
  generatedAt: '2026-12-04T07:00:00.000Z',
  needsYou: 0,
  sections: { moved: [], needsYou: [], followUps: [], meetings: [] },
  spoken: '',
  briefings: [],
  briefingMinutes: 15,
};

const DIGEST: MatterDigestResponse = {
  ...EMPTY,
  needsYou: 2,
  sections: {
    moved: [{ matterId: 'm2', title: 'Budget review', text: 'Carlos replied.' }],
    needsYou: [{ matterId: 'm1', title: 'Call with Ana', text: '2 cards wait for you.' }],
    followUps: [],
    meetings: [1, 2, 3, 4].map((n) => ({ matterId: `b${n}`, title: `Meeting ${n}`, text: 'Meeting: Fri, Dec 4, 6:00 PM.' })),
  },
};

async function renderCard(props: Parameters<typeof GoodMorningAssistantCard>[0]) {
  await render(
    <I18nProvider>
      <PaperProvider>
        <GoodMorningAssistantCard {...props} />
      </PaperProvider>
    </I18nProvider>,
  );
  await act(async () => undefined);
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

describe('GoodMorningAssistantCard', () => {
  it('shows the digest, three lines per part, and opens a request from its line', async () => {
    const onOpen = jest.fn();
    await renderCard({ load: async () => DIGEST, fallbackCount: 0, onOpen });
    expect(screen.getByText('The AI assistant needs you for 2 things.')).toBeTruthy();
    expect(screen.getByTestId('good-morning-digest-needsYou')).toBeTruthy();
    expect(screen.getByTestId('good-morning-digest-moved')).toBeTruthy();
    expect(screen.queryByTestId('good-morning-digest-followUps')).toBeNull();
    expect(screen.getByText('Meeting 3')).toBeTruthy();
    expect(screen.queryByText('Meeting 4')).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByTestId('good-morning-digest-needsYou-0'));
    });
    expect(onOpen).toHaveBeenCalledWith('m1');
    await act(async () => {
      fireEvent.press(screen.getByTestId('good-morning-assistant-open'));
    });
    expect(onOpen).toHaveBeenLastCalledWith();
  });

  it('shows nothing when the digest has nothing in it, even with a count from the briefing', async () => {
    await renderCard({ load: async () => EMPTY, fallbackCount: 2, onOpen: jest.fn() });
    expect(screen.queryByTestId('good-morning-assistant')).toBeNull();
  });

  it('keeps the briefing count when the digest cannot be read, or in a build without Requests', async () => {
    await renderCard({ load: async () => Promise.reject(new Error('offline')), fallbackCount: 2, onOpen: jest.fn() });
    expect(screen.getByText('The AI assistant needs you for 2 things.')).toBeTruthy();
    expect(screen.queryByTestId('good-morning-digest-needsYou')).toBeNull();
  });

  it('shows nothing without a digest and without a count', async () => {
    await renderCard({ fallbackCount: 0, onOpen: jest.fn() });
    expect(screen.queryByTestId('good-morning-assistant')).toBeNull();
  });

  it('knows when a digest says something', () => {
    expect(digestHasNews(EMPTY)).toBe(false);
    expect(digestHasNews(DIGEST)).toBe(true);
    expect(digestHasNews({ ...EMPTY, sections: { ...EMPTY.sections, followUps: [{ matterId: 'x', title: 't', text: 'x' }] } })).toBe(true);
  });
});
