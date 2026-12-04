/**
 * One request (A2 to A5; docs/v1/ARCHITECTURE.md section 36), in the simple design of the client
 * feedback of December 1, 2026: the answer first, then the conversation.
 *
 * - The status box at the top says where it stands and the next step, in plain words
 *   (matterStatus.ts): "Meeting confirmed" with the time, See in calendar and Move; what waits for
 *   the owner; "Waiting for Vicente. Next reminder on Thursday"; paused (Resume); finished.
 *   Dec 3 audit: a request that is not running says its status FIRST (Cancelled, Finished, Paused):
 *   a card left pending on it is never shown as a live decision, and Book / Send / Other time only
 *   show on an active request.
 * - What waits for the owner follows as cards ("Needs you"):
 *   - a reply_draft card shows the whole email exactly as it would be sent; "Send this reply"
 *     sends its hash back (matterDecide), so only the version on screen can go out; a card whose
 *     send failed is back with a line that says so;
 *   - a time_proposal card books the time on "Book this time" (the server re-checks the calendar
 *     first and refuses with the reason when it cannot); on a request with a booked meeting, a new
 *     time the contact asks for is "Move to this time" / "Keep the booked time";
 *   - other cards are information or a decision (goal_reached: mark the request done).
 * - Quick buttons: Write to them, Move (when a meeting is booked) and Ask, one panel at a time
 *   (ContactActions.tsx, AskPanel.tsx with "Brief me"; autoBrief opens Ask and starts it once).
 * - The conversation like a chat: the assistant's emails and their replies, from the owner's own
 *   records (matterRecords.ts; firestore.rules: owner read), without quoted text and our footer.
 *   Folded to the latest emails; a read that failed says so, with Try again.
 * - "History" (folded, also in the menu): the timeline. Pause, Mark as done, Add an email, Cancel
 *   and Delete stay at the end of the page and in the menu (the screen header's three dots).
 *   "Add an email to this request" opens as a small dialog, visible wherever it was opened from.
 *   Technical costs never show here (client feedback).
 * - A proposed commitment becomes an ordinary task on "Add to my tasks" (with the device zone).
 * - A first email that did not go out says so, with "Try again" (the same confirmed draft, by its
 *   hash) or cancel.
 * - Dec 3 audit, freshness: the page reads again when a server notification about a request
 *   arrives, when the app comes back to the foreground, after an action that failed, and when the
 *   screen asks (refreshToken: a tapped notification for the request that is already open).
 * Every string lives in the "matters" namespace (EN + ES). Nothing is logged.
 */
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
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
import {
  BOOKABLE,
  MOVABLE,
  OWNER_EMAIL_REASONS,
  chatText,
  dayName,
  dayRef,
  firstName,
  firstSendLine,
  matterLine,
  reminderTime,
  shortWhen,
  topCard,
  type LineTone,
  type WorkHours,
} from './matterStatus';
import { useMatterRefresh } from './useMatterRefresh';

/** The emails the folded conversation shows: the latest ones (Dec 3, Dusko's test). */
const CHAT_LATEST = 2;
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
   * Ignored when that card no longer waits or the request is not active (Dec 3 audit).
   */
  otherTimeCard?: string | null;
  /** The owner's working hours and days, when the settings are loaded (for "Next reminder ..."). */
  hours?: WorkHours | null;
  /** The screen bumps it to make the page read again (a tapped notification for this request). */
  refreshToken?: number;
}

const RESULT_KEYS: Readonly<Record<string, string>> = {
  sent: 'matters:page.sent',
  sending: 'matters:page.sending',
  failed: 'matters:page.notSent',
  unknown: 'matters:page.unknown',
};

/** The first email sent again: it is an email, not a reply. */
const FIRST_RESULT_KEYS: Readonly<Record<string, string>> = {
  sent: 'matters:page.firstSent',
  sending: 'matters:result.sending',
  failed: 'matters:result.notSent',
  unknown: 'matters:result.unknownNoCopy',
};

type Panel = 'write' | 'move' | 'ask' | null;

const ms = (iso: string | null | undefined): number => {
  const value = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(value) ? value : 0;
};

export function MatterPage({
  matterId,
  onBack,
  autoBrief = false,
  menuOpen = false,
  onMenuClose,
  onOpenMeeting,
  otherTimeCard = null,
  hours = null,
  refreshToken = 0,
}: MatterPageProps): ReactElement {
  const t = useT();
  const { language: appLanguage } = useLanguage();
  const language = toBaseLanguage(appLanguage);
  const { colors } = useAppTheme();
  const [page, setPage] = useState<MatterPageData | null | 'missing' | 'error'>(null);
  const [record, setRecord] = useState<MatterRecord | null>(null);
  const [messages, setMessages] = useState<MatterChatMessage[]>([]);
  /** Dec 3 audit: the emails could not be read (not the same as "no emails yet"). */
  const [chatFailed, setChatFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  /** "Write to them" / "Move" is calling the server: the page's own decisions wait meanwhile. */
  const [writing, setWriting] = useState(false);
  /** Client feedback: the request's own address is shown only when the owner asks to add an email. */
  const [addEmailOpen, setAddEmailOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>(otherTimeCard ? 'write' : autoBrief ? 'ask' : null);
  /** The proposed time the owner answers with "Other time" (declined once the email is written). */
  const [otherTimeFor, setOtherTimeFor] = useState<string | null>(otherTimeCard);
  /** The briefing of a page opened from a notification starts once, not each time Ask is opened. */
  const [briefLeft, setBriefLeft] = useState(autoBrief);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Dec 3 (Dusko's test): the conversation shows the latest emails; the rest unfolds on request
  const [chatOpen, setChatOpen] = useState(false);

  // every state update comes after the await (react-hooks/set-state-in-effect). quiet: a refresh
  // (a notification, back in the app, after a failed action); a read that fails then keeps what is
  // on screen and shows no second error
  const load = useCallback(
    async (quiet = false): Promise<void> => {
      // a failed read is not a missing request: it says so and offers to try again
      const [next, rec, chat] = await Promise.all([
        matterService.getPage(matterId).then(
          (found): MatterPageData | 'missing' => found ?? 'missing',
          (caught: unknown): 'error' => {
            if (!quiet) Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
            return 'error';
          },
        ),
        readMatterRecord(matterId),
        listMatterMessages(matterId),
      ]);
      setPage((current) => (next === 'error' && quiet && current !== null && current !== 'error' ? current : next));
      setRecord((current) => rec ?? current);
      if (chat === null) {
        setChatFailed(true);
      } else {
        setMessages(chat);
        setChatFailed(false);
      }
    },
    [matterId, t],
  );

  useEffect(() => {
    const start = (): void => {
      void load();
    };
    start();
  }, [load]);

  // Dec 3 audit: a reply that arrived (a server notification) or coming back to the app reads again
  useMatterRefresh(() => void load(true));
  const seenToken = useRef(refreshToken);
  useEffect(() => {
    if (refreshToken === seenToken.current) return;
    seenToken.current = refreshToken;
    void load(true);
  }, [refreshToken, load]);

  // "Other time" from the home card or the list for a card that no longer waits (decided
  // elsewhere), or on a request that is not active: there is nothing to answer
  const loaded = page !== null && page !== 'missing' && page !== 'error' ? page : null;
  const otherStale =
    loaded !== null &&
    otherTimeFor !== null &&
    !(loaded.matter.status === 'active' && loaded.approvals.some((card) => card.id === otherTimeFor && card.status === 'pending' && card.kind === 'time_proposal'));
  useEffect(() => {
    if (!otherStale) return;
    const drop = (): void => {
      setOtherTimeFor(null);
      setPanel((current) => (current === 'write' ? null : current));
    };
    drop();
  }, [otherStale]);

  const act = async (key: string, action: () => Promise<MatterDecideResponse | void>, success?: (result: MatterDecideResponse) => string | null): Promise<void> => {
    setBusy(key);
    try {
      const result = await action();
      const message = result && success ? success(result) : null;
      if (message) Toast.show({ type: result && result.outcome && result.outcome !== 'sent' ? 'info' : 'success', text1: message });
      await load();
    } catch (caught: unknown) {
      Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
      // Dec 3 audit: what was refused may be gone (a card decided in another place, a time that
      // passed): read again, so a dead card does not stay with the same error
      await load(true);
    } finally {
      setBusy(null);
    }
  };

  type CardItem = MatterPageData['approvals'][number];
  type Proposal = MatterPageData['proposals'][number];

  const decideCard = (card: CardItem, action: 'approve' | 'decline'): Promise<void> =>
    act(
      `${action}-${card.id}`,
      () => matterService.decide({ matterId, target: 'approval', id: card.id, action, ...(action === 'approve' && card.draftHash ? { draftHash: card.draftHash } : {}) }),
      (result) => {
        if (result.outcome) return t(RESULT_KEYS[result.outcome] ?? 'matters:page.sent');
        // "Booked" / "Moved" only when the server did it (it refuses with the reason otherwise)
        if (action === 'approve' && result.status === 'approved' && card.kind === 'time_proposal' && card.slot) {
          if (MOVABLE.has(card.reason ?? null)) return t('matters:simple.moved');
          if (BOOKABLE.has(card.reason ?? null)) return t('matters:simple.booked');
        }
        return null;
      },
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

  /** Dec 3 audit: the owner marks a running request as done (a booking no longer asks with a card). */
  const finish = (): Promise<void> =>
    act('finish', async () => {
      await matterService.setStatus(matterId, 'finish');
      Toast.show({ type: 'success', text1: t('matters:ask.done.finish') });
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
      Toast.show({ type: result.outcome === 'sent' ? 'success' : 'info', text1: t(FIRST_RESULT_KEYS[result.outcome] ?? 'matters:page.firstSent') });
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
  const active = status === 'active';
  const running = active || status === 'paused';
  const contactFull = page.matter.contacts?.[0] ?? record?.contacts[0]?.name ?? null;
  const contact = firstName(contactFull);
  const meeting = page.matter.meeting ?? (record?.booking ? { start: record.booking.start, end: record.booking.end } : null);
  const pendingAll = page.approvals.filter((card) => card.status === 'pending');
  // Dec 3 audit: on a booked request the "goal looks reached" card (old data: a booking no longer
  // makes one) is a small choice in the box, not a "Needs you" that contradicts "Finished"
  const goalCard = running && meeting !== null ? (pendingAll.find((card) => card.kind === 'goal_reached') ?? null) : null;
  // a request that ended shows no decisions: they can no longer be carried out
  const pending = running ? pendingAll.filter((card) => card !== goalCard) : [];
  // only an active request has a live decision; a paused one says "Paused" first
  const top = active ? topCard(pending) : null;
  const needsYou = top !== null;
  const firstSend = active ? (page.firstSend ?? null) : null;
  const line = matterLine({ item: page.matter, cards: pending, record, language, t, hours });
  const minutes = meeting ? Math.round((Date.parse(meeting.end) - Date.parse(meeting.start)) / 60_000) : null;
  // "...and Vicente got a confirmation." only when an email really went out after the booking (or
  // after the meeting was moved): a confirmation that failed, or a "meeting moved" email that was
  // not sent, must not be claimed (Dec 3 audit)
  const toldSince = Math.max(ms(record?.booking?.bookedAt), ms(page.events?.find((item) => item.type === 'meeting_moved' || item.type === 'meeting_booked')?.at));
  const told = toldSince > 0 && messages.some((message) => message.direction === 'outbound' && !message.failed && ms(message.at) >= toldSince - 2000);

  // ---- the status box: where it stands and the next step ----
  type BoxKind = 'ended' | 'paused' | 'need' | 'first' | 'confirmed' | 'replied' | 'waiting';
  const boxKind: BoxKind = !running ? 'ended' : status === 'paused' ? 'paused' : needsYou ? 'need' : firstSend ? 'first' : meeting ? 'confirmed' : record?.answered ? 'replied' : 'waiting';
  const boxTones: Readonly<Record<BoxKind, LineTone>> = { ended: 'ended', paused: 'paused', need: 'need', first: 'need', confirmed: 'done', replied: 'wait', waiting: 'wait' };
  const boxColors: Readonly<Record<LineTone, { bg: string; fg: string; icon: 'check-circle' | 'alert-circle' | 'timer-sand' | 'pause-circle' | 'check-all' }>> = {
    done: { bg: colors.successContainer, fg: colors.onSuccessContainer, icon: 'check-circle' },
    need: { bg: colors.warningContainer, fg: colors.onWarningContainer, icon: 'alert-circle' },
    wait: { bg: colors.surfaceVariant, fg: colors.onSurface, icon: 'timer-sand' },
    paused: { bg: colors.warningContainer, fg: colors.onWarningContainer, icon: 'pause-circle' },
    ended: { bg: colors.surfaceVariant, fg: colors.onSurface, icon: 'check-all' },
  };
  const box = boxColors[boxTones[boxKind]];
  let boxTitle: string;
  let boxWhen: string | null = null;
  let boxText: string;
  if (boxKind === 'ended') {
    boxTitle = t(status === 'cancelled' ? 'matters:simple.page.cancelled' : 'matters:simple.page.finished');
    boxText = record?.endedAt ? (status === 'cancelled' ? t('matters:simple.line.cancelledOn', { day: dayRef(record.endedAt, language, t) }) : t('matters:simple.line.finishedOn', { day: dayRef(record.endedAt, language, t) })) : '';
  } else if (boxKind === 'paused') {
    boxTitle = t('matters:simple.page.paused');
    boxText = t('matters:simple.page.pausedText');
  } else if (boxKind === 'need') {
    boxTitle = line.title;
    boxText = line.text;
  } else if (boxKind === 'first' && firstSend) {
    const words = firstSendLine({ state: firstSend.state, inactiveRecipient: false }, contact, t);
    boxTitle = words.title;
    boxText = words.text;
  } else if (boxKind === 'confirmed' && meeting) {
    boxTitle = t('matters:simple.page.confirmed');
    boxWhen = minutes && minutes > 0 ? t('matters:simple.page.confirmedWhen', { when: shortWhen(meeting.start, language, t), minutes }) : shortWhen(meeting.start, language, t);
    boxText = told && contact ? t('matters:simple.page.confirmedText', { name: contact }) : t('matters:simple.page.confirmedTextNoName');
  } else if (boxKind === 'replied') {
    boxTitle = contact ? t('matters:simple.page.replied', { name: contact }) : page.matter.title;
    boxText = t('matters:simple.page.repliedText');
  } else {
    const reminderAt = reminderTime(record?.nextReminderAt, hours);
    boxTitle = contact ? t('matters:simple.page.waiting', { name: contact }) : t('matters:simple.page.waitingNoName');
    boxText = reminderAt ? t('matters:simple.page.reminder', { day: dayRef(reminderAt, language, t) }) : record ? t('matters:simple.page.noReminder') : '';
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
      .then(() => load(true));
  };

  // the decision of the top card sits in the status box itself ("Book Friday 10:00?" Book / No)
  const boxCard = needsYou && top && (top.kind === 'time_proposal' || top.kind === 'goal_reached') ? top : null;
  const boxBookable = boxCard?.kind === 'time_proposal' && !!boxCard.slot && BOOKABLE.has(boxCard.reason ?? null);
  const boxMovable = boxCard?.kind === 'time_proposal' && !!boxCard.slot && MOVABLE.has(boxCard.reason ?? null);
  // the card "Other time" answers, and the words it starts from (a time, a day, or neither was asked for)
  const otherCard = active && otherTimeFor ? (pending.find((card) => card.id === otherTimeFor && card.kind === 'time_proposal') ?? null) : null;
  const otherWords = otherCard ? t(otherCard.slot ? 'matters:simple.page.otherTimeText' : otherCard.day ? 'matters:simple.page.otherDayText' : 'matters:simple.page.otherAnyText') : '';
  const shownPanel: Panel = panel === 'ask' ? (running ? 'ask' : null) : panel !== null && active ? panel : null;
  const waiting = busy !== null || writing;
  const open = (state: boolean): string => t(state ? 'matters:simple.page.stateOpen' : 'matters:simple.page.stateClosed');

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
        {running ? (
          <ListRow icon="check-circle-outline" title={t('matters:page.finish')} onPress={run(() => void finish())} disabled={busy !== null} accessibilityRole="button" testID={`${prefix}-finish`} />
        ) : null}
        {page.address && running ? (
          <ListRow
            icon="email-plus-outline"
            title={t('matters:page.addEmailTitle')}
            onPress={run(() => setAddEmailOpen(true))}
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
      {/* "your copy shows whether it arrived" only with a copy, and not when the address refused it */}
      {page.firstSend?.state === 'unknown' ? (
        <Banner tone="warning" text={t(record?.copy && !record.firstSend?.inactiveRecipient ? 'matters:page.firstUnknown' : 'matters:page.firstUnknownNoCopy')} testID="matters-page-first-unknown" />
      ) : null}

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
        {meeting && boxKind !== 'confirmed' ? (
          <Text variant="bodyMedium" style={{ color: box.fg }} testID="matters-page-meeting">
            {t('matters:page.meetingBooked', { value: shortWhen(meeting.start, language, t) })}
          </Text>
        ) : null}
        {meeting && boxKind === 'confirmed' ? (
          <View style={styles.row}>
            {record?.booking?.meetingId && onOpenMeeting ? (
              <MGButton size="sm" icon="calendar-check" style={styles.rowButton} onPress={() => onOpenMeeting(record.booking!.meetingId!)} testID="matters-page-see-calendar">
                {t('matters:simple.page.seeCalendar')}
              </MGButton>
            ) : null}
            <MGButton size="sm" variant="tonal" icon="calendar-edit" style={styles.rowButton} onPress={() => togglePanel('move')} testID="matters-page-box-move">
              {t('matters:simple.page.move')}
            </MGButton>
          </View>
        ) : null}
        {boxKind === 'confirmed' && goalCard ? (
          // old data: the card a booking used to make. A small choice, never a "Needs you"
          <View testID="matters-page-goal">
            <Text variant="bodySmall" style={{ color: box.fg }}>
              {t('matters:simple.line.goalText')}
            </Text>
            <View style={styles.row}>
              <MGButton size="sm" variant="tonal" icon="check" style={styles.rowButton} onPress={() => void decideCard(goalCard, 'approve')} loading={busy === `approve-${goalCard.id}`} disabled={waiting} testID="matters-page-goal-close">
                {t('matters:simple.page.close')}
              </MGButton>
              <MGButton size="sm" variant="ghost" style={styles.rowButton} onPress={() => void decideCard(goalCard, 'decline')} loading={busy === `decline-${goalCard.id}`} disabled={waiting} testID="matters-page-goal-not-yet">
                {t('matters:simple.page.notYet')}
              </MGButton>
            </View>
          </View>
        ) : null}
        {boxCard ? (
          <View style={styles.row} testID="matters-page-box-actions">
            {boxCard.kind === 'goal_reached' ? (
              <>
                <MGButton size="sm" icon="check" style={styles.rowButton} onPress={() => void decideCard(boxCard, 'approve')} loading={busy === `approve-${boxCard.id}`} disabled={waiting} testID="matters-page-box-close">
                  {t('matters:simple.page.close')}
                </MGButton>
                <MGButton size="sm" variant="tonal" style={styles.rowButton} onPress={() => void decideCard(boxCard, 'decline')} loading={busy === `decline-${boxCard.id}`} disabled={waiting} testID="matters-page-box-not-yet">
                  {t('matters:simple.page.notYet')}
                </MGButton>
              </>
            ) : boxMovable ? (
              <>
                <MGButton size="sm" icon="calendar-edit" style={styles.rowButton} onPress={() => void decideCard(boxCard, 'approve')} loading={busy === `approve-${boxCard.id}`} disabled={waiting} testID="matters-page-box-move-to">
                  {t('matters:card.approve.move')}
                </MGButton>
                <MGButton size="sm" variant="tonal" style={styles.rowButton} onPress={() => void decideCard(boxCard, 'decline')} loading={busy === `decline-${boxCard.id}`} disabled={waiting} testID="matters-page-box-keep">
                  {t('matters:card.decline.move')}
                </MGButton>
              </>
            ) : (
              <>
                {boxBookable ? (
                  // not while the "other time" email is being written: one answer, not both
                  <MGButton size="sm" icon="calendar-check" style={styles.rowButton} onPress={() => void decideCard(boxCard, 'approve')} loading={busy === `approve-${boxCard.id}`} disabled={waiting} testID="matters-page-box-book">
                    {t('matters:simple.page.book')}
                  </MGButton>
                ) : null}
                <MGButton size="sm" variant="tonal" icon="calendar-question" style={styles.rowButton} onPress={() => startOtherTime(boxCard.id)} disabled={waiting} testID="matters-page-box-other">
                  {t('matters:simple.otherTime')}
                </MGButton>
                <MGButton
                  size="sm"
                  variant="tonal"
                  style={styles.rowButton}
                  onPress={() => void decideCard(boxCard, boxBookable ? 'decline' : 'approve')}
                  loading={busy === `decline-${boxCard.id}` || (!boxBookable && busy === `approve-${boxCard.id}`)}
                  disabled={waiting}
                  testID={boxBookable ? 'matters-page-box-no' : 'matters-page-box-ok'}
                >
                  {t(boxBookable ? 'matters:simple.page.no' : 'matters:card.markRead')}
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
          {active ? null : (
            <Text variant="bodySmall" style={[styles.line, muted]} testID="matters-cards-paused">
              {t('matters:simple.page.pausedCards')}
            </Text>
          )}
          {pending.map((card) => {
            const book = card.kind === 'time_proposal' && card.slot && BOOKABLE.has(card.reason ?? null);
            const move = card.kind === 'time_proposal' && card.slot && MOVABLE.has(card.reason ?? null);
            const ownerEmail = card.kind === 'reply_draft' && OWNER_EMAIL_REASONS.has(card.reason ?? null);
            const verb = book ? 'book' : move ? 'move' : ownerEmail ? 'owner_email' : card.kind === 'reply_draft' || card.kind === 'goal_reached' ? card.kind : 'default';
            // information only: one button that marks it as read (nothing is sent or booked)
            const info = verb === 'default';
            const titleKey = ownerEmail
              ? 'matters:card.kind.owner_email'
              : card.reason === 'owner_confirmed'
                ? 'matters:card.kind.owner_confirmed'
                : card.reason === 'booked_change'
                  ? 'matters:card.kind.booked_change'
                  : `matters:card.kind.${card.kind}`;
            // the day reasons for a day without a time; the limit wording that fits a waiting email
            const reasonKey =
              card.day && !card.slot ? `matters:card.reasonDay.${card.reason}` : card.kind === 'reply_draft' && card.reason === 'cap_reached' ? 'matters:card.reasonDraft.cap_reached' : `matters:card.reason.${card.reason}`;
            return (
              <Card key={card.id} variant="outlined" style={styles.card} testID={`matters-card-${card.id}`}>
                <Text variant="titleSmall">{t(titleKey)}</Text>
                {card.reason ? (
                  <Text variant="bodySmall" style={[styles.line, muted]} testID={`matters-card-reason-${card.id}`}>
                    {t(reasonKey, { defaultValue: t(`matters:card.reason.${card.reason}`) })}
                  </Text>
                ) : null}
                {/* Dec 3 audit: a reply whose send failed is back, and says so */}
                {card.kind === 'reply_draft' && card.sendOutcome === 'failed' && card.reason !== 'send_failed' ? (
                  <Text variant="bodySmall" style={[styles.line, { color: colors.error }]} testID={`matters-card-send-failed-${card.id}`}>
                    {t('matters:card.sendFailed')}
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
                ) : card.day ? (
                  // Dec 3 (user test): the day the assistant understood ("tomorrow" = Sat, Dec 5)
                  <Text variant="bodyMedium" style={styles.line} testID={`matters-card-day-${card.id}`}>
                    {t('matters:card.day', { value: dayName(card.day, language) })}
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
                {/* the top card's decision is in the status box above, never twice; a paused request decides nothing */}
                {card.id === boxCard?.id || !active ? null : (
                  <View style={styles.row}>
                    <MGButton style={styles.rowButton} onPress={() => void decideCard(card, 'approve')} loading={busy === `approve-${card.id}`} disabled={waiting} testID={`matters-card-approve-${card.id}`}>
                      {t(info ? 'matters:card.markRead' : card.kind === 'goal_reached' ? 'matters:simple.page.close' : `matters:card.approve.${verb}`)}
                    </MGButton>
                    {info ? null : (
                      <MGButton variant="tonal" style={styles.rowButton} onPress={() => void decideCard(card, 'decline')} loading={busy === `decline-${card.id}`} disabled={waiting} testID={`matters-card-decline-${card.id}`}>
                        {t(card.kind === 'goal_reached' ? 'matters:simple.page.notYet' : `matters:card.decline.${verb}`)}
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
        {active ? (
          <MGButton
            size="sm"
            variant={shownPanel === 'write' ? 'filled' : 'outline'}
            icon="message-text-outline"
            style={styles.rowButton}
            onPress={() => togglePanel('write')}
            accessibilityLabel={`${contact && !contact.includes('@') ? t('matters:simple.page.write', { name: contact }) : t('matters:simple.page.writeNoName')}, ${open(shownPanel === 'write')}`}
            testID="matters-page-quick-write"
          >
            {/* an address as the name would not fit on the button: "Write to them" */}
            {contact && !contact.includes('@') ? t('matters:simple.page.write', { name: contact }) : t('matters:simple.page.writeNoName')}
          </MGButton>
        ) : null}
        {active && meeting ? (
          <MGButton
            size="sm"
            variant={shownPanel === 'move' ? 'filled' : 'outline'}
            icon="calendar-edit"
            style={styles.rowButton}
            onPress={() => togglePanel('move')}
            accessibilityLabel={`${t('matters:simple.page.move')}, ${open(shownPanel === 'move')}`}
            testID="matters-page-quick-move"
          >
            {t('matters:simple.page.move')}
          </MGButton>
        ) : null}
        {/* Ask needs a running request: on an ended one the server would answer about the others */}
        {running ? (
          <MGButton
            size="sm"
            variant={shownPanel === 'ask' ? 'filled' : 'outline'}
            icon="microphone"
            style={styles.rowButton}
            onPress={() => togglePanel('ask')}
            accessibilityLabel={`${t('matters:simple.page.ask')}, ${open(shownPanel === 'ask')}`}
            testID="matters-page-quick-ask"
          >
            {t('matters:simple.page.ask')}
          </MGButton>
        ) : null}
      </View>

      {shownPanel === 'write' || shownPanel === 'move' ? (
        <ContactActions
          key={otherCard ? `other-${otherCard.id}` : shownPanel}
          matterId={matterId}
          contacts={page.matter.contacts ?? []}
          meeting={page.matter.meeting ?? null}
          onChanged={() => void load(true)}
          only={shownPanel}
          onBusy={setWriting}
          {...(otherCard && shownPanel === 'write' ? { initialWords: otherWords, onWritten: otherTimeWritten } : {})}
        />
      ) : null}
      {shownPanel === 'ask' ? (
        <Section title={t('matters:ask.titleMatter')} testID="matters-page-ask">
          <AskPanel
            matterId={matterId}
            contactName={page.matter.contacts?.[0]}
            onChanged={() => void load(true)}
            autoBrief={briefLeft}
            onAutoBriefed={() => setBriefLeft(false)}
            testID="matters-page-ask-panel"
          />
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
        {chatFailed ? (
          // Dec 3 audit: a read that failed is not "no emails yet"
          <View testID="matters-chat-failed">
            <Text variant="bodySmall" style={muted}>
              {t('matters:simple.page.emailsFailed')}
            </Text>
            <MGButton variant="ghost" icon="refresh" style={styles.action} onPress={() => void load(true)} testID="matters-chat-retry">
              {t('matters:result.retry')}
            </MGButton>
          </View>
        ) : messages.length === 0 ? (
          <Text variant="bodySmall" style={muted} testID="matters-chat-empty">
            {t(page.events?.some((item) => item.type === 'emails_deleted') ? 'matters:simple.page.emailsDeleted' : 'matters:simple.page.noEmails')}
          </Text>
        ) : null}
        {messages.length > CHAT_LATEST ? (
          <Pressable
            onPress={() => setChatOpen((shown) => !shown)}
            style={({ pressed }) => [styles.chatToggle, pressed && styles.pressed]}
            accessibilityRole="button"
            accessibilityState={{ expanded: chatOpen }}
            testID="matters-chat-toggle"
          >
            <MaterialCommunityIcons name={chatOpen ? 'chevron-up' : 'chevron-down'} size={20} color={colors.primary} />
            <Text variant="labelLarge" style={{ color: colors.primary }}>
              {chatOpen ? t('matters:simple.page.chatLatest') : t('matters:simple.page.chatAll', { count: messages.length })}
            </Text>
          </Pressable>
        ) : null}
        {(chatOpen ? messages : messages.slice(-CHAT_LATEST)).map((message) => {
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
        onPress={() => setHistoryOpen((shown) => !shown)}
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
        </View>
      ) : null}

      {/* Dec 3 (Dusko's test): managing the request stays visible at the end of the page, outside History */}
      <Section title={t('matters:page.manage')} testID="matters-page-manage">
        {manageRows('matters-page')}
      </Section>

      {/* Dec 3 audit: "Add an email to this request" as a small dialog, so it is seen wherever it was
          opened from (the header menu at the top of the page, or the row at its end). Client feedback:
          the request's own address stays out of sight until the owner asks for it. */}
      <Modal visible={addEmailOpen && !!page.address && running} transparent animationType="fade" onRequestClose={() => setAddEmailOpen(false)} testID="matters-page-add-email-dialog">
        <View style={[styles.dialogScrim, { backgroundColor: colors.backdrop }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setAddEmailOpen(false)} accessibilityRole="button" accessibilityLabel={t('matters:page.addEmailClose')} testID="matters-page-add-email-scrim" />
          <View style={[styles.dialog, { backgroundColor: colors.surface }]} testID="matters-page-add-email-panel">
            <Text variant="titleMedium" style={styles.sheetTitle} accessibilityRole="header">
              {t('matters:page.addEmailTitle')}
            </Text>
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
          </View>
        </View>
      </Modal>

      {/* Dec 3 audit: the scrim is a sibling under the sheet (not its parent), so a screen reader
          reaches the rows; an accessible parent swallowed them on iOS */}
      <Modal visible={menuOpen} transparent animationType="fade" onRequestClose={onMenuClose} testID="matters-page-menu">
        <View style={[styles.scrim, { backgroundColor: colors.scrim }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onMenuClose} accessibilityRole="button" accessibilityLabel={t('matters:page.addEmailClose')} testID="matters-page-menu-scrim" />
          <View style={[styles.sheet, { backgroundColor: colors.surface }]}>
            <Text variant="titleMedium" style={styles.sheetTitle} accessibilityRole="header">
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
          </View>
        </View>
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
  chatToggle: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', columnGap: spacing.xs, minHeight: 44, paddingRight: spacing.sm, marginBottom: spacing.sm },
  fold: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: radii.lg, paddingHorizontal: spacing.md, paddingVertical: spacing.md, marginTop: spacing.sm, marginBottom: spacing.md },
  pressed: { opacity: 0.7 },
  event: { flexDirection: 'row', columnGap: spacing.md },
  rail: { width: 12, alignItems: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5, marginTop: 4 },
  railLine: { width: 2, flex: 1, marginTop: 2 },
  eventBody: { flex: 1, paddingBottom: spacing.md },
  // Dec 3 audit: the colours behind the sheet and the dialog come from the theme (scrim, backdrop)
  scrim: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet, padding: spacing.lg, paddingBottom: spacing.xl },
  sheetTitle: { marginBottom: spacing.md },
  sheetGap: { height: spacing.md },
  dialogScrim: { flex: 1, justifyContent: 'center', padding: spacing.lg },
  dialog: { borderRadius: radii.xl, padding: spacing.lg },
});
