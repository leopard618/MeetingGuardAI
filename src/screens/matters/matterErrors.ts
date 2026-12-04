/**
 * The message key for a failed matter action: the server's reason first, then the generic one.
 * A4: a rate_limited error says which limit was reached (details.limit).
 * Dec 3 audit: a not_allowed error may say why it refused (details.why: the time is no longer
 * free, it has passed, the request is not running, a meeting is already booked...), so the
 * message is no longer "outside what you confirmed" for every refusal.
 */
import { MATTER_LIMIT_KINDS, MATTER_REFUSAL_WHYS } from '../../core/aiContract';
import { errorMessageKey, type AppError } from '../../core/errors';

/** A5: a streamed answer that could not start (the screen then asks the callable instead). */
export function isStreamUnavailable(error: unknown): boolean {
  return (error as { details?: { stream?: unknown } } | null)?.details?.stream === 'unavailable';
}

/** A5: the matters screen listens, so a consent_required answer anywhere shows the consent. */
const consentListeners = new Set<() => void>();

export function onConsentRequired(listener: () => void): () => void {
  consentListeners.add(listener);
  return () => {
    consentListeners.delete(listener);
  };
}

/** The key of the message; a consent_required error also tells the matters screen to show the consent. */
export function matterErrorKey(error: AppError): string {
  const reason = (error.details as { reason?: unknown } | undefined)?.reason;
  const limit = (error.details as { limit?: unknown } | undefined)?.limit;
  const why = (error.details as { why?: unknown } | undefined)?.why;
  if (reason === 'rate_limited' && typeof limit === 'string' && (MATTER_LIMIT_KINDS as readonly string[]).includes(limit)) return `matters:errors.limit.${limit}`;
  if (reason === 'stale_draft') return 'matters:errors.stale';
  if (reason === 'not_allowed') {
    return typeof why === 'string' && (MATTER_REFUSAL_WHYS as readonly string[]).includes(why) ? `matters:errors.why.${why}` : 'matters:errors.notAllowed';
  }
  if (reason === 'consent_required') {
    for (const listener of [...consentListeners]) listener();
    return 'matters:errors.consent';
  }
  if (reason === 'not_configured' || error.code === 'not_configured') return 'matters:errors.unavailable';
  return errorMessageKey(error.code);
}
