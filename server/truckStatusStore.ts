/**
 * The recorded Puspakom / workshop days (data/truck_status.json). Only the file and the lookup,
 * so storage and the reports can use it; the rules for changing it are in truckStatusService.
 */
import path from 'path';
import { DATA_DIR } from './paths';
import { readJsonFile, writeJsonFile } from './jsonFile';
import { OFF_ROAD_STATUSES, isDay, offRoadLookup, truckKey, type OffRoadLookup, type TruckStatusEntry } from '../src/lib/truckStatusModel';

const FILE = path.join(DATA_DIR, 'truck_status.json');
let entries: TruckStatusEntry[] | null = null;
let lookup: OffRoadLookup | null = null;

/** No file yet = nothing was ever recorded */
export function truckStatusFileExists(): boolean {
  return readJsonFile(FILE) !== undefined;
}

export function getTruckStatusEntries(): TruckStatusEntry[] {
  if (!entries) {
    const raw = readJsonFile(FILE);
    entries = (Array.isArray(raw?.entries) ? raw.entries : []).filter((e: any) =>
      e && e.id && truckKey(e.plate) && OFF_ROAD_STATUSES.includes(e.status) && isDay(e.from) && (e.to === '' || isDay(e.to)));
  }
  return entries!;
}

export function saveTruckStatusEntries(next: TruckStatusEntry[]): void {
  writeJsonFile(FILE, { entries: next });
  entries = next;
  lookup = null;
}

/** Where was a truck on a day: 'PUSPAKOM', 'WORKSHOP' or undefined (available) */
export function getOffRoadLookup(): OffRoadLookup {
  return (lookup ||= offRoadLookup(getTruckStatusEntries()));
}
