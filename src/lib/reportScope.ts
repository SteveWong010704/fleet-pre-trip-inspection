/**
 * Which depots count in the Executive Dashboard and the email reports.
 *
 * A depot that is still testing (or not started yet) is switched off in Manage Route, Depo,
 * Region: its drivers can still inspect and the records stay in Inspection Audit, but no report
 * counts it. A depot can also have a start date: days before it are not counted, so a depot
 * that started on the 15th is not reported as "not done" for the 1st to the 14th.
 */

export interface ReportDepotLike {
  code?: string;
  id?: string;
  countInReports?: boolean;
  reportsFrom?: string;
}

export interface ReportScope {
  /** Depot codes switched off */
  excluded: Set<string>;
  /** Depot code -> first day (YYYY-MM-DD) that counts */
  from: Map<string, string>;
}

export const REPORTS_FROM_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A start date as stored: a valid YYYY-MM-DD, or '' */
export function cleanReportsFrom(value: unknown): string {
  const s = String(value ?? '').trim();
  if (!REPORTS_FROM_RE.test(s)) return '';
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? '' : s;
}

export const depotCountsInReports = (d: ReportDepotLike | undefined): boolean => d?.countInReports !== false;

export function buildReportScope(depots: ReportDepotLike[]): ReportScope {
  const excluded = new Set<string>();
  const from = new Map<string, string>();
  for (const d of depots || []) {
    const code = String(d.code || d.id || '').trim().toUpperCase();
    if (!code) continue;
    if (!depotCountsInReports(d)) excluded.add(code);
    const start = cleanReportsFrom(d.reportsFrom);
    if (start) from.set(code, start);
  }
  return { excluded, from };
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
