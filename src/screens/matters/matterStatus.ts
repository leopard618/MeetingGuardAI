/**
 * The simple assistant (client feedback of December 1, 2026): every request is ONE plain line
 * that says the result or the next step ("Vicente accepted: today, 6:00 PM", "Carlos proposed Fri,
 * Dec 4, 10:00 AM", "Waiting for Ana's answer. Next reminder on Thursday"). Used by the home card
 * (screens/home/AssistantCard.tsx), the assistant screen's lists and the request page's status
 * box. Pure: the caller passes what matterView and the owner's records gave.
 */
import type { Language } from '../../core/aiContract';
import type { MatterOpenItem, MatterPage } from '../../services/matters';
import type { MatterRecord } from '../../services/matters/matterRecords';

type Translate = (key: string, options?: Record<string, unknown>) => string;
export type MatterCard = MatterPage['approvals'][number];

/** time_proposal reasons whose approval books the time (as the server's BOOKABLE_ON_APPROVE). */
export const BOOKABLE = new Set<string | null>(['ask_before_booking', 'unverified_sender', 'outside_windows', 'after_end', 'owner_confirmed', null]);
/** reply_draft cards the owner asked for (write to them, the meeting moved). */
export const OWNER_EMAIL_REASONS = new Set<string | null>(['owner_message', 'meeting_moved']);

export type LineTone = 'need' | 'done' | 'wait' | 'paused' | 'ended';

export interface MatterLine {
  matterId: string;
  tone: LineTone;
  title: string;
  text: string;
  /** A time the owner can book with one tap, right on the line. */
  book: MatterCard | null;
}

const LOCALES: Readonly<Record<Language, string>> = { en: 'en-US', es: 'es-ES' };
const DAY_MS = 86_400_000;

function clean(text: string): string {
  return text.replace(/[\u202f\u00a0]/g, ' ');
}

function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** 0 today, 1 tomorrow, -1 yesterday, else null (device zone). */
function dayOffset(date: Date, now: Date): number | null {
  for (const offset of [0, 1, -1]) {
    if (dayKey(date) === dayKey(new Date(now.getTime() + offset * DAY_MS))) return offset;
  }
  return null;
}

/** "today, 6:00 PM", "tomorrow, 9:00 AM", "Fri, Dec 4, 10:00 AM" (device zone). */
export function shortWhen(iso: string, language: Language, t: Translate, now: Date = new Date()): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const time = clean(new Intl.DateTimeFormat(LOCALES[language], { hour: 'numeric', minute: '2-digit' }).format(date));
  const offset = dayOffset(date, now);
  const day =
    offset === 0
      ? t('matters:simple.today')
      : offset === 1
        ? t('matters:simple.tomorrow')
        : offset === -1
          ? t('matters:simple.yesterday')
          : clean(new Intl.DateTimeFormat(LOCALES[language], { weekday: 'short', month: 'short', day: 'numeric' }).format(date));
  return t('matters:simple.at', { day, time });
}

/** "today", "tomorrow", "on Thursday" (within a week), "on Thu, Dec 10". */
export function dayRef(iso: string, language: Language, t: Translate, now: Date = new Date()): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  const offset = dayOffset(date, now);
  if (offset === 0) return t('matters:simple.today');
  if (offset === 1) return t('matters:simple.tomorrow');
  const soon = date.getTime() - now.getTime() < 6 * DAY_MS && date.getTime() > now.getTime();
  const day = clean(
    new Intl.DateTimeFormat(LOCALES[language], soon ? { weekday: 'long' } : { weekday: 'short', month: 'short', day: 'numeric' }).format(date),
  );
  return t('matters:simple.on', { day });
}

/** The first name of a contact ("Vicente Maldonado" -> "Vicente"); an address stays whole. */
export function firstName(name: string | undefined | null): string | null {
  const value = (name ?? '').trim();
  if (!value) return null;
  if (value.includes('@')) return value;
  return value.split(/\s+/)[0] ?? value;
}

/** A card's sender ("Carlos Ruiz <carlos@example.com>") as a first name. */
function senderName(from: string | null): string | null {
  if (!from) return null;
  const name = from.replace(/<[^>]*>/g, '').replace(/"/g, '').trim();
  return firstName(name || from.replace(/[<>]/g, ''));
}

/** The pending card the owner should see first (a decision before information). */
export function topCard(cards: readonly MatterCard[]): MatterCard | null {
  const pending = cards.filter((card) => card.status === 'pending');
  const rank = (card: MatterCard): number => {
    if (card.kind === 'time_proposal') return 0;
    if (card.kind === 'reply_draft') return 1;
    if (card.kind === 'goal_reached') return 3;
    return 2;
  };
  return [...pending].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** The line of a card that waits for the owner. */
export function cardLine(matterId: string, card: MatterCard, contact: string | null, booked: boolean, language: Language, t: Translate, now: Date = new Date()): MatterLine {
  const name = senderName(card.from) ?? contact ?? t('matters:simple.them');
  const base = { matterId, book: null };
  if (card.kind === 'time_proposal' && card.slot) {
    const bookable = BOOKABLE.has(card.reason ?? null);
    return {
      ...base,
      tone: 'need',
      title: t('matters:simple.line.proposed', { name, when: shortWhen(card.slot.start, language, t, now) }),
      text: bookable ? t('matters:simple.line.proposedText') : card.reason ? t(`matters:card.reason.${card.reason}`) : t('matters:simple.line.decide'),
      book: bookable ? card : null,
    };
  }
  if (card.kind === 'reply_draft') {
    const own = OWNER_EMAIL_REASONS.has(card.reason ?? null);
    const to = contact ?? senderName(card.from) ?? firstName(card.draft?.to[0]) ?? t('matters:simple.them');
    return { ...base, tone: 'need', title: t(own ? 'matters:simple.line.emailReady' : 'matters:simple.line.replyReady', { name: to }), text: t('matters:simple.line.checkSend') };
  }
  if (card.kind === 'goal_reached') {
    return booked
      ? { ...base, tone: 'done', title: '', text: '' }
      : { ...base, tone: 'need', title: t('matters:simple.line.goal', { name }), text: t('matters:simple.line.goalText') };
  }
  if (card.kind === 'bounce') {
    return { ...base, tone: 'need', title: t('matters:simple.line.bounce', { name: contact ?? name }), text: t('matters:simple.line.decide') };
  }
  return { ...base, tone: 'need', title: t('matters:simple.line.replied', { name }), text: t(`matters:simple.kind.${card.kind}`, { defaultValue: t('matters:simple.line.decide') }) };
}

export interface LineInput {
  item: Pick<MatterOpenItem, 'matterId' | 'title' | 'status' | 'pendingApprovals' | 'meeting' | 'contacts'>;
  /** The matter's pending cards (matterView page), when read. */
  cards?: readonly MatterCard[] | null;
  record?: MatterRecord | null;
  language: Language;
  t: Translate;
  now?: Date;
}

/** The one line of an open (or finished) request. */
export function matterLine({ item, cards, record, language, t, now = new Date() }: LineInput): MatterLine {
  const contact = firstName(item.contacts?.[0] ?? record?.contacts[0]?.name ?? record?.contacts[0]?.email);
  const base = { matterId: item.matterId, book: null };
  const meeting = item.meeting ?? (record?.booking ? { start: record.booking.start, end: record.booking.end } : null);
  const top = cards ? topCard(cards) : null;
  if (top) {
    const line = cardLine(item.matterId, top, contact, meeting !== null, language, t, now);
    if (line.title) return line;
  } else if (!cards && (item.pendingApprovals ?? 0) > 0 && !meeting) {
    return { ...base, tone: 'need', title: item.title, text: t('matters:simple.line.needsYou') };
  }
  if (item.status === 'done' || item.status === 'cancelled') {
    const at = record?.endedAt ?? null;
    const done = item.status === 'done';
    const text = at
      ? t(done ? 'matters:simple.line.finishedOn' : 'matters:simple.line.cancelledOn', { day: dayRef(at, language, t, now) })
      : t(done ? 'matters:simple.line.finished' : 'matters:simple.line.cancelled');
    return { ...base, tone: 'ended', title: item.title, text };
  }
  if (meeting) {
    return {
      ...base,
      tone: 'done',
      title: contact ? t('matters:simple.line.booked', { name: contact, when: shortWhen(meeting.start, language, t, now) }) : t('matters:simple.line.bookedNoName', { when: shortWhen(meeting.start, language, t, now) }),
      text: t('matters:simple.line.bookedText'),
    };
  }
  if (item.status === 'paused') return { ...base, tone: 'paused', title: t('matters:simple.line.paused', { title: item.title }), text: t('matters:simple.line.pausedText') };
  if (record?.answered) {
    return { ...base, tone: 'wait', title: contact ? t('matters:simple.line.replied', { name: contact }) : item.title, text: t('matters:simple.line.repliedText', { title: item.title }) };
  }
  const reminder = record?.nextReminderAt ? t('matters:simple.line.nextReminder', { day: dayRef(record.nextReminderAt, language, t, now) }) : null;
  return {
    ...base,
    tone: 'wait',
    title: contact ? t('matters:simple.line.waiting', { name: contact }) : t('matters:simple.line.waitingNoName'),
    text: reminder ? `${item.title}. ${reminder}` : item.title,
  };
}

/** Needs you first, then results, then what is waiting; newest order kept inside each group. */
export function sortLines(lines: readonly MatterLine[]): MatterLine[] {
  const rank: Readonly<Record<LineTone, number>> = { need: 0, done: 1, wait: 2, paused: 3, ended: 4 };
  return lines.map((line, index) => ({ line, index })).sort((a, b) => rank[a.line.tone] - rank[b.line.tone] || a.index - b.index).map(({ line }) => line);
}

// ---------------------------------------------------------------------------------------------
// One assistant (client feedback): which chat words may be about the requests
// ---------------------------------------------------------------------------------------------

const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i;
/** Words about emailing someone for the owner, or about the requests themselves (EN + ES). */
const REQUEST_WORDS =
  /\b(e-?mail(s|ed)?|mail|write to|reply|replied|respond(ed)?|answer(ed)?|follow(ed)?[ -]?up|requests?|correos?|escrib[ea]|escr[ií]bele|escrito|respond(i[oó]|ido|er)|contest(a|[oó]|ado)|seguimiento|encargos?|p[ií]dele)\b/i;

const foldText = (text: string): string =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/**
 * Whether chat words MAY be about the requests: an email address, words about emailing or
 * replies, or the first name of a contact of an open request. Only those are asked about
 * (matterAsk, which still says "other" when they are not); everything else goes straight to the
 * general assistant, so its answers are never slower.
 */
export function mayBeAboutRequests(text: string, contactNames: readonly string[]): boolean {
  if (EMAIL.test(text) || REQUEST_WORDS.test(text)) return true;
  const words = new Set(foldText(text).split(/[^a-z0-9]+/).filter(Boolean));
  return contactNames.some((name) => {
    const first = firstName(name);
    return first !== null && first.length > 1 && !first.includes('@') && words.has(foldText(first));
  });
}

// ---------------------------------------------------------------------------------------------
// The one box (client test of December 2): a new request unless the words clearly ask or instruct
// ---------------------------------------------------------------------------------------------

/** Words that start a question about the requests. */
const QUESTION_START = /^(what|did|has|have|is|are|was|were|when|where|who|why|how|any|status|which|qu[eé]|ha|han|hay|cu[aá]ndo|d[oó]nde|qui[eé]n|por qu[eé]|c[oó]mo|est[aá]n?|cu[aá]l(es)?)\b/i;
/** Instructions that change a running request, whoever it names. */
const CHANGE_START =
  /^(please )?(pause|resume|cancel|stop|move|change|postpone|reschedule|extend|delay|brief me|pausa|reanuda|cancela|det[eé]n|mueve|cambia|aplaza|pospon|ampl[ií]a|res[uú]meme)\b|\bevery \d+ days?\b|\bcada \d+ d[ií]as?\b|\b(deadline|plazo|fecha l[ií]mite)\b/i;
/** Instructions to tell a contact something: only about a request when they name its contact. */
const TELL_START = /^(please )?(tell|write to|remind|confirm( with)?|let|dile|escr[ií]bele|recu[eé]rdale|confirma( con)?|av[ií]sale)\b/i;

/**
 * Whether the words in the box are about the running requests (asked first, matterAsk) rather than
 * a new request (drafted at once): a question, an instruction that changes a request, or an
 * instruction to tell a contact of one of them something.
 */
export function asksAboutRequests(text: string, contactNames: readonly string[]): boolean {
  const words = text.trim();
  if (!words) return false;
  if (words.startsWith('¿') || words.endsWith('?') || QUESTION_START.test(words) || CHANGE_START.test(words)) return true;
  if (!TELL_START.test(words)) return false;
  const said = new Set(foldText(words).split(/[^a-z0-9]+/).filter(Boolean));
  return contactNames.some((name) => {
    const first = firstName(name);
    return first !== null && !first.includes('@') && said.has(foldText(first));
  });
}

// ---------------------------------------------------------------------------------------------
// "Check and send\": the read-back (written by code on the server, text.ts readBack) in short
// ---------------------------------------------------------------------------------------------

export interface PlanSummary {
  /** The contacts, as the read-back names them ("Vicente Maldonado", "vicente@example.com"). */
  to: { name: string; email: string }[];
  meeting: { when: string | null; minutes: number | null; autoBook: boolean } | null;
  followUp: { every: number; max: number } | 'none' | null;
  until: string | null;
  /** 'cc': a copy of each email; 'summary': one summary a day. */
  copy: 'cc' | 'summary' | null;
  /** The emails' language, as the read-back names it ("Spanish", "español"). */
  emailLanguage: string | null;
}

const PREFIX = {
  meeting: /^(Meeting|Reunión): /,
  followUp: /^(Follow-ups|Seguimiento): /,
  until: /^(Until|Hasta): /,
  copy: /^(Your copy|Tu copia): /,
  language: /^(The emails are in|Los correos van en) ([^.]+)\./,
};

/** The read-back's lines in short; anything it cannot read stays null (the full text is one tap away). */
export function summarizePlan(readBack: string): PlanSummary {
  const lines = readBack.split('\n').map((line) => line.trim());
  const who = (lines[0] ?? '').replace(/^(I will email|Voy a escribir a) /, '');
  const to = [...who.matchAll(/([^,()]+?) \(([^()\s]+@[^()\s]+)\)/g)]
    .map((match) => ({ name: (match[1] ?? '').trim().replace(/^(and|y) /, '').trim(), email: match[2] ?? '' }))
    .filter((contact) => contact.name && contact.email);
  let meeting: PlanSummary['meeting'] = null;
  let followUp: PlanSummary['followUp'] = null;
  let until: string | null = null;
  let copy: PlanSummary['copy'] = null;
  let emailLanguage: string | null = null;
  for (const line of lines) {
    if (PREFIX.meeting.test(line)) {
      const rest = line.replace(PREFIX.meeting, '');
      const minutes = Number(/^(\d+)/.exec(rest)?.[1] ?? NaN);
      const when = /(?:calendar|agenda): (.+?)\.(?: |$)/.exec(rest)?.[1] ?? null;
      meeting = { when, minutes: Number.isFinite(minutes) ? minutes : null, autoBook: /I book it|la reservo/.test(rest) };
    } else if (PREFIX.followUp.test(line)) {
      const rest = line.replace(PREFIX.followUp, '');
      const match = /(?:every|cada) (\d+) (?:days?|días?), (?:at most|como máximo) (\d+)/.exec(rest);
      followUp = match ? { every: Number(match[1]), max: Number(match[2]) } : /^(none|ninguno)/.test(rest) ? 'none' : null;
    } else if (PREFIX.until.test(line)) {
      until = line.replace(PREFIX.until, '').replace(/\s*\([^)]*\)\.?$/, '').replace(/\.$/, '');
    } else if (PREFIX.copy.test(line)) {
      copy = /summary|resumen/.test(line) ? 'summary' : 'cc';
    } else if (PREFIX.language.test(line)) {
      emailLanguage = PREFIX.language.exec(line)?.[2] ?? null;
    }
  }
  return { to, meeting, followUp, until, copy, emailLanguage };
}

/** The questions the server asks about the end date (text.ts QUESTIONS), which get quick answers. */
export function asksEndDate(question: string): boolean {
  return /Until when should I keep working on this\?|¿Hasta cuándo debo seguir/.test(question);
}

/** An email as a chat bubble: without the quoted earlier emails and without our footer. */
export function chatText(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    // our footer ("-- " then the disclosure) and the quoted thread of a reply
    if (trimmed === '--' || trimmed === '-- ' || trimmed.startsWith('>')) break;
    if (/^(On .+ wrote:|El .+ escribió:|-----Original Message-----|-----Mensaje original-----|From: .+@.+)$/.test(trimmed)) break;
    kept.push(line);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim() || text.trim();
}
