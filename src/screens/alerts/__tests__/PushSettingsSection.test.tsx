import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import type { PushSettingsValue } from '../../../core/aiContract';
import { I18nProvider } from '../../../i18n';
import { PushSettingsSection } from '../PushSettingsSection';

jest.mock('expo-localization', () => ({
  getLocales: jest.fn(() => [{ languageCode: 'en', languageTag: 'en-US' }]),
  getCalendars: jest.fn(() => [{ timeZone: 'UTC', uses24hourClock: false }]),
}));
jest.mock('react-native-toast-message', () => ({ __esModule: true, default: { show: jest.fn() } }));
jest.mock('../../../services/push', () => ({ callPushSettings: jest.fn() }));

const ALL_ON: PushSettingsValue = { assistant: true, guests: true, summaries: true, quietHours: true };

async function renderSection(props: Parameters<typeof PushSettingsSection>[0]) {
  await render(
    <I18nProvider>
      <PaperProvider>
        <PushSettingsSection {...props} />
      </PaperProvider>
    </I18nProvider>,
  );
  await act(async () => undefined);
}

describe('PushSettingsSection', () => {
  it('is hidden in a build without push', async () => {
    const load = jest.fn(async () => ALL_ON);
    await renderSection({ pushEnabled: false, load });
    expect(screen.queryByTestId('push-settings')).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('shows the switches the server has, the assistant one only with Requests on', async () => {
    await renderSection({ pushEnabled: true, mattersEnabled: false, load: jest.fn(async () => ({ ...ALL_ON, summaries: false })) });
    expect(screen.queryByTestId('push-switch-assistant')).toBeNull();
    expect(screen.getByTestId('push-switch-guests').props.value).toBe(true);
    expect(screen.getByTestId('push-switch-summaries').props.value).toBe(false);
    expect(screen.getByText('Quiet hours, 9 PM to 7 AM')).toBeTruthy();
  });

  it('saves a switch at once and puts it back when the save fails', async () => {
    const load = jest
      .fn<Promise<PushSettingsValue>, [Partial<PushSettingsValue>?]>()
      .mockResolvedValueOnce(ALL_ON)
      .mockResolvedValueOnce({ ...ALL_ON, quietHours: false })
      .mockRejectedValueOnce(new Error('offline'));
    await renderSection({ pushEnabled: true, mattersEnabled: true, load });
    await act(async () => {
      fireEvent(screen.getByTestId('push-switch-quietHours'), 'valueChange', false);
    });
    expect(load).toHaveBeenLastCalledWith({ quietHours: false });
    expect(screen.getByTestId('push-switch-quietHours').props.value).toBe(false);

    await act(async () => {
      fireEvent(screen.getByTestId('push-switch-assistant'), 'valueChange', false);
    });
    expect(screen.getByTestId('push-switch-assistant').props.value).toBe(true);
    expect(Toast.show).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }));
  });

  it('says so when the settings cannot be loaded', async () => {
    await renderSection({ pushEnabled: true, load: jest.fn(async () => Promise.reject(new Error('offline'))) });
    expect(screen.getByText('The notification settings could not be loaded.')).toBeTruthy();
  });
});
