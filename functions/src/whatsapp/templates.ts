/**
 * M13: the message templates the bot starts conversations with
 * (docs/v2/WhatsApp-Templates-2026-11-12.md, sections 3 and 7). Pure: the registry, the value
 * cleaner, the time and date phrases, and the rendering used in preview mode (the same text sent
 * as an ordinary message before Meta approves the templates).
 *
 * The texts below must stay equal to what is submitted to Meta (section 3): a test pins them.
 * Product text rule: plain punctuation only (no em or en dashes, no ellipsis character, no curly
 * quotes); the templates use straight quotes around titles, never guillemets (section 5).
 */
import { addDaysToLocalDate, getZonedParts, isValidTimeZone, todayInZone } from '../shared/time';
import type { AppLanguage } from '../shared/aiContract';

/**
 * Meta's language codes, exactly as submitted and as the status sync stores them. Portuguese is
 * Brazilian (the app's pt texts are pt-BR), and Meta has no plain "pt".
 */
export const TEMPLATE_LANGUAGES = ['en', 'es', 'pt_BR', 'fr', 'de'] as const;
export type TemplateLanguage = (typeof TEMPLATE_LANGUAGES)[number];
export type OutboundKind = 'agenda' | 'debrief' | 'confirmation' | 'commitments' | 'task' | 'followup' | 'welcome';

/** The tap payload prefixes (`<prefix>:<sendId>`), one per quick-reply button. */
export const TAP_PREFIXES = {
  agenda: 'wa_agenda',
  debrief: 'wa_debrief',
  skip: 'wa_skip',
  meeting: 'wa_meeting',
  commit: 'wa_commit',
  done: 'wa_done',
  later: 'wa_later',
} as const;
export type TapAction = keyof typeof TAP_PREFIXES;

interface TemplateTexts {
  header: string;
  /** Body with {{1}}, {{2}}, ... */
  body: string;
  footer: string | null;
  buttons: string[];
}

export interface TemplateDefinition {
  name: string;
  kind: OutboundKind;
  params: number;
  /** message_send_ttl_seconds submitted with the template. */
  ttlSeconds: number;
  /** One tap action per quick-reply button, in button order. */
  taps: TapAction[];
  texts: Record<TemplateLanguage, TemplateTexts>;
}

const FOOTER: Record<TemplateLanguage, string> = {
  en: 'Reply STOP to turn off these messages.',
  es: 'Responde STOP para desactivar estos mensajes.',
  pt_BR: 'Responda STOP para desativar estas mensagens.',
  fr: 'Répondez STOP pour désactiver ces messages.',
  de: 'Antworten Sie STOP, um diese Nachrichten abzuschalten.',
};
const HOUR = 3600;

export const TEMPLATES: Readonly<Record<OutboundKind, TemplateDefinition>> = {
  agenda: {
    name: 'mg_daily_agenda_v1',
    kind: 'agenda',
    params: 2,
    ttlSeconds: 6 * HOUR,
    taps: ['agenda'],
    texts: {
      en: {
        header: 'Your day',
        body: 'Here is your agenda for today from Meeting Guard AI: {{1}}. Tasks: {{2}}.\n\nTap "See my day" for the full list with times and places.',
        footer: FOOTER.en,
        buttons: ['See my day'],
      },
      es: {
        header: 'Tu día',
        body: 'Esta es tu agenda de hoy en Meeting Guard AI: {{1}}. Tareas: {{2}}.\n\nToca "Ver mi día" para ver la lista completa con horarios y lugares.',
        footer: FOOTER.es,
        buttons: ['Ver mi día'],
      },
      pt_BR: {
        header: 'Seu dia',
        body: 'Esta é sua agenda de hoje no Meeting Guard AI: {{1}}. Tarefas: {{2}}.\n\nToque em "Ver meu dia" para ver a lista completa com horários e locais.',
        footer: FOOTER.pt_BR,
        buttons: ['Ver meu dia'],
      },
      fr: {
        // fr and de reworded at submission (Dec 2026): Meta's check flagged the first French text as Marketing.
        header: 'Votre agenda du jour',
        body: 'Votre agenda Meeting Guard AI pour aujourd\'hui: {{1}}. Tâches: {{2}}.\n\nVous recevez ce message car vous avez activé l\'agenda quotidien. Touchez "Voir ma journée" pour la liste complète avec les heures et les lieux.',
        footer: FOOTER.fr,
        buttons: ['Voir ma journée'],
      },
      de: {
        header: 'Ihre Agenda für heute',
        body: 'Ihre Meeting Guard AI Agenda für heute: {{1}}. Aufgaben: {{2}}.\n\nSie erhalten diese Nachricht, weil Sie die tägliche Agenda eingeschaltet haben. Tippen Sie auf "Mein Tag", um die vollständige Liste mit Zeiten und Orten zu sehen.',
        footer: FOOTER.de,
        buttons: ['Mein Tag'],
      },
    },
  },
  debrief: {
    name: 'mg_debrief_prompt_v1',
    kind: 'debrief',
    params: 1,
    ttlSeconds: 3 * HOUR,
    taps: ['debrief', 'skip'],
    texts: {
      en: {
        header: 'How did it go?',
        body: 'Your meeting "{{1}}" has ended. Do you want to note what was agreed?\n\nTap "Debrief" and tell me who does what, and by when. I will turn it into tasks for you to confirm.',
        footer: FOOTER.en,
        buttons: ['Debrief', 'Not this time'],
      },
      es: {
        header: '¿Cómo te fue?',
        body: 'Tu reunión "{{1}}" ya terminó. ¿Quieres anotar lo que se acordó?\n\nToca "Resumen" y cuéntame quién hace qué y para cuándo. Lo convertiré en tareas para que las confirmes.',
        footer: FOOTER.es,
        buttons: ['Resumen', 'Esta vez no'],
      },
      pt_BR: {
        header: 'Como foi?',
        body: 'Sua reunião "{{1}}" terminou. Quer anotar o que foi combinado?\n\nToque em "Resumo" e me diga quem faz o quê e até quando. Eu transformo isso em tarefas para você confirmar.',
        footer: FOOTER.pt_BR,
        buttons: ['Resumo', 'Agora não'],
      },
      fr: {
        header: "Comment ça s'est passé?",
        body: 'Votre réunion "{{1}}" est terminée. Voulez-vous noter ce qui a été convenu?\n\nTouchez "Compte rendu" et dites-moi qui fait quoi, et pour quand. J\'en ferai des tâches à confirmer.',
        footer: FOOTER.fr,
        buttons: ['Compte rendu', 'Pas cette fois'],
      },
      de: {
        header: 'Wie ist es gelaufen?',
        body: 'Ihr Meeting "{{1}}" ist zu Ende. Möchten Sie festhalten, was vereinbart wurde?\n\nTippen Sie auf "Nachbesprechung" und sagen Sie mir, wer was bis wann macht. Ich mache daraus Aufgaben zum Bestätigen.',
        footer: FOOTER.de,
        buttons: ['Nachbesprechung', 'Diesmal nicht'],
      },
    },
  },
  confirmation: {
    name: 'mg_meeting_confirmation_v1',
    kind: 'confirmation',
    params: 2,
    ttlSeconds: 12 * HOUR,
    taps: ['meeting'],
    texts: {
      en: {
        header: 'Meeting saved',
        body: 'Meeting Guard AI saved your meeting "{{1}}" for {{2}}.\n\nTap "Details" to see it here, or open the app to change it.',
        footer: FOOTER.en,
        buttons: ['Details'],
      },
      es: {
        header: 'Reunión guardada',
        body: 'Meeting Guard AI guardó tu reunión "{{1}}" para el {{2}}.\n\nToca "Detalles" para verla aquí, o abre la app para cambiarla.',
        footer: FOOTER.es,
        buttons: ['Detalles'],
      },
      pt_BR: {
        header: 'Reunião salva',
        body: 'O Meeting Guard AI salvou sua reunião "{{1}}" para {{2}}.\n\nToque em "Detalhes" para vê-la aqui, ou abra o app para alterá-la.',
        footer: FOOTER.pt_BR,
        buttons: ['Detalhes'],
      },
      fr: {
        header: 'Réunion enregistrée',
        body: 'Meeting Guard AI a enregistré votre réunion "{{1}}" pour {{2}}.\n\nTouchez "Détails" pour la voir ici, ou ouvrez l\'application pour la modifier.',
        footer: FOOTER.fr,
        buttons: ['Détails'],
      },
      de: {
        header: 'Meeting gespeichert',
        body: 'Meeting Guard AI hat Ihr Meeting "{{1}}" für {{2}} gespeichert.\n\nTippen Sie auf "Details", um es hier zu sehen, oder öffnen Sie die App, um es zu ändern.',
        footer: FOOTER.de,
        buttons: ['Details'],
      },
    },
  },
  commitments: {
    name: 'mg_commitments_ready_v1',
    kind: 'commitments',
    params: 2,
    ttlSeconds: 12 * HOUR,
    taps: ['commit'],
    texts: {
      en: {
        header: 'Commitments to review',
        body: 'Your notetaker\'s summary of "{{1}}" on {{2}} is filed in Meeting Guard AI. It lists commitments you can turn into tasks.\n\nTap "Commitments" or write commitments to review them. Nothing is added until you reply.',
        footer: FOOTER.en,
        buttons: ['Commitments'],
      },
      es: {
        header: 'Compromisos por revisar',
        body: 'La minuta de tu asistente de notas sobre "{{1}}" del {{2}} ya está archivada en Meeting Guard AI. Tiene compromisos que puedes convertir en tareas.\n\nToca "Compromisos" o escribe compromisos para revisarlos. No se agrega nada hasta que respondas.',
        footer: FOOTER.es,
        buttons: ['Compromisos'],
      },
      pt_BR: {
        header: 'Compromissos para revisar',
        body: 'O resumo do seu assistente de anotações sobre "{{1}}" do dia {{2}} foi arquivado no Meeting Guard AI. Ele traz compromissos que você pode transformar em tarefas.\n\nToque em "Compromissos" ou escreva compromissos para revisá-los. Nada é adicionado até você responder.',
        footer: FOOTER.pt_BR,
        buttons: ['Compromissos'],
      },
      fr: {
        header: 'Engagements à examiner',
        body: 'Le compte rendu de votre outil de prise de notes pour "{{1}}" du {{2}} est classé dans Meeting Guard AI. Il contient des engagements que vous pouvez transformer en tâches.\n\nTouchez "Engagements" ou écrivez engagements pour les examiner. Rien n\'est ajouté avant votre réponse.',
        footer: FOOTER.fr,
        buttons: ['Engagements'],
      },
      de: {
        header: 'Zusagen zur Prüfung',
        body: 'Die Zusammenfassung Ihres Notiz-Assistenten zu "{{1}}" vom {{2}} ist in Meeting Guard AI abgelegt. Sie enthält Zusagen, die Sie in Aufgaben umwandeln können.\n\nTippen Sie auf "Zusagen" oder schreiben Sie Zusagen, um sie zu prüfen. Es wird nichts hinzugefügt, bevor Sie antworten.',
        footer: FOOTER.de,
        buttons: ['Zusagen'],
      },
    },
  },
  task: {
    name: 'mg_task_reminder_v1',
    kind: 'task',
    params: 2,
    ttlSeconds: 1 * HOUR,
    taps: ['done', 'later'],
    texts: {
      en: {
        header: 'Task reminder',
        body: 'Reminder from Meeting Guard AI: your task "{{1}}", due {{2}}.\n\nTap "Mark as done" when it is finished, or "Remind me in 1 hour".',
        footer: FOOTER.en,
        buttons: ['Mark as done', 'Remind me in 1 hour'],
      },
      es: {
        header: 'Recordatorio de tarea',
        body: 'Recordatorio de Meeting Guard AI: tu tarea "{{1}}", para {{2}}.\n\nToca "Marcar como hecha" cuando la termines, o "Recuérdamelo en 1 hora".',
        footer: FOOTER.es,
        buttons: ['Marcar como hecha', 'Recuérdamelo en 1 hora'],
      },
      pt_BR: {
        header: 'Lembrete de tarefa',
        body: 'Lembrete do Meeting Guard AI: sua tarefa "{{1}}", para {{2}}.\n\nToque em "Marcar como feita" quando terminar, ou em "Lembrar em 1 hora".',
        footer: FOOTER.pt_BR,
        buttons: ['Marcar como feita', 'Lembrar em 1 hora'],
      },
      fr: {
        header: 'Rappel de tâche',
        body: 'Rappel de Meeting Guard AI: votre tâche "{{1}}", prévue {{2}}.\n\nTouchez "Marquer terminée" quand elle est finie, ou "Rappel dans 1 heure".',
        footer: FOOTER.fr,
        buttons: ['Marquer terminée', 'Rappel dans 1 heure'],
      },
      de: {
        header: 'Aufgabenerinnerung',
        body: 'Erinnerung von Meeting Guard AI: Ihre Aufgabe "{{1}}", fällig {{2}}.\n\nTippen Sie auf "Erledigt", wenn sie fertig ist, oder auf "In 1 Stunde erinnern".',
        footer: FOOTER.de,
        buttons: ['Erledigt', 'In 1 Stunde erinnern'],
      },
    },
  },
  followup: {
    // v2 (Nov 25 2026): Meta approved the English v1 as Marketing, which the gate never sends.
    name: 'mg_followup_reminder_v2',
    kind: 'followup',
    params: 3,
    ttlSeconds: 1 * HOUR,
    taps: ['done', 'later'],
    texts: {
      en: {
        header: 'Follow-up task reminder',
        body: 'Reminder from Meeting Guard AI: your follow-up task with {{1}}, "{{2}}", due {{3}}.\n\nTap "Mark as done" when it is finished, or "Remind me in 1 hour".',
        footer: FOOTER.en,
        buttons: ['Mark as done', 'Remind me in 1 hour'],
      },
      es: {
        header: 'Recordatorio de seguimiento',
        body: 'Recordatorio de Meeting Guard AI: tu tarea de seguimiento con {{1}}, "{{2}}", para {{3}}.\n\nToca "Marcar como hecha" cuando la termines, o "Recuérdamelo en 1 hora".',
        footer: FOOTER.es,
        buttons: ['Marcar como hecha', 'Recuérdamelo en 1 hora'],
      },
      pt_BR: {
        header: 'Lembrete de acompanhamento',
        body: 'Lembrete do Meeting Guard AI: sua tarefa de acompanhamento com {{1}}, "{{2}}", para {{3}}.\n\nToque em "Marcar como feita" quando terminar, ou em "Lembrar em 1 hora".',
        footer: FOOTER.pt_BR,
        buttons: ['Marcar como feita', 'Lembrar em 1 hora'],
      },
      fr: {
        header: 'Rappel de suivi',
        body: 'Rappel de Meeting Guard AI: votre tâche de suivi avec {{1}}, "{{2}}", prévue {{3}}.\n\nTouchez "Marquer terminée" quand elle est finie, ou "Rappel dans 1 heure".',
        footer: FOOTER.fr,
        buttons: ['Marquer terminée', 'Rappel dans 1 heure'],
      },
      de: {
        header: 'Follow-up-Erinnerung',
        body: 'Erinnerung von Meeting Guard AI: Ihre Follow-up-Aufgabe mit {{1}}, "{{2}}", fällig {{3}}.\n\nTippen Sie auf "Erledigt", wenn sie fertig ist, oder auf "In 1 Stunde erinnern".',
        footer: FOOTER.de,
        buttons: ['Erledigt', 'In 1 Stunde erinnern'],
      },
    },
  },
  welcome: {
    name: 'mg_optin_welcome_v1',
    kind: 'welcome',
    params: 1,
    ttlSeconds: 12 * HOUR,
    taps: [],
    texts: {
      en: {
        header: 'WhatsApp messages are on',
        body: 'You turned on WhatsApp messages from Meeting Guard AI for {{1}}.\n\nYou can change them at any time in the app, in Settings > Integrations > WhatsApp assistant. Reply STOP here to turn them all off.',
        footer: null,
        buttons: [],
      },
      es: {
        header: 'Mensajes de WhatsApp activados',
        body: 'Activaste los mensajes de WhatsApp de Meeting Guard AI para {{1}}.\n\nPuedes cambiarlos cuando quieras en la app, en Ajustes > Integraciones > Asistente de WhatsApp. Responde STOP aquí para desactivarlos todos.',
        footer: null,
        buttons: [],
      },
      pt_BR: {
        header: 'Mensagens do WhatsApp ativadas',
        body: 'Você ativou as mensagens de WhatsApp do Meeting Guard AI para {{1}}.\n\nVocê pode alterá-las quando quiser no app, em Configurações > Integrações > Assistente do WhatsApp. Responda STOP aqui para desativar todas.',
        footer: null,
        buttons: [],
      },
      fr: {
        header: 'Messages WhatsApp activés',
        body: 'Vous avez activé les messages WhatsApp de Meeting Guard AI pour {{1}}.\n\nVous pouvez les modifier à tout moment dans l\'application, dans Paramètres > Intégrations > Assistant WhatsApp. Répondez STOP ici pour tous les désactiver.',
        footer: null,
        buttons: [],
      },
      de: {
        header: 'WhatsApp-Nachrichten sind an',
        body: 'Sie haben WhatsApp-Nachrichten von Meeting Guard AI für {{1}} eingeschaltet.\n\nSie können sie jederzeit in der App ändern, unter Einstellungen > Integrationen > WhatsApp-Assistent. Antworten Sie hier STOP, um alle abzuschalten.',
        footer: null,
        buttons: [],
      },
    },
  },
};

const TEMPLATE_LANGUAGE_OF: Readonly<Record<string, TemplateLanguage>> = { en: 'en', es: 'es', pt: 'pt_BR', fr: 'fr', de: 'de' };

/** The app language's templates (Dec 2026: pt, fr and de added); anything unknown gets English. */
export function templateLanguageOf(language: AppLanguage | string): TemplateLanguage {
  return Object.prototype.hasOwnProperty.call(TEMPLATE_LANGUAGE_OF, language) ? TEMPLATE_LANGUAGE_OF[language]! : 'en';
}

export function isTemplateLanguage(value: unknown): value is TemplateLanguage {
  return (TEMPLATE_LANGUAGES as readonly unknown[]).includes(value);
}

// ---------------------------------------------------------------------------------------------
// The value cleaner (section 3): one line, collapsed spaces, cut at a word, never empty
// ---------------------------------------------------------------------------------------------

export function cleanValue(value: string | null | undefined, max: number, fallback: string): string {
  const flat = (value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (flat.length === 0) return fallback;
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  const word = space >= Math.floor(max / 2) ? cut.slice(0, space) : cut;
  return word.replace(/[\s,;:.-]+$/, '') || fallback;
}

export const FALLBACK_MEETING: Readonly<Record<TemplateLanguage, string>> = { en: 'Meeting', es: 'Reunión', pt_BR: 'Reunião', fr: 'Réunion', de: 'Meeting' };

// ---------------------------------------------------------------------------------------------
// Time and date phrases ("H:MM" 24-hour with no leading zero on the hour)
// ---------------------------------------------------------------------------------------------

export function hourMinute(instant: Date, timeZone: string): { hour: number; text: string } {
  const parts = getZonedParts(instant, timeZone);
  return { hour: parts.hour, text: `${parts.hour}:${String(parts.minute).padStart(2, '0')}` };
}

/** The preposition before a clock time; Spanish and Portuguese use the singular for the hour 1. */
export function atClock(language: TemplateLanguage, hour: number, text: string): string {
  switch (language) {
    case 'es':
      return `${hour === 1 ? 'a la' : 'a las'} ${text}`;
    case 'pt_BR':
      return `${hour === 1 ? 'à' : 'às'} ${text}`;
    case 'fr':
      return `à ${text}`;
    case 'de':
      return `um ${text}`;
    default:
      return `at ${text}`;
  }
}

/** "at 9:30" / "a las 9:30" ("a la 1:30") / "às 9:30" ("à 1:30") / "à 9:30" / "um 9:30". */
export function atTime(language: TemplateLanguage, instant: Date, timeZone: string): string {
  const { hour, text } = hourMinute(instant, timeZone);
  return atClock(language, hour, text);
}

interface DateWords {
  weekdays: readonly string[];
  months: readonly string[];
  shortDate(day: number, month: string): string;
  weekdayDate(weekday: string, day: number, month: string): string;
  today: string;
  tomorrow: string;
  /** The due moment on another day, before the time: "on Fri, Nov 13". */
  onDate(weekdayDate: string): string;
}

const DATE_WORDS: Readonly<Record<TemplateLanguage, DateWords>> = {
  en: {
    weekdays: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    months: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
    shortDate: (day, month) => `${month} ${day}`,
    weekdayDate: (weekday, day, month) => `${weekday}, ${month} ${day}`,
    today: 'today',
    tomorrow: 'tomorrow',
    onDate: (date) => `on ${date}`,
  },
  es: {
    weekdays: ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'],
    months: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
    shortDate: (day, month) => `${day} ${month}`,
    weekdayDate: (weekday, day, month) => `${weekday} ${day} ${month}`,
    today: 'hoy',
    tomorrow: 'mañana',
    onDate: (date) => `el ${date}`,
  },
  pt_BR: {
    weekdays: ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'],
    months: ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'],
    shortDate: (day, month) => `${day} de ${month}`,
    weekdayDate: (weekday, day, month) => `${weekday}, ${day} de ${month}`,
    today: 'hoje',
    tomorrow: 'amanhã',
    onDate: (date) => date,
  },
  fr: {
    weekdays: ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'],
    months: ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'],
    shortDate: (day, month) => `${day} ${month}`,
    weekdayDate: (weekday, day, month) => `${weekday} ${day} ${month}`,
    today: "aujourd'hui",
    tomorrow: 'demain',
    onDate: (date) => `le ${date}`,
  },
  de: {
    weekdays: ['So.', 'Mo.', 'Di.', 'Mi.', 'Do.', 'Fr.', 'Sa.'],
    months: ['Jan.', 'Feb.', 'März', 'Apr.', 'Mai', 'Juni', 'Juli', 'Aug.', 'Sept.', 'Okt.', 'Nov.', 'Dez.'],
    shortDate: (day, month) => `${day}. ${month}`,
    weekdayDate: (weekday, day, month) => `${weekday}, ${day}. ${month}`,
    today: 'heute',
    tomorrow: 'morgen',
    onDate: (date) => `am ${date}`,
  },
};

function localDateParts(date: string): { year: number; month: number; day: number; weekday: number } {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return { year, month, day, weekday };
}

/** "Oct 16" / "16 oct" / "16 de out" / "16 oct." / "16. Okt.". */
export function shortDate(language: TemplateLanguage, date: string): string {
  const p = localDateParts(date);
  const words = DATE_WORDS[language];
  return words.shortDate(p.day, words.months[p.month - 1]!);
}

/** "Fri, Nov 13" / "vie 13 nov" / "sex, 13 de nov" / "ven. 13 nov." / "Fr., 13. Nov.". */
export function weekdayDate(language: TemplateLanguage, date: string): string {
  const p = localDateParts(date);
  const words = DATE_WORDS[language];
  return words.weekdayDate(words.weekdays[p.weekday]!, p.day, words.months[p.month - 1]!);
}

/** "today" in the template language (a reminder with no due time). */
export function todayWord(language: TemplateLanguage): string {
  return DATE_WORDS[language].today;
}

/**
 * The due moment of a reminder: "today at 16:00", "tomorrow at 9:00", "on Fri, Oct 16 at 9:00";
 * es "hoy a las 16:00", "el vie 16 oct a las 9:00"; pt "amanhã às 9:00"; fr "le ven. 16 oct. à
 * 9:00"; de "am Fr., 16. Okt. um 9:00".
 */
export function dueMoment(language: TemplateLanguage, due: Date, timeZone: string, now: Date): string {
  const zone = isValidTimeZone(timeZone) ? timeZone : 'UTC';
  const dueDate = todayInZone(zone, due);
  const today = todayInZone(zone, now);
  const time = atTime(language, due, zone);
  const words = DATE_WORDS[language];
  if (dueDate === today) return `${words.today} ${time}`;
  if (dueDate === addDaysToLocalDate(today, 1)) return `${words.tomorrow} ${time}`;
  return `${words.onDate(weekdayDate(language, dueDate))} ${time}`;
}


// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

export interface RenderedTemplate {
  name: string;
  language: TemplateLanguage;
  params: string[];
  /** `<prefix>:<sendId>` per quick-reply button, in order. */
  payloads: string[];
}

export function renderTemplate(kind: OutboundKind, language: TemplateLanguage, params: readonly string[], sendId: string): RenderedTemplate {
  const definition = TEMPLATES[kind];
  if (params.length !== definition.params) throw new Error(`template ${definition.name} takes ${definition.params} values`);
  return {
    name: definition.name,
    language,
    params: [...params],
    payloads: definition.taps.map((tap) => `${TAP_PREFIXES[tap]}:${sendId}`),
  };
}

/** The same message as plain text (preview mode, and the tests): header, body, footer. */
export function previewText(kind: OutboundKind, language: TemplateLanguage, params: readonly string[]): string {
  const texts = TEMPLATES[kind].texts[language];
  const body = texts.body.replace(/\{\{(\d+)\}\}/g, (_match, index: string) => params[Number(index) - 1] ?? '');
  return [`*${texts.header}*`, body, ...(texts.footer ? [`_${texts.footer}_`] : [])].join('\n\n');
}

/** Button titles for preview mode (in-window reply buttons allow 20 characters, not 25). */
export function previewButtons(kind: OutboundKind, language: TemplateLanguage, payloads: readonly string[]): { id: string; title: string }[] {
  const titles = TEMPLATES[kind].texts[language].buttons;
  return payloads.map((id, index) => ({ id, title: (titles[index] ?? '').slice(0, 20) }));
}

/** Parses `<prefix>:<sendId>`; null for anything else. */
export function parseTap(payload: string): { action: TapAction; sendId: string } | null {
  const colon = payload.indexOf(':');
  if (colon <= 0) return null;
  const prefix = payload.slice(0, colon);
  const sendId = payload.slice(colon + 1);
  if (!/^[0-9a-f]{32}$/.test(sendId)) return null;
  const entry = (Object.entries(TAP_PREFIXES) as [TapAction, string][]).find(([, value]) => value === prefix);
  return entry ? { action: entry[0], sendId } : null;
}
