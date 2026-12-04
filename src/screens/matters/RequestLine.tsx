/**
 * One request as one plain line (client feedback of December 1, 2026): a status icon, what
 * happened or what is next, and, for a time the owner can book, "Book it" and "Other time" right
 * on the line. Used by the home card (screens/home/AssistantCard.tsx) and the assistant screen.
 * Dec 3 audit: the two buttons sit under the line, outside its pressable area, so a screen reader
 * reaches them (buttons inside an accessible button cannot be focused on iOS).
 */
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps, ReactElement } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';

import { MGButton } from '../../components/ui';
import { useT } from '../../i18n';
import { radii, spacing, useAppTheme } from '../../theme';
import type { LineTone, MatterLine } from './matterStatus';

type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

const ICON_SIZE = 36;

const ICONS: Readonly<Record<LineTone, IconName>> = {
  need: 'alert-circle-outline',
  done: 'check',
  wait: 'timer-sand',
  paused: 'pause',
  ended: 'check-all',
};

export interface RequestLineProps {
  line: MatterLine;
  onOpen(matterId: string): void;
  /** "Book it" on a bookable time; absent: the line only opens the request. */
  onBook?(line: MatterLine): void;
  /** "Other time" on a bookable time: opens that request ready to ask for another time. */
  onOther?(line: MatterLine): void;
  busy?: boolean;
  /** A divider above the line (inside one card). */
  divider?: boolean;
  testID?: string;
}

export function RequestLine({ line, onOpen, onBook, onOther, busy = false, divider = false, testID }: RequestLineProps): ReactElement {
  const t = useT();
  const { colors } = useAppTheme();
  const tones: Readonly<Record<LineTone, { bg: string; fg: string }>> = {
    need: { bg: colors.errorContainer, fg: colors.onErrorContainer },
    done: { bg: colors.successContainer, fg: colors.onSuccessContainer },
    wait: { bg: colors.surfaceVariant, fg: colors.onSurfaceVariant },
    paused: { bg: colors.warningContainer, fg: colors.onWarningContainer },
    ended: { bg: colors.surfaceVariant, fg: colors.onSurfaceVariant },
  };
  const tone = tones[line.tone];
  const id = testID ?? `request-line-${line.matterId}`;
  const actions = line.book !== null && onBook !== undefined;
  return (
    <View style={divider ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.outlineVariant } : null}>
      <Pressable
        onPress={() => onOpen(line.matterId)}
        style={({ pressed }) => [styles.row, actions && styles.rowWithActions, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityLabel={line.text ? `${line.title}. ${line.text}` : line.title}
        testID={id}
      >
        <View style={[styles.icon, { backgroundColor: tone.bg }]}>
          <MaterialCommunityIcons name={ICONS[line.tone]} size={20} color={tone.fg} />
        </View>
        <View style={styles.body}>
          <Text variant="titleSmall" testID={`${id}-title`}>
            {line.title}
          </Text>
          {line.text ? (
            <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }} testID={`${id}-text`}>
              {line.text}
            </Text>
          ) : null}
        </View>
        {actions ? null : <MaterialCommunityIcons name="chevron-right" size={22} color={colors.onSurfaceVariant} />}
      </Pressable>
      {actions ? (
        <View style={styles.actions}>
          <MGButton size="sm" onPress={() => onBook(line)} loading={busy} disabled={busy} style={styles.action} testID={`${id}-book`}>
            {t('matters:simple.bookIt')}
          </MGButton>
          <MGButton size="sm" variant="tonal" onPress={() => (onOther ? onOther(line) : onOpen(line.matterId))} disabled={busy} style={styles.action} testID={`${id}-other`}>
            {t('matters:simple.otherTime')}
          </MGButton>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'flex-start', columnGap: spacing.md, paddingVertical: spacing.md, paddingHorizontal: spacing.md },
  rowWithActions: { paddingBottom: spacing.sm },
  pressed: { opacity: 0.7 },
  icon: { width: ICON_SIZE, height: ICON_SIZE, borderRadius: radii.full, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, rowGap: 2 },
  // under the text: the row's padding, the icon and the gap to the text
  actions: { flexDirection: 'row', flexWrap: 'wrap', paddingLeft: spacing.md + ICON_SIZE + spacing.md, paddingRight: spacing.md, paddingBottom: spacing.sm },
  action: { marginRight: spacing.sm, marginBottom: spacing.xs },
});
