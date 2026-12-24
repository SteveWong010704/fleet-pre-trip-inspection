import { shiftDay } from './truckStatusModel';

/** Inspections stay in the system this long; older ones are only in the backups */
const KEPT_DAYS = 45;

/**
 * Splits a date filter into weeks, newest first, so a screen can show the last days at once and add
 * the older ones behind it. '' = no limit on that side. Together the parts are exactly the filter.
 */
export function datesInParts(from: string, to: string, today: string, days = 7): { dateFrom: string; dateTo: string }[] {
  const keptFrom = shiftDay(today, -KEPT_DAYS);
  const oldest = from > keptFrom ? from : keptFrom;
  const parts: { dateFrom: string; dateTo: string }[] = [];
  let last = to && to < today ? to : today;
  let end = to; // the newest part also takes what is dated after today
  for (;;) {
    const start = shiftDay(last, 1 - days);
    if (start <= oldest) return [...parts, { dateFrom: from, dateTo: end }];
    parts.push({ dateFrom: start, dateTo: end });
    last = end = shiftDay(start, -1);
  }
}

/** Puts freshly loaded records in place of the same ones shown already, and adds the new ones. */
export function withLoaded<T extends { id: string }>(shown: readonly T[], loaded: readonly T[]): T[] {
  const byId = new Map(shown.map((r) => [r.id, r]));
  for (const r of loaded) byId.set(r.id, r);
  return [...byId.values()];
}
