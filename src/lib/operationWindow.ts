import { klDate } from './klTime';
import { WEEKDAY_SHORT, cleanReportsFrom, offDaysLabel } from './reportScope';

/**
 * When an inspection was done compared with the operation of its depot (Inspection Audit, emails):
 *   before `beforeEnd` (default 08:00)            -> Before operation
 *   from `beforeEnd` until before `afterStart`    -> During operation
 *   from `afterStart` (default 13:00)             -> After operation
 * An operation can also run through the night (20:00 to 06:00). Of the hours between two such
 * operations the first half is "After" the last one, the second half "Before" the next one.
 *
 * Whose times count: the route's own, else its depot's, else those of all depots. In each of these
 * the times of the date come first, then those of the weekday, then those of every day.
 * Times are Malaysia time (UTC+8, no daylight saving) and are set in Manage Route, Depo, Region.
 */

export interface OperationWindow {
  /** HH:MM: the operation starts; inspections before this are "Before operation" */
  beforeEnd: string;
  /** HH:MM: the operation ends; inspections from this time are "After operation" */
  afterStart: string;
}

/** The times of one depot, one route or all depots. What is not set follows the next wider one. */
export interface HoursSetting extends Partial<OperationWindow> {
  /** Weekday (0 = Sunday … 6 = Saturday) -> times */
  weekdays?: Record<string, OperationWindow>;
  /** YYYY-MM-DD -> times, e.g. of a depot that waits for a ferry */
  dates?: Record<string, OperationWindow>;
}

/** The times of all depots, and of the depots and routes that have their own */
export type OperationHours = HoursSetting & OperationWindow & {
  depots: Record<string, HoursSetting>;
  routes: Record<string, HoursSetting>;
};

export type OperationPhase = 'Before operation' | 'During operation' | 'After operation';

export const DEFAULT_OPERATION_WINDOW: OperationWindow = { beforeEnd: '08:00', afterStart: '13:00' };

const DAY = 24 * 60;
/** An operation that ends the next day: longer than this is a typing mistake (13:00 and 08:00 mixed up) */
const LONGEST_NIGHT = 16 * 60;

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const minutesOf = (hhmm: string): number => {
  const m = TIME_RE.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

const timeOf = (minutes: number): string => {
  const m = ((minutes % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/** Another start: the end moves along, so the operation stays as long as it was (or as `usual`) */
export function withStart(start: string, current: OperationWindow | undefined, usual: OperationWindow): OperationWindow {
  if (!cleanTime(start)) return { beforeEnd: '', afterStart: current?.afterStart || '' };
  const like = current?.beforeEnd && current.afterStart ? current : usual;
  return { beforeEnd: start, afterStart: timeOf(minutesOf(start) + minutesOf(like.afterStart) - minutesOf(like.beforeEnd)) };
}

export const isOvernight = (w: OperationWindow): boolean => minutesOf(w.beforeEnd) > minutesOf(w.afterStart);

/** "8:00" / "08:00" -> "08:00"; anything else -> '' */
export function cleanTime(value: unknown): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!m) return '';
  const t = `${m[1].padStart(2, '0')}:${m[2]}`;
  return TIME_RE.test(t) ? t : '';
}

/** Readable problems with a window, [] when it is fine */
export function operationWindowProblems(input: unknown): string[] {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const before = cleanTime(o.beforeEnd);
  const after = cleanTime(o.afterStart);
  const problems: string[] = [];
  if (!before) problems.push('The start of the operation must be a time, e.g. 08:00.');
  if (!after) problems.push('The end of the operation must be a time, e.g. 13:00.');
  if (before && before === after) problems.push('The operation starts and ends at the same time.');
  const length = (minutesOf(after) - minutesOf(before) + DAY) % DAY;
  if (before > after && after && length > LONGEST_NIGHT) {
    problems.push(`An operation from ${before} to ${after} the next day would last ${Math.floor(length / 60)} hours. Check the two times.`);
  }
  return problems;
}

/** A stored window, or the default when it is missing or not valid */
export function cleanOperationWindow(input: unknown): OperationWindow {
  if (operationWindowProblems(input).length) return { ...DEFAULT_OPERATION_WINDOW };
  const o = input as Record<string, unknown>;
  return { beforeEnd: cleanTime(o.beforeEnd), afterStart: cleanTime(o.afterStart) };
}

/** Minutes after midnight in Malaysia (UTC+8) of a timestamp; NaN when it is not a date */
export function klMinutesOfDay(timestamp: unknown): number {
  const ms = new Date(String(timestamp ?? '')).getTime();
  if (!timestamp || Number.isNaN(ms)) return NaN;
  const klMs = ms + 8 * 3600 * 1000;
  const dayMs = ((klMs % 86400000) + 86400000) % 86400000;
  return Math.floor(dayMs / 60000);
}

/** Before / During / After operation, or '' when the time is unknown */
export function operationPhase(timestamp: unknown, window: OperationWindow = DEFAULT_OPERATION_WINDOW): OperationPhase | '' {
  const min = klMinutesOfDay(timestamp);
  if (Number.isNaN(min)) return '';
  const w = cleanOperationWindow(window);
  const start = minutesOf(w.beforeEnd);
  const end = minutesOf(w.afterStart);
  if (start < end) return min < start ? 'Before operation' : min < end ? 'During operation' : 'After operation';
  if (min < end || min >= start) return 'During operation';
  return min < (start + end) / 2 ? 'After operation' : 'Before operation';
}

/** "08:00 – 13:00", "20:00 – 06:00 (next day)" */
export const windowLabel = (w: OperationWindow): string => `${w.beforeEnd} – ${w.afterStart}${isOvernight(w) ? ' (next day)' : ''}`;

/** Which hours of a day are what, in words */
export function phaseHours(w: OperationWindow): [OperationPhase, string][] {
  if (!isOvernight(w)) {
    return [['Before operation', `until ${w.beforeEnd}`], ['During operation', `${w.beforeEnd} – ${w.afterStart}`], ['After operation', `from ${w.afterStart}`]];
  }
  const middle = timeOf((minutesOf(w.beforeEnd) + minutesOf(w.afterStart)) / 2);
  return [['Before operation', `${middle} – ${w.beforeEnd}`], ['During operation', windowLabel(w)], ['After operation', `${w.afterStart} – ${middle}`]];
}

const codeKey = (code: unknown): string => String(code ?? '').trim().toUpperCase();

/** Readable problems with the times of a depot, a route or all depots; [] when they are fine */
export function hoursProblems(input: unknown): string[] {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  const problems = o.beforeEnd || o.afterStart ? operationWindowProblems(o) : [];
  const check = (what: string, window: unknown) => problems.push(...operationWindowProblems(window).map((p) => `${what}: ${p}`));
  for (const [day, window] of Object.entries(o.weekdays || {})) {
    if (/^[0-6]$/.test(day)) check(WEEKDAY_SHORT[Number(day)], window);
    else problems.push(`"${day}" is not a weekday.`);
  }
  for (const [date, window] of Object.entries(o.dates || {})) {
    if (cleanReportsFrom(date)) check(date.split('-').reverse().join('/'), window);
    else problems.push(`"${date}" is not a date.`);
  }
  return problems;
}

/** Only what is valid, dates in order; {} when nothing is set */
export function cleanHours(input: unknown): HoursSetting {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  const pick = (from: unknown, valid: (key: string) => unknown) => {
    const list = Object.entries((from && typeof from === 'object' ? from : {}) as Record<string, unknown>)
      .filter(([key, window]) => valid(key) && operationWindowProblems(window).length === 0)
      .map(([key, window]) => [key, cleanOperationWindow(window)] as const)
      .sort(([a], [b]) => a.localeCompare(b));
    return list.length > 0 ? Object.fromEntries(list) : undefined;
  };
  const weekdays = pick(o.weekdays, (day) => /^[0-6]$/.test(day));
  const dates = pick(o.dates, cleanReportsFrom);
  return {
    ...(operationWindowProblems(o).length === 0 ? cleanOperationWindow(o) : {}),
    ...(weekdays ? { weekdays } : {}),
    ...(dates ? { dates } : {}),
  };
}

export const hasHours = (setting: HoursSetting | undefined): boolean => Object.keys(setting || {}).length > 0;

/** "Fri, Sat, 8 dates"; '' when there are no exceptions */
export function exceptionsLabel(setting: HoursSetting | undefined): string {
  const dates = Object.keys(setting?.dates || {}).length;
  const weekdays = Object.keys(setting?.weekdays || {}).map(Number).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  return [offDaysLabel(weekdays), dates ? `${dates} date${dates === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
}

/** The stored hours. A file from before there were hours per depot has only the times of all depots. */
export function cleanOperationHours(input: unknown): OperationHours {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  const each = (from: unknown) => Object.fromEntries(
    Object.entries((from && typeof from === 'object' ? from : {}) as Record<string, unknown>)
      .map(([code, setting]) => [codeKey(code), cleanHours(setting)] as const)
      .filter(([code, setting]) => code && hasHours(setting))
  );
  return { ...DEFAULT_OPERATION_WINDOW, ...cleanHours(o), depots: each(o.depots), routes: each(o.routes) };
}

/** The times that count for a route of a depot on a day: a date, a weekday ('0' = Sunday … '6'), or '' for the usual ones */
export function operationWindowFor(hours: OperationHours, route: unknown, depot: unknown, day: string): OperationWindow {
  const weekday = day.length > 1 ? String(new Date(`${day}T00:00:00Z`).getUTCDay()) : day;
  for (const own of [hours.routes[codeKey(route)], hours.depots[codeKey(depot)], hours]) {
    const found = own?.dates?.[day] || own?.weekdays?.[weekday] || own;
    if (found?.beforeEnd && found.afterStart) return { beforeEnd: found.beforeEnd, afterStart: found.afterStart };
  }
  return DEFAULT_OPERATION_WINDOW;
}

/** The times that count for an inspection */
export const operationWindowOf = (hours: OperationHours, i: { timestamp: unknown; route?: unknown; depot?: unknown }): OperationWindow =>
  operationWindowFor(hours, i.route, i.depot, klDate(String(i.timestamp ?? '')));
