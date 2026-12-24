/** Truck Status tab: who is at Puspakom / in the workshop / parked in HQ, from which day to which day. */
import crypto from 'crypto';
import { addAuditLog, getPlatesInspectedToday, getVehicles, invalidateFleetStatsCache, isInMaintenance } from './storage';
import { getRbacUsers } from './rbacService';
import { malaysiaNow } from './malaysiaTime';
import { parseAssignedDepots } from '../src/types';
import { getTruckStatusEntries, saveTruckStatusEntries, truckStatusFileExists } from './truckStatusStore';
import {
  OFF_ROAD_LABELS, OFF_ROAD_STATUSES, coversDay, isDay, overlaps, shiftDay, truckKey,
  type OffRoadStatus, type TruckStatusEntry, type TruckStatusRow,
} from '../src/lib/truckStatusModel';

export class TruckStatusError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const fail = (message: string, status = 400): never => { throw new TruckStatusError(message, status); };

export interface TruckStatusActor { username: string; name: string }

const today = () => malaysiaNow().date;
const newId = () => `TS-${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
const dmy = (d: string) => d.split('-').reverse().join('/');
const period = (e: Pick<TruckStatusEntry, 'from' | 'to'>) => (e.to ? `${dmy(e.from)} to ${dmy(e.to)}` : `from ${dmy(e.from)}`);

/** Trucks this staff user may see and change: their assigned depot(s) */
function trucksFor(actor: TruckStatusActor) {
  const user = getRbacUsers().find((u) => u.username.toLowerCase() === actor.username.toLowerCase());
  const depots = user?.role === 'Global Admin' ? [] : parseAssignedDepots(user?.assignedDepot);
  return getVehicles().filter((v) => depots.length === 0 || depots.includes(String(v.branch || '').trim().toUpperCase()));
}

function commit(next: TruckStatusEntry[], details: string, actor: TruckStatusActor) {
  saveTruckStatusEntries(next);
  invalidateFleetStatsCache();
  addAuditLog({ eventType: 'TRUCK_STATUS', operator: `${actor.username} (${actor.name})`, ip: '', details, severity: 'info' });
}

export function listTruckStatus(actor: TruckStatusActor): { today: string; trucks: TruckStatusRow[]; history: TruckStatusEntry[] } {
  const day = today();
  const entries = getTruckStatusEntries();
  const byPlate = new Map<string, TruckStatusEntry[]>();
  for (const e of entries) byPlate.set(e.plate, [...(byPlate.get(e.plate) || []), e]);
  const inspected = getPlatesInspectedToday();
  const vehicles = trucksFor(actor);
  const trucks = vehicles.map((v): TruckStatusRow => {
    const plate = truckKey(v.vehicleNo);
    const own = byPlate.get(plate) || [];
    return {
      plate,
      depot: String(v.branch || '').toUpperCase(),
      route: String(v.assignedRoute || v.area || '').toUpperCase(),
      model: [v.brand, v.model].filter(Boolean).join(' '),
      category: v.truckCategory || 'Small Truck',
      current: own.find((e) => coversDay(e, day)) || null,
      upcoming: own.filter((e) => e.from > day).sort((a, b) => a.from.localeCompare(b.from))[0] || null,
      inspectedToday: inspected.has(plate),
      inMaintenance: isInMaintenance(plate),
    };
  }).sort((a, b) => a.depot.localeCompare(b.depot) || a.route.localeCompare(b.route) || a.plate.localeCompare(b.plate));
  const visible = new Set(trucks.map((t) => t.plate));
  const history = entries.filter((e) => visible.has(e.plate)).sort((a, b) => b.from.localeCompare(a.from) || a.plate.localeCompare(b.plate)).slice(0, 1000);
  return { today: day, trucks, history };
}

function checkDates(from: unknown, to: unknown): { from: string; to: string } {
  if (!isDay(from)) fail('Choose the first day out (from).');
  if (to !== '' && !isDay(to)) fail('The last day out is not a valid date.');
  const f = from as string, t = to as string;
  if (t && t < f) fail('The last day out can not be before the first day out.');
  const now = today();
  if (f < shiftDay(now, -366)) fail('The first day out can not be more than a year ago.');
  if (f > shiftDay(now, 90)) fail('The first day out can not be more than 90 days ahead.');
  return { from: f, to: t };
}
function checkStatus(status: unknown): OffRoadStatus {
  if (!OFF_ROAD_STATUSES.includes(status as OffRoadStatus)) fail(`Choose a status: ${OFF_ROAD_STATUSES.map((s) => OFF_ROAD_LABELS[s]).join(', ')}.`);
  return status as OffRoadStatus;
}
const cleanNote = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

function checkPlates(input: unknown, actor: TruckStatusActor): string[] {
  const plates = Array.from(new Set((Array.isArray(input) ? input : []).map(truckKey).filter(Boolean)));
  if (plates.length === 0) fail('Choose at least one truck.');
  const allowed = new Set(trucksFor(actor).map((v) => truckKey(v.vehicleNo)));
  const unknown = plates.filter((p) => !allowed.has(p));
  if (unknown.length) fail(`Not in the Vehicles Catalog, or not in your depot: ${unknown.join(', ')}`, 404);
  return plates;
}

/**
 * Marks trucks as out from a day (until a day, or open). All or nothing: one truck with a clash
 * stops the whole change. A truck that is still out with an earlier record moves on from it:
 * workshop from the 1st, then Puspakom from the 5th = workshop ends on the 4th.
 */
export function markTrucksOut(input: any, actor: TruckStatusActor): TruckStatusEntry[] {
  const plates = checkPlates(input?.plates, actor);
  const status = checkStatus(input?.status);
  const { from, to } = checkDates(input?.from ?? today(), input?.to ?? '');
  const note = cleanNote(input?.note);
  const at = new Date().toISOString();
  let next = getTruckStatusEntries().map((e) => ({ ...e }));
  const created: TruckStatusEntry[] = [];
  for (const plate of plates) {
    for (const e of next.filter((x) => x.plate === plate && overlaps(x, { from, to }))) {
      if (!e.to && e.from < from) {
        Object.assign(e, { to: shiftDay(from, -1), updatedBy: actor.username, updatedAt: at });
      } else {
        fail(`${plate} is already recorded as "${OFF_ROAD_LABELS[e.status]}" ${period(e)}. Change or delete that record instead.`, 409);
      }
    }
    const entry: TruckStatusEntry = { id: newId(), plate, status, from, to, note, createdBy: actor.username, createdAt: at };
    next = [...next, entry];
    created.push(entry);
  }
  commit(next, `${plates.join(', ')}: ${OFF_ROAD_LABELS[status]} ${period({ from, to })}${note ? ` (${note})` : ''}`, actor);
  return created;
}

/** Trucks are back: `from` is the first day they count again for the inspection */
export function returnTrucks(input: any, actor: TruckStatusActor): number {
  const plates = checkPlates(input?.plates, actor);
  const day = today();
  const from = input?.from ?? day;
  if (!isDay(from)) fail('Choose the day the truck is back.');
  const at = new Date().toISOString();
  const entries = getTruckStatusEntries();
  const ends = new Map<string, string>();
  for (const plate of plates) {
    const e = entries.find((x) => x.plate === plate && coversDay(x, day));
    if (!e) { fail(`${plate} is not marked as out today.`, 409); continue; }
    ends.set(e.id, shiftDay(from, -1));
  }
  // Back on (or before) the very day it was marked out: it never missed a day, so nothing remains to record
  const next = entries
    .map((e) => (ends.has(e.id) ? { ...e, to: ends.get(e.id)!, updatedBy: actor.username, updatedAt: at } : e))
    .filter((e) => !e.to || e.to >= e.from);
  for (const e of next) {
    if (ends.has(e.id) && next.some((x) => x.id !== e.id && x.plate === e.plate && overlaps(x, e))) {
      fail(`${e.plate} has another record before ${dmy(from)}. Change that one first.`, 409);
    }
  }
  commit(next, `${plates.join(', ')}: back on the road from ${dmy(from)}`, actor);
  return plates.length;
}

function findEntry(id: string, actor: TruckStatusActor): TruckStatusEntry {
  const e = getTruckStatusEntries().find((x) => x.id === id);
  if (!e || !trucksFor(actor).some((v) => truckKey(v.vehicleNo) === e.plate)) fail('This record no longer exists.', 404);
  return e!;
}

export function updateTruckStatus(id: string, input: any, actor: TruckStatusActor): TruckStatusEntry {
  const old = findEntry(id, actor);
  const updated: TruckStatusEntry = {
    ...old,
    status: checkStatus(input?.status ?? old.status),
    ...checkDates(input?.from ?? old.from, input?.to ?? old.to),
    note: cleanNote(input?.note ?? old.note),
    updatedBy: actor.username,
    updatedAt: new Date().toISOString(),
  };
  const clash = getTruckStatusEntries().find((e) => e.id !== id && e.plate === old.plate && overlaps(e, updated));
  if (clash) fail(`These days overlap with "${OFF_ROAD_LABELS[clash.status]}" ${period(clash)}.`, 409);
  commit(getTruckStatusEntries().map((e) => (e.id === id ? updated : e)),
    `${old.plate}: record changed from ${OFF_ROAD_LABELS[old.status]} ${period(old)} to ${OFF_ROAD_LABELS[updated.status]} ${period(updated)}`, actor);
  return updated;
}

export function deleteTruckStatus(id: string, actor: TruckStatusActor): void {
  const old = findEntry(id, actor);
  commit(getTruckStatusEntries().filter((e) => e.id !== id), `${old.plate}: record deleted (${OFF_ROAD_LABELS[old.status]} ${period(old)})`, actor);
}

/** Vercel preview only: two trucks at Puspakom and two in the workshop, so the numbers show something */
export function seedPreviewTruckStatus(): void {
  if (process.env.FPTI_SERVERLESS !== '1' || truckStatusFileExists()) return;
  const plates = getVehicles().slice(-4).map((v) => truckKey(v.vehicleNo));
  saveTruckStatusEntries(plates.map((plate, i) => ({
    // the same id in every copy of the preview server
    id: `TS-DEMO-${i + 1}`, plate, status: i < 2 ? 'PUSPAKOM' : 'WORKSHOP', from: shiftDay(today(), -(i + 1)), to: '',
    note: 'Demo', createdBy: 'demo', createdAt: new Date().toISOString(),
  })));
}
