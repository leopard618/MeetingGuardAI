/**
 * Meeting details (route "MeetingDetails" { meetingId }).
 * Reads the live meeting from the data layer (deep links from notifications included) and shows
 * everything the meeting holds: time (locale-aware, 12 h / 24 h preference), duration, place,
 * video call (real join link + password; without a link the card explains what happens next per
 * provider and calendar connection - conferenceCardState, §22; a pending server-created Zoom
 * link shows "being created" and, after a failure this session, "could not be created" + Retry,
 * §24), participants, description,
 * preparation tips, alert settings, notes. A live meeting offers "Running late" (M9 sheet, the
 * next live occurrence of a series) and, while it runs, "End meeting now". Every meeting can be
 * edited and deleted:
 * - Meeting Guard meetings and Google events: edits / deletes are also sent to Google Calendar by
 *   the calendar engine (origin 'user');
 * - device-calendar imports (one-way): the change stays in Meeting Guard and the user is told the
 *   device calendar keeps its event.
 */
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { StackScreenProps } from '@react-navigation/stack';
import { useEffect, useMemo, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { Alert, Linking, StyleSheet, View } from 'react-native';
import { Chip, HelperText, Text } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { Card, ListGroup, MGButton, SectionHeader } from '../../components/ui';
import type { ConferenceCalendarState } from '../../core/conference';
import type { RootStackParamList } from '../../core/contracts';
import { errorMessageKey, toAppError } from '../../core/errors';
import { createLogger } from '../../core/logger';
import { expandOccurrences, type MeetingOccurrence } from '../../core/recurrence';
import { getDeviceTimeZone } from '../../core/time';
import { useLiveNow } from '../shared/useLiveNow';
import { effectiveAlertIntensity, type Meeting } from '../../core/types';
import { useT } from '../../i18n';
import { recurrenceSummary } from '../../services/ai/recurrenceText';
import { useAuth } from '../../services/auth';
import { useCalendarStatus } from '../../services/calendar';
import { meetingRepository, useMeeting, usePreferences } from '../../services/data';
import { alertEngine } from '../../services/alerts';
// The pure planner rule only.
import { leaveReminderMinutes } from '../../services/alerts/plan';
import { directionsAddress, useOpenDirections } from '../../services/directions';
import { useZoomStatus, zoomService } from '../../services/zoom';
import { componentMetrics, spacing, useAppTheme } from '../../theme';
import { MeetingAttachmentsSection } from '../attachments/MeetingAttachmentsSection';
import { alertTimeLabel } from '../onboarding/alertOptions';
import { MeetingStatus } from '../shared/MeetingStatus';
import { ScreenBody } from '../shared/Section';
import { needsEmailVerification } from '../shared/VerifyEmailBanner';
import { capitalizeFirst } from '../shared/text';
import { useFormatters, type Formatters } from '../shared/useFormatters';
import { MeetingSummarySection } from '../summaries/MeetingSummarySection';
// M11: "Review commitments" beside Debrief (hidden unless the summaries pilot is on).
import { MeetingCommitmentsButton } from '../summaries/MeetingCommitmentsButton';
import { canDebrief } from './debrief';
import { conferenceCardState } from './meetingForm';
import { MeetingGuestReplies } from './MeetingGuestReplies';
import { endNowWrite, isRunningNow, resolveRunningLateMeeting } from './runningLate';
import { openRunningLate } from './RunningLateSheet';
import { applyScopedWrite } from './scopedWrite';
import { htmlToPlainText } from '../../utils/htmlText';

const log = createLogger('meetings');

type Props = StackScreenProps<RootStackParamList, 'MeetingDetails'>;

/** How far ahead the "next occurrences" list looks, and how many entries it shows. */
const NEXT_OCCURRENCES_WINDOW_MS = 370 * 24 * 60 * 60 * 1000;
const NEXT_OCCURRENCES_SHOWN = 3;

type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

/** One detail row inside a ListGroup: 24dp icon, bodyS label, bodyL value (§7 details spec). */
function Row({ icon, label, children }: { icon: IconName; label: string; children: ReactNode }): ReactElement {
  const { colors } = useAppTheme();
  return (
    <View style={styles.row}>
      <MaterialCommunityIcons name={icon} size={componentMetrics.iconNav} color={colors.onSurfaceVariant} style={styles.rowIcon} />
      <View style={styles.flex}>
        <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>
          {label}
        </Text>
        {typeof children === 'string' ? <Text variant="bodyLarge">{children}</Text> : children}
      </View>
    </View>
  );
}

function whenText(meeting: Meeting, fmt: Formatters): { local: string; meetingZone: string | null } {
  const device = getDeviceTimeZone();
  const local = fmt.meetingRange(meeting, device);
  const meetingZone =
    !meeting.allDay && meeting.timezone !== device ? `${fmt.meetingRange(meeting, meeting.timezone)} (${meeting.timezone})` : null;
  return { local, meetingZone };
}

export function MeetingDetailsScreen({ navigation, route }: Props): ReactElement {
  const id = route.params?.meetingId ?? null;
  const { meeting: current, isLoading } = useMeeting(id);
  // A delete tombstones the meeting before the screen pops: keep showing the last version during
  // the back animation instead of flashing "Meeting not found".
  const [leaving, setLeaving] = useState<Meeting | null>(null);
  const meeting = current ?? leaving;
  if (!meeting) return <MeetingStatus loading={id !== null && isLoading} />;
  return (
    <MeetingDetails
      meeting={meeting}
      onEdit={() => navigation.navigate('EditMeeting', { meetingId: meeting.id })}
      onDebrief={() => navigation.navigate('AIChat', { debrief: meeting.id })}
      onDeleting={() => setLeaving(meeting)}
      onDeleted={() => navigation.goBack()}
      onOpenCalendarSync={() => navigation.navigate('CalendarSync')}
    />
  );
}

function MeetingDetails({
  meeting,
  onEdit,
  onDebrief,
  onDeleting,
  onDeleted,
  onOpenCalendarSync,
}: {
  meeting: Meeting;
  onEdit(): void;
  /** M8: opens the assistant with the spoken-debrief panel for this (ended) meeting. */
  onDebrief(): void;
  /** Fired right before the delete is sent (the parent keeps the last version on screen). */
  onDeleting(): void;
  onDeleted(): void;
  onOpenCalendarSync(): void;
}): ReactElement {
  const t = useT();
  const { colors } = useAppTheme();
  const fmt = useFormatters();
  const { preferences } = usePreferences();
  const calendar = useCalendarStatus();
  const openDirections = useOpenDirections();
  const [deleting, setDeleting] = useState(false);
  const when = whenText(meeting, fmt);
  const isDevice = meeting.source === 'device';
  const isGoogle = meeting.source === 'google' || meeting.external.googleEventId !== null;
  const isRecurring = meeting.recurrence !== null;
  // The next few occurrences of a series (details show the master; §16 expands on demand). Keyed
  // on a live clock so an occurrence that just passed drops off while the screen stays open.
  const now = useLiveNow(60_000);
  const nextOccurrences = useMemo<MeetingOccurrence[]>(() => {
    if (meeting.recurrence === null) return [];
    try {
      const to = new Date(now.getTime() + NEXT_OCCURRENCES_WINDOW_MS);
      return expandOccurrences(meeting, now.toISOString(), to.toISOString(), { max: NEXT_OCCURRENCES_SHOWN });
    } catch (caught) {
      log.warn('could not expand the meeting occurrences', toAppError(caught).code);
      return [];
    }
  }, [meeting, now]);
  // M9: the live row (the meeting, or the next live occurrence of a series) for Running late / End now.
  const liveRow = useMemo(() => resolveRunningLateMeeting(meeting, null, now), [meeting, now]);
  const running = liveRow !== null && isRunningNow(liveRow, now);
  // 1.7.1 "Stop reminders": the live row's remaining reminders, before it starts (alerts on).
  const stopTarget =
    liveRow !== null && preferences.alertEnabled && meeting.status === 'scheduled' && Date.parse(liveRow.startAt) > now.getTime() ? liveRow : null;
  const [stoppedAt, setStoppedAt] = useState<string | null>(null);
  const remindersStopped =
    stopTarget !== null && (stoppedAt === stopTarget.startAt || alertEngine.isStopped(meeting.id, stopTarget.startAt));
  const stopReminders = (): void => {
    if (stopTarget === null) return;
    const { startAt, durationMinutes } = stopTarget;
    alertEngine
      .stopReminders(meeting.id, startAt, durationMinutes)
      .then(() => {
        setStoppedAt(startAt);
        Toast.show({ type: 'success', text1: t('meetings:details.remindersStopped') });
      })
      .catch((caught: unknown) => {
        const error = toAppError(caught);
        log.warn('could not stop the reminders', error.code);
        Toast.show({ type: 'error', text1: t(errorMessageKey(error.code)) });
      });
  };
  const [ending, setEnding] = useState(false);
  const endNow = (): void => {
    if (liveRow === null) return;
    Alert.alert(
      t('meetings:endNow.title', { title: liveRow.title }),
      liveRow.occurrence !== undefined ? t('meetings:endNow.messageSeries') : t('meetings:endNow.message'),
      [
        { text: t('common:actions.cancel'), style: 'cancel' },
        {
          text: t('meetings:endNow.confirm'),
          onPress: () => {
            const write = endNowWrite(liveRow, new Date());
            if (write === null) return;
            setEnding(true);
            applyScopedWrite(write)
              .then(() => Toast.show({ type: 'success', text1: t('meetings:endNow.ended') }))
              .catch((caught: unknown) => {
                const error = toAppError(caught);
                log.warn('could not end the running meeting', error.code);
                Toast.show({ type: 'error', text1: t(errorMessageKey(error.code)) });
              })
              .finally(() => setEnding(false));
          },
        },
      ],
      { cancelable: true },
    );
  };
  const alertTimes = meeting.customAlertTimes ?? preferences.defaultAlertTimes;
  const alertTimesText = alertTimes
    .map((minutes) => {
      const label = alertTimeLabel(minutes);
      return t(label.key, label.options);
    })
    .join(', ');

  const remove = async (): Promise<void> => {
    setDeleting(true);
    onDeleting();
    try {
      await meetingRepository.remove(meeting.id, { origin: 'user' });
      // §24: best effort, never blocks the UI - deletes the server-created Zoom meeting (no-op
      // without an external.zoomMeetingId; the service logs failures and never throws).
      void zoomService.onMeetingDeleted(meeting);
      Toast.show({
        type: 'success',
        text1: t('meetings:details.deleted'),
        text2: isDevice ? t('meetings:details.deletedDeviceNote') : undefined,
      });
      onDeleted();
    } catch (caught) {
      const error = toAppError(caught);
      log.warn('could not delete a meeting', error.code);
      Toast.show({ type: 'error', text1: t(errorMessageKey(error.code)) });
      setDeleting(false);
    }
  };

  const confirmDelete = (): void => {
    // From the details of a recurring meeting the whole SERIES is deleted (occurrence-scoped
    // deletes live on the list / calendar rows, where one occurrence is in hand).
    const message = isDevice
      ? t('meetings:details.deleteMessageDevice')
      : isRecurring
        ? isGoogle
          ? t('meetings:details.deleteMessageSeriesGoogle')
          : t('meetings:details.deleteMessageSeries')
        : isGoogle
          ? t('meetings:details.deleteMessageGoogle')
          : t('meetings:details.deleteMessage');
    Alert.alert(t('meetings:details.deleteTitle', { title: meeting.title }), message, [
      { text: t('common:actions.cancel'), style: 'cancel' },
      { text: t('meetings:details.delete'), style: 'destructive', onPress: () => void remove() },
    ]);
  };

  const directionsTo = directionsAddress(meeting.location);
  const leaveMinutes = leaveReminderMinutes(meeting, preferences);

  const openLink = (url: string): void => {
    Linking.openURL(url).catch((caught: unknown) => {
      log.warn('could not open the meeting link', toAppError(caught).code);
      Toast.show({ type: 'error', text1: t('alerts:errors.openLinkFailed') });
    });
  };

  const conference = meeting.conference;
  // §24: the session's zoomStatus answer feeds the capability derivation (absent while unknown).
  // §25: the zoom write callables require a VERIFIED account, so for an unverified email user
  // zoom stays plain paste ("zoom" absent): no "being created" promise, and the auto-ensureLink
  // below never fires a call the server would always refuse.
  const zoomStatus = useZoomStatus();
  const { authUser } = useAuth();
  const zoomAllowed = !needsEmailVerification(authUser);
  const conferenceCalendar: ConferenceCalendarState =
    zoomStatus.configured === null || !zoomAllowed ? calendar : { ...calendar, zoom: { configured: zoomStatus.configured } };
  // §22: a real link (pasted or provider-created, incl. an imported virtualUrl) always wins;
  // otherwise the card explains the empty url from the provider + the LIVE calendar status.
  const card = conferenceCardState(meeting, conferenceCalendar);
  // §24: while the card promises a Zoom link ("being created"), make the promise true: ensureLink
  // is idempotent and deduped, so this joins the create the save screen fired (and heals a zoom
  // meeting saved while the integration was off). A failure this session swaps the copy to
  // "could not be created" + Retry (linkFailure); a pasted/created url turns the card into Join.
  const zoomPending = card.kind === 'info' && card.key === 'zoomPending';
  const [zoomRetrying, setZoomRetrying] = useState(false);
  const [, setZoomTick] = useState(0);
  const zoomFailure = zoomPending ? zoomService.linkFailure(meeting.id) : null;
  useEffect(() => {
    if (!zoomPending || zoomFailure !== null) return;
    let active = true;
    zoomService.ensureLink(meeting.id).catch(() => {
      // Re-render so the card reads the recorded failure (the link itself arrives through the
      // meeting listener on success, which re-renders anyway).
      if (active) setZoomTick((tick) => tick + 1);
    });
    return () => {
      active = false;
    };
  }, [zoomPending, zoomFailure, meeting.id]);
  const retryZoomLink = (): void => {
    setZoomRetrying(true);
    zoomService
      .ensureLink(meeting.id)
      .catch(() => undefined)
      .finally(() => {
        setZoomRetrying(false);
        // The tick always changes, so the card re-reads linkFailure even when React batches
        // the retrying=true/false pair into one no-op state pass.
        setZoomTick((tick) => tick + 1);
      });
  };
  const cardInfoKey = card.kind === 'info' ? (zoomFailure !== null && !zoomRetrying ? 'zoomCreateFailed' : card.key) : null;
  const tips = meeting.preparationTips;

  return (
    <ScreenBody>
      <View style={styles.header}>
        <Text variant="headlineSmall" accessibilityRole="header" testID="meeting-title">
          {meeting.title}
        </Text>
        <View style={styles.chips}>
          <Chip compact mode="outlined" style={styles.chip} icon="source-branch">
            {t(`meetings:source.${meeting.source}`)}
          </Chip>
          {isRecurring ? (
            <Chip compact mode="outlined" style={styles.chip} icon="repeat" testID="meeting-repeats-chip">
              {t('meetings:details.repeats')}
            </Chip>
          ) : null}
          {meeting.status === 'cancelled' ? (
            <Chip compact mode="outlined" style={styles.chip} icon="cancel">
              {t('meetings:details.cancelled')}
            </Chip>
          ) : null}
          {meeting.confidence !== null && meeting.source === 'ai_chat' ? (
            <Chip compact mode="outlined" style={styles.chip} icon="robot-outline">
              {t('meetings:details.confidence', { value: meeting.confidence })}
            </Chip>
          ) : null}
        </View>
      </View>

      <ListGroup style={styles.firstGroup}>
        <Row icon="clock-outline" label={t('meetings:details.when')}>
          <View>
            <Text variant="bodyLarge" testID="meeting-when">
              {when.local}
            </Text>
            {when.meetingZone ? (
              <Text variant="bodySmall" style={{ color: colors.onSurfaceVariant }}>
                {t('meetings:details.meetingZone', { when: when.meetingZone })}
              </Text>
            ) : null}
          </View>
        </Row>
        {!meeting.allDay ? (
          <Row icon="timer-outline" label={t('meetings:details.duration')}>
            {fmt.duration(meeting.durationMinutes)}
          </Row>
        ) : null}
        {meeting.location?.address ? (
          <Row icon="map-marker-outline" label={t('meetings:details.location')}>
            <View>
              <Text variant="bodyLarge">{meeting.location.address}</Text>
              {/* 1.7.1: only for a real place (not a link or a conference label). */}
              {directionsTo ? (
                <MGButton
                  variant="outline"
                  size="sm"
                  icon="directions"
                  style={styles.action}
                  onPress={() => openDirections(directionsTo)}
                  accessibilityLabel={t('common:directions.a11y', { address: directionsTo })}
                  testID="meeting-directions"
                >
                  {t('common:directions.button')}
                </MGButton>
              ) : null}
            </View>
          </Row>
        ) : null}
        {meeting.recurrence !== null ? (
          <Row icon="repeat" label={t('meetings:details.repeats')}>
            <Text variant="bodyLarge" testID="meeting-repeats-summary">
              {recurrenceSummary(t, meeting.recurrence, {
                formatDate: (localDate) => fmt.date(localDate, 'long'),
                anchorDate: meeting.date,
                timezone: meeting.timezone,
              })}
            </Text>
          </Row>
        ) : null}
        {meeting.recurrence !== null ? (
          <Row icon="calendar-arrow-right" label={t('meetings:details.repeatsNext')}>
            <View>
              {nextOccurrences.length === 0 ? (
                <Text variant="bodyMedium" testID="meeting-repeats-none">
                  {t('meetings:details.repeatsNone')}
                </Text>
              ) : (
                nextOccurrences.map((occurrence) => (
                  <Text key={occurrence.occurrenceId} variant="bodyMedium" style={styles.listItem} testID={`meeting-occurrence-${occurrence.localDateKey}`}>
                    {capitalizeFirst(meeting.allDay ? fmt.date(occurrence.localDateKey, 'full') : fmt.dateTime(occurrence.startAt))}
                    {occurrence.overridden ? ` · ${t('meetings:details.occurrenceModified')}` : ''}
                  </Text>
                ))
              )}
            </View>
          </Row>
        ) : null}
      </ListGroup>

      {card.kind !== 'hidden' ? (
        <>
          <SectionHeader title={t('meetings:details.videoCall')} />
          <Card>
            {conference ? <Text variant="bodyLarge">{t(`alerts:provider.${conference.provider}`)}</Text> : null}
            {card.kind === 'join' ? (
              <View>
                <Text variant="bodySmall" selectable style={{ color: colors.onSurfaceVariant }}>
                  {card.url}
                </Text>
                <MGButton icon="video" style={styles.action} onPress={() => openLink(card.url)} testID="meeting-join">
                  {t('alerts:buttons.join')}
                </MGButton>
              </View>
            ) : (
              <View>
                <HelperText type="info" visible style={styles.helper} testID={`meeting-conference-${cardInfoKey ?? 'noLink'}`}>
                  {t(`meetings:details.${cardInfoKey ?? 'noLink'}`)}
                </HelperText>
                {zoomPending && zoomFailure !== null ? (
                  <MGButton
                    variant="outline"
                    icon="refresh"
                    style={styles.action}
                    onPress={retryZoomLink}
                    loading={zoomRetrying}
                    disabled={zoomRetrying}
                    testID="meeting-zoom-retry"
                  >
                    {t('common:actions.retry')}
                  </MGButton>
                ) : null}
                {card.connect !== null ? (
                  <MGButton
                    variant="outline"
                    icon="calendar-sync-outline"
                    style={styles.action}
                    onPress={onOpenCalendarSync}
                    testID={card.connect === 'google' ? 'meeting-connect-calendar' : 'meeting-connect-outlook'}
                  >
                    {card.connect === 'google' ? t('meetings:details.connectCalendar') : t('calendar:outlook.connect')}
                  </MGButton>
                ) : null}
              </View>
            )}
            {conference?.password ? (
              <Text variant="bodyMedium" selectable style={styles.action}>
                {t('meetings:details.password', { password: conference.password })}
              </Text>
            ) : null}
          </Card>
        </>
      ) : null}

      {meeting.participants.length > 0 ? (
        <>
          <SectionHeader title={t('meetings:details.participants', { count: meeting.participants.length })} />
          <ListGroup>
            {meeting.participants.map((participant) => (
              <View key={participant.email} style={styles.participantRow}>
                <MaterialCommunityIcons name="account-outline" size={componentMetrics.iconNav} color={colors.onSurfaceVariant} style={styles.rowIcon} />
                <Text variant="bodyMedium" selectable style={styles.flex}>
                  {participant.name ? `${participant.name} <${participant.email}>` : participant.email}
                </Text>
              </View>
            ))}
          </ListGroup>
        </>
      ) : null}

      {/* M14: the guests' answers through the reply link, and the link itself. */}
      <MeetingGuestReplies meeting={meeting} />

      {meeting.description ? (
        <>
          <SectionHeader title={t('meetings:details.description')} />
          <Card>
            <Text variant="bodyMedium" selectable>
              {htmlToPlainText(meeting.description)}
            </Text>
          </Card>
        </>
      ) : null}

      {tips.length > 0 ? (
        <>
          <SectionHeader title={t('meetings:details.tips')} />
          <Card>
            {tips.map((tip, index) => (
              <Text key={`${index}-${tip}`} variant="bodyMedium" style={index > 0 ? styles.listItem : undefined}>
                {`• ${tip}`}
              </Text>
            ))}
          </Card>
        </>
      ) : null}

      <SectionHeader title={t('meetings:details.alerts')} />
      <Card>
        <Text variant="bodyMedium" testID="meeting-alert-times">
          {meeting.customAlertTimes
            ? t('meetings:details.alertTimesCustom', { times: alertTimesText })
            : t('meetings:details.alertTimesDefault', { times: alertTimesText })}
        </Text>
        <Text variant="bodyMedium" style={styles.listItem}>
          {t('meetings:details.intensity', {
            intensity: t(`onboarding:alerts.intensity.${effectiveAlertIntensity(meeting, preferences)}.title`),
          })}
          {meeting.alertIntensity === null ? ` ${t('meetings:details.intensityDefault')}` : ''}
        </Text>
        {leaveMinutes !== null ? (
          <Text variant="bodyMedium" style={styles.listItem} testID="meeting-leave-reminder">
            {t('meetings:details.leaveReminder', { count: leaveMinutes })}
          </Text>
        ) : null}
        {!preferences.alertEnabled ? (
          <HelperText type="info" visible style={styles.helper}>
            {t('meetings:details.alertsOff')}
          </HelperText>
        ) : null}
      </Card>

      {meeting.notes ? (
        <>
          <SectionHeader title={t('meetings:details.notes')} />
          <Card>
            <Text variant="bodyMedium" selectable>
              {meeting.notes}
            </Text>
          </Card>
        </>
      ) : null}

      {/* M10: the notetaker summaries filed under this meeting (hidden unless the pilot is on). */}
      <MeetingSummarySection meetingId={meeting.id} />

      <MeetingAttachmentsSection meetingId={meeting.id} />

      {isDevice ? (
        <HelperText type="info" visible style={styles.deviceNote}>
          {t('meetings:details.deviceNote')}
        </HelperText>
      ) : null}
      {liveRow !== null ? (
        <View style={styles.liveActions}>
          <MGButton
            variant="tonal"
            icon="clock-alert-outline"
            onPress={() => openRunningLate({ meetingId: meeting.id, startAt: null })}
            style={styles.actionButton}
            disabled={deleting || ending}
            testID="meeting-running-late"
          >
            {t('meetings:runningLate.title')}
          </MGButton>
          {stopTarget !== null ? (
            remindersStopped ? (
              <Text variant="bodyMedium" style={[styles.actionButton, { color: colors.onSurfaceVariant }]} testID="meeting-reminders-stopped">
                {t('meetings:details.remindersStopped')}
              </Text>
            ) : (
              <MGButton
                variant="outline"
                icon="bell-off-outline"
                onPress={stopReminders}
                style={styles.actionButton}
                disabled={deleting}
                testID="meeting-stop-reminders"
              >
                {t('meetings:details.stopReminders')}
              </MGButton>
            )
          ) : null}
          {running ? (
            <MGButton variant="outline" icon="stop-circle-outline" onPress={endNow} style={styles.actionButton} loading={ending} disabled={deleting || ending} testID="meeting-end-now">
              {t('meetings:endNow.button')}
            </MGButton>
          ) : null}
        </View>
      ) : null}
      {/*
        M11 (M11-DESIGN.md section 3.1): "Review commitments" for the newest summary filed under
        this meeting, just above Debrief; renders nothing unless MeetingSummarySection lists one.
      */}
      <MeetingCommitmentsButton meetingId={meeting.id} disabled={deleting} style={styles.commitmentsButton} />
      {canDebrief(meeting, now) ? (
        <MGButton icon="text-box-check-outline" onPress={onDebrief} style={styles.debriefButton} disabled={deleting} testID="meeting-debrief">
          {t('meetings:details.debrief')}
        </MGButton>
      ) : null}
      <View style={styles.actions}>
        <MGButton variant="tonal" icon="pencil" onPress={onEdit} style={styles.actionButton} disabled={deleting} testID="meeting-edit">
          {t('meetings:details.edit')}
        </MGButton>
        <MGButton
          variant="destructive"
          icon="delete"
          onPress={confirmDelete}
          style={styles.actionButton}
          loading={deleting}
          disabled={deleting}
          testID="meeting-delete"
        >
          {t('meetings:details.delete')}
        </MGButton>
      </View>
    </ScreenBody>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  header: {
    marginBottom: spacing.xs,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: spacing.sm,
  },
  chip: {
    marginRight: spacing.sm,
    marginBottom: spacing.xs,
  },
  firstGroup: {
    marginTop: spacing.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: componentMetrics.listRowPaddingH,
    paddingVertical: componentMetrics.listRowPaddingV,
    minHeight: componentMetrics.listRowMinHeight,
  },
  participantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: componentMetrics.listRowPaddingH,
    paddingVertical: componentMetrics.listRowPaddingV,
    minHeight: componentMetrics.listRowMinHeight,
  },
  rowIcon: {
    marginRight: componentMetrics.listRowPaddingH,
    marginTop: spacing.xs,
  },
  listItem: {
    marginTop: spacing.xs,
  },
  helper: {
    paddingHorizontal: 0,
  },
  action: {
    marginTop: spacing.sm,
    alignSelf: 'flex-start',
  },
  deviceNote: {
    paddingHorizontal: 0,
    marginTop: spacing.md,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: spacing.lg,
    marginBottom: spacing.lg,
  },
  debriefButton: {
    marginTop: spacing.lg,
  },
  // M11: "Review commitments" above Debrief.
  commitmentsButton: {
    marginTop: spacing.lg,
  },
  liveActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: spacing.lg,
  },
  actionButton: {
    marginRight: spacing.md,
    marginBottom: spacing.sm,
  },
});
