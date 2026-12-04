/**
 * The simple assistant's overview (client feedback of December 1, 2026): the open requests as
 * plain lines (matterStatus.ts), needs-you first. Used by the home card (AssistantCard.tsx) and
 * the assistant screen. The open list comes from matterView; for the requests that wait for the
 * owner, their cards (matterView with matterId, at most MAX_CARD_READS); the owner's own records
 * (matterRecords.ts) add the contact, the booked meeting and the next reminder.
 *
 * Dec 3 audit: a failed read of the open list keeps what was shown before and sets `failed` (the
 * screen says it could not load, with Retry); it no longer reads as "no requests". The cards and
 * the records stay a convenience: a failed one simply shows less.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { toBaseLanguage } from '../../core/types';
import { useLanguage, useT } from '../../i18n';
import { matterService, type MatterOpenItem } from '../../services/matters';
import { readMatterRecord, type MatterRecord } from '../../services/matters/matterRecords';
import { matterLine, sortLines, type MatterCard, type MatterLine, type WorkHours } from './matterStatus';

/** Cards are read for at most this many requests that wait for the owner. */
const MAX_CARD_READS = 5;
/** Records are read for at most this many open requests. */
const MAX_RECORD_READS = 12;

export interface AssistantOverview {
  /** null until the first load answered. */
  open: MatterOpenItem[] | null;
  lines: MatterLine[];
  /** The last read of the open requests failed: `open` and `lines` are what was read before. */
  failed: boolean;
  reload(): Promise<void>;
}

/**
 * autoLoad false: the caller loads (reload) together with its own reads. hours: the owner's
 * working hours and days once the settings are loaded (for "Next reminder ...").
 */
export function useAssistantOverview(options: { enabled: boolean; autoLoad?: boolean; hours?: WorkHours | null }): AssistantOverview {
  const t = useT();
  const { language: appLanguage } = useLanguage();
  const language = toBaseLanguage(appLanguage);
  const [open, setOpen] = useState<MatterOpenItem[] | null>(null);
  const [cards, setCards] = useState<Record<string, MatterCard[]>>({});
  const [records, setRecords] = useState<Record<string, MatterRecord | null>>({});
  const [failed, setFailed] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reload = useCallback(async (): Promise<void> => {
    if (!options.enabled) return;
    const list = await matterService.listOpen().catch((): null => null);
    if (list === null) {
      // the lists keep their last content; the screen says the read failed
      if (alive.current) setFailed(true);
      return;
    }
    // a request without a meeting first: on a booked one the waiting card is usually only the old
    // "the goal looks reached" (it shows as finished anyway), so it must not use up the reads
    const needy = list
      .filter((item) => (item.pendingApprovals ?? 0) > 0)
      .sort((a, b) => Number(Boolean(a.meeting)) - Number(Boolean(b.meeting)))
      .slice(0, MAX_CARD_READS);
    const [pages, recs] = await Promise.all([
      Promise.all(needy.map((item) => matterService.getPage(item.matterId).catch(() => null))),
      Promise.all(list.slice(0, MAX_RECORD_READS).map((item) => readMatterRecord(item.matterId))),
    ]);
    if (!alive.current) return;
    const nextCards: Record<string, MatterCard[]> = {};
    needy.forEach((item, index) => {
      const page = pages[index];
      if (page) nextCards[item.matterId] = page.approvals;
    });
    const nextRecords: Record<string, MatterRecord | null> = {};
    list.slice(0, MAX_RECORD_READS).forEach((item, index) => {
      nextRecords[item.matterId] = recs[index] ?? null;
    });
    setCards(nextCards);
    setRecords(nextRecords);
    setOpen(list);
    setFailed(false);
  }, [options.enabled]);

  const autoLoad = options.autoLoad ?? true;
  useEffect(() => {
    if (!autoLoad) return;
    const start = (): void => {
      void reload();
    };
    start();
  }, [reload, autoLoad]);

  const hours = options.hours ?? null;
  const lines = sortLines(
    (open ?? []).map((item) =>
      matterLine({ item, cards: cards[item.matterId] ?? ((item.pendingApprovals ?? 0) > 0 ? null : []), record: records[item.matterId] ?? null, language, t, hours }),
    ),
  );
  return { open, lines, failed, reload };
}
