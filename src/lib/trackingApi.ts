import { authFetch } from './api';
import type { DayAnalysis, LiveState, TrackEvent, TrackingSettings, TrackPoint } from './trackingModel';

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await authFetch(url, {
    method,
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) throw new Error(json.message || json.error || `Request failed (${res.status})`);
  return json.data as T;
}

export interface FleetRow {
  vehicleNo: string; imei: string; depot: string; route: string; region: string; model: string; category: string;
  state: LiveState; last: TrackPoint | null; receivedAt: number | null; place: string; offRoad: string;
  inspectedToday: boolean; droveWithoutInspection: boolean;
  today: { km: number; drivingSec: number; engineSec: number; idleSec: number; maxSpeed: number; alarms: number; ecoScore: number; firstDeparture?: number; trips: number; harsh: number; speeding: number };
}
export interface FleetData { now: number; today: string; demo: boolean; settings: TrackingSettings; vehicles: FleetRow[]; untracked: number }
export interface DayData { vehicleNo: string; imei: string; date: string; points: TrackPoint[]; analysis: DayAnalysis; inspectedAt: number | null }
export interface ReportRow {
  date: string; vehicleNo: string; depot: string; route: string;
  km: number; kmSource: string; odoStartKm: number | null; odoEndKm: number | null;
  firstIgnition: number | null; firstDeparture: number | null; lastArrival: number | null; inspectedAt: number | null;
  drivingSec: number; engineSec: number; idleSec: number; maxSpeed: number; avgSpeed: number;
  trips: number; parkings: number; harshAccel: number; harshBrake: number; harshCorner: number; speeding: number;
  alarms: number; ecoScore: number; fuelLitres: number | null; dataGaps: number; points: number;
}
export type FleetEvent = TrackEvent & { vehicleNo: string; depot: string };

const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();
export const fetchFleet = () => call<FleetData>('GET', '/api/tracking/fleet');
export const fetchDay = (vehicle: string, date: string) => call<DayData>('GET', `/api/tracking/day?${qs({ vehicle, date })}`);
export const fetchReport = (from: string, to: string, vehicles = '') => call<{ rows: ReportRow[] }>('GET', `/api/tracking/report?${qs({ from, to, vehicles })}`);
export const fetchEvents = (from: string, to: string, places = false) => call<{ events: FleetEvent[] }>('GET', `/api/tracking/events?${qs({ from, to, places: places ? '1' : '' })}`);
export const fetchMessages = (vehicle: string, from: string, to: string) => call<{ total: number; points: TrackPoint[] }>('GET', `/api/tracking/messages?${qs({ vehicle, from, to })}`);
export const fetchSettings = () => call<TrackingSettings>('GET', '/api/tracking/settings');
export const saveSettings = (s: TrackingSettings) => call<TrackingSettings>('PUT', '/api/tracking/settings', s);

const addressCache = new Map<string, Promise<string>>();
/** Street address from OpenStreetMap (through our server, which caches it). '' = not known yet. */
export function fetchAddress(lat: number, lng: number): Promise<string> {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  let p = addressCache.get(key);
  if (!p) {
    p = call<{ address: string }>('GET', `/api/tracking/address?${qs({ lat: String(lat), lng: String(lng) })}`).then((r) => r.address).catch(() => '');
    addressCache.set(key, p);
    // not known yet: ask again next time
    p.then((a) => { if (!a) addressCache.delete(key); });
  }
  return p;
}
