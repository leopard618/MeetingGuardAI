/**
 * Settings / Profile (routes "Settings" and "Profile").
 * - Account: who is signed in, and "Delete account" (confirmation + identity check + the
 *   deleteAccount callable; required in-app by the App Store and Google Play).
 * - Alerts: summary + Settings > Alerts (every alert preference after onboarding).
 * - Appearance (theme), language (instant; a radio list of the five UI languages), time format (12 h / 24 h / automatic, used for
 *   every time the app shows), calendars, the WhatsApp bot link (route WhatsAppConnect, §27),
 *   Meeting summaries (route SummaryConnect, the notetaker settings; shown only to users the
 *   feature is open to, like its sidebar entry in src/components/MobileSidebar.tsx),
 *   legal pages, version (and the OTA update id / channel when an EAS update is running, for
 *   support and rollback checks).
 * Every string comes from the "settings" namespace (plus shared auth / onboarding / whatsapp keys).
 * Layout: sentence-case SectionHeaders over ListGroups (rows) and Cards (segmented choices).
 */
import { useNavigation } from '@react-navigation/native';
import type { StackNavigationProp } from '@react-navigation/stack';
import Constants from 'expo-constants';
import type { ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { RadioButton, SegmentedButtons, Text } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { Card, ListGroup, ListRow, SectionHeader } from '../../components/ui';
import { env } from '../../config/env';
import { THEME_MODES, useTheme, type ThemeMode } from '../../contexts/ThemeContext';
import type { RootStackParamList } from '../../core/contracts';
import { errorMessageKey, toAppError } from '../../core/errors';
import { createLogger } from '../../core/logger';
import { useLanguage, useT } from '../../i18n';
import { useAuth } from '../../services/auth';
import { usePreferences } from '../../services/data';
import { isMapsApp, mapsAppOptions, setMapsApp, useMapsApp } from '../../services/directions';
import { useSummaryStatus } from '../../services/summaries';
import { getUpdateInfo, shortUpdateLabel } from '../../services/updates';
import { spacing, useAppTheme } from '../../theme';
import { alertTimeLabel } from '../onboarding/alertOptions';
import { ScreenBody } from '../shared/Section';
import { useFormatters } from '../shared/useFormatters';
import { CLOCK_OPTIONS, clockOptionOf, is24HourFromOption, isClockOption } from './timeFormat';
import { useDeleteAccountFlow } from './useDeleteAccountFlow';

const log = createLogger('settings');

const APP_VERSION = Constants.expoConfig?.version ?? '';
// Fixed for the lifetime of the JS runtime (a new update only runs after a restart).
const UPDATE_LABEL = shortUpdateLabel(getUpdateInfo());
// Example time shown under the time-format choice: 15:30, formatted in UTC so it reads 15:30
// whatever the device zone.
const SAMPLE_TIME = new Date(Date.UTC(2026, 0, 5, 15, 30));

export function SettingsScreen(): ReactElement {
  const t = useT();
  const { colors } = useAppTheme();
  const navigation = useNavigation<StackNavigationProp<RootStackParamList>>();
  const { authUser } = useAuth();
  const { preferences, update } = usePreferences();
  const fmt = useFormatters();
  const { language, setLanguage, supportedLanguages } = useLanguage();
  const { themeMode, setThemeMode } = useTheme();
  const deletion = useDeleteAccountFlow();
  // Meeting summaries: the same users as its sidebar entry (enabled and allowed).
  const summaries = useSummaryStatus();

  const alertSummary = preferences.alertEnabled
    ? t('settings:alerts.summaryOn', {
        intensity: t(`onboarding:alerts.intensity.${preferences.alertIntensity}.title`),
        times: preferences.defaultAlertTimes
          .map((minutes) => {
            const label = alertTimeLabel(minutes);
            return t(label.key, label.options);
          })
          .join(', '),
      })
    : t('settings:alerts.summaryOff');

  const setClock = (value: string): void => {
    if (!isClockOption(value)) return;
    const next = is24HourFromOption(value);
    if (next === preferences.use24HourClock) return;
    update({ use24HourClock: next }).catch((caught: unknown) => {
      const error = toAppError(caught);
      log.warn('could not save the time format', error.code);
      Toast.show({ type: 'error', text1: t(errorMessageKey(error.code)) });
    });
  };

  const mapsApp = useMapsApp();
  const chooseMapsApp = (value: string): void => {
    if (!isMapsApp(value) || value === mapsApp) return;
    setMapsApp(value).catch((caught: unknown) => {
      log.warn('could not save the maps app', toAppError(caught).code);
    });
  };

  const accountEmailLine = authUser?.email ? t('settings:account.signedInAs', { email: authUser.email }) : t('settings:account.signedIn');

  return (
    <ScreenBody>
      <SectionHeader title={t('settings:account.title')} style={styles.firstHeader} />
      <ListGroup testID="settings-account">
        <ListRow
          icon="account-circle-outline"
          title={authUser?.displayName ?? accountEmailLine}
          supporting={authUser?.displayName ? accountEmailLine : undefined}
        />
        {authUser?.providerIds.includes('password') ? (
          <ListRow
            icon={authUser.emailVerified ? 'email-check-outline' : 'email-alert-outline'}
            title={authUser.emailVerified ? t('auth:verify.verified') : t('auth:verify.notVerified')}
            testID="settings-email-verified"
          />
        ) : null}
        <ListRow
          icon="account-remove-outline"
          title={t('auth:deleteAccount.title')}
          supporting={t('settings:account.deleteDescription')}
          tone="destructive"
          onPress={deletion.start}
          disabled={deletion.busy}
          testID="settings-delete-account"
        />
      </ListGroup>

      <SectionHeader title={t('settings:alerts.title')} />
      <ListGroup>
        <ListRow
          icon="bell-ring-outline"
          title={t('settings:alerts.open')}
          supporting={alertSummary}
          trailing="chevron"
          onPress={() => navigation.navigate('AlertSettings')}
          accessibilityRole="button"
          testID="settings-alerts"
        />
      </ListGroup>

      <SectionHeader title={t('settings:appearance.title')} />
      <Card>
        <SegmentedButtons
          value={themeMode}
          onValueChange={(value) => setThemeMode(value as ThemeMode)}
          buttons={THEME_MODES.map((mode) => ({ value: mode, label: t(`settings:appearance.${mode}`) }))}
        />
      </Card>

      <SectionHeader title={t('settings:language.title')} />
      {/* M12: five languages do not fit a segmented control on a phone, so one radio row each. */}
      <ListGroup>
        {supportedLanguages.map((code) => {
          const selected = code === language;
          const choose = (): void => {
            void setLanguage(code);
          };
          return (
            <ListRow
              key={code}
              title={t(`common:language.${code}`)}
              selected={selected}
              onPress={choose}
              trailing={<RadioButton value={code} status={selected ? 'checked' : 'unchecked'} onPress={choose} />}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              testID={`settings-language-${code}`}
            />
          );
        })}
      </ListGroup>

      <SectionHeader title={t('settings:timeFormat.title')} />
      <Card testID="settings-time-format">
        <SegmentedButtons
          value={clockOptionOf(preferences.use24HourClock)}
          onValueChange={setClock}
          buttons={CLOCK_OPTIONS.map((option) => ({
            value: option,
            label: t(`settings:timeFormat.${option}`),
            testID: `settings-time-format-${option}`,
          }))}
        />
        <Text variant="bodySmall" style={[styles.hint, { color: colors.onSurfaceVariant }]}>
          {t('settings:timeFormat.hint', { example: fmt.time(SAMPLE_TIME, 'UTC') })}
        </Text>
      </Card>

      {/* 1.7.1: the maps app of the Directions button (per device: Apple Maps only on iPhone). */}
      <SectionHeader title={t('settings:maps.title')} />
      <Card testID="settings-maps">
        <SegmentedButtons
          value={mapsApp}
          onValueChange={chooseMapsApp}
          buttons={mapsAppOptions().map((app) => ({
            value: app,
            label: t(`settings:maps.${app}`),
            testID: `settings-maps-${app}`,
          }))}
        />
        <Text variant="bodySmall" style={[styles.hint, { color: colors.onSurfaceVariant }]}>
          {t('settings:maps.hint')}
        </Text>
      </Card>

      <SectionHeader title={t('settings:calendar.title')} />
      <ListGroup>
        <ListRow
          icon="calendar-sync-outline"
          title={t('settings:calendar.sync')}
          supporting={t('settings:calendar.syncDescription')}
          trailing="chevron"
          onPress={() => navigation.navigate('CalendarSync')}
          accessibilityRole="button"
        />
      </ListGroup>

      <SectionHeader title={t('whatsapp:row.section')} />
      <ListGroup>
        <ListRow
          icon="whatsapp"
          title={t('whatsapp:row.title')}
          supporting={t('whatsapp:row.subtitle')}
          trailing="chevron"
          onPress={() => navigation.navigate('WhatsAppConnect')}
          accessibilityRole="button"
          testID="settings-whatsapp"
        />
      </ListGroup>

      {summaries.available ? (
        <>
          <SectionHeader title={t('summaries:row.section')} />
          <ListGroup>
            <ListRow
              icon="text-box-check-outline"
              title={t('summaries:row.title')}
              supporting={t('summaries:row.settingsSubtitle')}
              trailing="chevron"
              onPress={() => navigation.navigate('SummaryConnect')}
              accessibilityRole="button"
              testID="settings-summaries"
            />
          </ListGroup>
        </>
      ) : null}

      {env.mattersEnabled ? (
        <>
          <SectionHeader title={t('matters:row.section')} />
          <ListGroup>
            <ListRow
              icon="briefcase-outline"
              title={t('matters:row.title')}
              supporting={t('matters:row.subtitle')}
              trailing="chevron"
              onPress={() => navigation.navigate('Matters')}
              accessibilityRole="button"
              testID="settings-matters"
            />
          </ListGroup>
        </>
      ) : null}

      <SectionHeader title={t('settings:legal.title')} />
      <ListGroup>
        <ListRow
          icon="shield-outline"
          title={t('settings:legal.privacy')}
          trailing="chevron"
          onPress={() => navigation.navigate('Privacy')}
          accessibilityRole="button"
        />
        <ListRow
          icon="file-document-outline"
          title={t('settings:legal.terms')}
          trailing="chevron"
          onPress={() => navigation.navigate('Terms')}
          accessibilityRole="button"
        />
      </ListGroup>

      <View style={styles.about}>
        <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>
          {t('settings:about.version', { version: APP_VERSION })}
        </Text>
        {UPDATE_LABEL ? (
          <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }} testID="settings-update-label">
            {t('settings:about.update', UPDATE_LABEL)}
          </Text>
        ) : null}
      </View>
      {deletion.element}
    </ScreenBody>
  );
}

const styles = StyleSheet.create({
  firstHeader: {
    marginTop: spacing.xs,
  },
  hint: {
    marginTop: spacing.sm,
  },
  about: {
    alignItems: 'center',
    marginTop: spacing.xxl,
    marginBottom: spacing.lg,
  },
});
