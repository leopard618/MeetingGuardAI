/**
 * Server-side executor for CONFIRMED AiActions over WhatsApp (docs/v1/ARCHITECTURE.md §27). This is
 * the ONLY place the server mutates meetings; everywhere else the app executes confirmed actions
 * itself.
 *
 * Safety invariants:
 * - uid comes ONLY from the server-matched whatsappLinks doc (the webhook resolves it; nothing
 *   in the payload can choose a uid).
 * - Every action is re-validated with the SAME zod contract (aiActionSchema) right before it is
 *   applied, even though pendingActions were server-written.
 * - All reads and writes are `users/{uid}/meetings/*`: owner-scoped by construction.
 * - Written documents match the exact shape firestore.rules isValidMeeting accepts (source
 *   'whatsapp' is in the rules enum) and the app's parseMeetingDoc reads, so the Admin-SDK
 *   bypass grants nothing the client path would not.
 * - Execution idempotency lives in session.claimPendingActions (one atomic claim per proposal);
 *   a double tap or Meta redelivery never reaches this module twice for the same proposal.
 * - Recurrence scopes 'occurrence' and 'following' need the app's split/override engine and are
 *   NOT supported here: such actions are reported unsupported (the webhook already filters them
 *   out at proposal time; this is defense in depth).
 * - Zoom (provider zoom, url null, integration enabled): reuses the zoom handlers best-effort;
 *   a failure never fails the action - the meeting keeps url null and the app's details screen
 *   heals it via ensureLink (§24).
 *
 * Logs: uid, meeting ids and counts only - never titles, URLs or message text.
 */
import * as logger from 'firebase-functions/logger';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';

import {
  AI_LIMITS,
  aiActionSchema,
  conferenceDetailsSchema,
  meetingLocationSchema,
  recurrenceRuleSchema,
  type AiAction,
  type AiMeetingChanges,
  type AiMeetingDraft,
  type AiTaskChanges,
  type AiTaskDraft,
  type AppLanguage,
} from '../shared/aiContract';
import { isValidTimeZone, toLocalDate, toLocalTime } from '../assistant/time';
import { formatMeetingSummary, type BotMeetingSummaryInput } from './messages';

/** Tombstone title; must equal TOMBSTONE_TITLE in src/core/types.ts (scrub parity). */
export const WHATSAPP_TOMBSTONE_TITLE = 'Deleted meeting';

// ---------------------------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------------------------

export interface MeetingStore {
  /** Raw users/{uid}/meetings/{id} data, or undefined when the document does not exist. */
  getMeeting(uid: string, meetingId: string): Promise<unknown>;
  /** Creates users/{uid}/meetings/{id} (fails when it exists). */
  createMeeting(uid: string, meetingId: string, doc: Record<string, unknown>): Promise<void>;
  /** Partial update; keys are Firestore field paths. */
  updateMeetingFields(uid: string, meetingId: string, fields: Record<string, unknown>): Promise<void>;
  newMeetingId(): string;
}

/** Best-effort Zoom reuse (wired to the zoom handlers while ZOOM_ENABLED; absent otherwise). */
export interface ZoomHooks {
  ensureLink(uid: string, meetingId: string): Promise<void>;
  sync(uid: string, meetingId: string): Promise<void>;
  remove(uid: string, meetingId: string, zoomMeetingId: string): Promise<void>;
}

export interface TaskStore {
  /** Raw users/{uid}/tasks/{id} data, or undefined when the document does not exist. */
  getTask(uid: string, taskId: string): Promise<unknown>;
  /** Creates users/{uid}/tasks/{id} (fails when it exists). */
  createTask(uid: string, taskId: string, doc: Record<string, unknown>): Promise<void>;
  /** Partial update; keys are Firestore field paths. */
  updateTaskFields(uid: string, taskId: string, fields: Record<string, unknown>): Promise<void>;
  /** Hard delete (tasks have no tombstones). */
  deleteTask(uid: string, taskId: string): Promise<void>;
  newTaskId(): string;
}

export interface ExecutorDeps {
  store: MeetingStore;
  /** v5 task actions over WhatsApp. Absent in older wirings: task actions count unsupported. */
  tasks?: TaskStore;
  now: () => Date;
  zoom?: ZoomHooks;
}

export interface ExecutionResult {
  applied: number;
  /** Actions skipped because this surface cannot apply them (occurrence/following scopes). */
  unsupported: number;
  /** Actions that failed validation or hit a missing/tombstoned meeting. */
  failed: number;
}

// ---------------------------------------------------------------------------------------------
// Stored meeting documents (lenient read, like the zoom handler's)
// ---------------------------------------------------------------------------------------------

const storedMeetingSchema = z.object({
  title: z.string().catch(''),
  startAt: z.string(),
  durationMinutes: z.number().catch(60),
  timezone: z.string().catch('UTC'),
  allDay: z.boolean().catch(false),
  deletedAt: z.string().nullable().catch(null),
  conference: conferenceDetailsSchema.nullable().catch(null),
  location: meetingLocationSchema.nullable().catch(null),
  external: z.record(z.string(), z.unknown()).catch({}),
  recurrence: recurrenceRuleSchema.nullable().catch(null),
  seriesId: z.string().nullable().catch(null),
});
type StoredMeeting = z.infer<typeof storedMeetingSchema>;

function parseStoredMeeting(raw: unknown): StoredMeeting | null {
  const parsed = storedMeetingSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function storedZoomId(external: Record<string, unknown>): string | null {
  const value = external['zoomMeetingId'];
  return typeof value === 'string' && /^[0-9]{1,32}$/.test(value) ? value : null;
}

// ---------------------------------------------------------------------------------------------
// Draft -> document (the exact shape firestore.rules isValidMeeting accepts)
// ---------------------------------------------------------------------------------------------

function usableZone(zone: string, fallback: string): string {
  if (isValidTimeZone(zone)) return zone;
  return isValidTimeZone(fallback) ? fallback : 'UTC';
}

function toParticipants(list: AiMeetingDraft['participants']): { email: string; name: string | null; status: null }[] {
  const byEmail = new Map<string, { email: string; name: string | null; status: null }>();
  for (const item of list) {
    const email = item.email.trim().toLowerCase();
    if (!byEmail.has(email)) {
      const name = item.name?.trim() ?? '';
      byEmail.set(email, { email, name: name.length > 0 ? name : null, status: null });
    }
  }
  return [...byEmail.values()].slice(0, AI_LIMITS.maxParticipants);
}

function normalizedAlertTimes(times: readonly number[] | null): number[] | null {
  if (times === null) return null;
  return [...new Set(times)].sort((a, b) => b - a);
}

/** Builds a complete meeting document from a validated draft. Exported for tests. */
export function draftToMeetingDoc(
  uid: string,
  meetingId: string,
  draft: AiMeetingDraft,
  confidence: number,
  now: Date,
  fallbackTimezone: string,
): Record<string, unknown> {
  const timezone = usableZone(draft.timezone, fallbackTimezone);
  const start = new Date(Date.parse(draft.startAt));
  const startAt = start.toISOString();
  const nowIso = now.toISOString();
  const recurrence = draft.recurrence ?? null;
  const doc: Record<string, unknown> = {
    userId: uid,
    title: draft.title,
    description: draft.description,
    startAt,
    durationMinutes: draft.durationMinutes,
    timezone,
    allDay: draft.allDay,
    date: toLocalDate(start, timezone),
    time: toLocalTime(start, timezone),
    location: draft.location,
    conference: draft.conference,
    participants: toParticipants(draft.participants),
    source: 'whatsapp',
    confidence,
    language: draft.language,
    preparationTips: draft.preparationTips.map((tip) => tip.trim()).filter((tip) => tip.length > 0),
    customAlertTimes: normalizedAlertTimes(draft.customAlertTimes),
    alertIntensity: null,
    notes: null,
    status: 'scheduled',
    external: {},
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  };
  // Sparse like the app (SPARSE_MEETING_KEYS): absent while null.
  if (recurrence !== null) {
    doc.recurrence = recurrence;
    doc.seriesId = meetingId;
  }
  return doc;
}

/** Field-path updates for a changes payload against the stored document. Exported for tests. */
export function changesToFieldUpdates(
  changes: AiMeetingChanges,
  stored: StoredMeeting,
  meetingId: string,
  now: Date,
): Record<string, unknown> {
  const fields: Record<string, unknown> = { updatedAt: now.toISOString() };
  if (changes.title !== undefined) fields.title = changes.title;
  if (changes.description !== undefined) fields.description = changes.description;
  if (changes.durationMinutes !== undefined) fields.durationMinutes = changes.durationMinutes;
  if (changes.allDay !== undefined) fields.allDay = changes.allDay;
  if (changes.language !== undefined) fields.language = changes.language;
  if (changes.location !== undefined) fields.location = changes.location;
  if (changes.conference !== undefined) fields.conference = changes.conference;
  if (changes.participants !== undefined) fields.participants = toParticipants(changes.participants);
  if (changes.preparationTips !== undefined) {
    fields.preparationTips = changes.preparationTips.map((tip) => tip.trim()).filter((tip) => tip.length > 0);
  }
  if (changes.customAlertTimes !== undefined) fields.customAlertTimes = normalizedAlertTimes(changes.customAlertTimes);
  if (changes.recurrence !== undefined) {
    fields.recurrence = changes.recurrence;
    if (changes.recurrence === null) {
      // Overrides without a rule are dead data (the rules reject them).
      fields.recurrenceOverrides = null;
    } else if (stored.seriesId === null) {
      fields.seriesId = meetingId;
    }
  }
  const timezone = changes.timezone !== undefined ? usableZone(changes.timezone, stored.timezone) : stored.timezone;
  const startIso = changes.startAt !== undefined ? new Date(Date.parse(changes.startAt)).toISOString() : stored.startAt;
  if (changes.startAt !== undefined || changes.timezone !== undefined) {
    if (changes.timezone !== undefined) fields.timezone = timezone;
    if (changes.startAt !== undefined) fields.startAt = startIso;
    const start = new Date(Date.parse(startIso));
    if (!Number.isNaN(start.getTime())) {
      fields.date = toLocalDate(start, usableZone(timezone, 'UTC'));
      fields.time = toLocalTime(start, usableZone(timezone, 'UTC'));
    }
  }
  return fields;
}

/** The scrub set of tombstoneMeeting in src/core/types.ts (content never outlives a delete). */
export function tombstoneFieldUpdates(now: Date): Record<string, unknown> {
  const nowIso = now.toISOString();
  return {
    title: WHATSAPP_TOMBSTONE_TITLE,
    description: '',
    location: null,
    conference: null,
    participants: [],
    preparationTips: [],
    customAlertTimes: null,
    alertIntensity: null,
    notes: null,
    confidence: null,
    recurrence: null,
    recurrenceOverrides: null,
    deletedAt: nowIso,
    updatedAt: nowIso,
  };
}

// ---------------------------------------------------------------------------------------------
// Tasks (v5): stored documents, draft -> document, changes -> field updates
// ---------------------------------------------------------------------------------------------

const storedTaskSchema = z.object({
  title: z.string().catch(''),
  dueDate: z.string().nullable().catch(null),
  dueTime: z.string().nullable().catch(null),
  timezone: z.string().catch('UTC'),
  reminderMinutesBefore: z.number().nullable().catch(null),
  status: z.string().catch('open'),
  completedAt: z.string().nullable().catch(null),
});
type StoredTask = z.infer<typeof storedTaskSchema>;

function parseStoredTask(raw: unknown): StoredTask | null {
  const parsed = storedTaskSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function toTaskPeople(list: AiTaskDraft['people']): { name: string; email: string | null }[] {
  return list
    .map((person) => ({ name: person.name.trim(), email: person.email }))
    .filter((person) => person.name.length > 0)
    .slice(0, 20);
}

/**
 * Builds a complete task document from a validated draft: the exact shape firestore.rules
 * isValidTask accepts and the app's parseTaskDoc reads (the due invariants come revalidated
 * from aiTaskDraftSchema). Exported for tests.
 */
export function draftToTaskDoc(
  uid: string,
  draft: AiTaskDraft,
  now: Date,
  fallbackTimezone: string,
  linkedMeetingId: string | null = null,
): Record<string, unknown> {
  const nowIso = now.toISOString();
  const dueTime = draft.dueDate === null ? null : draft.dueTime;
  return {
    userId: uid,
    title: draft.title,
    description: draft.description,
    dueDate: draft.dueDate,
    dueTime,
    timezone: usableZone(fallbackTimezone, 'UTC'),
    reminderMinutesBefore: dueTime === null ? null : draft.reminderMinutesBefore,
    status: 'open',
    meetingId: draft.meetingId ?? linkedMeetingId,
    people: toTaskPeople(draft.people),
    completedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Field updates for task changes, with the due invariants applied against the STORED values
 * (clearing the date clears the time and the reminder; a time never exists without a date; a
 * reminder never without a time; completedAt tracks the status). Exported for tests.
 */
export function taskChangesToFieldUpdates(
  changes: AiTaskChanges,
  stored: StoredTask,
  now: Date,
): Record<string, unknown> {
  const nowIso = now.toISOString();
  const fields: Record<string, unknown> = { updatedAt: nowIso };
  if (changes.title !== undefined) fields.title = changes.title;
  if (changes.description !== undefined) fields.description = changes.description;
  if (changes.meetingId !== undefined) fields.meetingId = changes.meetingId;
  if (changes.people !== undefined) fields.people = toTaskPeople(changes.people);
  if (changes.dueDate !== undefined || changes.dueTime !== undefined || changes.reminderMinutesBefore !== undefined) {
    const dueDate = changes.dueDate !== undefined ? changes.dueDate : stored.dueDate;
    const dueTime = dueDate === null ? null : changes.dueTime !== undefined ? changes.dueTime : stored.dueTime;
    const reminder =
      dueTime === null
        ? null
        : changes.reminderMinutesBefore !== undefined
          ? changes.reminderMinutesBefore
          : stored.reminderMinutesBefore;
    fields.dueDate = dueDate;
    fields.dueTime = dueTime;
    fields.reminderMinutesBefore = reminder;
  }
  if (changes.status !== undefined && changes.status !== stored.status) {
    fields.status = changes.status;
    fields.completedAt = changes.status === 'done' ? nowIso : null;
  }
  return fields;
}

async function executeCreateTask(
  uid: string,
  action: Extract<AiAction, { type: 'create_task' }>,
  tasks: TaskStore,
  now: () => Date,
  fallbackTimezone: string,
  linkedMeetingId: string | null = null,
): Promise<void> {
  const taskId = tasks.newTaskId();
  await tasks.createTask(uid, taskId, draftToTaskDoc(uid, action.task, now(), fallbackTimezone, linkedMeetingId));
  logger.info('whatsapp.action_applied', { uid, type: action.type, taskId });
}

async function executeUpdateTask(
  uid: string,
  action: Extract<AiAction, { type: 'update_task' }>,
  tasks: TaskStore,
  now: () => Date,
): Promise<'applied' | 'failed'> {
  const stored = parseStoredTask(await tasks.getTask(uid, action.taskId));
  if (stored === null) return 'failed';
  await tasks.updateTaskFields(uid, action.taskId, taskChangesToFieldUpdates(action.changes, stored, now()));
  logger.info('whatsapp.action_applied', { uid, type: action.type, taskId: action.taskId });
  return 'applied';
}

async function executeDeleteTask(
  uid: string,
  action: Extract<AiAction, { type: 'delete_task' }>,
  tasks: TaskStore,
): Promise<'applied' | 'failed'> {
  const stored = parseStoredTask(await tasks.getTask(uid, action.taskId));
  if (stored === null) return 'applied'; // Already gone: the goal state is reached.
  await tasks.deleteTask(uid, action.taskId);
  logger.info('whatsapp.action_applied', { uid, type: action.type, taskId: action.taskId });
  return 'applied';
}

// ---------------------------------------------------------------------------------------------
// Zoom reuse (best effort, never fatal)
// ---------------------------------------------------------------------------------------------

async function bestEffortZoom(uid: string, meetingId: string, what: string, work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch (error) {
    logger.warn('whatsapp.zoom_hook_failed', {
      uid,
      meetingId,
      hook: what,
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }
}

function touchesZoomSchedule(changes: AiMeetingChanges): boolean {
  return (
    changes.title !== undefined ||
    changes.startAt !== undefined ||
    changes.durationMinutes !== undefined ||
    changes.timezone !== undefined
  );
}

// ---------------------------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------------------------

function isUnsupportedScope(scope: 'occurrence' | 'series' | 'following' | undefined): boolean {
  return scope === 'occurrence' || scope === 'following';
}

async function executeCreate(
  uid: string,
  action: Extract<AiAction, { type: 'create_meeting' }>,
  deps: ExecutorDeps,
  fallbackTimezone: string,
): Promise<string> {
  const meetingId = deps.store.newMeetingId();
  const doc = draftToMeetingDoc(uid, meetingId, action.meeting, action.confidence, deps.now(), fallbackTimezone);
  await deps.store.createMeeting(uid, meetingId, doc);
  if (deps.zoom && action.meeting.conference?.provider === 'zoom' && action.meeting.conference.url === null) {
    const zoom = deps.zoom;
    await bestEffortZoom(uid, meetingId, 'create', () => zoom.ensureLink(uid, meetingId));
  }
  logger.info('whatsapp.action_applied', { uid, type: action.type, meetingId });
  return meetingId;
}

async function executeUpdate(
  uid: string,
  action: Extract<AiAction, { type: 'update_meeting' }>,
  deps: ExecutorDeps,
): Promise<'applied' | 'failed'> {
  const stored = parseStoredMeeting(await deps.store.getMeeting(uid, action.meetingId));
  if (stored === null || stored.deletedAt !== null) return 'failed';
  const fields = changesToFieldUpdates(action.changes, stored, action.meetingId, deps.now());
  await deps.store.updateMeetingFields(uid, action.meetingId, fields);
  if (deps.zoom && storedZoomId(stored.external) !== null && touchesZoomSchedule(action.changes)) {
    const zoom = deps.zoom;
    await bestEffortZoom(uid, action.meetingId, 'sync', () => zoom.sync(uid, action.meetingId));
  }
  if (deps.zoom && action.changes.conference?.provider === 'zoom' && action.changes.conference.url === null) {
    const zoom = deps.zoom;
    await bestEffortZoom(uid, action.meetingId, 'create', () => zoom.ensureLink(uid, action.meetingId));
  }
  logger.info('whatsapp.action_applied', { uid, type: action.type, meetingId: action.meetingId });
  return 'applied';
}

async function executeDelete(
  uid: string,
  action: Extract<AiAction, { type: 'delete_meeting' }>,
  deps: ExecutorDeps,
): Promise<'applied' | 'failed'> {
  const stored = parseStoredMeeting(await deps.store.getMeeting(uid, action.meetingId));
  if (stored === null) return 'failed';
  if (stored.deletedAt !== null) return 'applied'; // Already deleted: the goal state is reached.
  const zoomId = storedZoomId(stored.external);
  if (deps.zoom && zoomId !== null) {
    const zoom = deps.zoom;
    await bestEffortZoom(uid, action.meetingId, 'delete', () => zoom.remove(uid, action.meetingId, zoomId));
  }
  await deps.store.updateMeetingFields(uid, action.meetingId, tombstoneFieldUpdates(deps.now()));
  logger.info('whatsapp.action_applied', { uid, type: action.type, meetingId: action.meetingId });
  return 'applied';
}

async function executeBulk(
  uid: string,
  action: Extract<AiAction, { type: 'bulk_update' }>,
  deps: ExecutorDeps,
): Promise<{ applied: number; failed: number }> {
  let applied = 0;
  let failed = 0;
  for (const meetingId of action.meetingIds) {
    const stored = parseStoredMeeting(await deps.store.getMeeting(uid, meetingId));
    if (stored === null || stored.deletedAt !== null) {
      failed += 1;
      continue;
    }
    const fields: Record<string, unknown> = { updatedAt: deps.now().toISOString() };
    let schedule = false;
    if (action.shiftMinutes !== null) {
      const startMs = Date.parse(stored.startAt);
      if (!Number.isFinite(startMs)) {
        failed += 1;
        continue;
      }
      const start = new Date(startMs + action.shiftMinutes * 60_000);
      fields.startAt = start.toISOString();
      fields.date = toLocalDate(start, usableZone(stored.timezone, 'UTC'));
      fields.time = toLocalTime(start, usableZone(stored.timezone, 'UTC'));
      schedule = true;
    }
    if (action.changes !== null) {
      Object.assign(fields, changesToFieldUpdates(action.changes, stored, meetingId, deps.now()));
      schedule = schedule || touchesZoomSchedule(action.changes);
    }
    await deps.store.updateMeetingFields(uid, meetingId, fields);
    if (deps.zoom && storedZoomId(stored.external) !== null && schedule) {
      const zoom = deps.zoom;
      await bestEffortZoom(uid, meetingId, 'sync', () => zoom.sync(uid, meetingId));
    }
    applied += 1;
  }
  logger.info('whatsapp.action_applied', { uid, type: action.type, meetings: action.meetingIds.length, applied, failed });
  return { applied, failed };
}

/**
 * Applies a confirmed action list. Every action is re-validated; invalid or share/list entries
 * count as failed/unsupported (share and list are answered at proposal time, never stored).
 */
export async function executeConfirmedActions(
  uid: string,
  actions: readonly unknown[],
  deps: ExecutorDeps,
  fallbackTimezone: string,
): Promise<ExecutionResult> {
  const result: ExecutionResult = { applied: 0, unsupported: 0, failed: 0 };
  // v6 combined requests: a create_task draft may point at the create_meeting action of the same
  // response, whose id only exists once we create it here. Actions run in order, so the meeting is
  // already in this map by the time its task runs; an unresolved link just leaves the task unlinked.
  const createdMeetingIds = new Map<string, string>();
  for (const candidate of actions) {
    const parsed = aiActionSchema.safeParse(candidate);
    if (!parsed.success) {
      result.failed += 1;
      continue;
    }
    const action = parsed.data;
    try {
      switch (action.type) {
        case 'create_meeting':
          createdMeetingIds.set(action.id, await executeCreate(uid, action, deps, fallbackTimezone));
          result.applied += 1;
          break;
        case 'update_meeting':
          if (isUnsupportedScope(action.scope)) {
            result.unsupported += 1;
          } else if ((await executeUpdate(uid, action, deps)) === 'applied') {
            result.applied += 1;
          } else {
            result.failed += 1;
          }
          break;
        case 'delete_meeting':
          if (isUnsupportedScope(action.scope)) {
            result.unsupported += 1;
          } else if ((await executeDelete(uid, action, deps)) === 'applied') {
            result.applied += 1;
          } else {
            result.failed += 1;
          }
          break;
        case 'bulk_update': {
          const bulk = await executeBulk(uid, action, deps);
          // Per-meeting failures surface as a PARTIAL result (applied + failed both counted),
          // so the confirm reply never claims "Done" over members that were not changed.
          result.applied += bulk.applied > 0 ? 1 : 0;
          result.failed += bulk.failed > 0 || bulk.applied === 0 ? 1 : 0;
          break;
        }
        case 'create_task':
          if (!deps.tasks) {
            result.unsupported += 1;
          } else {
            const link = action.task.meetingActionId ?? null;
            const linkedMeetingId = link === null ? null : createdMeetingIds.get(link) ?? null;
            await executeCreateTask(uid, action, deps.tasks, deps.now, fallbackTimezone, linkedMeetingId);
            result.applied += 1;
          }
          break;
        case 'update_task':
          if (!deps.tasks) result.unsupported += 1;
          else if ((await executeUpdateTask(uid, action, deps.tasks, deps.now)) === 'applied') result.applied += 1;
          else result.failed += 1;
          break;
        case 'delete_task':
          if (!deps.tasks) result.unsupported += 1;
          else if ((await executeDeleteTask(uid, action, deps.tasks)) === 'applied') result.applied += 1;
          else result.failed += 1;
          break;
        default:
          // share_meeting / list / list_tasks never reach the pending set (proposal-time replies).
          result.unsupported += 1;
          break;
      }
    } catch (error) {
      logger.error('whatsapp.action_failed', {
        uid,
        type: action.type,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      result.failed += 1;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Read-only formatting (share_meeting / list replies; executed at proposal time)
// ---------------------------------------------------------------------------------------------

export async function formatMeetingForShare(
  uid: string,
  meetingId: string,
  language: AppLanguage,
  deps: ExecutorDeps,
  /** 1.7.1: the reader's zone (See my day): date and time in it, no zone label. */
  viewerZone?: string,
): Promise<string | null> {
  const stored = parseStoredMeeting(await deps.store.getMeeting(uid, meetingId));
  if (stored === null || stored.deletedAt !== null) return null;
  const inViewerZone = viewerZone !== undefined && isValidTimeZone(viewerZone);
  const timezone = inViewerZone ? viewerZone : usableZone(stored.timezone, 'UTC');
  const start = new Date(Date.parse(stored.startAt));
  if (Number.isNaN(start.getTime())) return null;
  const summary: BotMeetingSummaryInput = {
    title: stored.title.length > 0 ? stored.title : 'Meeting',
    date: toLocalDate(start, timezone),
    time: stored.allDay ? null : toLocalTime(start, timezone),
    timezone,
    durationMinutes: Math.max(1, Math.round(stored.durationMinutes)),
    place: stored.conference?.url ?? stored.location?.address ?? stored.location?.virtualUrl ?? null,
    ...(inViewerZone ? { showZone: false } : {}),
  };
  return formatMeetingSummary(language, summary);
}

/** The task list's status words per app language. */
const TASK_LIST_WORDS: Readonly<Record<AppLanguage, { done: string; due: string }>> = {
  en: { done: 'done', due: 'due' },
  es: { done: 'hecha', due: 'vence' },
  pt: { done: 'concluída', due: 'vence' },
  fr: { done: 'terminée', due: 'échéance' },
  de: { done: 'erledigt', due: 'fällig' },
};

/** How many meetings a list reply shows at most. */
export const LIST_REPLY_LIMIT = 5;

/** One task as a WhatsApp list line: "- title (due 2026-10-15 16:00)" / "- title (done)". */
export async function formatTaskList(
  uid: string,
  taskIds: readonly string[],
  language: AppLanguage,
  deps: ExecutorDeps,
): Promise<string[]> {
  if (!deps.tasks) return [];
  const { done: doneWord, due: dueWord } = TASK_LIST_WORDS[language] ?? TASK_LIST_WORDS.en;
  const lines: string[] = [];
  for (const taskId of taskIds.slice(0, LIST_REPLY_LIMIT)) {
    const stored = parseStoredTask(await deps.tasks.getTask(uid, taskId));
    if (stored === null || stored.title.length === 0) continue;
    let suffix = '';
    if (stored.status === 'done') suffix = ` (${doneWord})`;
    else if (stored.dueDate !== null) {
      suffix = ` (${dueWord} ${stored.dueDate}${stored.dueTime !== null ? ` ${stored.dueTime}` : ''})`;
    }
    lines.push(`- ${stored.title}${suffix}`);
  }
  return lines;
}

export async function formatMeetingList(
  uid: string,
  meetingIds: readonly string[],
  language: AppLanguage,
  deps: ExecutorDeps,
): Promise<string[]> {
  const blocks: string[] = [];
  for (const meetingId of meetingIds.slice(0, LIST_REPLY_LIMIT)) {
    const block = await formatMeetingForShare(uid, meetingId, language, deps);
    if (block !== null) blocks.push(block);
  }
  return blocks;
}

// ---------------------------------------------------------------------------------------------
// Firestore adapter
// ---------------------------------------------------------------------------------------------

export function firestoreMeetingStore(db: Firestore): MeetingStore {
  const ref = (uid: string, meetingId: string) => db.doc(`users/${uid}/meetings/${meetingId}`);
  return {
    async getMeeting(uid, meetingId) {
      const snapshot = await ref(uid, meetingId).get();
      return snapshot.exists ? snapshot.data() : undefined;
    },
    async createMeeting(uid, meetingId, doc) {
      await ref(uid, meetingId).create(doc);
    },
    async updateMeetingFields(uid, meetingId, fields) {
      await ref(uid, meetingId).update(fields);
    },
    newMeetingId() {
      return db.collection('users').doc().id;
    },
  };
}

export function firestoreTaskStore(db: Firestore): TaskStore {
  const ref = (uid: string, taskId: string) => db.doc(`users/${uid}/tasks/${taskId}`);
  return {
    async getTask(uid, taskId) {
      const snapshot = await ref(uid, taskId).get();
      return snapshot.exists ? snapshot.data() : undefined;
    },
    async createTask(uid, taskId, doc) {
      await ref(uid, taskId).create(doc);
    },
    async updateTaskFields(uid, taskId, fields) {
      await ref(uid, taskId).update(fields);
    },
    async deleteTask(uid, taskId) {
      await ref(uid, taskId).delete();
    },
    newTaskId() {
      return db.collection('users').doc().id;
    },
  };
}
