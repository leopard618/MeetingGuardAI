/**
 * Slide-in navigation menu of the Main group (owner: shell). Rendered ONCE next to the navigator
 * (src/navigation/sidebar.tsx) and opened from the header.
 *
 * - Items are typed Main routes (SIDEBAR_ITEMS), so a removed route fails to compile.
 * - M10: "Meeting summaries" follows Tasks only for users the feature is open to (useSummaryStatus
 *   `available`), with the count of summaries waiting for a meeting; it opens the summary inbox, or
 *   the setup screen while there is no address yet.
 * - Live language (LanguageMenu dropdown, full width) and theme switches; sign-out goes through the shared flow (useSignOutFlow),
 *   which asks again when unsynced changes would be lost (AppError 'pending_writes').
 * - Theme-aware colors, safe-area insets, hardware back / scrim tap closes it, respects
 *   "reduce motion", keeps focus inside while open (accessibilityViewIsModal).
 */
import { useEffect, useState, type ReactElement } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { env } from '../config/env';
import { THEME_MODES, useTheme, type AppColors, type ThemeMode } from '../contexts/ThemeContext';
import type { MainStackParamList, RouteName } from '../core/contracts';
import { useT } from '../i18n';
import { navigateToTopLevel } from '../navigation/navigationService';
import { useSignOutFlow } from '../navigation/useSignOut';
import { useAuth } from '../services/auth';
import { useSummaryStatus } from '../services/summaries';
import { componentMetrics, radii, spacing, typography } from '../theme';
import { GradientSurface, Icon, type IconName } from './ui';
import { avatarInitial } from './CustomHeader';
import { LanguageMenu } from './LanguageMenu';

const APP_LOGO = require('../../assets/icon.png') as number;

const ANIMATION_MS = 220;
const MAX_WIDTH = 320;

export interface SidebarItem {
  route: keyof MainStackParamList;
  icon: IconName;
}

/** Menu destinations, in order (labels: shell:sidebar.items.<route>). */
export const SIDEBAR_ITEMS: readonly SidebarItem[] = [
  { route: 'Dashboard', icon: 'home' },
  { route: 'ChooseCreationMethod', icon: 'plus' },
  { route: 'TotalMeetings', icon: 'meetings' },
  { route: 'Calendar', icon: 'calendar' },
  { route: 'Notes', icon: 'notes' },
  { route: 'Tasks', icon: 'tasks' },
  { route: 'AIChat', icon: 'ai' },
  { route: 'Pricing', icon: 'plans' },
  { route: 'Settings', icon: 'settings' },
];

/** Routes of the M10 summaries entry (the item is highlighted on both). */
const SUMMARY_ROUTES: readonly RouteName[] = ['SummaryInbox', 'SummaryConnect'];
/** The summaries entry is listed right after this item. */
const SUMMARIES_AFTER: keyof MainStackParamList = 'Tasks';
/** The AI Assistant's requests follow this item (only when the assistant is on in this build). */
const ASSISTANT_AFTER: keyof MainStackParamList = 'AIChat';

const THEME_ICONS: Readonly<Record<ThemeMode, IconName>> = {
  system: 'phone',
  light: 'sun',
  dark: 'moon',
};

export interface MobileSidebarProps {
  visible: boolean;
  onClose(): void;
  currentRouteName?: RouteName | null;
}

function useReduceMotion(): boolean {
  const [reduceMotion, setReduceMotion] = useState(false);
  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotion(enabled);
      })
      .catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return reduceMotion;
}

export function MobileSidebar({ visible, onClose, currentRouteName = null }: MobileSidebarProps): ReactElement | null {
  const { colors } = useTheme();
  const t = useT();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const panelWidth = Math.min(Math.round(width * 0.82), MAX_WIDTH);
  const [progress] = useState(() => new Animated.Value(0));
  // Stays mounted while the closing animation runs.
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);

  useEffect(() => {
    const animation = Animated.timing(progress, {
      toValue: visible ? 1 : 0,
      duration: reduceMotion ? 0 : ANIMATION_MS,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start(({ finished }) => {
      if (finished && !visible) setMounted(false);
    });
    return () => animation.stop();
  }, [visible, progress, reduceMotion]);

  if (!mounted && !visible) return null;

  const translateX = progress.interpolate({ inputRange: [0, 1], outputRange: [-panelWidth, 0] });

  return (
    <Modal
      visible
      transparent
      animationType="none"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <View style={styles.root}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim, opacity: progress }]}>
          <Pressable
            style={styles.fill}
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('shell:sidebar.close')}
            testID="sidebar-scrim"
          />
        </Animated.View>
        <Animated.View
          style={[
            styles.panel,
            {
              width: panelWidth,
              backgroundColor: colors.surface,
              shadowColor: colors.shadow,
              paddingTop: insets.top,
              paddingBottom: insets.bottom,
              paddingLeft: insets.left,
              transform: [{ translateX }],
            },
          ]}
          accessibilityViewIsModal
          testID="sidebar-panel"
        >
          <SidebarContent colors={colors} onClose={onClose} currentRouteName={currentRouteName} />
        </Animated.View>
      </View>
    </Modal>
  );
}

interface SidebarContentProps {
  colors: AppColors;
  onClose(): void;
  currentRouteName: RouteName | null;
}

function SidebarContent({ colors, onClose, currentRouteName }: SidebarContentProps): ReactElement {
  const t = useT();
  const { themeMode, setThemeMode } = useTheme();
  const { authUser } = useAuth();
  const startSignOut = useSignOutFlow();
  // Cached status; asked again when stale each time the menu opens (outside a screen it counts as focused).
  const summaries = useSummaryStatus({ refreshOnFocus: true });
  const summariesRoute: keyof MainStackParamList = summaries.status?.address ? 'SummaryInbox' : 'SummaryConnect';
  const waiting = summaries.status?.inboxCount ?? 0;

  const go = (route: keyof MainStackParamList) => {
    onClose();
    navigateToTopLevel(route);
  };

  const renderItem = (
    key: string,
    route: keyof MainStackParamList,
    icon: IconName,
    label: string,
    active: boolean,
    badge?: number,
  ): ReactElement => (
    <Pressable
      key={key}
      onPress={() => go(route)}
      style={({ pressed }) => [styles.item, active && { backgroundColor: colors.secondaryContainer }, pressed && styles.pressed]}
      accessibilityRole="menuitem"
      accessibilityState={{ selected: active }}
      accessibilityLabel={badge ? `${label}, ${t('summaries:row.waiting', { count: badge })}` : undefined}
      testID={`sidebar-item-${key}`}
    >
      <Icon name={icon} size={22} color={active ? colors.onSecondaryContainer : colors.onSurfaceVariant} />
      <Text style={[styles.itemText, { color: active ? colors.onSecondaryContainer : colors.onSurfaceVariant }]} numberOfLines={2}>
        {label}
      </Text>
      {badge ? (
        <View style={[styles.badge, { backgroundColor: colors.primary }]} testID={`sidebar-item-${key}-badge`}>
          <Text style={[styles.badgeText, { color: colors.onPrimary }]} maxFontSizeMultiplier={1.3}>
            {badge > 99 ? '99+' : String(badge)}
          </Text>
        </View>
      ) : null}
    </Pressable>
  );

  return (
    <View style={styles.fill}>
      <View style={[styles.brandRow, { borderBottomColor: colors.border }]}>
        <Image source={APP_LOGO} style={styles.logo} accessibilityIgnoresInvertColors />
        <Text style={[styles.brandText, { color: colors.text }]} numberOfLines={1} accessibilityRole="header">
          {t('common:app.name')}
        </Text>
        <Pressable
          onPress={onClose}
          style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={t('shell:sidebar.close')}
          hitSlop={4}
          testID="sidebar-close"
        >
          <Icon name="close" color={colors.textSecondary} />
        </Pressable>
      </View>

      <ScrollView style={styles.fill} contentContainerStyle={styles.scrollContent}>
        {authUser ? (
          <View style={[styles.userCard, { backgroundColor: colors.surfaceVariant }]} testID="sidebar-user">
            <GradientSurface style={styles.avatar}>
              {avatarInitial(authUser.displayName, authUser.email) ? (
                <Text style={[styles.avatarText, { color: colors.onPrimary }]}>{avatarInitial(authUser.displayName, authUser.email)}</Text>
              ) : (
                <Icon name="user" size={20} color={colors.onPrimary} />
              )}
            </GradientSurface>
            <View style={styles.userText}>
              {authUser.displayName ? (
                <Text style={[styles.userName, { color: colors.text }]} numberOfLines={1}>
                  {authUser.displayName}
                </Text>
              ) : null}
              {authUser.email ? (
                <Text style={[styles.userEmail, { color: colors.textSecondary }]} numberOfLines={1}>
                  {authUser.email}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        <View accessibilityRole="menu">
          {SIDEBAR_ITEMS.map((item) => {
            const row = renderItem(item.route, item.route, item.icon, t(`shell:sidebar.items.${item.route}`), currentRouteName === item.route);
            // the AI Assistant's requests (route Matters) follow the AI chat when the assistant is on
            if (item.route === ASSISTANT_AFTER && env.mattersEnabled) return [row, renderItem('Matters', 'Matters', 'briefcase', t('matters:simple.menu'), currentRouteName === 'Matters')];
            if (item.route !== SUMMARIES_AFTER || !summaries.available) return row;
            const summariesActive = currentRouteName !== null && SUMMARY_ROUTES.includes(currentRouteName);
            return [row, renderItem('Summaries', summariesRoute, 'inbox', t('summaries:row.title'), summariesActive, waiting)];
          })}
        </View>

        <View style={[styles.section, { borderTopColor: colors.border }]}>
          <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>{t('shell:sidebar.language')}</Text>
          <View style={styles.languageField}>
            <LanguageMenu testID="sidebar-language" variant="field" color={colors.onSurfaceVariant} borderColor={colors.outline} />
          </View>

          <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>{t('shell:sidebar.theme')}</Text>
          <View style={styles.chipRow} accessibilityRole="radiogroup" accessibilityLabel={t('shell:sidebar.theme')}>
            {THEME_MODES.map((mode) => {
              const selected = mode === themeMode;
              return (
                <Pressable
                  key={mode}
                  onPress={() => setThemeMode(mode)}
                  style={[
                    styles.chip,
                    styles.themeChip,
                    { borderColor: selected ? colors.secondaryContainer : colors.outline },
                    selected && { backgroundColor: colors.secondaryContainer },
                  ]}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  testID={`sidebar-theme-${mode}`}
                >
                  <Icon name={THEME_ICONS[mode]} size={16} color={selected ? colors.onSecondaryContainer : colors.onSurfaceVariant} />
                  <Text style={[styles.chipText, styles.themeChipText, { color: selected ? colors.onSecondaryContainer : colors.onSurfaceVariant }]}>
                    {t(`shell:sidebar.themeModes.${mode}`)}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      </ScrollView>

      <View style={[styles.footer, { borderTopColor: colors.border }]}>
        <Pressable
          onPress={() => {
            onClose();
            startSignOut();
          }}
          style={({ pressed }) => [styles.item, pressed && styles.pressed]}
          accessibilityRole="button"
          testID="sidebar-sign-out"
        >
          <Icon name="signOut" size={22} color={colors.error} />
          <Text style={[styles.itemText, { color: colors.error }]}>{t('common:actions.signOut')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  fill: {
    flex: 1,
  },
  panel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    elevation: 16,
    shadowOffset: { width: 2, height: 0 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing.lg,
    paddingRight: spacing.xs,
    minHeight: componentMetrics.headerMinHeight,
    borderBottomWidth: 1,
  },
  logo: {
    width: 32,
    height: 32,
    borderRadius: radii.sm,
    marginRight: spacing.md,
  },
  brandText: {
    ...typography.titleM,
    flex: 1,
  },
  closeButton: {
    width: componentMetrics.touchTargetMin,
    height: componentMetrics.touchTargetMin,
    borderRadius: radii.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.md,
  },
  userCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radii.md,
    padding: spacing.md,
    marginHorizontal: spacing.xs,
    marginBottom: spacing.md,
  },
  userText: {
    flex: 1,
    marginLeft: spacing.md,
  },
  avatar: {
    width: componentMetrics.avatarSize,
    height: componentMetrics.avatarSize,
    borderRadius: radii.full,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarText: {
    ...typography.titleM,
  },
  userName: {
    ...typography.titleM,
  },
  userEmail: {
    ...typography.bodyS,
  },
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: componentMetrics.touchTargetMin + spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.full,
  },
  itemText: {
    ...typography.labelL,
    flex: 1,
    marginLeft: spacing.md,
  },
  badge: {
    minWidth: 22,
    height: 22,
    borderRadius: radii.full,
    paddingHorizontal: spacing.xs,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: spacing.sm,
  },
  badgeText: {
    ...typography.labelS,
  },
  section: {
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    paddingHorizontal: spacing.sm,
  },
  sectionLabel: {
    ...typography.titleS,
    marginBottom: spacing.sm,
  },
  languageField: {
    marginBottom: spacing.lg,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginBottom: spacing.lg,
  },
  chip: {
    minHeight: componentMetrics.buttonHeightSmall,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.sm,
    borderWidth: 1,
    marginRight: spacing.sm,
    marginBottom: spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: {
    ...typography.labelL,
  },
  themeChip: {
    flexDirection: 'row',
    paddingHorizontal: spacing.md,
  },
  themeChipText: {
    marginLeft: spacing.sm,
  },
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
  },
  pressed: {
    opacity: 0.6,
  },
});

export default MobileSidebar;
