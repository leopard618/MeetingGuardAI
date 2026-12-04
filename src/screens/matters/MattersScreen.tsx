/**
 * The AI Assistant (route "Matters"; docs/v1/ARCHITECTURE.md section 36), in the simple design of
 * the client feedback of December 1, 2026: say what you want in one sentence, check a short
 * summary, tap Send, then only see results. Shown only when EXPO_PUBLIC_MATTERS_ENABLED.
 *
 * main:    ONE box, "What should I do?", with the microphone and example buttons. Without open
 *          requests the words are drafted (matterDraft); with some, they go to the assistant
 *          first (AskPanel.tsx under the box): a question ("Did Carlos reply?") is answered there,
 *          an instruction asks before it is done, a new request goes on to its draft at once.
 *          Below it three lists only: Needs you (only when something
 *          does), In progress, and Finished (folded). Each request is one plain line
 *          (useAssistantOverview.ts); a bookable time is booked right on its line.
 * draft:   the missing details one question at a time (answer -> matterRevise), with quick
 *          answers for the end date; then "Check and send": To, Meeting, If they do not answer
 *          (from the read-back, written by code on the server), the email folded, the fixed
 *          rules in one line, ONE Send button (matterConfirm with the draft's hash), Edit
 *          (-> matterRevise) and Cancel (-> matterCancel). Every detail stays one tap away.
 * done:    "Sent to Vicente. I will let you know when they answer."; sending / not sent / unknown /
 *          cancelled as before (a repeated confirm never sends twice).
 * A3, voice: the request can be dictated (source 'voice'); the questions or the read-back are
 * then said aloud, and a spoken "yes" confirms exactly like the button (assistant/voiceModel.ts).
 * A4 part 2 and A5: the usage, the Microsoft mailbox, "Forward an email" (watch a thread) and the
 * daily summary live in the assistant settings (the gear in the box; AssistantSettings.tsx). A draft
 * still shows "Send from my mailbox" while one is connected. Before first use, the consent. A
 * briefing notification opens its request (route params matterId and brief).
 * The header's back arrow closes a request or a draft first (then leaves the screen).
 * Dec 3 audit:
 * - the box's words go to the panel ONCE (it clears them here), so an old question is never asked
 *   again when the list comes back; while the panel waits for an answer to the assistant's own
 *   question, Continue sends the words there as that answer; a call that fails gives them back;
 * - the lists read again on a server notification about a request and when the app comes back; a
 *   read that fails keeps the last lists and says so, with Try again (never "No requests yet");
 * - "Booked" is said only when the server booked; a refusal says why and the lists read again.
 * Every string lives in the "matters" namespace (EN + ES). Nothing typed is logged.
 */
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactElement } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { ActivityIndicator, Chip, IconButton, Switch, Text, TextInput } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { HeaderIconButton } from '../../components/CustomHeader';
import { Badge, Banner, Card, ListGroup, ListRow, MGButton } from '../../components/ui';
import {
  MATTER_CONSENT_VERSION,
  type MatterConfirmResponse,
  type MatterDigestResponse,
  type MatterDraftResponse,
  type MatterMailboxResponse,
  type MatterSettingsResponse,
  type MatterSendOutcome,
  type MatterUsageResponse,
  type MatterWatchItem,
  type MatterWatchResponse,
} from '../../core/aiContract';
import { toAppError } from '../../core/errors';
import { getDeviceTimeZone } from '../../core/time';
import { toBaseLanguage } from '../../core/types';
import { useLanguage, useT } from '../../i18n';
import { matterService, rememberDigest, scheduleBriefings } from '../../services/matters';
import { listFinishedMatters, type MatterRecord } from '../../services/matters/matterRecords';
import { radii, spacing, useAppTheme } from '../../theme';
import { voiceCommand } from '../assistant/voiceModel';
import { ScreenBody, Section } from '../shared/Section';
import { AskPanel } from './AskPanel';
import { AssistantSettings } from './AssistantSettings';
import { MatterPage } from './MatterPage';
import { matterErrorKey, onConsentRequired } from './matterErrors';
import { asksAboutRequests, asksEndDate, firstName, matterLine, planWhen, summarizePlan, type MatterLine, type WorkHours } from './matterStatus';
import { typedPart } from './matterVoice';
import { RequestLine } from './RequestLine';
import { useAssistantOverview } from './useAssistantOverview';
import { useMatterRefresh } from './useMatterRefresh';
import { useMatterVoice } from './useMatterVoice';

export { matterErrorKey };

type Busy = 'prepare' | 'answer' | 'confirm' | 'cancel' | 'mailbox' | 'watch' | 'consent' | 'book' | null;
type IconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

/** The daily summary: the order of its parts and their icons. */
const DIGEST_PARTS: readonly { key: 'needsYou' | 'moved' | 'followUps' | 'meetings'; icon: IconName }[] = [
  { key: 'needsYou', icon: 'alert-circle-outline' },
  { key: 'moved', icon: 'swap-horizontal' },
  { key: 'followUps', icon: 'email-sync-outline' },
  { key: 'meetings', icon: 'calendar-check-outline' },
];

/** The consent's points (the last paragraph is the question above the buttons). */
const CONSENT_POINTS: readonly { key: 'p1' | 'p2' | 'p3'; icon: IconName }[] = [
  { key: 'p1', icon: 'cloud-lock-outline' },
  { key: 'p2', icon: 'shield-lock-outline' },
  { key: 'p3', icon: 'delete-clock-outline' },
];

/** The example buttons under the box: they start the sentence. */
const EXAMPLES: readonly { key: 'meeting' | 'document' | 'followUp'; icon: IconName }[] = [
  { key: 'meeting', icon: 'calendar-clock' },
  { key: 'document', icon: 'file-document-outline' },
  { key: 'followUp', icon: 'email-sync-outline' },
];

/** Quick answers to the end-date question. */
const END_DATE_ANSWERS = ['friday', 'week', 'twoWeeks'] as const;

type Done = { kind: 'sent' } | { kind: 'sending' } | { kind: 'not_sent' } | { kind: 'unknown'; inactiveRecipient: boolean } | { kind: 'cancelled' };

function doneFor(result: MatterConfirmResponse): Done {
  const kinds: Readonly<Record<MatterSendOutcome, Done>> = {
    sent: { kind: 'sent' },
    sending: { kind: 'sending' },
    failed: { kind: 'not_sent' },
    unknown: { kind: 'unknown', inactiveRecipient: result.unknownCause === 'inactive_recipient' },
  };
  return kinds[result.outcome];
}

type BeforeRemove = { preventDefault(): void; data: { action: unknown } };

/** A5: React Navigation passes the route; a briefing notification sets matterId (and brief). */
export interface MattersScreenProps {
  route?: { params?: { matterId?: string; brief?: boolean; request?: string; otherTime?: string } | undefined };
  navigation?: {
    goBack(): void;
    setParams?(params: Record<string, unknown>): void;
    setOptions?(options: Record<string, unknown>): void;
    navigate?(name: string, params?: Record<string, unknown>): void;
  } & SettingsNavigation;
}

type SettingsNavigation = NonNullable<ComponentProps<typeof AssistantSettings>['navigation']>;

/** The back arrow and the hardware back (not a jump elsewhere from the menu). */
function isBack(action: unknown): boolean {
  const type = typeof action === 'object' && action !== null ? (action as { type?: unknown }).type : null;
  return type === 'GO_BACK' || type === 'POP';
}

export function MattersScreen({ route, navigation }: MattersScreenProps = {}): ReactElement {
  const t = useT();
  const { language } = useLanguage();
  const { colors } = useAppTheme();
  const [request, setRequest] = useState('');
  const [answer, setAnswer] = useState('');
  const [draft, setDraft] = useState<MatterDraftResponse | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [openMatterId, setOpenMatterId] = useState<string | null>(null);
  /** A4: the usage meter; null while unknown (it is a convenience: a failed read shows nothing). */
  const [usage, setUsage] = useState<MatterUsageResponse | null>(null);
  /** A4 part 2: the Microsoft mailbox; null while unknown (hidden then, like the meter). */
  const [mailbox, setMailbox] = useState<MatterMailboxResponse | null>(null);
  /** "Forward an email" (watch a thread): the forwarded emails waiting; null while unknown. */
  const [watch, setWatch] = useState<MatterWatchResponse | null>(null);
  /** A5: the settings and consent (null while unknown), the daily summary, the settings page. */
  const [settings, setSettings] = useState<MatterSettingsResponse | null>(null);
  const [digest, setDigest] = useState<MatterDigestResponse | null>(null);
  const [view, setView] = useState<'main' | 'settings'>('main');
  /** The finished requests (done or cancelled), from the owner's records; folded. */
  const [finished, setFinished] = useState<MatterRecord[]>([]);
  const [finishedOpen, setFinishedOpen] = useState(false);
  /** The first load finished (until then nothing is shown: the consent may still be needed). */
  const [loaded, setLoaded] = useState(false);
  /** A model call answered consent_required (also when the settings could not be read). */
  const [needConsent, setNeedConsent] = useState(false);
  const [autoBrief, setAutoBrief] = useState(false);
  /** A3: the request was dictated, so the assistant answers aloud. */
  const [spoken, setSpoken] = useState(false);
  /**
   * Words typed (or said: spoken) in the one box for the panel under it: a question, or the answer
   * to the assistant's own question. The panel takes them once and they are cleared here.
   */
  const [incoming, setIncoming] = useState<{ id: number; text: string; spoken: boolean } | null>(null);
  const incomingSeq = useRef(0);
  /** The panel waits for an answer to the assistant's own question: Continue sends the words there. */
  const [panelAwaiting, setPanelAwaiting] = useState(false);
  /** The panel is calling the server: the box's buttons wait. */
  const [panelBusy, setPanelBusy] = useState(false);
  /** Bumped to make the open request read again (a tapped notification for that same request). */
  const [pageRefresh, setPageRefresh] = useState(0);
  /** Check and send: the email, every detail and the change box, folded. */
  const [emailOpen, setEmailOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [pageMenu, setPageMenu] = useState(false);
  const [booking, setBooking] = useState<string | null>(null);
  /** "Other time" on a proposed time: the request opens ready to ask for another time. */
  const [otherTime, setOtherTime] = useState<string | null>(null);
  const base = toBaseLanguage(language); // M12: the executive assistant stays en/es
  const muted = { color: colors.onSurfaceVariant };
  const enabled = matterService.isEnabled();
  // the owner's working hours and days, once the settings are loaded ("Next reminder ..." respects them)
  const workStart = settings?.prefs.workStart;
  const workEnd = settings?.prefs.workEnd;
  const workDays = settings?.prefs.workDays;
  const hours: WorkHours | null = workStart && workEnd && workDays ? { workStart, workEnd, workDays } : null;
  const overview = useAssistantOverview({ enabled, autoLoad: false, hours });
  const openMatters = overview.open;
  const reloadOverview = overview.reload;

  // every state update comes after the await (react-hooks/set-state-in-effect); the meter, the
  // mailbox and the rest are a convenience, so a failed read (or the assistant off) simply shows
  // none. The open and finished lists keep their last content when a read fails (the overview's
  // `failed` then shows "could not load" with Try again)
  const loadOpen = useCallback(async (): Promise<void> => {
    const [, meter, box, watching, prefs, today, ended] = await Promise.all([
      reloadOverview(),
      Promise.resolve()
        .then(() => matterService.usage())
        .catch(() => null),
      Promise.resolve()
        .then(() => matterService.mailboxStatus())
        .catch(() => null),
      Promise.resolve()
        .then(() => matterService.watchList())
        .catch(() => null),
      Promise.resolve()
        .then(() => matterService.settings())
        .catch(() => null),
      Promise.resolve()
        .then(() => matterService.digest(base, getDeviceTimeZone()))
        .catch(() => null),
      listFinishedMatters().catch((): null => null),
    ]);
    setUsage(meter);
    setMailbox(box);
    setWatch(watching);
    // the settings hold the consent: a failed refresh must not drop them (and show nothing)
    setSettings((current) => prefs ?? current);
    setDigest(today);
    if (ended) setFinished(ended);
    setLoaded(true);
    if (today) {
      void rememberDigest(today);
      void scheduleBriefings(today, { title: (title) => t('matters:brief.notificationTitle', { title }), body: t('matters:brief.notificationBody') });
    }
  }, [base, t, reloadOverview]);

  useEffect(() => {
    const start = (): void => {
      void loadOpen();
    };
    start();
  }, [loadOpen]);

  useEffect(() => onConsentRequired(() => setNeedConsent(true)), []);

  // A5: a briefing notification (or the home card) opens its request
  const routeMatterId = route?.params?.matterId;
  const routeBrief = route?.params?.brief === true;
  const routeOtherTime = route?.params?.otherTime ?? null;
  useEffect(() => {
    if (!routeMatterId) return;
    const open = (): void => {
      setOpenMatterId(routeMatterId);
      setAutoBrief(routeBrief);
      setOtherTime(routeOtherTime);
      // Dec 3 audit: a tapped notification for the request that is already open reads it again
      // (the same id does not mount the page anew)
      setPageRefresh((count) => count + 1);
      setIncoming(null);
      navigation?.setParams?.({ matterId: undefined, brief: undefined, otherTime: undefined });
    };
    open();
  }, [routeMatterId, routeBrief, routeOtherTime, navigation]);

  const agree = (): Promise<void> =>
    run('consent', async () => {
      setSettings(await matterService.giveConsent(MATTER_CONSENT_VERSION, getDeviceTimeZone()));
      setNeedConsent(false);
    });

  const run = useCallback(
    async (kind: Exclude<Busy, null>, action: () => Promise<void>): Promise<void> => {
      setBusy(kind);
      try {
        await action();
      } catch (caught: unknown) {
        Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
      } finally {
        setBusy(null);
      }
    },
    [t],
  );

  // the draft said aloud: its questions, or the read-back and how to confirm it
  const sayDraft = (next: MatterDraftResponse, aloud: boolean): void => {
    if (!aloud) return;
    voice.speak(next.draftHash ? `${next.readBack} ${t('matters:voice.sayYesSend')}` : (next.questions[0] ?? ''));
  };

  const prepare = (text: string = request, source: 'text' | 'voice' = spoken ? 'voice' : 'text'): Promise<void> =>
    run('prepare', async () => {
      const next = await matterService.draft({ text, source, language: base, timeZone: getDeviceTimeZone() });
      setDraft(next);
      setAnswer('');
      setEmailOpen(false);
      setDetailsOpen(false);
      setEditOpen(false);
      sayDraft(next, source === 'voice');
    });

  /**
   * The one box ("What should I do?"): a new request, drafted at once. Only a question ("Did
   * Carlos reply?") or an instruction about a running request ("Pause...", "Move the deadline...",
   * "Tell Carlos...") goes to the assistant first (matterAsk, answered under the box); a proposed
   * change there also offers "No, it is a new request" (client test of December 2).
   */
  const go = (text: string = request, source: 'text' | 'voice' = spoken ? 'voice' : 'text'): void => {
    const words = text.trim();
    if (!words) return;
    const contacts = (openMatters ?? []).flatMap((item) => item.contacts ?? []);
    // Dec 3 audit: while the panel waits for an answer to the assistant's own question ("Which
    // request do you mean?", a question about a change), the words are that answer, never a new
    // request; a dictated question is answered aloud
    if ((openMatters ?? []).length > 0 && (panelAwaiting || asksAboutRequests(words, contacts))) {
      incomingSeq.current += 1;
      setIncoming({ id: incomingSeq.current, text: words, spoken: source === 'voice' });
      setRequest('');
      return;
    }
    void prepare(words, source);
  };

  /** aloud: the answer was dictated (`spoken` is not set yet in the same turn as the dictation). */
  const sendAnswer = (text: string = answer, aloud: boolean = spoken): Promise<void> =>
    run('answer', async () => {
      if (!draft) return;
      const next = await matterService.revise(draft.matterId, text);
      setDraft(next);
      setAnswer('');
      setEditOpen(false);
      sayDraft(next, aloud);
    });

  const sendFromMailbox = (on: boolean): Promise<void> =>
    run('mailbox', async () => {
      if (!draft) return;
      const result = await matterService.sendFrom(draft.matterId, on);
      setMailbox({ available: result.available, connected: result.connected, address: result.address });
      if (result.draft) setDraft(result.draft);
    });

  // "Forward an email": the draft that answers a forwarded email (one model call, nothing sent)
  const openWatch = (item: MatterWatchItem): Promise<void> =>
    run('watch', async () => {
      const result = await matterService.watchDraft(item.watchId, base, getDeviceTimeZone());
      setWatch({ available: result.available, address: result.address, items: result.items });
      if (result.draft) {
        setView('main');
        setDraft(result.draft);
        setAnswer('');
      }
    });

  const dismissWatch = (item: MatterWatchItem): void => {
    Alert.alert(t('matters:watch.dismissTitle'), t('matters:watch.dismissMessage'), [
      { text: t('matters:watch.dismissKeep'), style: 'cancel' },
      {
        text: t('matters:watch.dismissConfirm'),
        style: 'destructive',
        onPress: () =>
          void run('watch', async () => {
            setWatch(await matterService.watchDismiss(item.watchId));
            Toast.show({ type: 'success', text1: t('matters:watch.removed') });
          }),
      },
    ]);
  };

  const confirm = (): Promise<void> =>
    run('confirm', async () => {
      if (!draft?.draftHash) return;
      voice.stopSpeaking();
      const result = await matterService.confirm(draft.matterId, draft.draftHash);
      setDone(doneFor(result));
    });

  /**
   * A finished dictation: the request, an answer to its questions, or a yes to the read-back.
   * `text` is what was typed plus what was said; a yes or no is read from what was said only.
   */
  const heard = (text: string, autoSend: boolean, spokenWords: string = text): void => {
    setSpoken(true);
    if (!draft) {
      setRequest(text);
      if (autoSend) go(text, 'voice');
      return;
    }
    const command = draft.draftHash ? voiceCommand(spokenWords, base) : null;
    // a yes or no to the read-back leaves the box as it was typed
    if (command === 'confirm' && autoSend) {
      setAnswer(typedPart(text, spokenWords));
      void confirm();
      return;
    }
    if (command === 'cancel') {
      setAnswer(typedPart(text, spokenWords));
      voice.stopSpeaking();
      return;
    }
    setAnswer(text);
    if (autoSend) void sendAnswer(text, true);
  };

  const voice = useMatterVoice({
    language: base,
    typed: () => (draft ? answer : request),
    onTranscript: (text) => (draft ? setAnswer(text) : setRequest(text)),
    onFinal: (text, meta) => heard(text, meta.autoSend, meta.spoken),
    onProblem: (problem) => Toast.show({ type: 'info', text1: t(`ai:voice.${problem}`) }),
  });

  // one assistant: a new request said in the floating bubble's chat arrives here to be drafted
  const routeRequest = route?.params?.request?.trim() ?? '';
  useEffect(() => {
    if (!routeRequest) return;
    const start = (): void => {
      navigation?.setParams?.({ request: undefined });
      setRequest(routeRequest);
      void prepare(routeRequest, 'text');
    };
    start();
    // prepare is a new function each render; the words are what matters, once
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeRequest, navigation]);

  const cancel = (): Promise<void> =>
    run('cancel', async () => {
      if (!draft) return;
      await matterService.cancel(draft.matterId);
      setDone({ kind: 'cancelled' });
    });

  const startOver = useCallback((): void => {
    voice.stopSpeaking();
    setDraft(null);
    setDone(null);
    setRequest('');
    setAnswer('');
    setSpoken(false);
    setEditOpen(false);
    setIncoming(null);
    void loadOpen();
    // voice is a new object each render; stopping it is all this needs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadOpen]);

  const closeMatter = useCallback((): void => {
    setOpenMatterId(null);
    setOtherTime(null);
    setAutoBrief(false);
    setPageMenu(false);
    setIncoming(null);
    void loadOpen();
  }, [loadOpen]);

  /** A request opened from the lists: the box's question (if any) is done with. */
  const openMatter = (matterId: string): void => {
    setIncoming(null);
    setOpenMatterId(matterId);
  };

  const openOtherTime = (line: MatterLine): void => {
    setOtherTime(line.book?.id ?? null);
    openMatter(line.matterId);
  };

  const book = async (line: MatterLine): Promise<void> => {
    if (!line.book) return;
    setBusy('book');
    setBooking(line.matterId);
    try {
      const result = await matterService.decide({ matterId: line.matterId, target: 'approval', id: line.book.id, action: 'approve' });
      // Dec 3 audit: "Booked" only when the server booked it (a card decided elsewhere answers its
      // own status; a time that cannot be booked is an error that says why)
      if (result.status === 'approved') Toast.show({ type: 'success', text1: t('matters:simple.booked') });
    } catch (caught: unknown) {
      Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
    } finally {
      // also after a refusal: a time that can no longer be booked must not keep its button
      await loadOpen();
      setBooking(null);
      setBusy(null);
    }
  };

  // Dec 3 audit: a reply that arrived (a server notification about a request) or coming back to
  // the app reads the lists again; an open request reads itself (MatterPage), a draft is left alone
  const listsShown = view === 'main' && openMatterId === null && draft === null && done === null;
  useMatterRefresh(() => {
    if (listsShown) void loadOpen();
  }, enabled);

  // the header: the three dots on a request (the settings gear sits in the box on the main screen)
  const inner = openMatterId !== null || draft !== null || done !== null;
  const showMore = view === 'main' && openMatterId !== null;
  useEffect(() => {
    navigation?.setOptions?.({
      headerRight: showMore ? () => <HeaderIconButton icon="more" label={t('matters:simple.page.menu')} onPress={() => setPageMenu(true)} testID="matters-page-menu-open" /> : undefined,
    });
  }, [navigation, showMore, t]);

  // the back arrow closes a request or a draft first
  useEffect(() => {
    if (!navigation?.addListener || view !== 'main' || !inner) return undefined;
    return navigation.addListener('beforeRemove', (event: BeforeRemove) => {
      if (!isBack(event.data.action)) return;
      event.preventDefault();
      if (openMatterId) closeMatter();
      else startOver();
    });
  }, [navigation, view, inner, openMatterId, closeMatter, startOver]);

  if (!enabled) {
    return (
      <ScreenBody>
        <Banner tone="info" text={t('matters:errors.unavailable')} testID="matters-off" />
      </ScreenBody>
    );
  }

  // nothing until the first load answered: the consent may be needed (and a request from a
  // notification must not start its briefing before it)
  if (!loaded) {
    return (
      <ScreenBody>
        <ActivityIndicator style={styles.loading} testID="matters-loading" />
      </ScreenBody>
    );
  }

  // A5: the consent before first use (the server refuses model calls without it), also when a
  // model call answered consent_required
  if (needConsent || (settings && (!settings.consent || settings.consent.version < settings.consentVersion))) {
    return (
      <ScreenBody>
        <View testID="matters-consent">
          <Card accent="primary" style={styles.hero}>
            <MaterialCommunityIcons name="robot-outline" size={32} color={colors.primary} />
            <Text variant="headlineSmall" style={styles.heroTitle} accessibilityRole="header">
              {t('matters:consent.title')}
            </Text>
            <Text variant="bodyMedium" style={muted}>
              {t('matters:consent.subtitle')}
            </Text>
          </Card>
          {CONSENT_POINTS.map(({ key, icon }) => (
            <View key={key} style={styles.point} testID={`matters-consent-${key}`}>
              <View style={[styles.pointIcon, { backgroundColor: colors.primaryContainer }]}>
                <MaterialCommunityIcons name={icon} size={22} color={colors.onPrimaryContainer} />
              </View>
              <Text variant="bodyMedium" style={styles.grow}>
                {t(`matters:consent.${key}`)}
              </Text>
            </View>
          ))}
          <Text variant="titleSmall" style={styles.question}>
            {t('matters:consent.p4')}
          </Text>
          <MGButton style={styles.action} onPress={() => void agree()} loading={busy === 'consent'} disabled={busy !== null} testID="matters-consent-agree">
            {t('matters:consent.agree')}
          </MGButton>
          <MGButton variant="ghost" onPress={() => navigation?.goBack()} disabled={busy !== null} testID="matters-consent-later">
            {t('matters:consent.later')}
          </MGButton>
        </View>
      </ScreenBody>
    );
  }

  if (openMatterId) {
    return (
      <ScreenBody>
        <MatterPage
          key={openMatterId}
          matterId={openMatterId}
          onBack={closeMatter}
          autoBrief={autoBrief}
          menuOpen={pageMenu}
          onMenuClose={() => setPageMenu(false)}
          onOpenMeeting={navigation?.navigate ? (meetingId) => navigation.navigate?.('MeetingDetails', { meetingId }) : undefined}
          otherTimeCard={otherTime}
          hours={hours}
          refreshToken={pageRefresh}
        />
      </ScreenBody>
    );
  }

  const plan = draft ? summarizePlan(draft.readBack) : null;
  const toName = plan?.to[0] ? firstName(plan.to[0].name) : (draft?.firstEmail?.to[0] ?? null);

  if (done) {
    return (
      <ScreenBody>
        {done.kind === 'sent' ? (
          <View style={[styles.sentBox, { backgroundColor: colors.successContainer }]} testID="matters-sent">
            <MaterialCommunityIcons name="check-circle" size={40} color={colors.onSuccessContainer} />
            <Text variant="headlineSmall" style={{ color: colors.onSuccessContainer }} accessibilityRole="header">
              {toName ? t('matters:simple.sent.title', { name: toName }) : t('matters:simple.sent.titleNoName')}
            </Text>
            <Text variant="bodyLarge" style={{ color: colors.onSuccessContainer }}>
              {t('matters:simple.sent.text')}
            </Text>
          </View>
        ) : null}
        {done.kind === 'cancelled' ? <Banner tone="info" text={t('matters:result.cancelled')} testID="matters-cancelled" /> : null}
        {done.kind === 'not_sent' ? (
          <>
            <Banner tone="warning" text={t('matters:result.notSent')} testID="matters-not-sent" />
            <MGButton style={styles.action} onPress={() => void confirm()} loading={busy === 'confirm'} disabled={busy !== null} testID="matters-retry">
              {t('matters:result.retry')}
            </MGButton>
          </>
        ) : null}
        {done.kind === 'sending' ? (
          <>
            <Banner tone="info" text={t('matters:result.sending')} testID="matters-sending" />
            <MGButton style={styles.action} onPress={() => void confirm()} loading={busy === 'confirm'} disabled={busy !== null} testID="matters-check-again">
              {t('matters:result.checkAgain')}
            </MGButton>
          </>
        ) : null}
        {/* no retry: the email may have gone out, and it is never sent twice. "Your copy shows whether
            it arrived" only with a copy, and not after a 406: then the copy arrives, the contact's does not */}
        {done.kind === 'unknown' ? (
          <Banner
            tone="warning"
            text={t(draft?.firstEmail?.cc.length && !done.inactiveRecipient ? 'matters:result.unknown' : 'matters:result.unknownNoCopy')}
            testID="matters-unknown"
          />
        ) : null}
        <MGButton style={styles.action} onPress={startOver} disabled={busy !== null} testID="matters-new">
          {t(done.kind === 'sent' ? 'matters:simple.sent.done' : 'matters:newMatter')}
        </MGButton>
        {done.kind === 'sent' && draft ? (
          <MGButton
            variant="tonal"
            onPress={() => {
              const id = draft.matterId;
              // Dec 3 audit: the sent words leave the box (Back from the request showed them again)
              voice.stopSpeaking();
              setDraft(null);
              setDone(null);
              setRequest('');
              setAnswer('');
              setSpoken(false);
              openMatter(id);
            }}
            disabled={busy !== null}
            testID="matters-done-open"
          >
            {t('matters:simple.sent.open')}
          </MGButton>
        ) : null}
        {done.kind !== 'cancelled' && done.kind !== 'sent' ? (
          <MGButton variant="ghost" style={styles.action} onPress={() => void cancel()} disabled={busy !== null} testID="matters-cancel">
            {t('matters:cancel')}
          </MGButton>
        ) : null}
      </ScreenBody>
    );
  }

  if (view === 'settings' && settings) {
    // the settings page has its own screen body (Save fixed at the bottom); the daily summary and
    // the forwarding address live here now
    const digestEmpty = digest !== null && digest.needsYou === 0 && Object.values(digest.sections).every((items) => items.length === 0);
    const extras = (
      <>
        {digest ? (
          <Section title={t('matters:simple.settings.today')} testID="matters-digest">
            {/* Dec 3 audit: the same button stops the reading */}
            <MGButton
              variant="tonal"
              size="sm"
              icon={voice.speaking ? 'volume-off' : 'volume-high'}
              style={styles.alignStart}
              onPress={() => (voice.speaking ? voice.stopSpeaking() : voice.speak(digest.spoken))}
              testID="matters-digest-read"
            >
              {t(voice.speaking ? 'matters:voice.stop' : 'matters:digest.read')}
            </MGButton>
            {DIGEST_PARTS.map(({ key, icon }) =>
              digest.sections[key].length > 0 ? (
                <View key={key} style={styles.digestPart} testID={`matters-digest-${key}`}>
                  <View style={styles.partHead}>
                    <MaterialCommunityIcons name={icon} size={18} color={key === 'needsYou' ? colors.error : colors.primary} />
                    <Text variant="labelLarge" style={styles.grow}>
                      {t(`matters:digest.${key}`)}
                    </Text>
                    <Badge tone={key === 'needsYou' ? 'warning' : 'neutral'} label={String(digest.sections[key].length)} />
                  </View>
                  <ListGroup>
                    {digest.sections[key].map((item, index) => (
                      <ListRow
                        key={`${item.matterId ?? 'all'}-${index}`}
                        title={item.title}
                        supporting={item.text}
                        {...(item.matterId
                          ? {
                              trailing: 'chevron' as const,
                              onPress: () => {
                                setView('main');
                                if (item.matterId) openMatter(item.matterId);
                              },
                              accessibilityRole: 'button' as const,
                            }
                          : {})}
                        testID={`matters-digest-${key}-${index}`}
                      />
                    ))}
                  </ListGroup>
                </View>
              ) : null,
            )}
            {digestEmpty ? (
              <View style={styles.partHead}>
                <MaterialCommunityIcons name="check-circle-outline" size={20} color={colors.primary} />
                <Text variant="bodyMedium" style={[styles.grow, muted]}>
                  {t('matters:digest.allClear')}
                </Text>
              </View>
            ) : null}
          </Section>
        ) : null}
        {watch && (watch.available || watch.items.length > 0) ? (
          <Section title={t('matters:simple.settings.forwarding')} testID="matters-watch">
            <Text variant="bodySmall" style={[styles.explainer, muted]} testID="matters-watch-how">
              {watch.available && watch.address ? t('matters:watch.how', { address: watch.address }) : t('matters:watch.notAvailable')}
            </Text>
            {watch.items.length > 0 ? (
              <ListGroup>
                {watch.items.map((item) => (
                  // Dec 3 audit: "Remove" beside the row, not inside it (a button inside an
                  // accessible button cannot be reached with a screen reader on iOS)
                  <View key={item.watchId} style={styles.watchRow}>
                    <ListRow
                      icon="email-arrow-right-outline"
                      title={t('matters:watch.itemTitle', {
                        from: item.fromName ?? item.fromEmail ?? t('matters:watch.unknownSender'),
                        subject: item.subject || t('matters:watch.noSubject'),
                      })}
                      supporting={item.drafted ? t('matters:watch.drafted') : item.preview || undefined}
                      onPress={() => void openWatch(item)}
                      disabled={busy !== null || !watch.available}
                      accessibilityRole="button"
                      style={styles.grow}
                      testID={`matters-watch-${item.watchId}`}
                    />
                    <IconButton
                      icon="close"
                      size={20}
                      onPress={() => dismissWatch(item)}
                      disabled={busy !== null}
                      accessibilityLabel={t('matters:watch.dismiss')}
                      testID={`matters-watch-dismiss-${item.watchId}`}
                    />
                  </View>
                ))}
              </ListGroup>
            ) : null}
          </Section>
        ) : null}
      </>
    );
    return (
      <AssistantSettings
        settings={settings}
        mailbox={mailbox}
        usage={usage}
        language={base}
        onBack={() => {
          setView('main');
          void loadOpen();
        }}
        onSaved={setSettings}
        onMailbox={setMailbox}
        extras={extras}
        navigation={navigation}
      />
    );
  }

  if (!draft) {
    const lines = overview.lines;
    const needs = lines.filter((line) => line.tone === 'need');
    // client feedback: a completed request (its meeting booked) goes to Finished, still running
    // or not; Finished also lists the ended ones (done or cancelled)
    const progress = lines.filter((line) => line.tone !== 'need' && line.tone !== 'done');
    const completed = lines.filter((line) => line.tone === 'done');
    const replyName = firstName((openMatters ?? []).find((item) => item.contacts?.length)?.contacts?.[0]);
    const finishedLines = finished.map((record) =>
      matterLine({
        item: { matterId: record.matterId, title: record.title, status: record.status === 'cancelled' ? 'cancelled' : 'done', pendingApprovals: 0, meeting: null, contacts: record.contacts.map((c) => c.name || c.email) },
        record,
        cards: [],
        language: base,
        t,
      }),
    );
    const finishedAll = [...completed, ...finishedLines];
    return (
      <ScreenBody>
        <Card accent="primary" style={styles.hero} testID="matters-box">
          <View style={styles.heroRow}>
            <Text variant="titleLarge" style={styles.grow} accessibilityRole="header">
              {t('matters:simple.box.title')}
            </Text>
            {settings ? (
              <IconButton
                icon="cog-outline"
                mode="contained-tonal"
                size={20}
                onPress={() => {
                  setIncoming(null);
                  setView('settings');
                }}
                accessibilityLabel={t('matters:home.settings')}
                testID="matters-settings-open"
              />
            ) : null}
          </View>
          {/* Dec 3 audit: a read that failed is not "no requests": the last lists stay, with Try again */}
          {overview.failed ? (
            <Banner tone="warning" text={t('matters:simple.lists.loadFailed')} action={{ label: t('matters:result.retry'), onPress: () => void loadOpen() }} actionPlacement="below" testID="matters-load-failed" />
          ) : null}
          {usage?.today.capReached ? <Banner tone="warning" text={t('matters:usage.capReached')} testID="matters-usage-cap" /> : null}
          <TextInput
            mode="outlined"
            outlineStyle={{ borderRadius: radii.md }}
            placeholder={t('matters:simple.box.placeholder')}
            accessibilityLabel={t('matters:simple.box.title')}
            value={request}
            onChangeText={setRequest}
            multiline
            // Dec 3: the same space above and below the text, and the cursor clear of the border
            // (numberOfLines kept an empty third line under the two-line hint)
            contentStyle={styles.requestText}
            maxLength={2000}
            testID="matters-request"
          />
          <View style={styles.goRow}>
            <IconButton
              icon={voice.listening ? 'stop' : 'microphone'}
              mode="contained-tonal"
              size={24}
              onPress={voice.toggleMic}
              disabled={busy !== null}
              accessibilityLabel={t(voice.listening ? 'matters:simple.box.stop' : 'matters:simple.box.speak')}
              testID="matters-mic"
            />
            {/* not while the panel under the box is asking: two answers would write into the same text */}
            <MGButton icon="send" style={styles.grow} onPress={() => go()} loading={busy === 'prepare'} disabled={busy !== null || panelBusy || request.trim().length === 0} testID="matters-prepare">
              {t('matters:simple.box.go')}
            </MGButton>
            {voice.speaking ? (
              <IconButton icon="volume-off" mode="contained-tonal" size={24} onPress={voice.stopSpeaking} accessibilityLabel={t('matters:voice.stop')} testID="matters-stop-speaking" />
            ) : null}
          </View>
          <View style={styles.chips}>
            {EXAMPLES.map(({ key, icon }) => (
              <Chip key={key} icon={icon} mode="outlined" compact onPress={() => setRequest(t(`matters:simple.chips.${key}Text`))} testID={`matters-example-${key}`}>
                {t(`matters:simple.chips.${key}`)}
              </Chip>
            ))}
            {replyName ? (
              <Chip
                icon="magnify"
                mode="outlined"
                compact
                onPress={() => go(t('matters:simple.chips.didReply', { name: replyName }), 'text')}
                disabled={busy !== null || panelBusy}
                testID="matters-example-did-reply"
              >
                {t('matters:simple.chips.didReply', { name: replyName })}
              </Chip>
            ) : null}
          </View>
          {openMatters && openMatters.length > 0 ? (
            <AskPanel
              hideInput
              autoNewMatter
              offerNewRequest
              incoming={incoming}
              onIncomingTaken={(id) => setIncoming((current) => (current?.id === id ? null : current))}
              onAwaiting={setPanelAwaiting}
              onBusy={setPanelBusy}
              // a question that could not be sent comes back to the box (the panel shows the error)
              onFailed={(text) => setRequest((current) => (current.trim() ? current : text))}
              onOther={(text) => navigation?.navigate?.('AIChat', { prefill: text })}
              onChanged={() => void loadOpen()}
              onNewMatter={(text) => {
                setRequest(text);
                void prepare(text, 'text');
              }}
              testID="matters-ask"
            />
          ) : null}
        </Card>

        {needs.length > 0 ? (
          <View style={styles.list} testID="matters-needs-you">
            <Text variant="labelLarge" style={[styles.listTitle, { color: colors.error }]}>
              {`${t('matters:simple.lists.needsYou').toUpperCase()}  ${needs.length}`}
            </Text>
            <Card style={styles.listCard}>
              {needs.map((line, index) => (
                <RequestLine key={line.matterId} line={line} onOpen={openMatter} onBook={(target) => void book(target)} onOther={openOtherTime} busy={booking === line.matterId} divider={index > 0} testID={`matters-open-${line.matterId}`} />
              ))}
            </Card>
          </View>
        ) : null}

        {progress.length > 0 ? (
          <View style={styles.list} testID="matters-open-list">
            <Text variant="labelLarge" style={[styles.listTitle, muted]}>
              {`${t('matters:simple.lists.inProgress').toUpperCase()}  ${progress.length}`}
            </Text>
            <Card style={styles.listCard}>
              {progress.map((line, index) => (
                <RequestLine key={line.matterId} line={line} onOpen={openMatter} onBook={(target) => void book(target)} onOther={openOtherTime} busy={booking === line.matterId} divider={index > 0} testID={`matters-open-${line.matterId}`} />
              ))}
            </Card>
          </View>
        ) : null}

        {finishedAll.length === 0 && needs.length === 0 && progress.length === 0 && !overview.failed ? (
          <Text variant="bodyMedium" style={[styles.empty, muted]} testID="matters-empty">
            {t('matters:simple.lists.empty')}
          </Text>
        ) : null}

        {finishedAll.length > 0 ? (
          <View style={styles.list} testID="matters-finished">
            <Pressable
              onPress={() => setFinishedOpen((open) => !open)}
              style={({ pressed }) => [styles.fold, { borderColor: colors.outlineVariant }, pressed && styles.pressed]}
              accessibilityRole="button"
              accessibilityState={{ expanded: finishedOpen }}
              testID="matters-finished-toggle"
            >
              <Text variant="titleSmall" style={[styles.grow, muted]}>
                {t('matters:simple.lists.finished', { count: finishedAll.length })}
              </Text>
              <MaterialCommunityIcons name={finishedOpen ? 'chevron-up' : 'chevron-down'} size={22} color={colors.onSurfaceVariant} />
            </Pressable>
            {finishedOpen ? (
              <Card style={styles.listCard}>
                {finishedAll.map((line, index) => (
                  <RequestLine key={line.matterId} line={line} onOpen={openMatter} divider={index > 0} testID={`matters-finished-${line.matterId}`} />
                ))}
              </Card>
            ) : null}
          </View>
        ) : null}
      </ScreenBody>
    );
  }

  const micSmall = (
    <IconButton
      icon={voice.listening ? 'stop' : 'microphone'}
      mode="contained-tonal"
      size={20}
      onPress={voice.toggleMic}
      disabled={busy !== null}
      accessibilityLabel={t(voice.listening ? 'matters:simple.box.stop' : 'matters:simple.box.speak')}
      testID="matters-mic"
    />
  );
  const stopSmall = voice.speaking ? (
    <IconButton icon="volume-off" mode="contained-tonal" size={20} onPress={voice.stopSpeaking} accessibilityLabel={t('matters:voice.stop')} testID="matters-stop-speaking" />
  ) : null;

  const answerBox = (label: string, button: string, testID: string, filled: boolean): ReactElement => (
    <>
      <TextInput mode="outlined" label={label} value={answer} onChangeText={setAnswer} multiline maxLength={1000} testID={`${testID}-input`} />
      <MGButton
        variant={filled ? 'filled' : 'tonal'}
        style={styles.action}
        onPress={() => void sendAnswer()}
        loading={busy === 'answer'}
        disabled={busy !== null || answer.trim().length === 0}
        testID={testID}
      >
        {button}
      </MGButton>
    </>
  );

  const cancelLink = (
    <MGButton variant="ghost" onPress={() => void cancel()} disabled={busy !== null} testID="matters-cancel">
      {t('matters:simple.check.cancel')}
    </MGButton>
  );

  const forwarded = draft.forwarded ? (
    <Section title={t('matters:watch.theirEmail')} testID="matters-forwarded">
      <Text variant="bodySmall" style={muted}>
        {t('matters:email.from', {
          value: draft.forwarded.fromEmail
            ? `${draft.forwarded.fromName ? `${draft.forwarded.fromName} ` : ''}<${draft.forwarded.fromEmail}>`
            : (draft.forwarded.fromName ?? t('matters:watch.unknownSender')),
        })}
      </Text>
      <Text variant="bodyMedium" style={styles.subject}>
        {t('matters:email.subject', { value: draft.forwarded.subject || t('matters:watch.noSubject') })}
      </Text>
      <Text variant="bodyMedium" selectable>
        {draft.forwarded.text}
      </Text>
    </Section>
  ) : null;

  // ---- the missing details, one question at a time ----
  if (draft.questions.length > 0 || !draft.firstEmail || !draft.draftHash) {
    const question = draft.questions[0] ?? '';
    return (
      <ScreenBody>
        <View style={styles.titleRow}>
          <Text variant="titleMedium" style={styles.grow} testID="matters-title">
            {draft.title}
          </Text>
          {micSmall}
          {stopSmall}
        </View>
        {forwarded}
        {draft.questions.length > 0 ? (
          <Card accent="primary" style={styles.hero} testID="matters-questions">
            <Text variant="labelLarge" style={muted}>
              {draft.questions.length > 1 ? t('matters:simple.check.question', { n: 1, total: draft.questions.length }) : t('matters:simple.check.oneDetail')}
            </Text>
            <Text variant="titleMedium" style={styles.line} testID="matters-question">
              {question}
            </Text>
            {asksEndDate(question) ? (
              <View style={styles.chips}>
                {END_DATE_ANSWERS.map((key) => (
                  <Chip key={key} mode="outlined" compact onPress={() => void sendAnswer(t(`matters:simple.check.quick.${key}Text`))} disabled={busy !== null} testID={`matters-quick-${key}`}>
                    {t(`matters:simple.check.quick.${key}`)}
                  </Chip>
                ))}
              </View>
            ) : null}
            {answerBox(t('matters:questions.answerLabel'), t('matters:simple.box.go'), 'matters-answer', true)}
          </Card>
        ) : null}
        {cancelLink}
      </ScreenBody>
    );
  }

  // ---- Check and send ----
  const email = draft.firstEmail;
  const followUp = plan?.followUp;
  const preview = email.text.replace(/\s+/g, ' ').trim();
  const summaryRow = (icon: IconName, label: string, value: string, note: string | null, testID: string, last = false): ReactElement => (
    <View style={[styles.sumRow, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.outlineVariant }]} testID={testID}>
      <MaterialCommunityIcons name={icon} size={22} color={colors.onSurfaceVariant} />
      <View style={styles.grow}>
        <Text variant="labelMedium" style={muted}>
          {label}
        </Text>
        <Text variant="titleMedium">{value}</Text>
        {note ? (
          <Text variant="bodySmall" style={muted}>
            {note}
          </Text>
        ) : null}
      </View>
    </View>
  );
  // Dec 3 audit: an exact time plus wider days reads "the time, or another free time until <end>"
  const when = plan?.meeting?.when ? planWhen(plan.meeting.when) : null;
  const meetingWhen = when ? (when.until ? t('matters:simple.check.meetingOr', { times: when.times, until: when.until }) : when.times) : t('matters:simple.check.meetingAny');
  const meetingValue = plan?.meeting ? [meetingWhen, plan.meeting.minutes ? t('matters:simple.check.minutes', { count: plan.meeting.minutes }) : null].filter(Boolean).join(' · ') : null;
  const followValue =
    followUp === 'none'
      ? t('matters:simple.check.noReminders')
      : followUp
        ? followUp.every === 1
          ? t('matters:simple.check.remindersDaily', { max: followUp.max })
          : t('matters:simple.check.reminders', { every: followUp.every, max: followUp.max })
        : null;
  const safety = [t('matters:simple.check.safety'), plan?.copy === 'cc' ? t('matters:simple.check.copyCc') : plan?.copy === 'summary' ? t('matters:simple.check.copySummary') : null].filter(Boolean).join(' ');

  return (
    <ScreenBody>
      <View style={styles.titleRow}>
        <Text variant="labelLarge" style={[styles.grow, muted]}>
          {t('matters:simple.check.title')}
        </Text>
        {micSmall}
        {stopSmall}
      </View>
      <Text variant="headlineSmall" style={styles.title} accessibilityRole="header" testID="matters-title">
        {draft.title}
      </Text>
      {forwarded}

      <Card variant="outlined" style={styles.sumCard} testID="matters-readback">
        {/* client feedback: who receives it, with the address, before confirming */}
        {summaryRow(
          'account-outline',
          t('matters:simple.check.to'),
          plan && plan.to.length ? plan.to.map((contact) => contact.name).join(', ') : email.to.join(', '),
          plan && plan.to.length ? plan.to.map((contact) => contact.email).join(', ') : null,
          'matters-check-to',
          !meetingValue && !followValue && !mailbox?.connected,
        )}
        {meetingValue && plan?.meeting
          ? summaryRow('calendar-clock', t('matters:simple.check.meeting'), meetingValue, t(plan.meeting.autoBook ? 'matters:simple.check.autoBook' : 'matters:simple.check.askBook'), 'matters-check-meeting', !followValue && !mailbox?.connected)
          : null}
        {followValue
          ? summaryRow('email-sync-outline', t('matters:simple.check.noAnswer'), followValue, plan?.until ? t('matters:simple.check.until', { value: plan.until }) : null, 'matters-check-follow-up', !mailbox?.connected)
          : null}
        {mailbox?.connected ? (
          <ListRow
            icon="microsoft-outlook"
            title={t('matters:mailbox.sendFromMine')}
            supporting={draft.sendFrom === 'mailbox' ? (mailbox.address ?? '') : t('matters:mailbox.sendFromAssistant')}
            trailing={<Switch value={draft.sendFrom === 'mailbox'} onValueChange={(on) => void sendFromMailbox(on)} disabled={busy !== null} accessibilityLabel={t('matters:mailbox.sendFromMine')} testID="matters-send-from" />}
            testID="matters-send-from-row"
          />
        ) : null}
      </Card>

      <Card variant="outlined" style={styles.sumCard} testID="matters-email">
        <View style={styles.sumRow}>
          <MaterialCommunityIcons name="email-outline" size={22} color={colors.onSurfaceVariant} />
          <View style={styles.grow}>
            <Text variant="labelMedium" style={muted}>
              {plan?.emailLanguage ? t('matters:simple.check.emailIn', { language: plan.emailLanguage }) : t('matters:simple.check.email')}
            </Text>
            {emailOpen ? (
              <View testID="matters-email-full">
                <Text variant="bodySmall" style={muted}>
                  {t('matters:email.from', { value: email.from })}
                </Text>
                <Text variant="bodySmall" style={muted}>
                  {t('matters:email.to', { value: email.to.join(', ') })}
                </Text>
                {email.cc.length ? (
                  <Text variant="bodySmall" style={muted}>
                    {t('matters:email.cc', { value: email.cc.join(', ') })}
                  </Text>
                ) : null}
                <Text variant="bodyMedium" style={styles.subject}>
                  {t('matters:email.subject', { value: email.subject })}
                </Text>
                <Text variant="bodyMedium" selectable>
                  {email.text}
                </Text>
              </View>
            ) : (
              <Text variant="bodyMedium" numberOfLines={3} testID="matters-email-preview">
                {`"${preview}"`}
              </Text>
            )}
          </View>
        </View>
        <Pressable
          onPress={() => setEmailOpen((open) => !open)}
          style={({ pressed }) => [styles.foldRow, { borderTopColor: colors.outlineVariant }, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityState={{ expanded: emailOpen }}
          testID="matters-email-toggle"
        >
          <Text variant="labelLarge" style={[styles.grow, { color: colors.primary }]}>
            {t(emailOpen ? 'matters:simple.check.hideEmail' : 'matters:simple.check.showEmail')}
          </Text>
          <MaterialCommunityIcons name={emailOpen ? 'chevron-up' : 'chevron-down'} size={22} color={colors.primary} />
        </Pressable>
      </Card>

      <View style={styles.safety} testID="matters-safety">
        <MaterialCommunityIcons name="shield-check-outline" size={18} color={colors.success} />
        <Text variant="bodySmall" style={[styles.grow, muted]}>
          {safety}
        </Text>
      </View>

      <MGButton icon="send" onPress={() => void confirm()} loading={busy === 'confirm'} disabled={busy !== null} contentStyle={styles.sendContent} testID="matters-confirm">
        {t('matters:simple.check.send')}
      </MGButton>
      <View style={styles.links}>
        <MGButton variant="ghost" icon="pencil" onPress={() => setEditOpen((open) => !open)} disabled={busy !== null} testID="matters-edit">
          {t('matters:simple.check.edit')}
        </MGButton>
        {cancelLink}
      </View>
      {editOpen ? <View style={styles.change}>{answerBox(t('matters:change.label'), t('matters:change.send'), 'matters-change', false)}</View> : null}

      <Pressable
        onPress={() => setDetailsOpen((open) => !open)}
        style={({ pressed }) => [styles.detailsLink, pressed && styles.pressed]}
        accessibilityRole="button"
        accessibilityState={{ expanded: detailsOpen }}
        testID="matters-details-toggle"
      >
        <Text variant="labelMedium" style={muted}>
          {t(detailsOpen ? 'matters:simple.check.hideDetails' : 'matters:simple.check.details')}
        </Text>
      </Pressable>
      {detailsOpen ? (
        <Text variant="bodySmall" style={[muted, styles.details]} selectable testID="matters-readback-full">
          {draft.readBack}
        </Text>
      ) : null}
    </ScreenBody>
  );
}

const styles = StyleSheet.create({
  requestText: { paddingTop: 14, paddingBottom: 14 },
  explainer: { marginBottom: spacing.lg },
  title: { marginBottom: spacing.md },
  titleRow: { flexDirection: 'row', alignItems: 'center', columnGap: spacing.xs, marginBottom: spacing.xs },
  line: { marginBottom: spacing.sm },
  subject: { marginTop: spacing.sm, marginBottom: spacing.sm },
  action: { marginTop: spacing.md, marginBottom: spacing.md },
  alignStart: { alignSelf: 'flex-start', marginBottom: spacing.sm },
  change: { marginTop: spacing.sm },
  digestPart: { marginTop: spacing.md },
  grow: { flex: 1 },
  hero: { marginBottom: spacing.lg, padding: spacing.lg, rowGap: spacing.sm },
  heroRow: { flexDirection: 'row', alignItems: 'center', columnGap: spacing.md },
  goRow: { flexDirection: 'row', alignItems: 'center', columnGap: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  loading: { marginTop: spacing.xl },
  heroTitle: { marginTop: spacing.sm },
  list: { marginBottom: spacing.lg },
  listTitle: { letterSpacing: 1.5, marginBottom: spacing.sm },
  listCard: { padding: 0, overflow: 'hidden' },
  empty: { marginBottom: spacing.lg },
  fold: { flexDirection: 'row', alignItems: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: radii.lg, paddingHorizontal: spacing.md, paddingVertical: spacing.md, marginBottom: spacing.sm },
  pressed: { opacity: 0.7 },
  partHead: { flexDirection: 'row', alignItems: 'center', columnGap: spacing.sm, marginBottom: spacing.sm, marginTop: spacing.sm },
  point: { flexDirection: 'row', alignItems: 'flex-start', columnGap: spacing.md, marginBottom: spacing.lg },
  pointIcon: { width: 40, height: 40, borderRadius: radii.md, alignItems: 'center', justifyContent: 'center' },
  question: { marginTop: spacing.sm },
  sumCard: { padding: 0, overflow: 'hidden', marginBottom: spacing.md },
  sumRow: { flexDirection: 'row', alignItems: 'flex-start', columnGap: spacing.md, padding: spacing.md },
  foldRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.md, borderTopWidth: StyleSheet.hairlineWidth },
  safety: { flexDirection: 'row', alignItems: 'flex-start', columnGap: spacing.sm, marginBottom: spacing.lg },
  sendContent: { paddingVertical: spacing.xs },
  links: { flexDirection: 'row', justifyContent: 'center', columnGap: spacing.md, marginTop: spacing.sm },
  detailsLink: { alignSelf: 'center', justifyContent: 'center', minHeight: 44, paddingVertical: spacing.sm, paddingHorizontal: spacing.md },
  watchRow: { flexDirection: 'row', alignItems: 'center' },
  details: { marginBottom: spacing.lg },
  sentBox: { borderRadius: radii.xl, padding: spacing.xl, rowGap: spacing.sm, alignItems: 'flex-start', marginBottom: spacing.md },
});
