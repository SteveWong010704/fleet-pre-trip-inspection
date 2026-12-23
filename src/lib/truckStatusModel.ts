/**
 * Trucks that can not do a pre-trip inspection because they are at Puspakom, in the workshop or
 * parked in HQ.
 *
 * Kept per DATE (first day out, last day out), not as one "current status": yesterday's report
 * must use yesterday's status, also after the truck is back.
 *
 * How the reports use it (Executive Analytics, email reports, Vehicles Catalog):
 *  - an inspection always wins: a route that was inspected that day is done, whatever the status;
 *  - a route that was not inspected is left out of the calculation when every truck assigned to
 *    it is out that day. With another truck still on the route it stays "not done".
 */
export const OFF_ROAD_STATUSES = ['PUSPAKOM', 'WORKSHOP', 'PARKED'] as const;
export type OffRoadStatus = (typeof OFF_ROAD_STATUSES)[number];
export const OFF_ROAD_LABELS: Record<OffRoadStatus, string> = { PUSPAKOM: 'In Puspakom', WORKSHOP: 'In workshop', PARKED: 'Parking in HQ' };

export interface TruckStatusEntry {
  id: string;
  /** Plate without spaces, upper case */
  plate: string;
  status: OffRoadStatus;
  /** First day out (YYYY-MM-DD, Malaysia date) */
  from: string;
  /** Last day out; '' = still out */
  to: string;
  note: string;
  createdBy: string;
  createdAt: string;
  updatedBy?: string;
  updatedAt?: string;
}

/** One truck as the Truck Status tab shows it */
export interface TruckStatusRow {
  plate: string;
  depot: string;
  route: string;
  model: string;
  category: string;
  /** Out today */
  current: TruckStatusEntry | null;
  /** Recorded to start on a later day */
  upcoming: TruckStatusEntry | null;
  inspectedToday: boolean;
  /** Checked in on an open maintenance job, though not marked out here */
  inMaintenance: boolean;
}

export const truckKey = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export function shiftDay(day: string, by: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + by);
  return d.toISOString().slice(0, 10);
}

export const coversDay = (e: Pick<TruckStatusEntry, 'from' | 'to'>, day: string) => e.from <= day && (!e.to || day <= e.to);
export const overlaps = (a: Pick<TruckStatusEntry, 'from' | 'to'>, b: Pick<TruckStatusEntry, 'from' | 'to'>) =>
  (!b.to || a.from <= b.to) && (!a.to || b.from <= a.to);

/** Where was this truck on this day? undefined = available */
export type OffRoadLookup = (plate: string, day: string) => OffRoadStatus | undefined;

export function offRoadLookup(entries: readonly TruckStatusEntry[]): OffRoadLookup {
  const byPlate = new Map<string, TruckStatusEntry[]>();
  for (const e of entries) {
    const list = byPlate.get(e.plate);
    if (list) list.push(e);
    else byPlate.set(e.plate, [e]);
  }
  return (plate, day) => byPlate.get(truckKey(plate))?.find((e) => coversDay(e, day))?.status;
}

/** Status of a route that was NOT inspected that day: out only when all its trucks are out */
export function routeOffRoad(plates: Iterable<string>, day: string, lookup: OffRoadLookup): OffRoadStatus | undefined {
  let first: OffRoadStatus | undefined;
  for (const p of plates) {
    const s = lookup(p, day);
    if (!s) return undefined;
    first ||= s;
  }
  return first;
}

/** The truck of every route was out: nothing could be inspected, so there is no rate to judge */
export const allRoutesOut = (n: { totalRoutes: number; puspakomRoutes: number; workshopRoutes: number; parkedRoutes: number; offDayRoutes?: number }): boolean =>
  n.totalRoutes === 0 && n.puspakomRoutes + n.workshopRoutes + n.parkedRoutes + (n.offDayRoutes || 0) > 0;

/** Why no route counted: 'All trucks out' (Truck Status), or 'Off day' when it was only the depot's / routes' off day */
export const allRoutesOutLabel = (n: { puspakomRoutes: number; workshopRoutes: number; parkedRoutes: number }): string =>
  n.puspakomRoutes + n.workshopRoutes + n.parkedRoutes > 0 ? 'All trucks out' : 'Off day';
