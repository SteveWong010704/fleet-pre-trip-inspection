/**
 * Which depots count in the Executive Dashboard and the email reports.
 *
 * A depot that is still testing (or not started yet) is switched off in Manage Route, Depo,
 * Region: its drivers can still inspect and the records stay in Inspection Audit, but no report
 * counts it. A depot can also have a start date: days before it are not counted, so a depot
 * that started on the 15th is not reported as "not done" for the 1st to the 14th.
 *
 * Off days: a depot (branch) can have weekly off days, e.g. SP is off on Friday; a route can have its
 * own (feeder routes: FDSP off on Thursday), otherwise it follows its depot. On an off day the route
 * is not expected: it is neither "not done" nor counted in the rate. An inspection done anyway counts.
 */

export interface ReportDepotLike {
  code?: string;
  id?: string;
  countInReports?: boolean;
  reportsFrom?: string;
  offDays?: number[];
}

export interface ReportRouteLike {
  code?: string;
  id?: string;
  depotId?: string;
  offDays?: number[];
}

export interface ReportScope {
  /** Depot codes switched off */
  excluded: Set<string>;
  /** Depot code -> first day (YYYY-MM-DD) that counts */
  from: Map<string, string>;
  /** Depot code -> weekly off days (0 = Sunday … 6 = Saturday) */
  depotOff: Map<string, number[]>;
  /** Route code -> its own weekly off days ([] = works every day); a route not here follows its depot */
  routeOff: Map<string, number[]>;
  /** Route code -> depot code (from the route table) */
  routeDepot: Map<string, string>;
}

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Off days as stored: unique whole numbers 0-6, sorted; undefined when not a list */
export function cleanOffDays(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return [...new Set(value.map((d) => Number(d)).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b);
}

/** "Fri", "Thu, Sat", or '' */
export const offDaysLabel = (days: readonly number[] | undefined): string => (days || []).map((d) => WEEKDAY_SHORT[d]).join(', ');

const weekdayOf = (date: string): number => new Date(`${date}T00:00:00Z`).getUTCDay();

export const REPORTS_FROM_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A start date as stored: a valid YYYY-MM-DD, or '' */
export function cleanReportsFrom(value: unknown): string {
  const s = String(value ?? '').trim();
  if (!REPORTS_FROM_RE.test(s)) return '';
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? '' : s;
}

export const depotCountsInReports = (d: ReportDepotLike | undefined): boolean => d?.countInReports !== false;

export function buildReportScope(depots: ReportDepotLike[], routes: ReportRouteLike[] = []): ReportScope {
  const excluded = new Set<string>();
  const from = new Map<string, string>();
  const depotOff = new Map<string, number[]>();
  const routeOff = new Map<string, number[]>();
  const routeDepot = new Map<string, string>();
  for (const d of depots || []) {
    const code = String(d.code || d.id || '').trim().toUpperCase();
    if (!code) continue;
    if (!depotCountsInReports(d)) excluded.add(code);
    const start = cleanReportsFrom(d.reportsFrom);
    if (start) from.set(code, start);
    const off = cleanOffDays(d.offDays);
    if (off?.length) depotOff.set(code, off);
  }
  for (const r of routes || []) {
    const code = String(r.code || r.id || '').trim().toUpperCase();
    if (!code) continue;
    const depot = String(r.depotId || '').trim().toUpperCase();
    if (depot && !routeDepot.has(code)) routeDepot.set(code, depot);
    const off = cleanOffDays(r.offDays);
    if (off) routeOff.set(code, off);
  }
  return { excluded, from, depotOff, routeOff, routeDepot };
}

/** The weekly off days of a route: its own, otherwise its depot's (depot = the route table's, else the one given) */
export function routeOffDays(scope: ReportScope, route: unknown, depot?: unknown): number[] {
  const code = String(route ?? '').trim().toUpperCase();
  const own = code ? scope.routeOff.get(code) : undefined;
  if (own) return own;
  const dep = scope.routeDepot.get(code) || String(depot ?? '').trim().toUpperCase();
  return scope.depotOff.get(dep) || [];
}

/** Is this route (of this depot) off on this day (YYYY-MM-DD)? */
export function isOffDay(scope: ReportScope, route: unknown, depot: unknown, date: string): boolean {
  if (!date) return false;
  const off = routeOffDays(scope, route, depot);
  return off.length > 0 && off.includes(weekdayOf(date));
}

/** Does this depot count at all (any day)? */
export const isReportedDepot = (scope: ReportScope, depot: unknown): boolean =>
  !scope.excluded.has(String(depot ?? '').trim().toUpperCase());

/** Does this depot count on this day (YYYY-MM-DD)? */
export function countsOn(scope: ReportScope, depot: unknown, date: string): boolean {
  const code = String(depot ?? '').trim().toUpperCase();
  if (scope.excluded.has(code)) return false;
  const start = scope.from.get(code);
  return !start || !date || date >= start;
}
