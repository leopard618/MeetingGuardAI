/**
 * The Requests card on the home screen (client feedback of December 1, 2026). Only ADDED to the
 * dashboard, right under the next-meeting card and above the setup recommendation: every other
 * card stays as it is.
 *
 * - Shown only when the assistant is on and the owner has open requests.
 * - One plain line per request, needs-you first (screens/matters/matterStatus.ts), at most
 *   MAX_LINES: "Carlos proposed Fri, Dec 4, 10:00 AM" with Book it and Other time, "Vicente
 *   accepted: today, 6:00 PM", "Waiting for Ana's answer".
 * - Book it books that time right here (matterDecide approve: the server checks the calendar
 *   again first); any other tap opens exactly that request.
 * - "+ New" and "See all" open the assistant.
 * Read again whenever the dashboard comes back into view, when a server notification about a
 * request arrives and when the app comes back to the foreground (Dec 3 audit; useMatterRefresh).
 * A read that fails keeps the card's last content. Strings: "matters" namespace (EN + ES).
 */
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { NavigationContext } from '@react-navigation/native';
import { useContext, useEffect, useState, type ReactElement } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { Card, MGButton } from '../../components/ui';
import { toAppError } from '../../core/errors';
import { useT } from '../../i18n';
import { matterService } from '../../services/matters';
import { radii, spacing, useAppTheme } from '../../theme';
import { matterErrorKey } from '../matters/matterErrors';
import type { MatterLine } from '../matters/matterStatus';
import { RequestLine } from '../matters/RequestLine';
import { useAssistantOverview } from '../matters/useAssistantOverview';
import { useMatterRefresh } from '../matters/useMatterRefresh';

const MAX_LINES = 2;

export interface AssistantCardProps {
  /** Opens the assistant: on one request (matterId; otherTime: ready to ask for another time) or on its main screen. */
  onOpen(params?: { matterId: string; otherTime?: string }): void;
}

export function AssistantCard({ onOpen }: AssistantCardProps): ReactElement | null {
  const t = useT();
  const { colors } = useAppTheme();
  const enabled = matterService.isEnabled();
  const overview = useAssistantOverview({ enabled });
  const [busy, setBusy] = useState<string | null>(null);
  // outside a navigator (tests) there is no focus event: the card reads once
  const navigation = useContext(NavigationContext);
  const { reload } = overview;

  useEffect(() => {
    if (!navigation) return undefined;
    return navigation.addListener('focus', () => {
      void reload();
    });
  }, [navigation, reload]);
  useMatterRefresh(() => void reload(), enabled);

  if (!enabled || !overview.open || overview.open.length === 0) return null;

  const book = async (line: MatterLine): Promise<void> => {
    if (!line.book) return;
    setBusy(line.matterId);
    try {
      const result = await matterService.decide({ matterId: line.matterId, target: 'approval', id: line.book.id, action: 'approve' });
      // Dec 3 audit: "Booked" only when the server booked it (a card decided elsewhere answers its
      // own status; a time that cannot be booked is an error that says why)
      if (result.status === 'approved') Toast.show({ type: 'success', text1: t('matters:simple.booked') });
    } catch (caught: unknown) {
      Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
    } finally {
      // also after a refusal: a time that can no longer be booked must not keep its button
      await reload();
      setBusy(null);
    }
  };

  const shown = overview.lines.slice(0, MAX_LINES);
  return (
    <Card style={styles.card} testID="assistant-card">
      <View style={styles.head}>
        <View style={[styles.badge, { backgroundColor: colors.primaryContainer }]}>
          <MaterialCommunityIcons name="robot-outline" size={20} color={colors.onPrimaryContainer} />
        </View>
        <Text variant="titleMedium" style={styles.grow} accessibilityRole="header">
          {t('matters:simple.title')}
        </Text>
        <MGButton variant="ghost" size="sm" icon="plus" onPress={() => onOpen()} testID="assistant-card-new">
          {t('matters:simple.new')}
        </MGButton>
      </View>
      {shown.map((line, index) => (
        <RequestLine
          key={line.matterId}
          line={line}
          onOpen={(matterId) => onOpen({ matterId })}
          onOther={(target) => onOpen(target.book ? { matterId: target.matterId, otherTime: target.book.id } : { matterId: target.matterId })}
          onBook={(target) => void book(target)}
          busy={busy === line.matterId}
          divider={index > 0}
          testID={`assistant-card-line-${line.matterId}`}
        />
      ))}
      <Pressable
        onPress={() => onOpen()}
        style={({ pressed }) => [styles.footer, { borderTopColor: colors.outlineVariant }, pressed && styles.pressed]}
        accessibilityRole="button"
        testID="assistant-card-all"
      >
        <Text variant="labelLarge" style={[styles.grow, { color: colors.primary }]}>
          {t('matters:simple.seeAll', { count: overview.open.length })}
        </Text>
        <MaterialCommunityIcons name="chevron-right" size={20} color={colors.primary} />
      </Pressable>
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { padding: 0, overflow: 'hidden', marginTop: spacing.lg },
  head: { flexDirection: 'row', alignItems: 'center', columnGap: spacing.sm, paddingTop: spacing.md, paddingHorizontal: spacing.md },
  badge: { width: 36, height: 36, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center' },
  grow: { flex: 1 },
  footer: { flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.md, paddingHorizontal: spacing.md, borderTopWidth: StyleSheet.hairlineWidth },
  pressed: { opacity: 0.7 },
});
