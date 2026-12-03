/**
 * "Good morning" (1.7.1, route GoodMorning): the live summary of the day that the daily briefing
 * opens, from the notification on both platforms and from the Android full-screen briefing. The
 * briefing's own text is fixed when it is scheduled; this screen is computed now from the current
 * meetings and tasks, so it is always right.
 *
 * - the greeting (day part, first name) and today's date;
 * - one summary line (how many meetings, when the first one starts) and today's timeline, the same
 *   rows as the dashboard (a tap opens the meeting);
 * - the tasks due today or overdue, the dashboard's tasks card (a tap completes one);
 * - the executive assistant's row when the briefing said things wait there (route param);
 * - "Go to my day" opens the dashboard.
 */
import type { StackScreenProps } from '@react-navigation/stack';
import { useCallback, useMemo, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { Card } from '../../components/ui';
import { env } from '../../config/env';
import { toBaseLanguage } from '../../core/aiContract';
import type { RootStackParamList } from '../../core/contracts';
import { errorMessageKey, toAppError } from '../../core/errors';
import { createLogger } from '../../core/logger';
import { getDeviceTimeZone, getZonedParts, todayInZone } from '../../core/time';
import type { Meeting, Task } from '../../core/types';
import { useLanguage, useT } from '../../i18n';
import { useAuth } from '../../services/auth';
import { useMeetings, useTasks } from '../../services/data';
import { matterService } from '../../services/matters';
import { spacing, typography, useAppTheme } from '../../theme';
import { weekStartForLanguage, type InsightContext } from '../insights/meetingInsights';
import { displayWindowForDays, expandMeetingsForDisplay } from '../meetings/occurrences';
import { ScreenBody } from '../shared/Section';
import { capitalizeFirst } from '../shared/text';
import { useFormatters } from '../shared/useFormatters';
import { useLiveNow } from '../shared/useLiveNow';
import { GoodMorningAssistantCard } from './GoodMorningAssistantCard';
import { buildTodayTimeline, dayPeriodOf, firstNameOf, type TimelineItem } from './homeModel';
import { TasksTodayCard } from './TasksTodayCard';
import { TodayTimelineRow } from './TodayTimelineRow';

const log = createLogger('home.goodMorning');

type Props = StackScreenProps<RootStackParamList, 'GoodMorning'>;

/** PURE: the summary line's key and values (unit-tested). Cancelled meetings do not count. */
export function goodMorningSummary(timeline: readonly TimelineItem[]): { key: string; count: number; firstAt: string | null } {
  const live = timeline.filter((item) => item.meeting.status !== 'cancelled');
  const timed = live.filter((item) => !item.meeting.allDay);
  if (live.length === 0) return { key: 'home:goodMorning.noMeetings', count: 0, firstAt: null };
  if (timed.length === 0) return { key: 'home:goodMorning.allDayOnly', count: live.length, firstAt: null };
  return { key: 'home:goodMorning.meetings', count: live.length, firstAt: timed[0]!.meeting.startAt };
}

export function GoodMorningScreen({ navigation, route }: Props): ReactElement {
  const t = useT();
  const { colors } = useAppTheme();
  const { language } = useLanguage();
  const { authUser } = useAuth();
  const { meetings } = useMeetings();
  const { tasks, update: updateTask } = useTasks();
  const fmt = useFormatters();
  const now = useLiveNow(60_000);
  const timeZone = getDeviceTimeZone();
  const todayKey = todayInZone(timeZone, now);

  const context = useMemo<InsightContext>(() => ({ now, timeZone, weekStartsOn: weekStartForLanguage(language) }), [now, timeZone, language]);
  const window = useMemo(() => displayWindowForDays(todayKey, todayKey, timeZone), [todayKey, timeZone]);
  const timeline = useMemo(() => buildTodayTimeline(expandMeetingsForDisplay(meetings, window), context), [meetings, window, context]);
  const summary = goodMorningSummary(timeline);

  let hour = now.getHours();
  try {
    hour = getZonedParts(now, timeZone).hour;
  } catch {
    // Keep the runtime's hour.
  }
  const salute = t(`home:greeting.${dayPeriodOf(hour)}NoName`);
  const name = firstNameOf(authUser?.displayName);
  const assistant = route.params?.assistant ?? 0;

  const openMeeting = useCallback((meeting: Meeting) => navigation.navigate('MeetingDetails', { meetingId: meeting.id }), [navigation]);
  const completeTask = useCallback(
    (task: Task): void => {
      updateTask(task.id, { status: 'done' }).catch((caught: unknown) => {
        const failure = toAppError(caught);
        log.warn('could not complete a task from the good morning screen', failure.code);
        Toast.show({ type: 'error', text1: t(errorMessageKey(failure.code)) });
      });
    },
    [updateTask, t],
  );

  return (
    <ScreenBody primaryLabel={t('home:goodMorning.goToDay')} onPrimary={() => navigation.navigate('Dashboard')} primaryTestID="good-morning-done">
      <View style={styles.header}>
        <Text style={[styles.salute, { color: colors.primary }]} accessibilityRole="header" testID="good-morning-greeting">
          {name ? `${salute}, ${name}` : salute}
        </Text>
        <Text variant="titleMedium" style={{ color: colors.onSurfaceVariant }} testID="good-morning-date">
          {capitalizeFirst(fmt.date(todayKey, 'full'))}
        </Text>
      </View>

      <Text variant="bodyLarge" style={styles.summary} testID="good-morning-summary">
        {t(summary.key, { count: summary.count, time: summary.firstAt ? fmt.time(summary.firstAt) : '' })}
      </Text>

      {timeline.length > 0 ? (
        <Card style={styles.card} testID="good-morning-timeline">
          {timeline.map((item, index) => (
            <TodayTimelineRow key={`${item.meeting.id}:${item.meeting.startAt}`} item={item} isFirst={index === 0} isLast={index === timeline.length - 1} onOpen={openMeeting} />
          ))}
        </Card>
      ) : null}

      <TasksTodayCard tasks={tasks} now={now} deviceZone={timeZone} fmt={fmt} onToggle={completeTask} onOpenTasks={() => navigation.navigate('Tasks')} style={styles.card} />

      <GoodMorningAssistantCard
        // A8: the digest itself in builds with Requests; else the briefing's count as before
        {...(env.mattersEnabled && authUser ? { load: () => matterService.digest(toBaseLanguage(language), timeZone) } : {})}
        fallbackCount={assistant}
        onOpen={(matterId) => navigation.navigate('Matters', matterId ? { matterId } : undefined)}
        style={styles.card}
      />
    </ScreenBody>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: spacing.xs,
    marginBottom: spacing.lg,
  },
  salute: {
    ...typography.headlineM,
  },
  summary: {
    marginBottom: spacing.lg,
  },
  card: {
    marginBottom: spacing.lg,
  },
});
