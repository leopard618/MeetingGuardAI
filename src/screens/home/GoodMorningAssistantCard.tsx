/**
 * A8 (docs/v2/A8-DESIGN.md section 5): the executive assistant's morning digest on the Good morning
 * screen, under the day: what waits for the user, what moved since yesterday, follow-ups going out
 * today and the meetings it arranged. Written by code on the server (matterDigest), never by the
 * model. Each line about a request opens it.
 * - Only in builds with Requests (the matters flag), for a signed-in user; one read per visit.
 * - While it loads, or when it cannot be read (offline, Requests not on for this account), the
 *   count the briefing carried (route param) is shown as before; with no count, nothing.
 * - A digest with nothing in it shows nothing.
 */
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useEffect, useState, type ComponentProps, type ReactElement } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { Text } from 'react-native-paper';

import { Badge, Card, ListGroup, ListRow, MGButton } from '../../components/ui';
import type { MatterDigestResponse } from '../../core/aiContract';
import { createLogger } from '../../core/logger';
import { useT } from '../../i18n';
import { spacing, useAppTheme } from '../../theme';

const log = createLogger('home.goodMorning.assistant');

type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];
type PartKey = keyof MatterDigestResponse['sections'];

/** The parts in the order the Requests screen shows them, at most MAX_LINES lines each. */
const PARTS: readonly { key: PartKey; icon: IconName }[] = [
  { key: 'needsYou', icon: 'alert-circle-outline' },
  { key: 'moved', icon: 'swap-horizontal' },
  { key: 'followUps', icon: 'email-sync-outline' },
  { key: 'meetings', icon: 'calendar-check-outline' },
];
const MAX_LINES = 3;

/** PURE: whether the digest says anything. */
export function digestHasNews(digest: MatterDigestResponse): boolean {
  return digest.needsYou > 0 || PARTS.some(({ key }) => digest.sections[key].length > 0);
}

export interface GoodMorningAssistantCardProps {
  /** Reads the digest; absent = this build or user has no Requests (only the briefing's count shows). */
  load?: () => Promise<MatterDigestResponse>;
  /** The count the briefing notification carried (route param), 0 when none. */
  fallbackCount: number;
  /** Opens Requests, on one request when its id is given. */
  onOpen: (matterId?: string) => void;
  style?: StyleProp<ViewStyle>;
}

export function GoodMorningAssistantCard({ load, fallbackCount, onOpen, style }: GoodMorningAssistantCardProps): ReactElement | null {
  const t = useT();
  const { colors } = useAppTheme();
  const [digest, setDigest] = useState<MatterDigestResponse | null>(null);

  useEffect(() => {
    if (!load) return;
    let alive = true;
    load()
      .then((value) => {
        if (alive) setDigest(value);
      })
      .catch((caught: unknown) => {
        // the briefing's count stays; nothing to tell the user
        log.info('the assistant digest could not be read', caught instanceof Error ? caught.name : typeof caught);
      });
    return () => {
      alive = false;
    };
    // one read per visit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (digest === null) {
    if (fallbackCount <= 0) return null;
    return (
      <Card style={style} testID="good-morning-assistant">
        <Text variant="bodyLarge">{t('home:goodMorning.assistant', { count: fallbackCount })}</Text>
        <MGButton variant="tonal" icon="robot-outline" style={styles.action} onPress={() => onOpen()} testID="good-morning-assistant-open">
          {t('home:goodMorning.openAssistant')}
        </MGButton>
      </Card>
    );
  }
  if (!digestHasNews(digest)) return null;

  return (
    <Card style={style} testID="good-morning-assistant">
      <Text variant="titleMedium" accessibilityRole="header">
        {t('home:goodMorning.assistantTitle')}
      </Text>
      {digest.needsYou > 0 ? <Text variant="bodyLarge">{t('home:goodMorning.assistant', { count: digest.needsYou })}</Text> : null}
      {PARTS.map(({ key, icon }) => {
        const items = digest.sections[key];
        if (items.length === 0) return null;
        return (
          <View key={key} style={styles.part} testID={`good-morning-digest-${key}`}>
            <View style={styles.partHead}>
              <MaterialCommunityIcons name={icon} size={18} color={key === 'needsYou' ? colors.error : colors.primary} />
              <Text variant="labelLarge" style={styles.grow}>
                {t(`matters:digest.${key}`)}
              </Text>
              <Badge tone={key === 'needsYou' ? 'warning' : 'neutral'} label={String(items.length)} />
            </View>
            <ListGroup>
              {items.slice(0, MAX_LINES).map((item, index) => {
                const matterId = item.matterId;
                return (
                  <ListRow
                    key={`${matterId ?? 'all'}-${index}`}
                    title={item.title}
                    supporting={item.text}
                    {...(matterId
                      ? { trailing: 'chevron' as const, onPress: () => onOpen(matterId), accessibilityRole: 'button' as const, testID: `good-morning-digest-${key}-${index}` }
                      : {})}
                  />
                );
              })}
            </ListGroup>
          </View>
        );
      })}
      <MGButton variant="tonal" icon="robot-outline" style={styles.action} onPress={() => onOpen()} testID="good-morning-assistant-open">
        {t('home:goodMorning.openAssistant')}
      </MGButton>
    </Card>
  );
}

const styles = StyleSheet.create({
  part: {
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  partHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  grow: {
    flex: 1,
  },
  action: {
    alignSelf: 'flex-start',
    marginTop: spacing.md,
  },
});
