/**
 * The numbers behind the email reports. One ReportEngine is built per run (it reads every stored
 * inspection once) and is then asked for any number of periods and depot sets, so building the
 * report for many recipients stays cheap.
 *
 * Counting rules (by ROUTE, not by driver):
 *  - every ACTIVE route (Manage Route, Depo, Region) is expected to be inspected on every WORKING
 *    day of the period. A depot with no route there falls back to the routes of its trucks;
 *  - a route is done on a day when an inspection that day is for that route, or for the truck
 *    assigned to it. Who drove does not matter, so drivers who left never count as "not done";
 *  - a truck at Puspakom, in the workshop or parked in HQ (Truck Status) can not be inspected: a route that was not
 *    inspected because its truck was out that day is not expected that day, so it is neither done
 *    nor missed. Inspected anyway (that truck or a replacement) = done;
 *  - depots switched off for reports (testing / not started) are left out, and days before a
 *    depot's "count from" date are not expected.
 */
import { getReportingSnapshot, getCalendarDateString } from './storage';
import { getDepots, getRoutes } from './operationsService';
import type { InspectionRecord } from '../src/types';
import type { BlockFilters, PeriodFilter, ScopeFilter } from '../src/lib/emailTemplateModel';
import { buildReportScope, countsOn, isOffDay, isReportedDepot, type ReportScope } from '../src/lib/reportScope';
import { getOffRoadLookup } from './truckStatusStore';
import { getOperationHours } from './operationWindowStore';
import { klMinutesOfDay, operationPhase, operationWindowFor, type OperationHours, type OperationPhase } from '../src/lib/operationWindow';
import { routeOffRoad, type OffRoadStatus } from '../src/lib/truckStatusModel';
import { addDays, dateRange, ddmmyyyy, dayOfWeek, WEEKDAY_NAMES } from './malaysiaTime';

const UNASSIGNED = 'NO DEPOT';
const ROW_CAP = 5000;

// ---------------------------------------------------------------- depot sets

/** Which depots a number is about */
export type DepotSet = { kind: 'all' } | { kind: 'some'; depots: Set<string> };
export const ALL_DEPOTS: DepotSet = { kind: 'all' };

export const depotSetOf = (codes: string[]): DepotSet => ({ kind: 'some', depots: new Set(codes.map((c) => c.toUpperCase())) });
/** A staff member's "Assigned Depot": [] = ALL */
export const depotSetFromAssigned = (assigned: string[]): DepotSet => (assigned.length === 0 ? ALL_DEPOTS : depotSetOf(assigned));

export function intersectDepotSets(a: DepotSet, b: DepotSet): DepotSet {
  if (a.kind === 'all') return b;
  if (b.kind === 'all') return a;
  const keep = new Set<string>();
  for (const d of a.depots) if (b.depots.has(d)) keep.add(d);
  return { kind: 'some', depots: keep };
}
export const inDepotSet = (set: DepotSet, depots: string[]) => (set.kind === 'all' ? true : depots.some((d) => set.depots.has(d)));
export const isEmptyDepotSet = (set: DepotSet) => (set.kind === 'all' ? false : set.depots.size === 0);
export const depotSetCodes = (set: DepotSet): string[] => (set.kind === 'all' ? [] : [...set.depots].sort());
/** Is this one depot code inside the set? */
export const hasDepot = (set: DepotSet, code: string): boolean => (set.kind === 'all' ? true : set.depots.has(code));

export interface RegionInfo {
  id: string;
  name: string;
}

/** A schedule's or block's depot / region choice as a set of depot codes */
export function scopeToDepotSet(scope: ScopeFilter | undefined): DepotSet {
  if (!scope || scope.mode === 'all') return ALL_DEPOTS;
  if (scope.mode === 'depots') return depotSetOf(scope.depots);
  const wanted = new Set(scope.regions.map((r) => r.toUpperCase()));
  return depotSetOf(
    getDepots()
      .filter((d: any) => wanted.has(String(d.regionId || '').toUpperCase()))
      .map((d: any) => String(d.code || d.id || ''))
      .filter(Boolean)
  );
}

// ---------------------------------------------------------------- periods

export interface ReportPeriod {
  type: PeriodFilter['type'];
  from: string;
  to: string;
  /** Working days inside the period */
  dates: string[];
  label: string;
  single: boolean;
}

export function resolvePeriod(filter: PeriodFilter, today: string, isWorkingDay: (date: string) => boolean): ReportPeriod {
  const yesterday = addDays(today, -1);
  let from = yesterday;
  let to = yesterday;
  switch (filter.type) {
    case 'today': from = to = today; break;
    case 'lastWorkingDay': {
      let d = yesterday;
      for (let i = 0; i < 14 && !isWorkingDay(d); i++) d = addDays(d, -1);
      from = to = d;
      break;
    }
    case 'last7': from = addDays(yesterday, -6); break;
    case 'last30': from = addDays(yesterday, -29); break;
    case 'monthToDate': from = `${yesterday.slice(0, 7)}-01`; break;
    case 'lastN': from = addDays(yesterday, -(Math.min(90, Math.max(1, Math.trunc(Number(filter.days)) || 14)) - 1)); break;
    case 'lastWeek': {
      // the Monday to Sunday that ended before this week began
      const dow = dayOfWeek(today);
      const monday = addDays(today, -((dow + 6) % 7));
      from = addDays(monday, -7);
      to = addDays(monday, -1);
      break;
    }
    case 'lastMonth': {
      const y = Number(today.slice(0, 4));
      const m = Number(today.slice(5, 7));
      const py = m === 1 ? y - 1 : y;
      const pm = m === 1 ? 12 : m - 1;
      from = `${py}-${String(pm).padStart(2, '0')}-01`;
      to = addDays(`${today.slice(0, 7)}-01`, -1);
      break;
    }
    case 'custom':
      from = filter.from || yesterday;
      to = filter.to || from;
      if (from > to) from = to;
      break;
    default: break; // yesterday
  }
  const dates = dateRange(from, to).filter(isWorkingDay);
  return {
    type: filter.type,
    from,
    to,
    dates,
    label: from === to ? ddmmyyyy(from) : `${ddmmyyyy(from)} – ${ddmmyyyy(to)}`,
    single: from === to,
  };
}

export const weekdayOf = (date: string) => WEEKDAY_NAMES[dayOfWeek(date)];

/**
 * The period to compare with ("vs before"). One day: the working day before it (Monday is
 * compared with Saturday, not with Sunday, which has no routes). Longer: the same number of
 * days just before it.
 */
export function previousPeriod(period: ReportPeriod, isWorkingDay: (date: string) => boolean): ReportPeriod {
  if (period.single) {
    let d = addDays(period.from, -1);
    for (let i = 0; i < 14 && !isWorkingDay(d); i++) d = addDays(d, -1);
    return { type: 'custom', from: d, to: d, dates: isWorkingDay(d) ? [d] : [], label: ddmmyyyy(d), single: true };
  }
  const len = dateRange(period.from, period.to).length;
  const to = addDays(period.from, -1);
  const from = addDays(to, -(len - 1));
  return {
    type: 'custom', from, to, dates: dateRange(from, to).filter(isWorkingDay),
    label: from === to ? ddmmyyyy(from) : `${ddmmyyyy(from)} – ${ddmmyyyy(to)}`, single: from === to,
  };
}

/** Only the chosen days of the week count (the label stays the same) */
export function onlyWeekdays(period: ReportPeriod, weekdays: number[] | undefined): ReportPeriod {
  if (!weekdays || weekdays.length === 0) return period;
  return { ...period, dates: period.dates.filter((d) => weekdays.includes(dayOfWeek(d))) };
}

// ---------------------------------------------------------------- results

export interface RouteStat {
  /** The route code */
  key: string;
  route: string;
  /** Always one depot: the route's home depot */
  depots: string[];
  /** The truck assigned to the route, else the last truck inspected for it */
  vehicle: string;
  /** Working days the route was expected in the period (fewer when the depot started later or its truck was out) */
  expectedDays: number;
  /** Only when expectedDays is 0: the truck was at Puspakom / in the workshop / parked in HQ on every working day */
  offRoad?: OffRoadStatus;
  missedDays: number;
  missedDates: string[];
  /** Working days in a row with no inspection, counted back from the last missed day of the period (may reach before the period) */
  missedInRow: number;
  lastInspection: string;
  /** Who did the most recent inspection of this route (not necessarily in the period) */
  lastDriver: string;
}

export interface DepotStat {
  depot: string;
  depotName: string;
  routes: number;
  /** Routes inspected on every working day */
  inspected: number;
  /** Routes that could not be inspected: the truck was at Puspakom / in the workshop / parked in HQ the whole period.
   *  routes = inspected + puspakom + workshop + parked + missing */
  puspakom: number;
  workshop: number;
  parked: number;
  /** Routes missed on at least one working day */
  missing: number;
  /** Inspections done as % of inspections expected */
  rate: number;
  stats: RouteStat[];
}

export interface Population {
  routes: RouteStat[];
  totals: { routes: number; inspected: number; puspakom: number; workshop: number; parked: number; missing: number; rate: number; expectedDays: number; doneDays: number };
  depots: DepotStat[];
}

export interface GroundedRow { date: string; vehicleNo: string; depot: string; driver: string; defect: string }
export interface UninspectedVehicleRow { vehicleNo: string; depot: string; route: string; lastDriver: string; lastInspection: string }
export interface TimingRow { date: string; time: string; operation: OperationPhase | ''; depot: string; route: string; vehicleNo: string; driver: string; result: string }
export interface TrendRow { date: string; label: string; rate: number; inspected: number; expected: number }

const outCounts = (stats: RouteStat[]) => ({
  puspakom: stats.filter((r) => r.offRoad === 'PUSPAKOM').length,
  workshop: stats.filter((r) => r.offRoad === 'WORKSHOP').length,
  parked: stats.filter((r) => r.offRoad === 'PARKED').length,
});
const pct = (done: number, expected: number) => (expected > 0 ? Math.round((done / expected) * 100) : 100);
const plateKey = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase();
const codeKey = (v: unknown) => String(v ?? '').trim().toUpperCase();

/** The route written on an inspection, if it is a real one (old records carry placeholders) */
export function inspectionRoute(route: unknown): string {
  const r = String(route ?? '').trim();
  if (!r || r === 'General Route' || r === 'Default Route' || r.startsWith('Route-')) return '';
  return r.toUpperCase();
}

interface ExpectedRoute { code: string; depot: string; vehicle: string; trucks: Set<string> }
interface RouteVisit { driver: string; vehicle: string }

// ---------------------------------------------------------------- the engine

export class ReportEngine {
  private readonly scope: ReportScope;
  private readonly routes: ExpectedRoute[] = [];
  private readonly routeDays = new Map<string, Map<string, RouteVisit>>(); // route -> date -> who / which truck
  private readonly vehicleDays = new Map<string, Map<string, string>>(); // plate -> date -> driver name
  private readonly failsByDate = new Map<string, InspectionRecord[]>();
  private readonly byDate = new Map<string, InspectionRecord[]>();
  private readonly vehicles: ReturnType<typeof getReportingSnapshot>['vehicles'];
  private readonly offRoad = getOffRoadLookup();
  private readonly depotNames = new Map<string, string>();
  private readonly statCache = new Map<string, RouteStat[]>();
  private readonly vehicleByPlate = new Map<string, ReturnType<typeof getReportingSnapshot>['vehicles'][number]>();

  constructor(private readonly isWorkingDay: (date: string) => boolean) {
    const snap = getReportingSnapshot();
    this.vehicles = snap.vehicles;
    let depots: any[] = [];
    let routeTable: any[] = [];
    try { depots = getDepots(); } catch {}
    try { routeTable = getRoutes(); } catch {}
    this.scope = buildReportScope(depots, routeTable);
    depots.forEach((d: any) => {
      const code = codeKey(d.code || d.id);
      if (code) this.depotNames.set(code, String(d.name || code));
    });
    for (const v of this.vehicles) this.vehicleByPlate.set(plateKey(v.vehicleNo), v);

    // The routes that are expected every working day
    const trucksOfRoute = new Map<string, Set<string>>();
    for (const v of this.vehicles) {
      const r = codeKey(v.assignedRoute || v.area);
      if (!r) continue;
      if (!trucksOfRoute.has(r)) trucksOfRoute.set(r, new Set());
      trucksOfRoute.get(r)!.add(plateKey(v.vehicleNo));
    }
    const expectedRoute = (code: string, depot: string, assigned: string): ExpectedRoute => {
      const trucks = new Set(trucksOfRoute.get(code) || []);
      if (assigned) trucks.add(assigned);
      return { code, depot, vehicle: assigned || [...trucks][0] || '', trucks };
    };
    const seen = new Set<string>();
    const depotsWithTable = new Set<string>();
    for (const r of routeTable) {
      const code = codeKey(r.code || r.id);
      const depot = codeKey(r.depotId) || UNASSIGNED;
      if (!code) continue;
      depotsWithTable.add(depot);
      if (r.active === false || seen.has(code) || !isReportedDepot(this.scope, depot)) continue;
      seen.add(code);
      this.routes.push(expectedRoute(code, depot, plateKey(r.assignedVehiclePlate)));
    }
    // A depot that has no route in Manage Route, Depo, Region yet: the routes of its trucks
    for (const v of this.vehicles) {
      const code = codeKey(v.assignedRoute || v.area);
      const depot = codeKey(v.branch) || UNASSIGNED;
      if (!code || seen.has(code) || depotsWithTable.has(depot) || !isReportedDepot(this.scope, depot)) continue;
      seen.add(code);
      this.routes.push(expectedRoute(code, depot, plateKey(v.vehicleNo)));
    }
    this.routes.sort((a, b) => a.depot.localeCompare(b.depot) || a.code.localeCompare(b.code));

    // A truck assigned to a route counts for that route, whatever route the record carries
    const routesOfPlate = new Map<string, string[]>();
    for (const r of this.routes) {
      if (!r.vehicle) continue;
      const list = routesOfPlate.get(r.vehicle);
      if (list) list.push(r.code);
      else routesOfPlate.set(r.vehicle, [r.code]);
    }

    for (const insp of snap.inspections) {
      const date = getCalendarDateString(insp);
      if (!date) continue;
      const plate = plateKey(insp.vehicleNo);
      const veh = this.vehicleByPlate.get(plate);
      const visit: RouteVisit = { driver: insp.driverName || '', vehicle: plate };
      const routes = new Set<string>(routesOfPlate.get(plate) || []);
      const own = inspectionRoute(insp.route) || codeKey(veh?.assignedRoute || veh?.area);
      if (own) routes.add(own);
      for (const route of routes) {
        let days = this.routeDays.get(route);
        if (!days) this.routeDays.set(route, (days = new Map()));
        days.set(date, visit);
      }
      if (plate) {
        let days = this.vehicleDays.get(plate);
        if (!days) this.vehicleDays.set(plate, (days = new Map()));
        days.set(date, insp.driverName || '');
      }
      const all = this.byDate.get(date);
      if (all) all.push(insp);
      else this.byDate.set(date, [insp]);
      if (insp.overallResult === 'Fail') {
        const list = this.failsByDate.get(date);
        if (list) list.push(insp);
        else this.failsByDate.set(date, [insp]);
      }
    }
  }

  depotName(code: string): string {
    return this.depotNames.get(code) || code;
  }

  /** The route's (or its depot's) weekly off day, and nobody inspected it anyway */
  private offDayOn(r: ExpectedRoute, date: string): boolean {
    return !this.routeDays.get(r.code)?.has(date) && isOffDay(this.scope, r.code, r.depot, date);
  }

  /** The route was not inspected that day because all its trucks were at Puspakom / in the workshop / parked in HQ */
  private offRoadOn(r: ExpectedRoute, date: string): OffRoadStatus | undefined {
    return this.routeDays.get(r.code)?.has(date) ? undefined : routeOffRoad(r.trucks, date, this.offRoad);
  }

  /** Per route: working days expected / missed in the period (whole fleet, any depot) */
  routeStats(period: ReportPeriod): RouteStat[] {
    const key = `${period.from}|${period.to}|${period.dates.join(',')}`;
    const cached = this.statCache.get(key);
    if (cached) return cached;
    const stats: RouteStat[] = [];
    for (const r of this.routes) {
      const counted = period.dates.filter((date) => countsOn(this.scope, r.depot, date) && !this.offDayOn(r, date));
      if (counted.length === 0) continue; // the depot had not started yet, or every day was its off day
      const days = this.routeDays.get(r.code);
      const expected = counted.filter((date) => !this.offRoadOn(r, date));
      const missedDates = expected.filter((date) => !days?.has(date));
      let last = '';
      for (const d of days?.keys() || []) if (d <= period.to && d > last) last = d;
      const visit = last ? days!.get(last)! : undefined;
      stats.push({
        key: r.code,
        route: r.code,
        depots: [r.depot],
        vehicle: r.vehicle || visit?.vehicle || '',
        expectedDays: expected.length,
        // nothing expected at all: where the truck was on the last of those days
        ...(expected.length === 0 ? { offRoad: this.offRoadOn(r, counted[counted.length - 1]) } : {}),
        missedDays: missedDates.length,
        missedDates,
        missedInRow: missedDates.length ? this.missedInRow(r, missedDates[missedDates.length - 1], days, last ? '' : period.from) : 0,
        lastInspection: last || 'Never',
        lastDriver: visit?.driver || '',
      });
    }
    this.statCache.set(key, stats);
    return stats;
  }

  /**
   * Working days in a row the route went without an inspection, ending on `to`, back to its last inspection.
   * A route never inspected is counted only inside the period (`notBefore`): nothing says when it was created.
   */
  private missedInRow(r: ExpectedRoute, to: string, days: Map<string, RouteVisit> | undefined, notBefore: string): number {
    let n = 0;
    for (let d = to, i = 0; i < 400; d = addDays(d, -1), i++) {
      if (notBefore && d < notBefore) break;
      if (!this.isWorkingDay(d)) continue;
      if (!countsOn(this.scope, r.depot, d)) break; // before the depot started
      if (days?.has(d)) break;
      if (isOffDay(this.scope, r.code, r.depot, d)) continue; // its off day: neither missed nor done
      if (this.offRoadOn(r, d)) continue; // truck out: neither missed nor done
      n++;
    }
    return n;
  }

  private routeFilter(filters?: BlockFilters) {
    const wanted = filters?.routes?.length ? new Set(filters.routes.map((r) => r.toUpperCase())) : null;
    const cats = filters?.truckCategories?.length ? new Set(filters.truckCategories.map((c) => c.toLowerCase())) : null;
    return (route: string, vehicle: string) => {
      if (wanted && !wanted.has(route)) return false;
      if (cats && !cats.has(String(this.vehicleByPlate.get(vehicle)?.truckCategory || 'Small Truck').toLowerCase())) return false;
      return true;
    };
  }

  population(period: ReportPeriod, set: DepotSet, filters?: BlockFilters): Population {
    const keep = this.routeFilter(filters);
    const inScope = this.routeStats(period).filter((r) => inDepotSet(set, r.depots) && keep(r.route, r.vehicle));
    const codes = new Set<string>();
    for (const r of inScope) for (const c of r.depots) if (hasDepot(set, c)) codes.add(c);

    const depots: DepotStat[] = [...codes].sort().map((code) => {
      const stats = inScope.filter((r) => r.depots.includes(code));
      const missing = stats.filter((r) => r.missedDays > 0).length;
      const { puspakom, workshop, parked } = outCounts(stats);
      const expected = stats.reduce((n, r) => n + r.expectedDays, 0);
      const done = stats.reduce((n, r) => n + (r.expectedDays - r.missedDays), 0);
      return { depot: code, depotName: this.depotName(code), routes: stats.length, inspected: stats.length - missing - puspakom - workshop - parked, puspakom, workshop, parked, missing, rate: pct(done, expected), stats };
    });

    const missing = inScope.filter((r) => r.missedDays > 0).length;
    const { puspakom, workshop, parked } = outCounts(inScope);
    const expectedDays = inScope.reduce((n, r) => n + r.expectedDays, 0);
    const doneDays = inScope.reduce((n, r) => n + (r.expectedDays - r.missedDays), 0);
    return {
      routes: inScope,
      totals: { routes: inScope.length, inspected: inScope.length - missing - puspakom - workshop - parked, puspakom, workshop, parked, missing, rate: pct(doneDays, expectedDays), expectedDays, doneDays },
      depots,
    };
  }

  /** Trucks that failed an inspection in the period */
  groundedVehicles(period: ReportPeriod, set: DepotSet, filters?: BlockFilters): GroundedRow[] {
    const rows: GroundedRow[] = [];
    const cats = filters?.truckCategories?.length ? new Set(filters.truckCategories.map((c) => c.toLowerCase())) : null;
    const routes = filters?.routes?.length ? new Set(filters.routes.map((r) => r.toUpperCase())) : null;
    const word = (filters?.defectText || '').toLowerCase();
    const weekdays = filters?.weekdays?.length ? filters.weekdays : null;
    for (const date of dateRange(period.from, period.to)) {
      if (weekdays && !weekdays.includes(dayOfWeek(date))) continue;
      for (const insp of this.failsByDate.get(date) || []) {
        const depot = String(insp.vehicleBranch || '').toUpperCase() || UNASSIGNED;
        if (!inDepotSet(set, [depot]) || !countsOn(this.scope, depot, date)) continue;
        const veh = this.vehicleByPlate.get(plateKey(insp.vehicleNo));
        if (cats && !cats.has(String(insp.truckCategory || veh?.truckCategory || '').toLowerCase())) continue;
        if (routes && !routes.has(String(insp.route || veh?.assignedRoute || veh?.area || '').toUpperCase())) continue;
        if (word && !String(insp.defectSummary || '').toLowerCase().includes(word)) continue;
        rows.push({
          date,
          vehicleNo: insp.vehicleNo,
          depot,
          driver: insp.driverName || '',
          defect: String(insp.defectSummary || '').replace(/\s+/g, ' ').slice(0, 200),
        });
        if (rows.length >= ROW_CAP) return rows;
      }
    }
    return rows.sort((a, b) => b.date.localeCompare(a.date) || a.vehicleNo.localeCompare(b.vehicleNo));
  }

  /** Every inspection of the period with its time of day: Before / During / After operation */
  inspectionTiming(period: ReportPeriod, set: DepotSet, filters?: BlockFilters, hours: OperationHours = getOperationHours()): TimingRow[] {
    const rows: TimingRow[] = [];
    const cats = filters?.truckCategories?.length ? new Set(filters.truckCategories.map((c) => c.toLowerCase())) : null;
    const routes = filters?.routes?.length ? new Set(filters.routes.map((r) => r.toUpperCase())) : null;
    const weekdays = filters?.weekdays?.length ? filters.weekdays : null;
    const hhmm = (min: number) => (Number.isNaN(min) ? '' : `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`);
    for (const date of dateRange(period.from, period.to)) {
      if (weekdays && !weekdays.includes(dayOfWeek(date))) continue;
      for (const insp of this.byDate.get(date) || []) {
        const depot = String(insp.vehicleBranch || '').toUpperCase() || UNASSIGNED;
        if (!inDepotSet(set, [depot]) || !isReportedDepot(this.scope, depot)) continue;
        const veh = this.vehicleByPlate.get(plateKey(insp.vehicleNo));
        if (cats && !cats.has(String(insp.truckCategory || veh?.truckCategory || '').toLowerCase())) continue;
        const route = inspectionRoute(insp.route) || codeKey(veh?.assignedRoute || veh?.area);
        if (routes && !routes.has(route)) continue;
        rows.push({
          date,
          time: hhmm(klMinutesOfDay(insp.timestamp)),
          operation: operationPhase(insp.timestamp, operationWindowFor(hours, route, this.scope.routeDepot.get(route) || depot, date)),
          depot,
          route,
          vehicleNo: insp.vehicleNo,
          driver: insp.driverName || '',
          result: insp.overallResult === 'Fail' ? 'Fail' : 'Pass',
        });
        if (rows.length >= ROW_CAP) return rows;
      }
    }
    return rows.sort((a, b) => a.date.localeCompare(b.date) || a.depot.localeCompare(b.depot) || a.time.localeCompare(b.time) || a.vehicleNo.localeCompare(b.vehicleNo));
  }

  /** Trucks with no inspection at all in the period */
  uninspectedVehicles(period: ReportPeriod, set: DepotSet, filters?: BlockFilters): UninspectedVehicleRow[] {
    if (period.dates.length === 0) return [];
    const rows: UninspectedVehicleRow[] = [];
    const cats = filters?.truckCategories?.length ? new Set(filters.truckCategories.map((c) => c.toLowerCase())) : null;
    const routes = filters?.routes?.length ? new Set(filters.routes.map((r) => r.toUpperCase())) : null;
    for (const v of this.vehicles) {
      const depot = String(v.branch || '').toUpperCase() || UNASSIGNED;
      if (!inDepotSet(set, [depot])) continue;
      // a depot that is off, or had not started by the end of the period, has no trucks to chase
      if (!countsOn(this.scope, depot, period.to)) continue;
      if (cats && !cats.has(String(v.truckCategory || '').toLowerCase())) continue;
      if (routes && !routes.has(String(v.assignedRoute || v.area || '').toUpperCase())) continue;
      const days = this.vehicleDays.get(plateKey(v.vehicleNo));
      let inPeriod = false;
      let last = '';
      let lastDriver = '';
      for (const [date, driver] of days || []) {
        if (date >= period.from && date <= period.to) inPeriod = true;
        if (date <= period.to && date > last) {
          last = date;
          lastDriver = driver;
        }
      }
      if (inPeriod) continue;
      // at Puspakom / in the workshop / parked in HQ on every working day of the period: nothing to chase
      if (period.dates.every((date) => this.offRoad(v.vehicleNo, date))) continue;
      // every day of the period was its route's / depot's off day
      if (period.dates.every((date) => isOffDay(this.scope, v.assignedRoute || v.area, depot, date))) continue;
      rows.push({ vehicleNo: v.vehicleNo, depot, route: String(v.assignedRoute || v.area || ''), lastDriver, lastInspection: last || 'Never' });
      if (rows.length >= ROW_CAP) break;
    }
    return rows.sort((a, b) => a.depot.localeCompare(b.depot) || a.vehicleNo.localeCompare(b.vehicleNo));
  }

  /** Completed % for each of the last `days` working days up to the end of the period */
  trend(period: ReportPeriod, set: DepotSet, days: number, filters?: BlockFilters): TrendRow[] {
    const dates: string[] = [];
    const weekdays = filters?.weekdays?.length ? filters.weekdays : null;
    for (let d = period.to, i = 0; dates.length < days && i < 120; d = addDays(d, -1), i++) {
      if (this.isWorkingDay(d) && (!weekdays || weekdays.includes(dayOfWeek(d)))) dates.push(d);
    }
    dates.reverse();
    const keep = this.routeFilter(filters);
    const routes = this.routes.filter((r) => inDepotSet(set, [r.depot]) && keep(r.code, r.vehicle));
    return dates.map((date) => {
      const expected = routes.filter((r) => countsOn(this.scope, r.depot, date) && !this.offDayOn(r, date) && !this.offRoadOn(r, date));
      const done = expected.filter((r) => this.routeDays.get(r.code)?.has(date)).length;
      return { date, label: `${date.slice(8, 10)}/${date.slice(5, 7)} ${weekdayOf(date).slice(0, 3)}`, rate: pct(done, expected.length), inspected: done, expected: expected.length };
    });
  }
}
