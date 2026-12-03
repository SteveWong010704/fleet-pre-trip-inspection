/**
 * The numbers behind the email reports. One ReportEngine is built per run (it reads every stored
 * inspection once) and is then asked for any number of periods and depot sets, so building the
 * report for many recipients stays cheap.
 *
 * Counting rules (the same as the Uninspected Drivers audit):
 *  - every ACTIVE driver is expected to inspect on every WORKING day of the period;
 *  - an inspection is matched to a driver by employee ID, login ID or name;
 *  - a driver who covers several depots (Senior / Executive SPV) is listed under each of his
 *    depots but counted once in the totals.
 */
import { getReportingSnapshot, getCalendarDateString, normalizeIdentityKey } from './storage';
import { getDepots } from './operationsService';
import { getDriverDepots } from '../src/types';
import type { InspectionRecord } from '../src/types';
import type { BlockFilters, PeriodFilter, ScopeFilter } from '../src/lib/emailTemplateModel';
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

/** Same length as `period`, ending the day before it starts (for "compared with the period before") */
export function previousPeriod(period: ReportPeriod, isWorkingDay: (date: string) => boolean): ReportPeriod {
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

export interface DriverStat {
  key: string;
  name: string;
  employeeId: string;
  loginId: string;
  designation: string;
  phone: string;
  depots: string[];
  expectedDays: number;
  missedDays: number;
  missedDates: string[];
  lastInspection: string;
  /** The truck this driver inspected most recently (not necessarily in the period) */
  lastVehicle: string;
}

export interface DepotStat {
  depot: string;
  depotName: string;
  drivers: number;
  /** Drivers who did the inspection on every working day */
  inspected: number;
  /** Drivers who missed at least one working day */
  missing: number;
  /** Inspections done as % of inspections expected */
  rate: number;
  stats: DriverStat[];
}

export interface Population {
  drivers: DriverStat[];
  totals: { drivers: number; inspected: number; missing: number; rate: number; expectedDays: number; doneDays: number };
  depots: DepotStat[];
  /** A driver appears under more than one depot of the set */
  hasShared: boolean;
}

export interface GroundedRow { date: string; vehicleNo: string; depot: string; driver: string; defect: string }
export interface UninspectedVehicleRow { vehicleNo: string; depot: string; route: string; lastDriver: string; lastInspection: string }
export interface TrendRow { date: string; label: string; rate: number; inspected: number; expected: number }

const pct = (done: number, expected: number) => (expected > 0 ? Math.round((done / expected) * 100) : 100);
const plateKey = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase();

// ---------------------------------------------------------------- the engine

export class ReportEngine {
  private readonly dayByIdentity = new Map<string, Set<string>>();
  private readonly vehicleDays = new Map<string, Map<string, string>>(); // plate -> date -> driver name
  private readonly failsByDate = new Map<string, InspectionRecord[]>();
  private readonly lastVehicleByDriver = new Map<string, string>();
  private readonly activeDrivers: ReturnType<typeof getReportingSnapshot>['drivers'];
  private readonly vehicles: ReturnType<typeof getReportingSnapshot>['vehicles'];
  private readonly depotNames = new Map<string, string>();
  private readonly statCache = new Map<string, DriverStat[]>();
  private readonly vehicleByPlate = new Map<string, ReturnType<typeof getReportingSnapshot>['vehicles'][number]>();

  constructor(private readonly isWorkingDay: (date: string) => boolean) {
    const snap = getReportingSnapshot();
    this.activeDrivers = snap.drivers.filter((d) => (d.status || 'A') === 'A');
    this.vehicles = snap.vehicles;
    try {
      getDepots().forEach((d: any) => {
        const code = String(d.code || d.id || '').trim().toUpperCase();
        if (code) this.depotNames.set(code, String(d.name || code));
      });
    } catch {}
    for (const insp of snap.inspections) {
      const date = getCalendarDateString(insp);
      if (!date) continue;
      for (const id of new Set([normalizeIdentityKey(insp.driverId), normalizeIdentityKey(insp.driverName)])) {
        if (!id) continue;
        let set = this.dayByIdentity.get(id);
        if (!set) this.dayByIdentity.set(id, (set = new Set()));
        set.add(date);
      }
      const plate = plateKey(insp.vehicleNo);
      if (plate) {
        let days = this.vehicleDays.get(plate);
        if (!days) this.vehicleDays.set(plate, (days = new Map()));
        days.set(date, insp.driverName || '');
      }
      if (insp.overallResult === 'Fail') {
        const list = this.failsByDate.get(date);
        if (list) list.push(insp);
        else this.failsByDate.set(date, [insp]);
      }
    }
    for (const v of this.vehicles) {
      this.vehicleByPlate.set(plateKey(v.vehicleNo), v);
      if (v.lastDriverName && v.vehicleNo) this.lastVehicleByDriver.set(normalizeIdentityKey(v.lastDriverName), v.vehicleNo);
    }
  }

  depotName(code: string): string {
    return this.depotNames.get(code) || code;
  }

  /** Every depot code that has an active driver or a vehicle */
  allDepotCodes(): string[] {
    const codes = new Set<string>(this.depotNames.keys());
    this.activeDrivers.forEach((d) => getDriverDepots(d).forEach((c) => codes.add(c)));
    return [...codes].sort();
  }

  private identitiesOf(d: { employeeId?: string; loginId?: string; name?: string }) {
    return [normalizeIdentityKey(d.employeeId), normalizeIdentityKey(d.loginId), normalizeIdentityKey(d.name)].filter(Boolean);
  }

  private inspectedOn(identities: string[], date: string) {
    return identities.some((id) => this.dayByIdentity.get(id)?.has(date));
  }

  private latestInspection(identities: string[], onOrBefore: string): string {
    let best = '';
    for (const id of identities) {
      for (const d of this.dayByIdentity.get(id) || []) if (d <= onOrBefore && d > best) best = d;
    }
    return best || 'Never';
  }

  /** Per driver: working days expected / missed in the period (whole fleet, any depot) */
  driverStats(period: ReportPeriod): DriverStat[] {
    const key = `${period.from}|${period.to}|${period.dates.join(',')}`;
    const cached = this.statCache.get(key);
    if (cached) return cached;
    const stats = this.activeDrivers.map((d) => {
      const ids = this.identitiesOf(d);
      const missedDates = period.dates.filter((date) => !this.inspectedOn(ids, date));
      const depots = getDriverDepots(d);
      return {
        key: String(d.employeeId || d.loginId || d.name).toUpperCase(),
        name: d.name,
        employeeId: d.employeeId,
        loginId: d.loginId,
        designation: d.designation || 'DRIVER',
        phone: d.phone || '',
        depots: depots.length ? depots : [UNASSIGNED],
        expectedDays: period.dates.length,
        missedDays: missedDates.length,
        missedDates,
        lastInspection: this.latestInspection(ids, period.to),
        lastVehicle: this.lastVehicleByDriver.get(normalizeIdentityKey(d.name)) || '',
      } satisfies DriverStat;
    });
    stats.sort((a, b) => a.name.localeCompare(b.name));
    this.statCache.set(key, stats);
    return stats;
  }

  population(period: ReportPeriod, set: DepotSet, filters?: BlockFilters): Population {
    const designations = filters?.designations?.length ? new Set(filters.designations.map((d) => d.toUpperCase())) : null;
    const inScope = this.driverStats(period).filter((d) => inDepotSet(set, d.depots) && (!designations || designations.has(String(d.designation).toUpperCase())));
    const codes = new Set<string>();
    for (const d of inScope) for (const c of d.depots) if (hasDepot(set, c)) codes.add(c);

    const depots: DepotStat[] = [...codes].sort().map((code) => {
      const stats = inScope.filter((d) => d.depots.includes(code));
      const missing = stats.filter((d) => d.missedDays > 0).length;
      const expected = stats.reduce((n, d) => n + d.expectedDays, 0);
      const done = stats.reduce((n, d) => n + (d.expectedDays - d.missedDays), 0);
      return { depot: code, depotName: this.depotName(code), drivers: stats.length, inspected: stats.length - missing, missing, rate: pct(done, expected), stats };
    });

    const missing = inScope.filter((d) => d.missedDays > 0).length;
    const expectedDays = inScope.reduce((n, d) => n + d.expectedDays, 0);
    const doneDays = inScope.reduce((n, d) => n + (d.expectedDays - d.missedDays), 0);
    return {
      drivers: inScope,
      totals: { drivers: inScope.length, inspected: inScope.length - missing, missing, rate: pct(doneDays, expectedDays), expectedDays, doneDays },
      depots,
      hasShared: inScope.some((d) => d.depots.filter((c) => codes.has(c)).length > 1),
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
        if (!inDepotSet(set, [depot])) continue;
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

  /** Trucks with no inspection at all in the period */
  uninspectedVehicles(period: ReportPeriod, set: DepotSet, filters?: BlockFilters): UninspectedVehicleRow[] {
    if (period.dates.length === 0) return [];
    const rows: UninspectedVehicleRow[] = [];
    const cats = filters?.truckCategories?.length ? new Set(filters.truckCategories.map((c) => c.toLowerCase())) : null;
    const routes = filters?.routes?.length ? new Set(filters.routes.map((r) => r.toUpperCase())) : null;
    for (const v of this.vehicles) {
      const depot = String(v.branch || '').toUpperCase() || UNASSIGNED;
      if (!inDepotSet(set, [depot])) continue;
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
      rows.push({ vehicleNo: v.vehicleNo, depot, route: String(v.assignedRoute || v.area || ''), lastDriver, lastInspection: last || 'Never' });
      if (rows.length >= ROW_CAP) break;
    }
    return rows.sort((a, b) => a.depot.localeCompare(b.depot) || a.vehicleNo.localeCompare(b.vehicleNo));
  }

  /** Completed % for each of the last `days` working days up to the end of the period */
  trend(period: ReportPeriod, set: DepotSet, days: number, filters?: BlockFilters): TrendRow[] {
    const dates: string[] = [];
    const weekdays = filters?.weekdays?.length ? filters.weekdays : null;
    const designations = filters?.designations?.length ? new Set(filters.designations.map((d) => d.toUpperCase())) : null;
    for (let d = period.to, i = 0; dates.length < days && i < 120; d = addDays(d, -1), i++) {
      if (this.isWorkingDay(d) && (!weekdays || weekdays.includes(dayOfWeek(d)))) dates.push(d);
    }
    dates.reverse();
    const drivers = this.activeDrivers.filter((d) => inDepotSet(set, getDriverDepots(d).length ? getDriverDepots(d) : [UNASSIGNED]) && (!designations || designations.has(String(d.designation || 'DRIVER').toUpperCase())));
    const idsOf = drivers.map((d) => this.identitiesOf(d));
    return dates.map((date) => {
      const done = idsOf.filter((ids) => this.inspectedOn(ids, date)).length;
      return { date, label: `${date.slice(8, 10)}/${date.slice(5, 7)} ${weekdayOf(date).slice(0, 3)}`, rate: pct(done, drivers.length), inspected: done, expected: drivers.length };
    });
  }
}
