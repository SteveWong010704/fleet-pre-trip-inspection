/**
 * When an inspection was done compared with the day's operation (Inspection Audit column):
 *   before `beforeEnd` (default 08:00)            -> Before operation
 *   from `beforeEnd` until before `afterStart`    -> During operation
 *   from `afterStart` (default 13:00)             -> After operation
 * Times are Malaysia time (UTC+8, no daylight saving) and can be changed in Manage Route, Depo, Region.
 */

export interface OperationWindow {
  /** HH:MM: inspections before this are "Before operation" */
  beforeEnd: string;
  /** HH:MM: inspections from this time are "After operation" */
  afterStart: string;
}

export type OperationPhase = 'Before operation' | 'During operation' | 'After operation';

export const DEFAULT_OPERATION_WINDOW: OperationWindow = { beforeEnd: '08:00', afterStart: '13:00' };

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const minutesOf = (hhmm: string): number => {
  const m = TIME_RE.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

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
  if (!before) problems.push('"Before operation" time must be HH:MM, e.g. 08:00.');
  if (!after) problems.push('"After operation" time must be HH:MM, e.g. 13:00.');
  if (before && after && minutesOf(before) >= minutesOf(after)) problems.push('"After operation" must start later than "Before operation" ends.');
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
  if (min < minutesOf(w.beforeEnd)) return 'Before operation';
  if (min >= minutesOf(w.afterStart)) return 'After operation';
  return 'During operation';
}
