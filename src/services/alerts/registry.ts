/**
 * Fired / acknowledged alert registry (owner: alerts). PURE reducers + JSON (de)serialization.
 * Persisted per user in `mg:{uid}:alerts.state` (wiped with the user's local data at sign-out).
 *
 * Key = "<notification identifier>@<fireAt>": a rescheduled meeting (new fire time) is a new key,
 * so it alerts again; the same delivery seen twice (OS notification + in-app timer, or a re-render)
 * is shown only once.
 *
 * 1.7.1 "Stop reminders": `stopped` holds the meeting occurrences the user silenced, keyed
 * "<meetingId>@<start epoch ms>" with the instant the mark expires (the meeting's end). The planner
 * skips their remaining alerts; a meeting moved to another time has another key, so it rings again.
 */
import { REGISTRY_RETENTION_MS } from './constants';

export interface RegistryEntry {
  /** When it was first shown / delivered (UTC ISO). */
  at: string;
  /** The user handled it (acknowledge / snooze / open). */
  ack: boolean;
}

export interface AlertRegistryState {
  v: 1;
  entries: Record<string, RegistryEntry>;
  lastReconcileAt: string | null;
  /** 1.7.1: silenced occurrences, stopKey -> expiry (UTC ISO). Absent while empty. */
  stopped?: Record<string, string>;
}

/** "<meetingId>@<start epoch ms>": the same instant in any ISO spelling gives the same key. */
export function stopKey(meetingId: string, startAt: string | number): string {
  const ms = typeof startAt === 'number' ? startAt : Date.parse(startAt);
  return `${meetingId}@${ms}`;
}

export function isStopped(state: AlertRegistryState, meetingId: string, startAt: string | number): boolean {
  return state.stopped !== undefined && stopKey(meetingId, startAt) in state.stopped;
}

/** Silences the remaining alerts of one occurrence until `until` (its end). */
export function markStopped(state: AlertRegistryState, meetingId: string, startAt: string, until: string): AlertRegistryState {
  const key = stopKey(meetingId, startAt);
  if (state.stopped?.[key] === until) return state;
  return { ...state, stopped: { ...(state.stopped ?? {}), [key]: until } };
}

export function emptyRegistry(): AlertRegistryState {
  return { v: 1, entries: {}, lastReconcileAt: null };
}

export function registryKey(identifier: string, fireAt: string): string {
  return `${identifier}@${fireAt}`;
}

export function hasFired(state: AlertRegistryState, key: string): boolean {
  return key in state.entries;
}

export function isAcknowledged(state: AlertRegistryState, key: string): boolean {
  return state.entries[key]?.ack === true;
}

export function markFired(state: AlertRegistryState, key: string, now: Date): AlertRegistryState {
  if (state.entries[key]) return state;
  return { ...state, entries: { ...state.entries, [key]: { at: now.toISOString(), ack: false } } };
}

export function markAcknowledged(state: AlertRegistryState, key: string, now: Date): AlertRegistryState {
  const current = state.entries[key];
  if (current?.ack) return state;
  return {
    ...state,
    entries: { ...state.entries, [key]: { at: current?.at ?? now.toISOString(), ack: true } },
  };
}

export function withLastReconcile(state: AlertRegistryState, now: Date): AlertRegistryState {
  return { ...state, lastReconcileAt: now.toISOString() };
}

/** Drops entries older than the retention window, and stop marks whose meeting has ended. */
export function pruneRegistry(state: AlertRegistryState, now: Date, retentionMs = REGISTRY_RETENTION_MS): AlertRegistryState {
  const cutoff = now.getTime() - retentionMs;
  const entries: Record<string, RegistryEntry> = {};
  let changed = false;
  for (const [key, entry] of Object.entries(state.entries)) {
    if (Date.parse(entry.at) >= cutoff) entries[key] = entry;
    else changed = true;
  }
  let stopped = state.stopped;
  if (stopped !== undefined) {
    const kept: Record<string, string> = {};
    for (const [key, until] of Object.entries(stopped)) {
      if (Date.parse(until) >= now.getTime()) kept[key] = until;
      else changed = true;
    }
    stopped = Object.keys(kept).length > 0 ? kept : undefined;
    if (stopped === undefined) changed = true;
  }
  if (!changed) return state;
  const next: AlertRegistryState = { v: 1, entries, lastReconcileAt: state.lastReconcileAt };
  if (stopped !== undefined) next.stopped = stopped;
  return next;
}

/** Union of two registries (ack wins, earliest `at` wins). */
export function mergeRegistries(a: AlertRegistryState, b: AlertRegistryState): AlertRegistryState {
  const entries: Record<string, RegistryEntry> = { ...a.entries };
  for (const [key, entry] of Object.entries(b.entries)) {
    const current = entries[key];
    entries[key] = current
      ? { at: current.at <= entry.at ? current.at : entry.at, ack: current.ack || entry.ack }
      : entry;
  }
  const last = [a.lastReconcileAt, b.lastReconcileAt].filter((value): value is string => value !== null).sort();
  const merged: AlertRegistryState = { v: 1, entries, lastReconcileAt: last[last.length - 1] ?? null };
  if (a.stopped !== undefined || b.stopped !== undefined) merged.stopped = { ...(a.stopped ?? {}), ...(b.stopped ?? {}) };
  return merged;
}

/** Tolerant parse of the stored JSON (invalid entries are skipped; invalid JSON => empty). */
export function parseRegistry(raw: string | null): AlertRegistryState {
  if (!raw) return emptyRegistry();
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return emptyRegistry();
  }
  if (typeof value !== 'object' || value === null) return emptyRegistry();
  const record = value as { entries?: unknown; lastReconcileAt?: unknown; stopped?: unknown };
  const entries: Record<string, RegistryEntry> = {};
  if (typeof record.entries === 'object' && record.entries !== null) {
    for (const [key, entry] of Object.entries(record.entries as Record<string, unknown>)) {
      if (typeof entry !== 'object' || entry === null) continue;
      const { at, ack } = entry as { at?: unknown; ack?: unknown };
      if (typeof at === 'string' && Number.isFinite(Date.parse(at))) {
        entries[key] = { at, ack: ack === true };
      }
    }
  }
  const lastReconcileAt =
    typeof record.lastReconcileAt === 'string' && Number.isFinite(Date.parse(record.lastReconcileAt))
      ? record.lastReconcileAt
      : null;
  const state: AlertRegistryState = { v: 1, entries, lastReconcileAt };
  if (typeof record.stopped === 'object' && record.stopped !== null) {
    const stopped: Record<string, string> = {};
    for (const [key, until] of Object.entries(record.stopped as Record<string, unknown>)) {
      if (/^[A-Za-z0-9_-]{1,128}@-?\d+$/.test(key) && typeof until === 'string' && Number.isFinite(Date.parse(until))) stopped[key] = until;
    }
    if (Object.keys(stopped).length > 0) state.stopped = stopped;
  }
  return state;
}

export function serializeRegistry(state: AlertRegistryState): string {
  return JSON.stringify(state);
}
