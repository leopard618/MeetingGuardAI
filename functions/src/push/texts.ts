/**
 * A8: the push texts in the five app languages (docs/v2/A8-DESIGN.md section 3). Each phone gets
 * them in its own app language (the language it registered with). Names and titles only, never
 * email text (Francisco, Dec 2 2026: the lock screen may show names, as the app does). Spanish
 * uses tu, German uses Sie, as the app. No em dashes, ellipsis characters or curly quotes.
 */
import type { AppLanguage } from '../shared/aiContract';

export const PUSH_KINDS = [
  'needs_you',
  'booked',
  'email_problem',
  'booking_problem',
  'finished',
  'guest_accepted',
  'guest_declined',
  'guest_proposed',
  'summary_arrived',
  'summary_inbox',
  'digest',
] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

/** What the text is filled with. `when` is an ISO instant, formatted per phone language and the user's zone. */
export interface PushParams {
  title?: string;
  contact?: string;
  guest?: string;
  meeting?: string;
  when?: string;
  /** digest: how many things wait for the user, and how many requests moved since yesterday ("0" = none). */
  needs?: string;
  moved?: string;
}

type Template = (p: Required<Record<keyof PushParams, string>>) => string;

const HEADINGS: Readonly<Record<AppLanguage, { requests: string; guests: string; summaries: string }>> = {
  en: { requests: 'Requests', guests: 'Guest answer', summaries: 'Meeting summary' },
  es: { requests: 'Encargos', guests: 'Respuesta de un invitado', summaries: 'Resumen de reunión' },
  pt: { requests: 'Pedidos', guests: 'Resposta de um convidado', summaries: 'Resumo da reunião' },
  fr: { requests: 'Demandes', guests: "Réponse d'un invité", summaries: 'Compte rendu de réunion' },
  de: { requests: 'Aufträge', guests: 'Antwort eines Gasts', summaries: 'Besprechungszusammenfassung' },
};

const A_GUEST: Readonly<Record<AppLanguage, string>> = { en: 'A guest', es: 'Un invitado', pt: 'Um convidado', fr: 'Un invité', de: 'Ein Gast' };
const YOUR_MEETING: Readonly<Record<AppLanguage, string>> = { en: 'your meeting', es: 'tu reunión', pt: 'sua reunião', fr: 'votre réunion', de: 'Ihren Termin' };

/** The digest's two sentences; a count of 0 leaves its sentence out. */
function digestBody(p: Required<Record<keyof PushParams, string>>, needsText: string, movedText: string): string {
  const parts: string[] = [];
  if (p.needs !== '0') parts.push(needsText.replace('{n}', p.needs));
  if (p.moved !== '0') parts.push(movedText.replace('{m}', p.moved));
  return parts.join(' ');
}

const BODIES: Readonly<Record<AppLanguage, Readonly<Record<PushKind, Template>>>> = {
  en: {
    needs_you: (p) => `${p.title}: your answer is needed.`,
    booked: (p) => `${p.contact} accepted: ${p.when}. It is in your calendar.`,
    email_problem: (p) => `The email to ${p.contact} did not go out.`,
    booking_problem: (p) => `The meeting with ${p.contact} could not be booked.`,
    finished: (p) => `${p.title} is done.`,
    guest_accepted: (p) => `${p.guest} accepted ${p.meeting}.`,
    guest_declined: (p) => `${p.guest} declined ${p.meeting}.`,
    guest_proposed: (p) => `${p.guest} proposed ${p.when} for ${p.meeting}.`,
    summary_arrived: (p) => `The summary of ${p.meeting} arrived.`,
    summary_inbox: () => 'A meeting summary arrived. Choose its meeting.',
    digest: (p) => digestBody(p, 'Waiting for you: {n}.', 'Updates since yesterday: {m}.'),
  },
  es: {
    needs_you: (p) => `${p.title}: necesita tu respuesta.`,
    booked: (p) => `${p.contact} aceptó: ${p.when}. Ya está en tu calendario.`,
    email_problem: (p) => `El correo a ${p.contact} no se envió.`,
    booking_problem: (p) => `No se pudo reservar la reunión con ${p.contact}.`,
    finished: (p) => `${p.title}: hecho.`,
    guest_accepted: (p) => `${p.guest} aceptó ${p.meeting}.`,
    guest_declined: (p) => `${p.guest} rechazó ${p.meeting}.`,
    guest_proposed: (p) => `${p.guest} propuso ${p.when} para ${p.meeting}.`,
    summary_arrived: (p) => `Llegó el resumen de ${p.meeting}.`,
    summary_inbox: () => 'Llegó un resumen de reunión. Elige su reunión.',
    digest: (p) => digestBody(p, 'Esperan tu respuesta: {n}.', 'Novedades desde ayer: {m}.'),
  },
  pt: {
    needs_you: (p) => `${p.title}: precisa da sua resposta.`,
    booked: (p) => `${p.contact} aceitou: ${p.when}. Já está na sua agenda.`,
    email_problem: (p) => `O e-mail para ${p.contact} não foi enviado.`,
    booking_problem: (p) => `Não foi possível marcar a reunião com ${p.contact}.`,
    finished: (p) => `${p.title}: concluído.`,
    guest_accepted: (p) => `${p.guest} aceitou ${p.meeting}.`,
    guest_declined: (p) => `${p.guest} recusou ${p.meeting}.`,
    guest_proposed: (p) => `${p.guest} propôs ${p.when} para ${p.meeting}.`,
    summary_arrived: (p) => `Chegou o resumo de ${p.meeting}.`,
    summary_inbox: () => 'Chegou um resumo de reunião. Escolha a reunião.',
    digest: (p) => digestBody(p, 'Aguardam sua resposta: {n}.', 'Novidades desde ontem: {m}.'),
  },
  fr: {
    needs_you: (p) => `${p.title} : votre réponse est attendue.`,
    booked: (p) => `${p.contact} a accepté : ${p.when}. C'est dans votre agenda.`,
    email_problem: (p) => `L'e-mail à ${p.contact} n'est pas parti.`,
    booking_problem: (p) => `La réunion avec ${p.contact} n'a pas pu être réservée.`,
    finished: (p) => `${p.title} : terminé.`,
    guest_accepted: (p) => `${p.guest} a accepté ${p.meeting}.`,
    guest_declined: (p) => `${p.guest} a décliné ${p.meeting}.`,
    guest_proposed: (p) => `${p.guest} propose ${p.when} pour ${p.meeting}.`,
    summary_arrived: (p) => `Le compte rendu de ${p.meeting} est arrivé.`,
    summary_inbox: () => 'Un compte rendu est arrivé. Choisissez sa réunion.',
    digest: (p) => digestBody(p, 'En attente de votre réponse : {n}.', 'Nouveautés depuis hier : {m}.'),
  },
  de: {
    needs_you: (p) => `${p.title}: Ihre Antwort wird gebraucht.`,
    booked: (p) => `${p.contact} hat zugesagt: ${p.when}. Der Termin steht in Ihrem Kalender.`,
    email_problem: (p) => `Die E-Mail an ${p.contact} wurde nicht gesendet.`,
    booking_problem: (p) => `Der Termin mit ${p.contact} konnte nicht gebucht werden.`,
    finished: (p) => `${p.title}: erledigt.`,
    guest_accepted: (p) => `${p.guest} hat ${p.meeting} zugesagt.`,
    guest_declined: (p) => `${p.guest} hat ${p.meeting} abgesagt.`,
    guest_proposed: (p) => `${p.guest} schlägt ${p.when} für ${p.meeting} vor.`,
    summary_arrived: (p) => `Die Zusammenfassung von ${p.meeting} ist da.`,
    summary_inbox: () => 'Eine Besprechungszusammenfassung ist da. Wählen Sie den Termin.',
    digest: (p) => digestBody(p, 'Warten auf Ihre Antwort: {n}.', 'Neu seit gestern: {m}.'),
  },
};

const LOCALES: Readonly<Record<AppLanguage, string>> = { en: 'en-US', es: 'es-ES', pt: 'pt-BR', fr: 'fr-FR', de: 'de-DE' };

/** "Fri, Dec 4, 6:00 PM" in the language and zone; the ISO text itself when it cannot be read. */
export function formatWhen(iso: string, timeZone: string, language: AppLanguage): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(LOCALES[language], { timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      .format(date)
      .replace(/[\u202f\u00a0]/g, ' ');
  } catch {
    return new Intl.DateTimeFormat(LOCALES[language], { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
      .format(date)
      .replace(/[\u202f\u00a0]/g, ' ');
  }
}

/** One line of user data: no line breaks, no typographic characters, at most `max` characters. */
export function cleanPart(value: string | null | undefined, max = 80): string {
  const text = (value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text;
}

/** A count as digits ("0" when absent or not a count). */
function countPart(value: string | undefined): string {
  return value !== undefined && /^\d{1,4}$/.test(value) ? String(Number(value)) : '0';
}

export function headingFor(kind: PushKind, language: AppLanguage): string {
  const headings = HEADINGS[language];
  if (kind.startsWith('guest_')) return headings.guests;
  if (kind.startsWith('summary_')) return headings.summaries;
  return headings.requests;
}

/** Title and body of one push in one language. */
export function renderPush(kind: PushKind, params: PushParams, language: AppLanguage, timeZone: string): { title: string; body: string } {
  const filled = {
    title: cleanPart(params.title) || HEADINGS[language].requests,
    contact: cleanPart(params.contact) || cleanPart(params.title) || HEADINGS[language].requests,
    guest: cleanPart(params.guest) || A_GUEST[language],
    meeting: cleanPart(params.meeting) || YOUR_MEETING[language],
    when: params.when ? formatWhen(params.when, timeZone, language) : '',
    needs: countPart(params.needs),
    moved: countPart(params.moved),
  };
  return { title: headingFor(kind, language), body: BODIES[language][kind](filled) };
}
