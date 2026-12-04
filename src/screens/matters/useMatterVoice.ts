/**
 * The assistant's voice on the matters screens (A3; docs/v1/ARCHITECTURE.md section 36): dictation
 * (the assistant chat's useVoiceInput, EN and ES), spoken answers that can be interrupted, and the
 * natural voice for the demo.
 *
 * - speak(text): the device voice (expo-speech) says the answer. A3 feedback: the
 *   microphone is OFF while it speaks, so the phone's speaker can never write the assistant's own
 *   words into the box. A tap on Speak (toggleMic) stops the voice and starts listening at once;
 *   a tap on stopSpeaking() only stops the voice.
 * - natural: the same answer from matterSpeak (OpenAI text-to-speech, MATTERS_NATURAL_VOICE, demo
 *   only), played with expo-audio from a cache file; it is stopped the same way.
 * - A5, speakStream(): an answer that is still being written (matterStream). Each sentence is said
 *   as soon as it is complete (the device voice queues them), so the voice starts at once; finish()
 *   says the rest, or the final answer instead when code decided another one. Stopped the same way.
 * - Client feedback: what the user says is added to what they typed (typed()), never in its place,
 *   and an email address said out loud is written as an address (spokenAddresses).
 * Nothing the user says is logged.
 */
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';

import type { Language } from '../../core/aiContract';
import { createLogger } from '../../core/logger';
import { matterService } from '../../services/matters';
import { useVoiceInput } from '../assistant/useVoice';
import { voiceLocale, type VoiceProblem } from '../assistant/voiceModel';
import { addSpoken, base64ToBytes, spokenAddresses } from './matterVoice';

const log = createLogger('matters.voice');

export interface MatterVoiceHandlers {
  language: Language;
  /** The text in the box now: what the user says is added to it. */
  typed?(): string;
  /** The box: what was typed plus what is heard so far. */
  onTranscript(text: string): void;
  /** `text` is what was typed plus what was said; `meta.spoken` is only what was said (for "yes" / "no"). */
  onFinal(text: string, meta: { autoSend: boolean; spoken: string }): void;
  onProblem(problem: VoiceProblem): void;
  /** The natural voice could not speak (it is off, or failed): the device voice spoke instead. */
  onNaturalFailed?(): void;
}

export interface MatterVoice {
  listening: boolean;
  speaking: boolean;
  /** Starts dictation, or stops it early (the text stays for editing). */
  toggleMic(): void;
  speak(text: string, options?: { natural?: boolean; matterId?: string }): void;
  stopSpeaking(): void;
  /** A5: says an answer while it arrives (device voice). */
  speakStream(): SpokenStream;
}

/** A5: an answer said while it is written. */
export interface SpokenStream {
  /** More text arrived; every complete sentence is said at once. */
  push(piece: string): void;
  /** The answer is complete: the rest is said, or `finalText` instead when it is not what was said. */
  finish(finalText?: string): void;
  /** The answer will not come (an error): stops this stream's voice. */
  cancel(): void;
}

/** The end of the first complete sentence in `text` (after its punctuation), or -1. */
export function sentenceEnd(text: string): number {
  const match = /[.!?](?=\s)/.exec(text);
  return match ? match.index + 1 : -1;
}

const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * Client feedback: the briefing was not heard on an iPhone with the silent switch on. The device
 * voice uses the app's audio session, so it is set to play in silent mode before each answer (the
 * microphone sets its own session again when it starts).
 */
function audible(): void {
  try {
    void setAudioModeAsync({ playsInSilentMode: true, interruptionMode: 'duckOthers', shouldPlayInBackground: false, allowsRecording: false, shouldRouteThroughEarpiece: false }).catch((error: unknown) =>
      log.warn('audio mode failed', error),
    );
  } catch (error) {
    log.warn('audio mode failed', error);
  }
}

/** Every voice on screen (the matters screen and its ask panel each have one): one talks at a time. */
const voices = new Set<() => void>();
function quietOthers(self: (() => void) | null): void {
  for (const quiet of [...voices]) if (quiet !== self) quiet();
}

export function useMatterVoice(handlers: MatterVoiceHandlers): MatterVoice {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  // the first answer must not be muted by the silent switch either
  useEffect(() => {
    audible();
  }, []);
  const player = useRef<AudioPlayer | null>(null);
  const generation = useRef(0);

  const finished = (): void => {
    speakingRef.current = false;
    setSpeaking(false);
  };

  const stopSpeaking = (): void => {
    generation.current += 1;
    try {
      void Speech.stop();
    } catch (error) {
      log.warn('speech stop failed', error);
    }
    if (player.current) {
      try {
        player.current.pause();
        player.current.remove();
      } catch (error) {
        log.warn('player stop failed', error);
      }
      player.current = null;
    }
    finished();
  };

  // another voice that starts talking (or listening) silences this one, a stream still being
  // written too (its later sentences are not said)
  const self = useRef<(() => void) | null>(null);
  const stopRef = useRef(stopSpeaking);
  useEffect(() => {
    stopRef.current = stopSpeaking;
  });
  useEffect(() => {
    const quiet = (): void => {
      generation.current += 1;
      if (speakingRef.current || player.current) stopRef.current();
    };
    self.current = quiet;
    voices.add(quiet);
    return () => {
      voices.delete(quiet);
    };
  }, []);

  // what was in the box when the microphone started (what is said is added to it)
  const before = useRef('');
  const input = useVoiceInput({
    language: handlers.language,
    onTranscript: (text) => {
      // the microphone only runs while the assistant is quiet (see speak)
      if (!speakingRef.current) latest.current.onTranscript(addSpoken(before.current, spokenAddresses(text.trim())));
    },
    onFinal: (text, meta) => {
      const heard = spokenAddresses(text.trim());
      if (heard === '' || speakingRef.current) return;
      latest.current.onFinal(addSpoken(before.current, heard), { autoSend: meta.autoSend, spoken: heard });
    },
    onProblem: (problem) => latest.current.onProblem(problem),
  });

  const speakDevice = (text: string, mine: number): void => {
    audible();
    try {
      Speech.speak(text, {
        language: voiceLocale(latest.current.language),
        rate: 1.0,
        pitch: 1.0,
        onDone: () => {
          if (mine === generation.current) finished();
        },
        onStopped: () => {
          if (mine === generation.current) finished();
        },
        onError: (error: Error) => {
          log.warn('speech failed', error);
          if (mine === generation.current) finished();
        },
      });
    } catch (error) {
      log.warn('speech failed', error);
      finished();
    }
  };

  const speakNatural = async (text: string, mine: number, matterId: string | undefined): Promise<void> => {
    try {
      const audio = await matterService.speak({ text, language: latest.current.language, ...(matterId ? { matterId } : {}) });
      if (mine !== generation.current) return;
      const file = new File(Paths.cache, 'matter-answer.mp3');
      if (file.exists) file.delete();
      file.create();
      file.write(base64ToBytes(audio.audioBase64));
      const next = createAudioPlayer({ uri: file.uri });
      player.current = next;
      next.addListener('playbackStatusUpdate', (status) => {
        if (status.didJustFinish && mine === generation.current) {
          next.remove();
          player.current = null;
          finished();
        }
      });
      next.play();
    } catch (error) {
      log.warn('natural voice failed', error);
      if (mine !== generation.current) return;
      latest.current.onNaturalFailed?.();
      speakDevice(text, mine);
    }
  };

  const speak = (text: string, options: { natural?: boolean; matterId?: string } = {}): void => {
    const clean = text.trim();
    if (!clean) return;
    stopSpeaking();
    quietOthers(self.current);
    // never listen while speaking: the speaker would reach the microphone
    if (input.status === 'listening') input.toggle();
    const mine = generation.current;
    speakingRef.current = true;
    setSpeaking(true);
    if (options.natural) void speakNatural(clean, mine, options.matterId);
    else speakDevice(clean, mine);
  };

  const speakStream = (): SpokenStream => {
    stopSpeaking();
    quietOthers(self.current);
    if (input.status === 'listening') input.toggle();
    audible();
    const mine = generation.current;
    let buffer = '';
    let said = '';
    let queued = 0;
    let ended = false;
    const live = () => mine === generation.current;
    const settle = () => {
      if (live() && ended && queued === 0) finished();
    };
    const utter = (text: string): void => {
      const clean = text.trim();
      if (!clean || !live()) return;
      if (!speakingRef.current) {
        speakingRef.current = true;
        setSpeaking(true);
      }
      queued += 1;
      said = said ? `${said} ${clean}` : clean;
      const done = (): void => {
        queued -= 1;
        settle();
      };
      try {
        Speech.speak(clean, {
          language: voiceLocale(latest.current.language),
          rate: 1.0,
          pitch: 1.0,
          onDone: done,
          onStopped: done,
          onError: (error: Error) => {
            log.warn('speech failed', error);
            done();
          },
        });
      } catch (error) {
        log.warn('speech failed', error);
        done();
      }
    };
    return {
      push(piece) {
        if (!live()) return;
        buffer += piece;
        let end = sentenceEnd(buffer);
        while (end > 0) {
          utter(buffer.slice(0, end));
          buffer = buffer.slice(end);
          end = sentenceEnd(buffer);
        }
      },
      finish(finalText) {
        if (!live()) return;
        ended = true;
        const final = finalText === undefined ? null : squash(finalText);
        const heard = squash(`${said} ${buffer}`);
        if (final !== null && final !== heard) {
          if (said && final.startsWith(squash(said))) {
            utter(final.slice(squash(said).length));
          } else {
            // code decided another answer: say that one instead
            stopSpeaking();
            speak(final);
            return;
          }
        } else {
          utter(buffer);
        }
        buffer = '';
        settle();
      },
      cancel() {
        if (live()) stopSpeaking();
      },
    };
  };

  // leaving the screen stops the voice. Dec 3 audit: only what THIS voice is saying (Speech.stop is
  // global): the ask panel unmounting when a dictated request goes on to its draft cut the screen's
  // read-back of that draft.
  useEffect(
    () => () => {
      generation.current += 1;
      try {
        if (speakingRef.current) void Speech.stop();
        player.current?.remove();
      } catch {
        // nothing to stop
      }
    },
    [],
  );

  return {
    listening: input.status === 'listening',
    speaking,
    toggleMic: () => {
      // Speak while the assistant talks: it stops, and the microphone starts
      if (speakingRef.current) stopSpeaking();
      // the other voice on screen stops too, or the microphone would write down what it says
      if (input.status !== 'listening') {
        quietOthers(self.current);
        before.current = latest.current.typed?.() ?? '';
      }
      input.toggle();
    },
    speak,
    stopSpeaking,
    speakStream,
  };
}
