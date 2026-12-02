/**
 * One request (A2 to A5; docs/v1/ARCHITECTURE.md section 36), in the simple design of the client
 * feedback of December 1, 2026: the answer first, then the conversation.
 *
 * - The status box at the top says where it stands and the next step, in plain words
 *   (matterStatus.ts): "Meeting confirmed" with the time, See in calendar and Move; what waits for
 *   the owner; "Waiting for Vicente. Next reminder on Thursday"; paused (Resume); finished.
 * - What waits for the owner follows as cards ("Needs you"):
 *   - a reply_draft card shows the whole email exactly as it would be sent; "Send this reply"
 *     sends its hash back (matterDecide), so only the version on screen can go out;
 *   - a time_proposal card books the time on "Book this time" (the server re-checks the calendar
 *     first and answers not_allowed when it is no longer free);
 *   - other cards are information or a decision (goal_reached: mark the request done).
 * - Quick buttons: Write to them, Move (when a meeting is booked) and Ask, one panel at a time
 *   (ContactActions.tsx, AskPanel.tsx with "Brief me"; autoBrief opens Ask and starts it).
 * - The conversation like a chat: the assistant's emails and their replies, from the owner's own
 *   records (matterRecords.ts; firestore.rules: owner read), without quoted text and our footer.
 * - "History" (folded, also in the menu): the timeline, "Add an email to this request" and Pause,
 *   Cancel and Delete. Technical costs never show here (client feedback). The menu (the screen
 *   header's three dots) opens the same actions as a sheet.
 * - A proposed commitment becomes an ordinary task on "Add to my tasks" (with the device zone).
 * - A first email that did not go out says so, with "Try again" (the same confirmed draft, by its
 *   hash) or cancel.
 * Every string lives in the "matters" namespace (EN + ES). Nothing is logged.
 */
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import { Alert, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Text } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { Banner, Card, ListGroup, ListRow, MGButton } from '../../components/ui';
import type { MatterDecideResponse } from '../../core/aiContract';
import { toAppError } from '../../core/errors';
import { getDeviceTimeZone } from '../../core/time';
import { toBaseLanguage } from '../../core/types';
import { useLanguage, useT } from '../../i18n';
import { matterService, type MatterPage as MatterPageData } from '../../services/matters';
import { listMatterMessages, readMatterRecord, type MatterChatMessage, type MatterRecord } from '../../services/matters/matterRecords';
import { radii, spacing, useAppTheme } from '../../theme';
import { Section } from '../shared/Section';
import { AskPanel } from './AskPanel';
import { ContactActions } from './ContactActions';
import { copyText } from '../settings/whatsappConnectModel';
import { matterErrorKey } from './matterErrors';
import { formatWhen, timelineDetail, timelineKey } from './matterFormat';
import { BOOKABLE, OWNER_EMAIL_REASONS, chatText, dayRef, firstName, matterLine, shortWhen, topCard, type LineTone } from './matterStatus';

/** Information cards about a contact's email that got no reply: the owner may want to answer. */
const NO_REPLY_KINDS = new Set<string>(['new_person', 'outside_mandate', 'unclear', 'time_proposal', 'many_replies']);

export interface MatterPageProps {
  matterId: string;
  onBack(): void;
  /** A5: opened from a briefing notification: the briefing starts at once. */
  autoBrief?: boolean;
  /** The screen header's three dots: the menu sheet is open. */
  menuOpen?: boolean;
  onMenuClose?(): void;
  /** "See in calendar": the booked meeting's page. */
  onOpenMeeting?(meetingId: string): void;
  /**
   * "Other time" on a proposed time (home card or list): the page opens on "Write to them" with
   * words asking for another time; once that email is written, the proposed time is declined.
   */
  otherTimeCard?: string | null;
}

const RESULT_KEYS: Readonly<Record<string, string>> = {
  sent: 'matters:page.sent',
  sending: 'matters:page.sending',
  failed: 'matters:page.notSent',
  unknown: 'matters:page.unknown',
};

type Panel = 'write' | 'move' | 'ask' | null;

export function MatterPage({ matterId, onBack, autoBrief = false, menuOpen = false, onMenuClose, onOpenMeeting, otherTimeCard = null }: MatterPageProps): ReactElement {
  const t = useT();
  const { language: appLanguage } = useLanguage();
  const language = toBaseLanguage(appLanguage);
  const { colors } = useAppTheme();
  const [page, setPage] = useState<MatterPageData | null | 'missing' | 'error'>(null);
  const [record, setRecord] = useState<MatterRecord | null>(null);
  const [messages, setMessages] = useState<MatterChatMessage[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  /** Client feedback: the request's own address is shown only when the owner asks to add an email. */
  const [addEmailOpen, setAddEmailOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>(otherTimeCard ? 'write' : autoBrief ? 'ask' : null);
  /** The proposed time the owner answers with "Other time" (declined once the email is written). */
  const [otherTimeFor, setOtherTimeFor] = useState<string | null>(otherTimeCard);
  const [historyOpen, setHistoryOpen] = useState(false);

  // every state update comes after the await (react-hooks/set-state-in-effect)
  const load = useCallback(async (): Promise<void> => {
    // a failed read is not a missing request: it says so and offers to try again
    const [next, rec, chat] = await Promise.all([
      matterService.getPage(matterId).then(
        (found): MatterPageData | 'missing' => found ?? 'missing',
        (caught: unknown): 'error' => {
          Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
          return 'error';
        },
      ),
      readMatterRecord(matterId),
      listMatterMessages(matterId),
    ]);
    setPage(next);
    setRecord(rec);
    setMessages(chat);
  }, [matterId, t]);

  useEffect(() => {
    const start = (): void => {
      void load();
    };
    start();
  }, [load]);

  const act = async (key: string, action: () => Promise<MatterDecideResponse | void>, success?: (result: MatterDecideResponse) => string | null): Promise<void> => {
    setBusy(key);
    try {
      const result = await action();
      const message = result && success ? success(result) : null;
      if (message) Toast.show({ type: result && result.outcome && result.outcome !== 'sent' ? 'info' : 'success', text1: message });
      await load();
    } catch (caught: unknown) {
      Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
    } finally {
      setBusy(null);
    }
  };

  type CardItem = MatterPageData['approvals'][number];
  type Proposal = MatterPageData['proposals'][number];

  const decideCard = (card: CardItem, action: 'approve' | 'decline'): Promise<void> =>
    act(`${action}-${card.id}`, () =>
      matterService.decide({ matterId, target: 'approval', id: card.id, action, ...(action === 'approve' && card.draftHash ? { draftHash: card.draftHash } : {}) }),
    (result) => (result.outcome ? t(RESULT_KEYS[result.outcome] ?? 'matters:page.sent') : null),
    );

  const decideProposal = (proposal: Proposal, action: 'accept' | 'drop'): Promise<void> =>
    act(`${action}-${proposal.id}`, () =>
      matterService.decide({ matterId, target: 'proposal', id: proposal.id, action, ...(action === 'accept' ? { timeZone: getDeviceTimeZone() } : {}) }),
    (result) => (result.status === 'accepted' ? t('matters:page.accepted') : null),
    );

  const cancel = (): Promise<void> =>
    act('cancel', async () => {
      await matterService.cancel(matterId);
      onBack();
    });

  /** A4: asks first; the request goes with its emails and history (the meeting and tasks stay). */
  const remove = (): void => {
    Alert.alert(t('matters:page.deleteTitle'), t('matters:page.deleteMessage'), [
      { text: t('matters:page.deleteKeep'), style: 'cancel' },
      {
        text: t('matters:page.deleteConfirm'),
        style: 'destructive',
        onPress: () => {
          setBusy('delete');
          matterService.remove(matterId).then(
            () => {
              Toast.show({ type: 'success', text1: t('matters:page.deleted') });
              onBack();
            },
            (caught: unknown) => {
              setBusy(null);
              Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
            },
          );
        },
      },
    ]);
  };

  /** A5: the first email again, exactly as confirmed (its hash); the server never sends it twice. */
  const retryFirst = (draftHash: string): Promise<void> =>
    act('retry-first', async () => {
      const result = await matterService.confirm(matterId, draftHash);
      Toast.show({ type: result.outcome === 'sent' ? 'success' : 'info', text1: t(RESULT_KEYS[result.outcome] ?? 'matters:page.sent') });
    });

  const setStatus = (action: 'pause' | 'resume'): Promise<void> =>
    act(action, async () => {
      await matterService.setStatus(matterId, action);
      Toast.show({ type: 'success', text1: t(`matters:ask.done.${action}`) });
    });

  const back = (
    <MGButton variant="ghost" icon="arrow-left" style={styles.action} onPress={onBack} disabled={busy !== null} testID="matters-back">
      {t('matters:page.back')}
    </MGButton>
  );

  if (page === null) return <View testID="matters-page-loading">{back}</View>;
  if (page === 'error') {
    return (
      <View testID="matters-page">
        <Banner tone="warning" text={t('matters:page.loadFailed')} testID="matters-page-error" />
        <MGButton style={styles.action} onPress={() => void load()} testID="matters-page-retry">
          {t('matters:result.retry')}
        </MGButton>
        {back}
      </View>
    );
  }
  if (page === 'missing') {
    return (
      <View testID="matters-page">
        <Banner tone="warning" text={t('matters:page.notFound')} testID="matters-page-missing" />
        {back}
      </View>
    );
  }

  const muted = { color: colors.onSurfaceVariant };
  const emailBox = { backgroundColor: colors.surfaceVariant };
  const status = page.matter.status;
  const running = status === 'active' || status === 'paused';
  const contactFull = page.matter.contacts?.[0] ?? record?.contacts[0]?.name ?? null;
  const contact = firstName(contactFull);
  const meeting = page.matter.meeting ?? (record?.booking ? { start: record.booking.start, end: record.booking.end } : null);
  const pending = page.approvals.filter((card) => card.status === 'pending');
  const top = topCard(pending);
  const needsYou = top !== null && !(top.kind === 'goal_reached' && meeting !== null);
  const line = matterLine({ item: page.matter, cards: page.approvals, record, language, t });
  const minutes = meeting ? Math.round((Date.parse(meeting.end) - Date.parse(meeting.start)) / 60_000) : null;

  // ---- the status box: where it stands and the next step ----
  const boxTone: LineTone = needsYou ? 'need' : meeting ? 'done' : status === 'paused' ? 'paused' : running ? 'wait' : 'ended';
  const boxColors: Readonly<Record<LineTone, { bg: string; fg: string; icon: 'check-circle' | 'alert-circle' | 'timer-sand' | 'pause-circle' | 'check-all' }>> = {
    done: { bg: colors.successContainer, fg: colors.onSuccessContainer, icon: 'check-circle' },
    need: { bg: colors.warningContainer, fg: colors.onWarningContainer, icon: 'alert-circle' },
    wait: { bg: colors.surfaceVariant, fg: colors.onSurface, icon: 'timer-sand' },
    paused: { bg: colors.warningContainer, fg: colors.onWarningContainer, icon: 'pause-circle' },
    ended: { bg: colors.surfaceVariant, fg: colors.onSurface, icon: 'check-all' },
  };
  const box = boxColors[boxTone];
  let boxTitle: string;
  let boxWhen: string | null = null;
  let boxText: string;
  if (needsYou) {
    boxTitle = line.title;
    boxText = line.text;
  } else if (meeting) {
    boxTitle = t('matters:simple.page.confirmed');
    boxWhen = minutes && minutes > 0 ? t('matters:simple.page.confirmedWhen', { when: shortWhen(meeting.start, language, t), minutes }) : shortWhen(meeting.start, language, t);
    boxText = contact ? t('matters:simple.page.confirmedText', { name: contact }) : t('matters:simple.page.confirmedTextNoName');
  } else if (status === 'paused') {
    boxTitle = t('matters:simple.page.paused');
    boxText = t('matters:simple.page.pausedText');
  } else if (!running) {
    boxTitle = t(status === 'cancelled' ? 'matters:simple.page.cancelled' : 'matters:simple.page.finished');
    boxText = record?.endedAt ? (status === 'cancelled' ? t('matters:simple.line.cancelledOn', { day: dayRef(record.endedAt, language, t) }) : t('matters:simple.line.finishedOn', { day: dayRef(record.endedAt, language, t) })) : '';
  } else if (record?.answered) {
    boxTitle = contact ? t('matters:simple.page.replied', { name: contact }) : page.matter.title;
    boxText = t('matters:simple.page.repliedText');
  } else {
    boxTitle = contact ? t('matters:simple.page.waiting', { name: contact }) : t('matters:simple.page.waitingNoName');
    boxText = record?.nextReminderAt ? t('matters:simple.page.reminder', { day: dayRef(record.nextReminderAt, language, t) }) : record ? t('matters:simple.page.noReminder') : '';
  }

  const togglePanel = (next: Exclude<Panel, null>): void => {
    setOtherTimeFor(null);
    setPanel((current) => (current === next ? null : next));
  };

  /** "Other time": write to them asking for another time (the words can be changed first). */
  const startOtherTime = (cardId: string): void => {
    setOtherTimeFor(cardId);
    setPanel('write');
  };

  /** The email asking for another time is a card to send now: the proposed time no longer waits. */
  const otherTimeWritten = (): void => {
    const cardId = otherTimeFor;
    setOtherTimeFor(null);
    setPanel(null);
    if (!cardId) return;
    void matterService
      .decide({ matterId, target: 'approval', id: cardId, action: 'decline' })
      .catch(() => undefined)
      .then(() => load());
  };

  // the decision of the top card sits in the status box itself ("Book Friday 10:00?" Book / No)
  const boxCard = needsYou && top && (top.kind === 'time_proposal' || top.kind === 'goal_reached') ? top : null;
  const boxBookable = boxCard?.kind === 'time_proposal' && !!boxCard.slot && BOOKABLE.has(boxCard.reason ?? null);

  const manageRows = (prefix: string, after?: () => void): ReactElement => {
    const run = (work: () => void) => () => {
      after?.();
      work();
    };
    return (
      <ListGroup>
        {running ? (
          <ListRow
            icon={status === 'active' ? 'pause-circle-outline' : 'play-circle-outline'}
            title={t(status === 'active' ? 'matters:page.pause' : 'matters:page.resume')}
            onPress={run(() => void setStatus(status === 'active' ? 'pause' : 'resume'))}
            disabled={busy !== null}
            accessibilityRole="button"
            testID={`${prefix}-status`}
          />
        ) : null}
        {page.address && running ? (
          <ListRow
            icon="email-plus-outline"
            title={t('matters:page.addEmailTitle')}
            onPress={run(() => {
              setHistoryOpen(true);
              setAddEmailOpen(true);
            })}
            disabled={busy !== null}
            accessibilityRole="button"
            testID={`${prefix}-add-email`}
          />
        ) : null}
        {running ? (
          <ListRow
            icon="close-circle-outline"
            title={t('matters:cancel')}
            tone="destructive"
            onPress={run(() => void cancel())}
            disabled={busy !== null}
            accessibilityRole="button"
            testID={`${prefix}-cancel`}
          />
        ) : null}
        <ListRow icon="delete-outline" title={t('matters:page.delete')} tone="destructive" onPress={run(remove)} disabled={busy !== null} accessibilityRole="button" testID={`${prefix}-delete`} />
      </ListGroup>
    );
  };

  return (
    <View testID="matters-page">
      {back}
      <Text variant="headlineSmall" style={styles.title} accessibilityRole="header">
        {page.matter.title}
      </Text>

      {page.firstSend?.state === 'failed' ? (
        <View testID="matters-page-first-failed">
          <Banner tone="warning" text={t('matters:page.firstFailed')} />
          <View style={styles.row}>
            {page.firstSend.draftHash ? (
              <MGButton style={styles.rowButton} onPress={() => void retryFirst(page.firstSend!.draftHash!)} loading={busy === 'retry-first'} disabled={busy !== null} testID="matters-page-first-retry">
                {t('matters:result.retry')}
              </MGButton>
            ) : null}
            <MGButton variant="tonal" style={styles.rowButton} onPress={() => void cancel()} disabled={busy !== null} testID="matters-page-first-cancel">
              {t('matters:cancel')}
            </MGButton>
          </View>
        </View>
      ) : null}
      {page.firstSend?.state === 'unknown' ? <Banner tone="warning" text={t('matters:page.firstUnknown')} testID="matters-page-first-unknown" /> : null}

      <View style={[styles.box, { backgroundColor: box.bg }]} testID="matters-page-box">
        <View style={styles.boxHead}>
          <MaterialCommunityIcons name={box.icon} size={24} color={box.fg} />
          <Text variant="titleLarge" style={[styles.grow, { color: box.fg }]} testID="matters-page-box-title">
            {boxTitle}
          </Text>
        </View>
        {boxWhen ? (
          <Text variant="titleMedium" style={{ color: box.fg }} testID="matters-page-meeting">
            {boxWhen}
          </Text>
        ) : null}
        {boxText ? (
          <Text variant="bodyMedium" style={{ color: box.fg }} testID="matters-page-box-text">
            {boxText}
          </Text>
        ) : null}
        {needsYou && meeting ? (
          <Text variant="bodyMedium" style={{ color: box.fg }} testID="matters-page-meeting">
            {t('matters:page.meetingBooked', { value: shortWhen(meeting.start, language, t) })}
          </Text>
        ) : null}
        {!needsYou && meeting && running ? (
          <View style={styles.row}>
            {record?.booking?.meetingId && onOpenMeeting ? (
              <MGButton size="sm" icon="calendar-check" style={styles.rowButton} onPress={() => onOpenMeeting(record.booking!.meetingId!)} testID="matters-page-see-calendar">
                {t('matters:simple.page.seeCalendar')}
              </MGButton>
            ) : null}
            {status === 'active' ? (
              <MGButton size="sm" variant="tonal" icon="calendar-edit" style={styles.rowButton} onPress={() => togglePanel('move')} testID="matters-page-box-move">
                {t('matters:simple.page.move')}
              </MGButton>
            ) : null}
          </View>
        ) : null}
        {boxCard ? (
          <View style={styles.row} testID="matters-page-box-actions">
            {boxCard.kind === 'goal_reached' ? (
              <>
                <MGButton size="sm" icon="check" style={styles.rowButton} onPress={() => void decideCard(boxCard, 'approve')} loading={busy === `approve-${boxCard.id}`} disabled={busy !== null} testID="matters-page-box-close">
                  {t('matters:simple.page.close')}
                </MGButton>
                <MGButton size="sm" variant="tonal" style={styles.rowButton} onPress={() => void decideCard(boxCard, 'decline')} loading={busy === `decline-${boxCard.id}`} disabled={busy !== null} testID="matters-page-box-not-yet">
                  {t('matters:simple.page.notYet')}
                </MGButton>
              </>
            ) : (
              <>
                {boxBookable ? (
                  <MGButton size="sm" icon="calendar-check" style={styles.rowButton} onPress={() => void decideCard(boxCard, 'approve')} loading={busy === `approve-${boxCard.id}`} disabled={busy !== null} testID="matters-page-box-book">
                    {t('matters:simple.page.book')}
                  </MGButton>
                ) : null}
                {status === 'active' ? (
                  <MGButton size="sm" variant="tonal" icon="calendar-question" style={styles.rowButton} onPress={() => startOtherTime(boxCard.id)} disabled={busy !== null} testID="matters-page-box-other">
                    {t('matters:simple.otherTime')}
                  </MGButton>
                ) : null}
                <MGButton
                  size="sm"
                  variant="tonal"
                  style={styles.rowButton}
                  onPress={() => void decideCard(boxCard, boxBookable ? 'decline' : 'approve')}
                  loading={busy === `decline-${boxCard.id}` || (!boxBookable && busy === `approve-${boxCard.id}`)}
                  disabled={busy !== null}
                  testID={boxBookable ? 'matters-page-box-no' : 'matters-page-box-ok'}
                >
                  {t(boxBookable ? 'matters:simple.page.no' : 'matters:simple.page.ok')}
                </MGButton>
              </>
            )}
          </View>
        ) : null}
        {status === 'paused' ? (
          <View style={styles.row}>
            <MGButton size="sm" icon="play" style={styles.rowButton} onPress={() => void setStatus('resume')} loading={busy === 'resume'} disabled={busy !== null} testID="matters-page-box-resume">
              {t('matters:simple.page.resume')}
            </MGButton>
          </View>
        ) : null}
      </View>

      {pending.length > 0 ? (
        <Section title={t('matters:simple.page.needsYou')} testID="matters-cards">
          {pending.map((card) => {
            const book = card.kind === 'time_proposal' && card.slot && BOOKABLE.has(card.reason ?? null);
            const ownerEmail = card.kind === 'reply_draft' && OWNER_EMAIL_REASONS.has(card.reason ?? null);
            const verb = book ? 'book' : ownerEmail ? 'owner_email' : card.kind === 'reply_draft' || card.kind === 'goal_reached' ? card.kind : 'default';
            // information only: one button that marks it as read (nothing is sent or booked)
            const info = verb === 'default';
            return (
              <Card key={card.id} variant="outlined" style={styles.card} testID={`matters-card-${card.id}`}>
                <Text variant="titleSmall">
                  {t(ownerEmail ? 'matters:card.kind.owner_email' : card.reason === 'owner_confirmed' ? 'matters:card.kind.owner_confirmed' : `matters:card.kind.${card.kind}`)}
                </Text>
                {card.reason ? (
                  <Text variant="bodySmall" style={[styles.line, muted]}>
                    {t(`matters:card.reason.${card.reason}`)}
                  </Text>
                ) : null}
                {card.from ? (
                  <Text variant="bodySmall" style={muted}>
                    {t(card.kind === 'bounce' ? 'matters:card.address' : 'matters:card.from', { value: card.from })}
                  </Text>
                ) : null}
                {card.slot ? (
                  <Text variant="bodyMedium" style={styles.line} testID={`matters-card-slot-${card.id}`}>
                    {t('matters:card.slot', { value: formatWhen(card.slot.start, language) })}
                  </Text>
                ) : null}
                {card.quote ? (
                  <Text variant="bodyMedium" style={styles.line} selectable>
                    {t('matters:card.quote', { value: card.quote })}
                  </Text>
                ) : null}
                {card.guardFlags.length ? (
                  <Banner
                    tone="warning"
                    text={`${t('matters:card.guard.title')} ${card.guardFlags.map((flag) => t(`matters:card.guard.${flag}`)).join(', ')}`}
                    testID={`matters-card-guard-${card.id}`}
                  />
                ) : null}
                {card.draft ? (
                  <View style={[styles.draft, emailBox]}>
                    <Text variant="bodySmall" style={muted}>
                      {t('matters:email.to', { value: card.draft.to.join(', ') })}
                    </Text>
                    {card.draft.cc.length ? (
                      <Text variant="bodySmall" style={muted}>
                        {t('matters:email.cc', { value: card.draft.cc.join(', ') })}
                      </Text>
                    ) : null}
                    <Text variant="bodyMedium" style={styles.subject}>
                      {t('matters:email.subject', { value: card.draft.subject })}
                    </Text>
                    <Text variant="bodyMedium" selectable>
                      {card.draft.text}
                    </Text>
                  </View>
                ) : null}
                {info && NO_REPLY_KINDS.has(card.kind) ? (
                  <Text variant="bodySmall" style={[styles.line, muted]} testID={`matters-card-noreply-${card.id}`}>
                    {t('matters:card.noReply')}
                  </Text>
                ) : null}
                {/* the top card's decision is in the status box above, never twice */}
                {card.id === boxCard?.id ? null : (
                  <View style={styles.row}>
                    <MGButton
                      style={styles.rowButton}
                      onPress={() => void decideCard(card, 'approve')}
                      loading={busy === `approve-${card.id}`}
                      disabled={busy !== null}
                      testID={`matters-card-approve-${card.id}`}
                    >
                      {t(info ? 'matters:card.markRead' : `matters:card.approve.${verb}`)}
                    </MGButton>
                    {info ? null : (
                      <MGButton
                        variant="tonal"
                        style={styles.rowButton}
                        onPress={() => void decideCard(card, 'decline')}
                        loading={busy === `decline-${card.id}`}
                        disabled={busy !== null}
                        testID={`matters-card-decline-${card.id}`}
                      >
                        {t(`matters:card.decline.${verb}`)}
                      </MGButton>
                    )}
                  </View>
                )}
              </Card>
            );
          })}
        </Section>
      ) : null}

      <View style={styles.quick}>
        {status === 'active' ? (
          <MGButton size="sm" variant={panel === 'write' ? 'filled' : 'outline'} icon="message-text-outline" style={styles.rowButton} onPress={() => togglePanel('write')} testID="matters-page-quick-write">
            {contact ? t('matters:simple.page.write', { name: contact }) : t('matters:simple.page.writeNoName')}
          </MGButton>
        ) : null}
        {status === 'active' && meeting ? (
          <MGButton size="sm" variant={panel === 'move' ? 'filled' : 'outline'} icon="calendar-edit" style={styles.rowButton} onPress={() => togglePanel('move')} testID="matters-page-quick-move">
            {t('matters:simple.page.move')}
          </MGButton>
        ) : null}
        <MGButton size="sm" variant={panel === 'ask' ? 'filled' : 'outline'} icon="microphone" style={styles.rowButton} onPress={() => togglePanel('ask')} testID="matters-page-quick-ask">
          {t('matters:simple.page.ask')}
        </MGButton>
      </View>

      {panel === 'write' || panel === 'move' ? (
        <ContactActions
          key={otherTimeFor ? `other-${otherTimeFor}` : panel}
          matterId={matterId}
          contacts={page.matter.contacts ?? []}
          meeting={page.matter.meeting ?? null}
          onChanged={() => void load()}
          only={panel}
          {...(otherTimeFor && panel === 'write' ? { initialWords: t('matters:simple.page.otherTimeText'), onWritten: otherTimeWritten } : {})}
        />
      ) : null}
      {panel === 'ask' ? (
        <Section title={t('matters:ask.titleMatter')} testID="matters-page-ask">
          <AskPanel matterId={matterId} contactName={page.matter.contacts?.[0]} onChanged={() => void load()} autoBrief={autoBrief} testID="matters-page-ask-panel" />
        </Section>
      ) : null}

      {page.proposals.length ? (
        <Section title={t('matters:simple.page.proposals')} testID="matters-proposals">
          {page.proposals.map((proposal) => (
            <Card key={proposal.id} variant="outlined" style={styles.card} testID={`matters-proposal-${proposal.id}`}>
              <Text variant="titleSmall">{proposal.title}</Text>
              {proposal.due ? (
                <Text variant="bodySmall" style={muted}>
                  {t('matters:page.proposalDue', { value: proposal.due.time ? `${proposal.due.date} ${proposal.due.time}` : proposal.due.date })}
                </Text>
              ) : null}
              <Text variant="bodySmall" style={[styles.line, muted]} selectable>
                {t('matters:card.quote', { value: proposal.quote })}
              </Text>
              <View style={styles.row}>
                <MGButton
                  style={styles.rowButton}
                  onPress={() => void decideProposal(proposal, 'accept')}
                  loading={busy === `accept-${proposal.id}`}
                  disabled={busy !== null}
                  testID={`matters-proposal-accept-${proposal.id}`}
                >
                  {t('matters:page.accept')}
                </MGButton>
                <MGButton
                  variant="tonal"
                  style={styles.rowButton}
                  onPress={() => void decideProposal(proposal, 'drop')}
                  loading={busy === `drop-${proposal.id}`}
                  disabled={busy !== null}
                  testID={`matters-proposal-drop-${proposal.id}`}
                >
                  {t('matters:page.drop')}
                </MGButton>
              </View>
            </Card>
          ))}
        </Section>
      ) : null}

      <Section title={t('matters:simple.page.conversation')} testID="matters-chat">
        {messages.length === 0 ? (
          <Text variant="bodySmall" style={muted} testID="matters-chat-empty">
            {t('matters:simple.page.noEmails')}
          </Text>
        ) : null}
        {messages.map((message) => {
          const ours = message.direction === 'outbound';
          // a reply from a contact's address carries the contact's name from the request, not the
          // name on that mail account (client test of December 2: "Francisco" for Vicente's reply)
          const asContact = record?.contacts.find((c) => c.email && c.email.toLowerCase() === message.fromEmail.toLowerCase())?.name;
          const who = ours
            ? t('matters:simple.page.assistant')
            : message.senderRole === 'owner'
              ? t('matters:simple.page.owner')
              : (firstName(asContact || message.fromName) ?? message.fromEmail);
          const tags = [message.autoReply ? t('matters:simple.page.autoReply') : null, message.failed ? t('matters:simple.page.notSent') : null].filter(Boolean).join(' · ');
          return (
            <View
              key={message.id}
              style={[styles.bubble, ours ? [styles.bubbleOurs, { backgroundColor: colors.primaryContainer }] : [styles.bubbleTheirs, { backgroundColor: colors.surfaceVariant }]]}
              testID={`matters-chat-${message.id}`}
            >
              <Text variant="labelMedium" style={{ color: ours ? colors.onPrimaryContainer : colors.onSurfaceVariant }}>
                {`${who} · ${shortWhen(message.at, language, t)}${tags ? ` · ${tags}` : ''}`}
              </Text>
              <Text variant="bodyMedium" style={{ color: ours ? colors.onPrimaryContainer : colors.onSurface }} selectable>
                {chatText(message.text)}
              </Text>
            </View>
          );
        })}
      </Section>

      <Pressable
        onPress={() => setHistoryOpen((open) => !open)}
        style={({ pressed }) => [styles.fold, { borderColor: colors.outlineVariant }, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityState={{ expanded: historyOpen }}
        testID="matters-history-toggle"
      >
        <Text variant="titleSmall" style={[styles.grow, muted]}>
          {t('matters:simple.page.history')}
        </Text>
        <MaterialCommunityIcons name={historyOpen ? 'chevron-up' : 'chevron-down'} size={22} color={colors.onSurfaceVariant} />
      </Pressable>

      {historyOpen ? (
        <View testID="matters-history">
          {page.events && page.events.length ? (
            <Section title={t('matters:timeline.title')} testID="matters-timeline">
              {page.events.map((item, index) => {
                const detail = timelineDetail(item);
                return (
                  <View key={`${item.at}-${index}`} style={styles.event}>
                    <View style={styles.rail}>
                      <View style={[styles.dot, { backgroundColor: index === 0 ? colors.primary : colors.outline }]} />
                      {index < page.events!.length - 1 ? <View style={[styles.railLine, { backgroundColor: colors.outlineVariant }]} /> : null}
                    </View>
                    <View style={styles.eventBody}>
                      <Text variant="bodySmall" style={muted}>
                        {formatWhen(item.at, language)}
                      </Text>
                      <Text variant="bodyMedium">{detail ? `${t(timelineKey(item))}: ${detail}` : t(timelineKey(item))}</Text>
                    </View>
                  </View>
                );
              })}
            </Section>
          ) : null}


          {page.address && running ? (
            // client feedback: the request's own address stays out of sight until the owner asks for it
            addEmailOpen ? (
              <Section title={t('matters:page.addEmailTitle')} testID="matters-page-add-email">
                <Text variant="bodySmall" style={muted}>
                  {t('matters:page.addEmailHow')}
                </Text>
                <View style={[styles.address, emailBox]}>
                  <Text variant="titleSmall" selectable testID="matters-page-address">
                    {page.address}
                  </Text>
                </View>
                <View style={styles.row}>
                  <MGButton
                    variant="filled"
                    icon="content-copy"
                    style={styles.rowButton}
                    onPress={() => {
                      const address = page.address;
                      if (address && copyText(address)) Toast.show({ type: 'success', text1: t('matters:page.addEmailCopied') });
                    }}
                    testID="matters-page-address-copy"
                  >
                    {t('matters:page.addEmailCopy')}
                  </MGButton>
                  <MGButton variant="ghost" style={styles.rowButton} onPress={() => setAddEmailOpen(false)} testID="matters-page-add-email-close">
                    {t('matters:page.addEmailClose')}
                  </MGButton>
                </View>
              </Section>
            ) : (
              <MGButton variant="tonal" icon="email-plus-outline" style={styles.action} onPress={() => setAddEmailOpen(true)} testID="matters-page-add-email-open">
                {t('matters:page.addEmailTitle')}
              </MGButton>
            )
          ) : null}

          <Section title={t('matters:page.manage')} testID="matters-page-manage">
            {manageRows('matters-page')}
          </Section>
        </View>
      ) : null}

      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={onMenuClose} testID="matters-page-menu">
        <Pressable style={styles.scrim} onPress={onMenuClose} accessibilityRole="button" accessibilityLabel={t('matters:page.addEmailClose')} testID="matters-page-menu-scrim">
          <Pressable style={[styles.sheet, { backgroundColor: colors.surface }]} onPress={() => undefined}>
            <Text variant="titleMedium" style={styles.sheetTitle}>
              {page.matter.title}
            </Text>
            <ListGroup>
              <ListRow
                icon="history"
                title={t('matters:simple.page.history')}
                onPress={() => {
                  onMenuClose?.();
                  setHistoryOpen(true);
                }}
                accessibilityRole="button"
                testID="matters-page-menu-history"
              />
            </ListGroup>
            <View style={styles.sheetGap} />
            {manageRows('matters-page-menu', onMenuClose)}
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { marginBottom: spacing.md },
  line: { marginBottom: spacing.sm },
  subject: { marginTop: spacing.sm, marginBottom: spacing.sm },
  action: { alignSelf: 'flex-start', marginTop: spacing.sm, marginBottom: spacing.md },
  card: { marginBottom: spacing.md, padding: spacing.md },
  draft: { marginTop: spacing.sm, borderRadius: radii.md, padding: spacing.md },
  address: { borderRadius: radii.md, padding: spacing.md, marginTop: spacing.sm, marginBottom: spacing.sm },
  row: { flexDirection: 'row', flexWrap: 'wrap', marginTop: spacing.sm },
  rowButton: { marginRight: spacing.sm, marginBottom: spacing.sm },
  grow: { flex: 1 },
  box: { borderRadius: radii.xl, padding: spacing.lg, rowGap: spacing.xs, marginBottom: spacing.lg },
  boxHead: { flexDirection: 'row', alignItems: 'center', columnGap: spacing.sm },
  quick: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.md },
  bubble: { borderRadius: radii.lg, padding: spacing.md, marginBottom: spacing.sm, maxWidth: '88%', rowGap: spacing.xs },
  bubbleOurs: { alignSelf: 'flex-end', borderBottomRightRadius: radii.xs },
  bubbleTheirs: { alignSelf: 'flex-start', borderBottomLeftRadius: radii.xs },
  fold: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: radii.lg, paddingHorizontal: spacing.md, paddingVertical: spacing.md, marginTop: spacing.sm, marginBottom: spacing.md },
  pressed: { opacity: 0.7 },
  event: { flexDirection: 'row', columnGap: spacing.md },
  rail: { width: 12, alignItems: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  railLine: { width: 2, flex: 1, marginTop: 2 },
  eventBody: { flex: 1, paddingBottom: spacing.md },
  scrim: { flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet, padding: spacing.lg, paddingBottom: spacing.xl },
  sheetTitle: { marginBottom: spacing.md },
  sheetGap: { height: spacing.md },
});
