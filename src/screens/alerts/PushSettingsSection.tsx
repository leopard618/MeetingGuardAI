/**
 * A8: the switches of the server notifications (Settings > Alert settings), in builds with push on
 * only. They live on the server for all phones of the account (pushSettings callable), so each
 * switch saves at once, apart from the screen's Save button; a failed save puts it back.
 * The assistant switch shows only with the Requests feature on.
 */
import { useEffect, useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { HelperText, Switch, Text } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import type { PushSettingsValue } from '../../core/aiContract';
import { env } from '../../config/env';
import { useT } from '../../i18n';
import { callPushSettings } from '../../services/push';
import { spacing, useAppTheme } from '../../theme';
import { Section } from '../shared/Section';

type SwitchKey = keyof PushSettingsValue;

export interface PushSettingsSectionProps {
  /** Defaults: the build flags. */
  pushEnabled?: boolean;
  mattersEnabled?: boolean;
  load?: (patch?: Partial<PushSettingsValue>) => Promise<PushSettingsValue>;
}

export function PushSettingsSection({ pushEnabled = env.pushEnabled, mattersEnabled = env.mattersEnabled, load = callPushSettings }: PushSettingsSectionProps): ReactElement | null {
  const t = useT();
  const { colors } = useAppTheme();
  const [settings, setSettings] = useState<PushSettingsValue | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState<SwitchKey | null>(null);

  useEffect(() => {
    if (!pushEnabled) return;
    let alive = true;
    load()
      .then((value) => {
        if (alive) setSettings(value);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [pushEnabled, load]);

  if (!pushEnabled) return null;

  const change = (key: SwitchKey, value: boolean) => {
    if (settings === null || saving !== null) return;
    const before = settings;
    setSettings({ ...settings, [key]: value });
    setSaving(key);
    load({ [key]: value })
      .then((saved) => setSettings(saved))
      .catch(() => {
        setSettings(before);
        Toast.show({ type: 'error', text1: t('alerts:push.settings.saveFailed') });
      })
      .finally(() => setSaving(null));
  };

  const keys: SwitchKey[] = [...(mattersEnabled ? (['assistant'] as const) : []), 'guests', 'summaries', 'quietHours'];

  return (
    <Section title={t('alerts:push.settings.label')} testID="push-settings">
      <Text variant="bodyMedium" style={{ color: colors.onSurfaceVariant }}>
        {t('alerts:push.settings.description')}
      </Text>
      {failed ? <HelperText type="error">{t('alerts:push.settings.loadFailed')}</HelperText> : null}
      {settings !== null
        ? keys.map((key) => (
            <View key={key}>
              <View style={styles.switchRow}>
                <Text variant="titleSmall" style={styles.flex}>
                  {t(`alerts:push.settings.${key}`)}
                </Text>
                <Switch
                  value={settings[key]}
                  disabled={saving !== null}
                  onValueChange={(value) => change(key, value)}
                  accessibilityLabel={t(`alerts:push.settings.${key}`)}
                  testID={`push-switch-${key}`}
                />
              </View>
              {key === 'quietHours' ? (
                <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>
                  {t('alerts:push.settings.quietHoursHint')}
                </Text>
              ) : null}
            </View>
          ))
        : null}
    </Section>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: spacing.md,
    marginBottom: spacing.xs,
  },
});
