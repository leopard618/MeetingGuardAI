/**
 * Ask the assistant about the matters, by voice or text (A3; docs/v1/ARCHITECTURE.md section 36).
 * On the matters screen it covers every open matter; on a matter page (matterId) that matter.
 *
 * - The words go to matterAsk. A status answer is shown and, when the question was spoken, said
 *   aloud (interruptible: a tap on Stop, or simply talking over it; useMatterVoice.ts).
 * - An action (pause, resume, cancel, change, a new matter) is NEVER done by the server: the panel
 *   shows the server's confirmation question with Yes and Not now, and a spoken "yes" or "no"
 *   (assistant/voiceModel.ts voiceCommand: whole short answers only) works the same way.
 * - A change is drafted (matterChange), its read-back shown and said, and applied only on the
 *   owner's yes with its hash. A3 feedback: when the applied change touches what the contact was told
 *   (letThemKnow), the panel asks "Let them know?"; yes writes the email card (matterMessage).
 * - A3 feedback: move_meeting reads the new time (matterMove with the words) and shows it; only "Move it"
 *   (or a spoken yes) moves the meeting. message writes the email card (matterMessage). Every email
 *   is a card the owner sends on the matter page.
 * - Dec 3 audit: when the assistant asks something back ("Which request do you mean?", "What should
 *   I tell them?", "Which day and time?", a question about a change), the next words are the ANSWER
 *   to it (submit), never a fresh question or a new request. The screen with its own box is told
 *   (onAwaiting) so its Continue sends the words here, and takes them back when a call fails.
 * Every string lives in the "matters" namespace (EN + ES). Nothing typed or said is logged.
 */
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { StyleSheet, View } from 'react-native';
import { Switch, Text, TextInput } from 'react-native-paper';
import Toast from 'react-native-toast-message';

import { MGButton } from '../../components/ui';
import type { MatterAskResponse, MatterDraftResponse, MatterSlot } from '../../core/aiContract';
import { toAppError } from '../../core/errors';
import { getDeviceTimeZone } from '../../core/time';
import { toBaseLanguage } from '../../core/types';
import { useLanguage, useT } from '../../i18n';
import { matterService } from '../../services/matters';
import { spacing, useAppTheme } from '../../theme';
import { voiceCommand } from '../assistant/voiceModel';
import { isStreamUnavailable, matterErrorKey } from './matterErrors';
import { formatWhen } from './matterFormat';
import { isActionIntent, typedPart } from './matterVoice';
import { useMatterVoice } from './useMatterVoice';

export interface AskPanelProps {
  /** The matter page it sits on; absent on the matters screen. */
  matterId?: string;
  /** Something changed (paused, resumed, cancelled, changed): reload. */
  onChanged(): void;
  /** The words are a new matter: the screen drafts it. */
  onNewMatter?(text: string): void;
  /** A3 feedback: the contact's name, for "Let them know?" (on a matter page). */
  contactName?: string | undefined;
  /** A5: on a matter page opened from a briefing notification, the briefing starts at once. */
  autoBrief?: boolean;
  /**
   * The simple assistant screen: a question typed in its one box. Each new id asks it here (the
   * answer, and any yes or no it needs, show in this panel); spoken: it was dictated, so the
   * answer is said aloud. Taken once: onIncomingTaken lets the screen clear it, so a panel that
   * mounts again never asks an old question a second time (Dec 3 audit).
   */
  incoming?: { id: number; text: string; spoken?: boolean } | null;
  onIncomingTaken?(id: number): void;
  /** The panel waits for an answer to the assistant's own question (true) or no longer does. */
  onAwaiting?(waiting: boolean): void;
  /** A call is running (true) or finished: the screen's own buttons wait meanwhile. */
  onBusy?(busy: boolean): void;
  /** The briefing of a page opened from a notification started (it starts once per page). */
  onAutoBriefed?(): void;
  /** The screen has its own box: only the answers show here. */
  hideInput?: boolean;
  /** Words that are a new request go straight to onNewMatter (drafting sends nothing: the check comes next). */
  autoNewMatter?: boolean;
  /** One assistant (client feedback): words that are not about the requests (intent other). */
  onOther?(text: string): void;
  /** A question or answer that could not be sent (offline, a limit): the error shows, and the caller takes the words back. */
  onFailed?(text: string): void;
  /** The screen's box or the chat: an action on a running request also offers "No, it is a new request". */
  offerNewRequest?: boolean;
  testID?: string;
}

type Busy = 'ask' | 'act' | 'confirmChange' | 'move' | 'letThemKnow' | 'brief' | null;

/** The assistant's own question that the next words answer (a change's questions are in `change`). */
type Pending = { kind: 'which' } | { kind: 'message'; matterId: string; title: string | null } | { kind: 'move'; matterId: string } | null;

export function AskPanel({
  matterId,
  onChanged,
  onNewMatter,
  contactName,
  autoBrief = false,
  incoming = null,
  onIncomingTaken,
  onAwaiting,
  onBusy,
  onAutoBriefed,
  hideInput = false,
  autoNewMatter = false,
  onOther,
  onFailed,
  offerNewRequest = false,
  testID = 'matters-ask',
}: AskPanelProps): ReactElement {
  const t = useT();
  const { language: appLanguage } = useLanguage();
  const language = toBaseLanguage(appLanguage); // M12: the executive assistant stays en/es
  const { colors } = useAppTheme();
  const [question, setQuestion] = useState('');
  const [asked, setAsked] = useState('');
  const [reply, setReply] = useState<MatterAskResponse | null>(null);
  const [change, setChange] = useState<MatterDraftResponse | null>(null);
  /** A3 feedback: the owner's words of the change being drafted (for "Let them know?"). */
  const [changeWords, setChangeWords] = useState('');
  const [move, setMove] = useState<{ matterId: string; slot: MatterSlot; free: boolean } | null>(null);
  const [letThem, setLetThem] = useState<{ matterId: string; words: string } | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [natural, setNatural] = useState(false);
  const [spokenMode, setSpokenMode] = useState(false);
  /** A5: the answer while it is being written (streamed). */
  const [live, setLive] = useState('');

  const showError = (caught: unknown): void => {
    Toast.show({ type: 'error', text1: t(matterErrorKey(toAppError(caught))) });
  };

  // the screen's callbacks are new functions each render: the effects below read the latest ones
  const callbacks = useRef({ onAwaiting, onBusy, onIncomingTaken, onAutoBriefed });
  useEffect(() => {
    callbacks.current = { onAwaiting, onBusy, onIncomingTaken, onAutoBriefed };
  });
  const waiting = (change !== null && !change.draftHash) || pending !== null;
  useEffect(() => {
    callbacks.current.onAwaiting?.(waiting);
  }, [waiting]);
  const working = busy !== null;
  useEffect(() => {
    callbacks.current.onBusy?.(working);
  }, [working]);
  useEffect(
    () => () => {
      callbacks.current.onAwaiting?.(false);
      callbacks.current.onBusy?.(false);
    },
    [],
  );

  const voice = useMatterVoice({
    language,
    typed: () => question,
    onTranscript: (text) => setQuestion(text),
    onFinal: (text, meta) => void heard(text, meta.autoSend, meta.spoken),
    onProblem: (problem) => Toast.show({ type: 'info', text1: t(`ai:voice.${problem}`) }),
    onNaturalFailed: () => Toast.show({ type: 'info', text1: t('matters:voice.naturalFailed') }),
  });

  const say = (text: string, spoken: boolean): void => {
    if (spoken) voice.speak(text, { natural, ...(matterId ? { matterId } : {}) });
  };

  /** `typed`: the owner's own last words (given back when the call fails), when `text` adds to them. */
  const ask = async (text: string, spoken: boolean, typed: string = text): Promise<void> => {
    const words = text.trim();
    if (!words) return;
    setBusy('ask');
    setSpokenMode(spoken);
    setChange(null);
    setMove(null);
    setLetThem(null);
    setPending(null);
    // A5: the answer streams and the device voice starts at the first sentence (the natural voice,
    // demo only, still waits for the whole answer)
    const streaming = spoken && !natural ? voice.speakStream() : null;
    setLive('');
    try {
      let answer: MatterAskResponse;
      try {
        answer = (
          await matterService.streamAsk({ text: words, language, timeZone: getDeviceTimeZone(), ...(matterId ? { matterId } : {}) }, (piece) => {
            setLive((current) => current + piece);
            streaming?.push(piece);
          })
        ).ask;
      } catch (caught: unknown) {
        // a stream that could not start: the same question, answered whole
        if (!isStreamUnavailable(caught)) throw caught;
        answer = await matterService.ask({ text: words, language, ...(matterId ? { matterId } : {}) });
      }
      setQuestion('');
      if (answer.intent === 'other') {
        streaming?.cancel();
        setReply(null);
        if (onOther) onOther(words);
        else setReply({ ...answer, answer: t('matters:simple.chat.other') });
        return;
      }
      if (autoNewMatter && answer.intent === 'new_matter') {
        streaming?.cancel();
        setReply(null);
        // the owner's own words only (an answer to "which request?" may turn out to be a new one)
        onNewMatter?.(typed.trim());
        return;
      }
      setReply(answer);
      setAsked(words);
      // "Which request do you mean?": the next words name it (they are added to this question)
      if (answer.intent === 'unclear') setPending({ kind: 'which' });
      const toSay = isActionIntent(answer.intent) ? `${answer.answer} ${t('matters:voice.sayYes')}` : answer.answer;
      if (streaming) streaming.finish(toSay);
      else say(toSay, spoken);
    } catch (caught: unknown) {
      streaming?.cancel();
      showError(caught);
      onFailed?.(typed.trim());
    } finally {
      setLive('');
      setBusy(null);
    }
  };

  /** A5: "Brief me" on a matter page: the briefing streams and is spoken as it arrives. */
  const brief = async (): Promise<void> => {
    if (!matterId) return;
    setBusy('brief');
    setChange(null);
    setMove(null);
    setLetThem(null);
    setReply(null);
    setLive('');
    const streaming = natural ? null : voice.speakStream();
    try {
      const briefing = await matterService.streamBriefing({ language, matterId, timeZone: getDeviceTimeZone() }, (piece) => {
        setLive((current) => current + piece);
        streaming?.push(piece);
      });
      setReply({ intent: 'briefing', matterId, title: briefing.title, answer: briefing.text });
      if (streaming) streaming.finish(briefing.text);
      else say(briefing.text, true);
    } catch (caught: unknown) {
      streaming?.cancel();
      showError(caught);
    } finally {
      setLive('');
      setBusy(null);
    }
  };

  // opened from a briefing notification: once (the page is told, so a panel that is closed and
  // opened again does not start a second, billed briefing)
  const [autoBriefed, setAutoBriefed] = useState(false);
  useEffect(() => {
    if (!autoBrief || autoBriefed || !matterId) return;
    const start = (): void => {
      setAutoBriefed(true);
      callbacks.current.onAutoBriefed?.();
      void brief();
    };
    start();
  });

  const act = async (): Promise<void> => {
    if (!reply) return;
    voice.stopSpeaking();
    if (reply.intent === 'new_matter') {
      setReply(null);
      onNewMatter?.(asked);
      return;
    }
    if (!reply.matterId) return;
    const id = reply.matterId;
    setBusy('act');
    try {
      if (reply.intent === 'pause' || reply.intent === 'resume') {
        await matterService.setStatus(id, reply.intent);
        Toast.show({ type: 'success', text1: t(`matters:ask.done.${reply.intent}`) });
        setReply(null);
        onChanged();
      } else if (reply.intent === 'cancel') {
        await matterService.cancel(id);
        Toast.show({ type: 'success', text1: t('matters:ask.done.cancel') });
        setReply(null);
        onChanged();
      } else if (reply.intent === 'change') {
        const drafted = await matterService.change(id, asked);
        setReply(null);
        setChange(drafted);
        setChangeWords(asked);
        say(drafted.draftHash ? `${drafted.readBack} ${t('matters:voice.sayYesChange')}` : drafted.questions.join(' '), spokenMode);
      } else if (reply.intent === 'move_meeting') {
        const read = await matterService.readNewTime(id, asked);
        if (read.slot) {
          setReply(null);
          setMove({ matterId: id, slot: read.slot, free: read.free });
          say(`${t('matters:move.newTime', { value: formatWhen(read.slot.start, language) })}. ${t(read.free ? 'matters:move.free' : 'matters:move.busy')} ${t('matters:voice.sayYesMove')}`, spokenMode);
        } else {
          setReply({ ...reply, intent: 'status', answer: read.question ?? '' });
          setPending({ kind: 'move', matterId: id });
          say(read.question ?? '', spokenMode);
        }
      } else if (reply.intent === 'message') {
        await writeToThem(id, asked, reply.title);
      }
    } catch (caught: unknown) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  };

  /** A3 feedback: the owner's words become an email card (or a question back, answered next). */
  const writeToThem = async (id: string, words: string, title: string | null): Promise<void> => {
    const written = await matterService.message(id, words);
    if (written.id) {
      setReply(null);
      setPending(null);
      Toast.show({ type: 'success', text1: t('matters:contact.written') });
      say(t('matters:contact.written'), spokenMode);
      onChanged();
    } else {
      setReply({ intent: 'status', matterId: id, title, answer: written.question ?? '' });
      setPending({ kind: 'message', matterId: id, title });
      say(written.question ?? '', spokenMode);
    }
  };

  /** The answer to "What should I tell them?": the email card is written from it. */
  const answerMessage = async (target: { matterId: string; title: string | null }, words: string): Promise<void> => {
    setBusy('act');
    try {
      await writeToThem(target.matterId, words, target.title);
      setQuestion('');
    } catch (caught: unknown) {
      showError(caught);
      onFailed?.(words);
    } finally {
      setBusy(null);
    }
  };

  /** The answer to "Which day and time?": the new time is read from it and shown; nothing moves yet. */
  const answerMove = async (id: string, words: string): Promise<void> => {
    setBusy('act');
    try {
      const read = await matterService.readNewTime(id, words);
      setQuestion('');
      if (read.slot) {
        setReply(null);
        setPending(null);
        setMove({ matterId: id, slot: read.slot, free: read.free });
        say(`${t('matters:move.newTime', { value: formatWhen(read.slot.start, language) })}. ${t(read.free ? 'matters:move.free' : 'matters:move.busy')} ${t('matters:voice.sayYesMove')}`, spokenMode);
      } else {
        setReply({ intent: 'status', matterId: id, title: null, answer: read.question ?? '' });
        setPending({ kind: 'move', matterId: id });
        say(read.question ?? '', spokenMode);
      }
    } catch (caught: unknown) {
      showError(caught);
      onFailed?.(words);
    } finally {
      setBusy(null);
    }
  };

  const confirmMove = async (): Promise<void> => {
    if (!move) return;
    voice.stopSpeaking();
    setBusy('move');
    try {
      const moved = await matterService.moveMeeting(move.matterId, move.slot.start);
      setMove(null);
      if (moved.moved) {
        Toast.show({ type: 'success', text1: t('matters:move.moved') });
        onChanged();
      } else if (moved.question) {
        setReply({ intent: 'status', matterId: move.matterId, title: null, answer: moved.question });
        setPending({ kind: 'move', matterId: move.matterId });
      }
    } catch (caught: unknown) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  };

  const letThemKnow = async (): Promise<void> => {
    if (!letThem) return;
    voice.stopSpeaking();
    setBusy('letThemKnow');
    try {
      const target = letThem;
      setLetThem(null);
      await writeToThem(target.matterId, `${t('matters:letThemKnow.instruction')} ${target.words}`, null);
    } catch (caught: unknown) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  };

  const confirmChange = async (): Promise<void> => {
    if (!change?.draftHash) return;
    voice.stopSpeaking();
    setBusy('confirmChange');
    try {
      const applied = await matterService.confirmChange(change.matterId, change.draftHash);
      Toast.show({ type: 'success', text1: t('matters:ask.done.change') });
      setChange(null);
      if (applied.letThemKnow) {
        setLetThem({ matterId: change.matterId, words: changeWords });
        say(t('matters:letThemKnow.question', { name: contactName ?? t('matters:contact.someone') }), spokenMode);
      }
      onChanged();
    } catch (caught: unknown) {
      showError(caught);
    } finally {
      setBusy(null);
    }
  };

  const answerChange = async (text: string): Promise<void> => {
    if (!change) return;
    setBusy('act');
    try {
      const drafted = await matterService.change(change.matterId, text);
      setChange(drafted);
      setChangeWords((before) => `${before}\n${text}`.trim());
      setQuestion('');
      say(drafted.draftHash ? `${drafted.readBack} ${t('matters:voice.sayYesChange')}` : drafted.questions.join(' '), spokenMode);
    } catch (caught: unknown) {
      showError(caught);
      onFailed?.(text.trim());
    } finally {
      setBusy(null);
    }
  };

  /**
   * The owner's next words: the answer to the assistant's own question when one is open (a change's
   * question, "What should I tell them?", "Which day and time?", "Which request do you mean?"),
   * else a new question. Dec 3 audit: such an answer used to be asked as a fresh question, or was
   * drafted as a new request by the screen's box.
   */
  const submit = async (text: string, spoken: boolean): Promise<void> => {
    const words = text.trim();
    if (!words) return;
    if (change && !change.draftHash) return answerChange(words);
    if (pending?.kind === 'message') return answerMessage(pending, words);
    if (pending?.kind === 'move') return answerMove(pending.matterId, words);
    if (pending?.kind === 'which' && asked) return ask(`${asked}\n${words}`, spoken, words);
    return ask(words, spoken);
  };

  // words from the screen's one box: once per id (an answer to the assistant's question, or a new one)
  const [incomingSeen, setIncomingSeen] = useState<number | null>(null);
  useEffect(() => {
    if (!incoming || incoming.id === incomingSeen) return;
    const start = (): void => {
      setIncomingSeen(incoming.id);
      callbacks.current.onIncomingTaken?.(incoming.id);
      void submit(incoming.text, incoming.spoken === true);
    };
    start();
  });

  /**
   * A finished dictation: a yes or no to what is on screen, else a new question. `text` is what was
   * typed plus what was said; a yes or no is read from what was said only.
   */
  const heard = async (text: string, autoSend: boolean, spokenWords: string = text): Promise<void> => {
    if (!autoSend) return; // stopped by the owner: the text stays for editing
    const command = voiceCommand(spokenWords, language);
    // a yes or no that answers what is on screen leaves the box as it was typed
    const used = (): void => setQuestion(typedPart(text, spokenWords));
    if (reply && isActionIntent(reply.intent) && command) {
      used();
      if (command === 'confirm') await act();
      else setReply(null);
      return;
    }
    if (change?.draftHash && command) {
      used();
      if (command === 'confirm') await confirmChange();
      else setChange(null);
      return;
    }
    if (move && command) {
      used();
      if (command === 'confirm') await confirmMove();
      else setMove(null);
      return;
    }
    if (letThem && command) {
      used();
      if (command === 'confirm') await letThemKnow();
      else setLetThem(null);
      return;
    }
    await submit(text, true);
  };

  const muted = { color: colors.onSurfaceVariant };
  const action = reply && isActionIntent(reply.intent) ? reply.intent : null;
  return (
    <View testID={testID}>
      {hideInput ? null : (
        <>
          <TextInput
            mode="outlined"
            label={t(matterId ? 'matters:ask.labelMatter' : 'matters:ask.label')}
            placeholder={t('matters:ask.placeholder')}
            value={question}
            onChangeText={setQuestion}
            multiline
            maxLength={2000}
            testID={`${testID}-input`}
          />
          <View style={styles.row}>
            <MGButton
              style={styles.rowButton}
              onPress={() => void submit(question, false)}
              loading={busy === 'ask'}
              disabled={busy !== null || question.trim().length === 0}
              testID={`${testID}-send`}
            >
              {t('matters:ask.send')}
            </MGButton>
            <MGButton variant="tonal" icon={voice.listening ? 'stop' : 'microphone'} style={styles.rowButton} onPress={voice.toggleMic} disabled={busy !== null} testID={`${testID}-mic`}>
              {t(voice.listening ? 'matters:voice.stopListening' : 'matters:voice.speak')}
            </MGButton>
            {voice.speaking ? (
              <MGButton variant="tonal" icon="volume-off" style={styles.rowButton} onPress={voice.stopSpeaking} testID={`${testID}-stop`}>
                {t('matters:voice.stop')}
              </MGButton>
            ) : null}
          </View>
          <View style={styles.switchRow}>
            <Text variant="bodySmall" style={muted}>
              {t('matters:voice.natural')}
            </Text>
            <Switch value={natural} onValueChange={setNatural} accessibilityLabel={t('matters:voice.natural')} testID={`${testID}-natural`} />
          </View>
        </>
      )}

      {matterId ? (
        <MGButton variant="tonal" icon="account-voice" style={styles.rowButton} onPress={() => void brief()} loading={busy === 'brief'} disabled={busy !== null} testID={`${testID}-brief`}>
          {t('matters:brief.button')}
        </MGButton>
      ) : null}
      {(busy === 'ask' || busy === 'brief') && live ? (
        <View style={styles.answer} testID={`${testID}-live`}>
          <Text variant="bodyMedium">{live}</Text>
        </View>
      ) : null}
      {reply ? (
        <View style={styles.answer} testID={`${testID}-answer`}>
          <Text variant="bodyMedium" selectable>
            {reply.answer}
          </Text>
          {pending ? (
            <>
              <Text variant="bodySmall" style={muted} testID={`${testID}-answer-hint`}>
                {t(hideInput ? 'matters:ask.answerInBox' : 'matters:ask.answerChange')}
              </Text>
              <View style={styles.row}>
                <MGButton
                  variant="tonal"
                  size="sm"
                  style={styles.rowButton}
                  onPress={() => {
                    voice.stopSpeaking();
                    setReply(null);
                    setPending(null);
                  }}
                  disabled={busy !== null}
                  testID={`${testID}-pending-drop`}
                >
                  {t('matters:ask.notNow')}
                </MGButton>
              </View>
            </>
          ) : null}
          {action ? (
            <View style={styles.row}>
              <MGButton style={styles.rowButton} onPress={() => void act()} loading={busy === 'act'} disabled={busy !== null} testID={`${testID}-yes`}>
                {t(`matters:ask.yes.${action}`)}
              </MGButton>
              <MGButton variant="tonal" style={styles.rowButton} onPress={() => setReply(null)} disabled={busy !== null} testID={`${testID}-no`}>
                {t('matters:ask.notNow')}
              </MGButton>
              {offerNewRequest && action !== 'new_matter' && onNewMatter ? (
                <MGButton
                  variant="ghost"
                  style={styles.rowButton}
                  onPress={() => {
                    voice.stopSpeaking();
                    setReply(null);
                    onNewMatter(asked);
                  }}
                  disabled={busy !== null}
                  testID={`${testID}-new-instead`}
                >
                  {t('matters:simple.newInstead')}
                </MGButton>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      {move ? (
        <View style={styles.answer} testID={`${testID}-move`}>
          <Text variant="titleSmall" style={styles.line}>
            {t('matters:move.newTime', { value: formatWhen(move.slot.start, language) })}
          </Text>
          <Text variant="bodySmall" style={[styles.line, muted]}>
            {t(move.free ? 'matters:move.free' : 'matters:move.busy')}
          </Text>
          <View style={styles.row}>
            <MGButton style={styles.rowButton} onPress={() => void confirmMove()} loading={busy === 'move'} disabled={busy !== null} testID={`${testID}-move-apply`}>
              {t('matters:move.apply')}
            </MGButton>
            <MGButton variant="tonal" style={styles.rowButton} onPress={() => setMove(null)} disabled={busy !== null} testID={`${testID}-move-drop`}>
              {t('matters:ask.notNow')}
            </MGButton>
          </View>
        </View>
      ) : null}

      {letThem ? (
        <View style={styles.answer} testID={`${testID}-let-them-know`}>
          <Text variant="bodyMedium" style={styles.line}>
            {t('matters:letThemKnow.question', { name: contactName ?? t('matters:contact.someone') })}
          </Text>
          <View style={styles.row}>
            <MGButton style={styles.rowButton} onPress={() => void letThemKnow()} loading={busy === 'letThemKnow'} disabled={busy !== null} testID={`${testID}-let-them-know-yes`}>
              {t('matters:letThemKnow.yes')}
            </MGButton>
            <MGButton variant="tonal" style={styles.rowButton} onPress={() => setLetThem(null)} disabled={busy !== null} testID={`${testID}-let-them-know-no`}>
              {t('matters:ask.notNow')}
            </MGButton>
          </View>
        </View>
      ) : null}

      {change ? (
        <View style={styles.answer} testID={`${testID}-change`}>
          {change.questions.map((item) => (
            <Text key={item} variant="bodyMedium" style={styles.line}>
              {item}
            </Text>
          ))}
          {change.draftHash ? (
            <>
              <Text variant="titleSmall" style={styles.line}>
                {t('matters:ask.changeTitle')}
              </Text>
              <Text variant="bodyMedium" selectable>
                {change.readBack}
              </Text>
              <View style={styles.row}>
                <MGButton style={styles.rowButton} onPress={() => void confirmChange()} loading={busy === 'confirmChange'} disabled={busy !== null} testID={`${testID}-change-confirm`}>
                  {t('matters:ask.confirmChange')}
                </MGButton>
                <MGButton variant="tonal" style={styles.rowButton} onPress={() => setChange(null)} disabled={busy !== null} testID={`${testID}-change-drop`}>
                  {t('matters:ask.notNow')}
                </MGButton>
              </View>
            </>
          ) : (
            <>
              <Text variant="bodySmall" style={muted} testID={`${testID}-change-hint`}>
                {t(hideInput ? 'matters:ask.answerInBox' : 'matters:ask.answerChange')}
              </Text>
              <View style={styles.row}>
                <MGButton variant="tonal" size="sm" style={styles.rowButton} onPress={() => setChange(null)} disabled={busy !== null} testID={`${testID}-change-question-drop`}>
                  {t('matters:ask.notNow')}
                </MGButton>
              </View>
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', marginTop: spacing.sm },
  rowButton: { marginRight: spacing.sm, marginBottom: spacing.sm },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm },
  answer: { marginTop: spacing.sm, marginBottom: spacing.md },
  line: { marginBottom: spacing.sm },
});
