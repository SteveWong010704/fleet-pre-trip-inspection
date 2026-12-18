/**
 * The Tracking tab: live fleet, a day's track, reports, events, raw messages and the settings
 * (places / geofences, speed limit, fuel rates). Staff see only the trucks of their depot(s).
 */
import path from 'path';
import { DATA_DIR } from '../paths';
import { readJsonFile, writeJsonFile } from '../jsonFile';
import { getVehicles, getInspections, getVehicleDailyInspection, addAuditLog } from '../storage';
import { getRbacUsers } from '../rbacService';
import { getOffRoadLookup } from '../truckStatusStore';
import { parseAssignedDepots, type Vehicle } from '../../src/types';
import { OFF_ROAD_LABELS } from '../../src/lib/truckStatusModel';
import {
  analyzeDay, daysBetween, DEFAULT_TRACKING_SETTINGS, distanceM, isDay, klDate, klDayRange, liveState, placeAt, PLACE_TYPES,
  type DayAnalysis, type LiveState, type Place, type TrackEvent, type TrackingSettings, type TrackPoint,
} from '../../src/lib/trackingModel';
import { configuredTrackers, latestPositions, readPoints } from './trackerData';
import { DEMO_DEPOT, isTrackingDemo } from './trackingDemo';

export class TrackingError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
const fail = (msg: string, status = 400): never => { throw new TrackingError(msg, status); };

export interface TrackingActor { username: string; name: string }

// ───────────── settings ─────────────

const SETTINGS_FILE = () => path.join(DATA_DIR, 'tracking_settings.json');
let settingsCache: TrackingSettings | null = null;

function cleanPlace(p: any, i: number): Place | null {
  const lat = Number(p?.lat), lng = Number(p?.lng), radius = Math.round(Number(p?.radius));
  const name = String(p?.name ?? '').trim().slice(0, 80);
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const type = PLACE_TYPES.some((t) => t.id === p?.type) ? p.type : 'other';
  return {
    id: /^[\w-]{1,40}$/.test(String(p?.id ?? '')) ? String(p.id) : `PL-${Date.now().toString(36)}-${i}`,
    name, type, depot: String(p?.depot ?? '').trim().toUpperCase().slice(0, 20),
    lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6,
    radius: Number.isFinite(radius) ? Math.min(5000, Math.max(30, radius)) : 150,
  };
}

const clampNum = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};

export function cleanSettings(raw: any): TrackingSettings {
  const d = DEFAULT_TRACKING_SETTINGS;
  const fuel: TrackingSettings['fuel'] = {};
  for (const [plate, r] of Object.entries(raw?.fuel || {})) {
    const key = String(plate).trim().toUpperCase().slice(0, 20);
    const per100km = clampNum((r as any)?.per100km, 0, 200, 0);
    const idlePerHour = clampNum((r as any)?.idlePerHour, 0, 20, 0);
    if (key && (per100km || idlePerHour)) fuel[key] = { per100km, idlePerHour };
  }
  return {
    speedLimit: Math.round(clampNum(raw?.speedLimit, 20, 200, d.speedLimit)),
    speedingMinSec: Math.round(clampNum(raw?.speedingMinSec, 0, 600, d.speedingMinSec)),
    minParkingSec: Math.round(clampNum(raw?.minParkingSec, 60, 7200, d.minParkingSec)),
    minIdleSec: Math.round(clampNum(raw?.minIdleSec, 30, 3600, d.minIdleSec)),
    offlineAfterMin: Math.round(clampNum(raw?.offlineAfterMin, 5, 1440, d.offlineAfterMin)),
    fuel,
    places: (Array.isArray(raw?.places) ? raw.places : []).slice(0, 2000).map(cleanPlace).filter(Boolean) as Place[],
  };
}

export function getTrackingSettings(): TrackingSettings {
  if (settingsCache) return settingsCache;
  const raw = readJsonFile(SETTINGS_FILE());
  if (raw === undefined && isTrackingDemo()) {
    settingsCache = cleanSettings({
      ...DEFAULT_TRACKING_SETTINGS,
      places: [{ id: 'PL-DEMO-1', name: 'Demo depot', type: 'depot', depot: '', lat: DEMO_DEPOT.lat, lng: DEMO_DEPOT.lng, radius: 250 }],
    });
  } else settingsCache = cleanSettings(raw ?? DEFAULT_TRACKING_SETTINGS);
  return settingsCache;
}

export function saveTrackingSettings(raw: unknown, actor: TrackingActor): TrackingSettings {
  const before = getTrackingSettings();
  const next = cleanSettings(raw);
  writeJsonFile(SETTINGS_FILE(), next);
  settingsCache = next;
  dayCache.clear();
  const changes: string[] = [];
  if (before.speedLimit !== next.speedLimit) changes.push(`speed limit ${before.speedLimit} → ${next.speedLimit} km/h`);
  if (before.places.length !== next.places.length) changes.push(`places ${before.places.length} → ${next.places.length}`);
  addAuditLog({
    eventType: 'TRACKING_SETTINGS', operator: `${actor.username} (${actor.name})`, ip: '', severity: 'info',
    details: `Tracking settings saved${changes.length ? `: ${changes.join(', ')}` : ''}`,
  });
  return next;
}

// ───────────── who sees what ─────────────

const plateKey = (s: unknown) => String(s ?? '').trim().toUpperCase().replace(/\s+/g, '');

function vehiclesFor(actor: TrackingActor): Vehicle[] {
  const user = getRbacUsers().find((u) => u.username.toLowerCase() === actor.username.toLowerCase());
  const depots = user?.role === 'Global Admin' ? [] : parseAssignedDepots(user?.assignedDepot);
  return getVehicles().filter((v) => depots.length === 0 || depots.includes(String(v.branch || '').trim().toUpperCase()));
}

interface TrackedVehicle { imei: string; vehicleNo: string; vehicle?: Vehicle }

/** Configured trackers whose truck this user may see. A tracker not linked to a known truck is shown to Global Admins only. */
function trackedFor(actor: TrackingActor): TrackedVehicle[] {
  const visible = new Map(vehiclesFor(actor).map((v) => [plateKey(v.vehicleNo), v]));
  const all = new Set(getVehicles().map((v) => plateKey(v.vehicleNo)));
  const isGlobal = getRbacUsers().find((u) => u.username.toLowerCase() === actor.username.toLowerCase())?.role === 'Global Admin';
  return configuredTrackers()
    .map((t) => ({ ...t, vehicleNo: plateKey(t.vehicleNo), vehicle: visible.get(plateKey(t.vehicleNo)) }))
    .filter((t) => t.vehicle || (isGlobal && !all.has(t.vehicleNo)));
}

function findTracked(actor: TrackingActor, vehicleNo: unknown): TrackedVehicle {
  const key = plateKey(vehicleNo);
  const t = trackedFor(actor).find((x) => x.vehicleNo === key || (!x.vehicleNo && x.imei === key));
  return t || fail('This truck has no tracker, or it is not in your depot.', 404);
}

// ───────────── day analysis cache ─────────────

const dayCache = new Map<string, { at: number; points: TrackPoint[]; analysis: DayAnalysis }>();

async function dayOf(t: TrackedVehicle, day: string): Promise<{ points: TrackPoint[]; analysis: DayAnalysis }> {
  const key = `${t.imei}:${day}`;
  const today = klDate(Date.now());
  const hit = dayCache.get(key);
  // past days do not change; today is re-read at most once a minute
  if (hit && (day < today || Date.now() - hit.at < 60_000)) return hit;
  const { from, to } = klDayRange(day);
  const points = await readPoints(t.imei, from, to);
  const analysis = analyzeDay(points, getTrackingSettings(), t.vehicleNo);
  const entry = { at: Date.now(), points, analysis };
  if (dayCache.size > 600) dayCache.delete(dayCache.keys().next().value!);
  dayCache.set(key, entry);
  return entry;
}

// ───────────── inspections per truck and day ─────────────

/** Malaysia day and time (ms) of an inspection timestamp ("YYYY-MM-DD HH:mm:ss" Malaysia time, or ISO) */
function inspectionTime(ts: string): number {
  if (!ts) return NaN;
  if (/[zZ]$|[+-]\d\d:?\d\d$/.test(ts)) return Date.parse(ts);
  return Date.parse(`${ts.replace(' ', 'T').slice(0, 19)}+08:00`);
}

function inspectionsByPlateDay(from: string, to: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of getInspections({ dateFrom: from, dateTo: to })) {
    const t = inspectionTime(String((r as any).timestamp || ''));
    if (!Number.isFinite(t)) continue;
    const k = `${plateKey(r.vehicleNo)}|${klDate(t)}`;
    const cur = out.get(k);
    if (cur === undefined || t < cur) out.set(k, t);
  }
  return out;
}

// ───────────── API ─────────────

export interface FleetRow {
  vehicleNo: string;
  imei: string;
  depot: string;
  route: string;
  region: string;
  model: string;
  category: string;
  state: LiveState;
  last: TrackPoint | null;
  receivedAt: number | null;
  place: string;
  offRoad: string;
  inspectedToday: boolean;
  /** drove today before (or without) a pre-trip inspection */
  droveWithoutInspection: boolean;
  today: Pick<DayAnalysis, 'km' | 'drivingSec' | 'engineSec' | 'idleSec' | 'maxSpeed' | 'alarms' | 'ecoScore' | 'firstDeparture'> & { trips: number; harsh: number; speeding: number };
}

export async function listFleet(actor: TrackingActor) {
  const settings = getTrackingSettings();
  const latest = await latestPositions();
  const byImei = new Map([...latest].map(([imei, v]) => [imei, v]));
  const today = klDate(Date.now());
  const offRoad = getOffRoadLookup();
  const now = Date.now();
  const rows: FleetRow[] = [];
  for (const t of trackedFor(actor)) {
    const live = byImei.get(t.imei);
    const last = live?.point ?? null;
    const { analysis } = await dayOf(t, today).catch(() => ({ analysis: analyzeDay([]) }));
    const inspection = getVehicleDailyInspection(t.vehicleNo);
    const inspectedAt = inspection ? inspectionTime(String((inspection as any).timestamp || '')) : NaN;
    const status = offRoad(t.vehicleNo, today);
    const v = t.vehicle;
    rows.push({
      vehicleNo: t.vehicleNo || t.imei, imei: t.imei,
      depot: String(v?.branch || '').toUpperCase(), route: String(v?.assignedRoute || v?.area || '').toUpperCase(),
      region: String(v?.region || '').toUpperCase(), model: [v?.brand, v?.model].filter(Boolean).join(' '), category: v?.truckCategory || '',
      state: liveState(last ?? undefined, now, settings.offlineAfterMin), last, receivedAt: live?.receivedAt ?? null,
      place: last ? placeAt(settings.places, last.lat, last.lng)?.name || '' : '',
      offRoad: status ? OFF_ROAD_LABELS[status] : '',
      inspectedToday: Boolean(inspection),
      droveWithoutInspection: Boolean(analysis.firstDeparture && !status && (!inspection || (Number.isFinite(inspectedAt) && inspectedAt > analysis.firstDeparture + 10 * 60_000))),
      today: {
        km: analysis.km, drivingSec: analysis.drivingSec, engineSec: analysis.engineSec, idleSec: analysis.idleSec, maxSpeed: analysis.maxSpeed,
        alarms: analysis.alarms, ecoScore: analysis.ecoScore, firstDeparture: analysis.firstDeparture, trips: analysis.trips.length,
        harsh: analysis.harsh.accel + analysis.harsh.brake + analysis.harsh.corner, speeding: analysis.speeding.length,
      },
    });
  }
  rows.sort((a, b) => a.depot.localeCompare(b.depot) || a.route.localeCompare(b.route) || a.vehicleNo.localeCompare(b.vehicleNo));
  const untracked = vehiclesFor(actor).filter((v) => !rows.some((r) => r.vehicleNo === plateKey(v.vehicleNo))).length;
  return { now, today, demo: isTrackingDemo(), settings, vehicles: rows, untracked };
}

export async function getDay(actor: TrackingActor, vehicleNo: unknown, day: unknown) {
  if (!isDay(day)) fail('Choose a valid date.');
  const t = findTracked(actor, vehicleNo);
  const { points, analysis } = await dayOf(t, day as string);
  const inspected = inspectionsByPlateDay(day as string, day as string).get(`${t.vehicleNo}|${day}`) ?? null;
  return { vehicleNo: t.vehicleNo, imei: t.imei, date: day, points, analysis, inspectedAt: inspected };
}

export interface ReportRow {
  date: string; vehicleNo: string; depot: string; route: string;
  km: number; kmSource: string; odoStartKm: number | null; odoEndKm: number | null;
  firstIgnition: number | null; firstDeparture: number | null; lastArrival: number | null; inspectedAt: number | null;
  drivingSec: number; engineSec: number; idleSec: number; maxSpeed: number; avgSpeed: number;
  trips: number; parkings: number; harshAccel: number; harshBrake: number; harshCorner: number; speeding: number;
  alarms: number; ecoScore: number; fuelLitres: number | null; dataGaps: number; points: number;
}

function checkRange(from: unknown, to: unknown, maxDays = 31): string[] {
  if (!isDay(from) || !isDay(to)) fail('Choose a valid date range.');
  if ((to as string) < (from as string)) fail('The end date is before the start date.');
  const days = daysBetween(from as string, to as string);
  if (days.length > maxDays) fail(`Choose at most ${maxDays} days.`);
  return days;
}

export async function getReport(actor: TrackingActor, from: unknown, to: unknown, vehicles?: unknown) {
  const days = checkRange(from, to);
  const wanted = new Set(String(vehicles || '').split(',').map(plateKey).filter(Boolean));
  const tracked = trackedFor(actor).filter((t) => !wanted.size || wanted.has(t.vehicleNo));
  const insp = inspectionsByPlateDay(days[0], days[days.length - 1]);
  const today = klDate(Date.now());
  const rows: ReportRow[] = [];
  for (const t of tracked) {
    for (const day of days) {
      if (day > today) continue;
      const { analysis: a } = await dayOf(t, day);
      if (!a.points) continue;
      rows.push({
        date: day, vehicleNo: t.vehicleNo, depot: String(t.vehicle?.branch || '').toUpperCase(), route: String(t.vehicle?.assignedRoute || t.vehicle?.area || '').toUpperCase(),
        km: a.km, kmSource: a.kmSource, odoStartKm: a.odoStartKm ?? null, odoEndKm: a.odoEndKm ?? null,
        firstIgnition: a.firstIgnition ?? null, firstDeparture: a.firstDeparture ?? null, lastArrival: a.lastArrival ?? null,
        inspectedAt: insp.get(`${t.vehicleNo}|${day}`) ?? null,
        drivingSec: a.drivingSec, engineSec: a.engineSec, idleSec: a.idleSec, maxSpeed: a.maxSpeed, avgSpeed: a.avgSpeed,
        trips: a.trips.length, parkings: a.parkings.length, harshAccel: a.harsh.accel, harshBrake: a.harsh.brake, harshCorner: a.harsh.corner,
        speeding: a.speeding.length, alarms: a.alarms, ecoScore: a.ecoScore, fuelLitres: a.fuelLitres, dataGaps: a.dataGaps, points: a.points,
      });
    }
  }
  return { from, to, rows };
}

export async function getEvents(actor: TrackingActor, from: unknown, to: unknown, includePlaces = false) {
  const days = checkRange(from, to);
  const today = klDate(Date.now());
  const out: (TrackEvent & { vehicleNo: string; depot: string })[] = [];
  for (const t of trackedFor(actor)) {
    for (const day of days) {
      if (day > today) continue;
      const { analysis } = await dayOf(t, day);
      for (const e of analysis.events) {
        if (!includePlaces && (e.kind === 'place_enter' || e.kind === 'place_exit')) continue;
        out.push({ ...e, vehicleNo: t.vehicleNo, depot: String(t.vehicle?.branch || '').toUpperCase() });
      }
    }
  }
  out.sort((a, b) => b.t - a.t);
  return { from, to, events: out.slice(0, 5000) };
}

export async function getMessages(actor: TrackingActor, vehicleNo: unknown, from: unknown, to: unknown) {
  if (!isDay(from) || !isDay(to)) fail('Choose a valid date range.');
  const days = checkRange(from, to, 7);
  const t = findTracked(actor, vehicleNo);
  const range = { from: klDayRange(days[0]).from, to: klDayRange(days[days.length - 1]).to };
  const points = await readPoints(t.imei, range.from, range.to);
  return { vehicleNo: t.vehicleNo, total: points.length, points: points.slice(-5000).reverse() };
}

// ───────────── addresses (OpenStreetMap Nominatim) ─────────────

const GEO_FILE = () => path.join(DATA_DIR, 'geocode_cache.json');
let geoCache: Record<string, string> | null = null;
let geoQueue: Promise<unknown> = Promise.resolve();
const geoPending = new Map<string, Promise<string>>();
let geoSaveTimer: NodeJS.Timeout | null = null;
/** Lookups waiting in line; beyond this new ones are skipped (asked again later by the page) */
const GEO_MAX_PENDING = 40;

async function lookupAddress(lat: number, lng: number, key: string): Promise<string> {
  if (geoCache![key] !== undefined) return geoCache![key];
  // Nominatim's rule: at most one request a second
  await new Promise((r) => setTimeout(r, 1100));
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&addressdetails=0&lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'FOMS-Fleet/1.0', 'Accept-Language': 'en' }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return '';
    const json: any = await res.json();
    const text = String(json?.display_name || '').split(',').slice(0, 4).join(',').trim();
    geoCache![key] = text;
    if (Object.keys(geoCache!).length > 50_000) geoCache = { [key]: text };
    geoSaveTimer ||= setTimeout(() => { geoSaveTimer = null; try { writeJsonFile(GEO_FILE(), geoCache); } catch {} }, 5000);
    return text;
  } catch {
    return '';
  }
}

/**
 * Street address of a point, from OpenStreetMap's free Nominatim service. Nominatim allows at most
 * one request a second, so lookups wait in one line and every answer is kept (about 10 m precision).
 * A caller waits at most 2.5 s; the lookup carries on and the next ask gets the answer from the cache.
 */
export async function addressOf(latRaw: unknown, lngRaw: unknown): Promise<string> {
  const lat = Number(latRaw), lng = Number(lngRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return '';
  geoCache ||= (readJsonFile(GEO_FILE()) as Record<string, string>) || {};
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
  const place = placeAt(getTrackingSettings().places, lat, lng);
  const label = (text: string) => (place ? `${place.name}${text ? ` · ${text}` : ''}` : text);
  if (geoCache[key] !== undefined) return label(geoCache[key]);
  let job = geoPending.get(key);
  if (!job) {
    if (geoPending.size >= GEO_MAX_PENDING) return label('');
    job = geoQueue.then(() => lookupAddress(lat, lng, key)).finally(() => geoPending.delete(key));
    geoPending.set(key, job);
    geoQueue = job.catch(() => '');
  }
  const text = await Promise.race([job, new Promise<string>((r) => setTimeout(() => r(''), 2500))]);
  return label(text);
}

/** Nearest place within 2 km, for labels ("1.2 km from Depot") */
export function nearestPlace(lat: number, lng: number): { name: string; m: number } | null {
  let best: { name: string; m: number } | null = null;
  for (const p of getTrackingSettings().places) {
    const m = distanceM(lat, lng, p.lat, p.lng);
    if (m < 2000 && (!best || m < best.m)) best = { name: p.name, m: Math.round(m) };
  }
  return best;
}
