/**
 * GPS tracking: turns raw tracker records into what a fleet manager reads (trips, parkings, idling,
 * speeding, harsh driving, alarms, geofence visits, mileage, engine hours, fuel estimate).
 *
 * Pure functions, shared by the server (reports) and the browser (map, playback).
 * IO ids are Teltonika's (FTC921 / FMx).
 */

export interface TrackPoint {
  /** UTC ms */
  t: number;
  lat: number;
  lng: number;
  /** km/h */
  spd: number;
  /** heading, degrees */
  ang: number;
  sat: number;
  alt: number;
  /** IO id that caused the record (0 = periodic) */
  ev: number;
  io: Record<string, number | string>;
}

export type PlaceType = 'depot' | 'hq' | 'puspakom' | 'workshop' | 'customer' | 'other';

export interface Place {
  id: string;
  name: string;
  type: PlaceType;
  /** Depot code this place belongs to ('' = none) */
  depot: string;
  lat: number;
  lng: number;
  /** metres */
  radius: number;
}

export const PLACE_TYPES: { id: PlaceType; label: string; color: string }[] = [
  { id: 'depot', label: 'Depot', color: '#2563eb' },
  { id: 'hq', label: 'HQ', color: '#7c3aed' },
  { id: 'puspakom', label: 'Puspakom', color: '#ea580c' },
  { id: 'workshop', label: 'Workshop', color: '#dc2626' },
  { id: 'customer', label: 'Customer / outlet', color: '#059669' },
  { id: 'other', label: 'Other', color: '#64748b' },
];

export interface TrackingSettings {
  /** km/h; speeding = above this for at least speedingMinSec */
  speedLimit: number;
  speedingMinSec: number;
  /** A stop at least this long ends a trip (seconds) */
  minParkingSec: number;
  /** Engine on, standing still at least this long = idling (seconds) */
  minIdleSec: number;
  /** No data for this long = offline (minutes) */
  offlineAfterMin: number;
  /** Fuel use per vehicle: litres per 100 km driven, litres per hour idling */
  fuel: Record<string, { per100km: number; idlePerHour: number }>;
  places: Place[];
}

export const DEFAULT_TRACKING_SETTINGS: TrackingSettings = {
  speedLimit: 80,
  speedingMinSec: 10,
  minParkingSec: 300,
  minIdleSec: 60,
  offlineAfterMin: 30,
  fuel: {},
  places: [],
};

// ───────────── IO elements ─────────────

export interface IoInfo { label: string; unit?: string; format?: (v: number) => string }

const volts = (v: number) => (v / 1000).toFixed(2);
const onOff = (v: number) => (v ? 'On' : 'Off');
const yesNo = (v: number) => (v ? 'Yes' : 'No');

/** Names of the Teltonika IO elements the FTC921 sends (unknown ids are shown as "IO <id>") */
export const IO_INFO: Record<string, IoInfo> = {
  1: { label: 'Digital input 1', format: onOff },
  9: { label: 'Analog input 1', unit: 'V', format: volts },
  16: { label: 'Total odometer', unit: 'km', format: (v) => (v / 1000).toFixed(1) },
  17: { label: 'Axis X', unit: 'mG' },
  18: { label: 'Axis Y', unit: 'mG' },
  19: { label: 'Axis Z', unit: 'mG' },
  21: { label: 'GSM signal', unit: '/5' },
  24: { label: 'Speed (GNSS)', unit: 'km/h' },
  66: { label: 'External voltage', unit: 'V', format: volts },
  67: { label: 'Battery voltage', unit: 'V', format: volts },
  68: { label: 'Battery current', unit: 'mA' },
  69: { label: 'GNSS status', format: (v) => ['Off', 'On, fix', 'On, no fix', 'Sleep'][v] ?? String(v) },
  80: { label: 'Data mode', format: (v) => ['Home on stop', 'Home on move', 'Roaming on stop', 'Roaming on move', 'Unknown on stop', 'Unknown on move'][v] ?? String(v) },
  113: { label: 'Battery level', unit: '%' },
  181: { label: 'GNSS PDOP', format: (v) => (v / 10).toFixed(1) },
  182: { label: 'GNSS HDOP', format: (v) => (v / 10).toFixed(1) },
  199: { label: 'Trip odometer', unit: 'km', format: (v) => (v / 1000).toFixed(1) },
  200: { label: 'Sleep mode', format: (v) => ['No sleep', 'GPS sleep', 'Deep sleep', 'Online sleep', 'Ultra sleep'][v] ?? String(v) },
  239: { label: 'Ignition', format: onOff },
  240: { label: 'Movement', format: yesNo },
  241: { label: 'Mobile operator code' },
  246: { label: 'Towing', format: yesNo },
  247: { label: 'Crash detection', format: (v) => (v ? `Crash (${v})` : 'No') },
  249: { label: 'GSM jamming', format: yesNo },
  250: { label: 'Trip', format: (v) => ['Trip stop', 'Trip start'][v] ?? String(v) },
  251: { label: 'Idling', format: yesNo },
  252: { label: 'Unplug', format: yesNo },
  253: { label: 'Harsh driving', format: (v) => HARSH_LABEL[v] ?? String(v) },
  254: { label: 'Harsh driving value', unit: 'mG' },
  255: { label: 'Over speeding', unit: 'km/h' },
  800: { label: 'Network type' },
};

export function ioLabel(id: string | number): string {
  return IO_INFO[String(id)]?.label || `IO ${id}`;
}

export function ioValue(id: string | number, value: number | string): string {
  const info = IO_INFO[String(id)];
  if (typeof value !== 'number') return String(value);
  const text = info?.format ? info.format(value) : String(value);
  return info?.unit ? `${text} ${info.unit}` : text;
}

const num = (p: TrackPoint, id: number): number | undefined => {
  const v = p.io[id];
  return typeof v === 'number' ? v : undefined;
};
export const ignitionOn = (p: TrackPoint) => num(p, 239) === 1;
export const externalVolts = (p: TrackPoint) => (num(p, 66) === undefined ? undefined : num(p, 66)! / 1000);
export const odometerM = (p: TrackPoint) => num(p, 16);

// ───────────── geometry ─────────────

export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLng = (bLng - aLng) * toRad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** A record without a GPS fix comes as 0,0 */
export const hasFix = (p: TrackPoint) => !(p.lat === 0 && p.lng === 0);

export function placeAt(places: Place[], lat: number, lng: number): Place | undefined {
  let best: Place | undefined;
  let bestD = Infinity;
  for (const pl of places) {
    const d = distanceM(lat, lng, pl.lat, pl.lng);
    if (d <= pl.radius && d < bestD) { best = pl; bestD = d; }
  }
  return best;
}

// ───────────── day analysis ─────────────

export interface Trip {
  start: number; end: number;
  startLat: number; startLng: number; endLat: number; endLng: number;
  km: number; maxSpeed: number; avgSpeed: number;
  /** engine on but standing still inside the trip, seconds */
  idleSec: number;
  fromPlace?: string; toPlace?: string;
  /** index range in the points array */
  i0: number; i1: number;
}

export interface Parking {
  start: number; end: number; lat: number; lng: number;
  /** engine on during the stop, seconds */
  engineOnSec: number;
  place?: string;
}

export interface Interval { start: number; end: number; lat: number; lng: number; max?: number }

export type EventKind =
  | 'harsh_accel' | 'harsh_brake' | 'harsh_corner' | 'speeding'
  | 'crash' | 'towing' | 'jamming' | 'unplug' | 'power_lost' | 'low_voltage'
  | 'place_enter' | 'place_exit' | 'data_gap';

export interface TrackEvent {
  t: number;
  kind: EventKind;
  lat: number; lng: number;
  speed: number;
  /** extra detail: the place name, speed above the limit, minutes without data, ... */
  detail?: string;
  severity: 'info' | 'warning' | 'critical';
}

export const EVENT_LABEL: Record<EventKind, string> = {
  harsh_accel: 'Harsh acceleration',
  harsh_brake: 'Harsh braking',
  harsh_corner: 'Harsh cornering',
  speeding: 'Speeding',
  crash: 'Crash detected',
  towing: 'Towing',
  jamming: 'GSM jamming',
  unplug: 'Tracker unplugged',
  power_lost: 'Power lost',
  low_voltage: 'Low vehicle battery',
  place_enter: 'Entered place',
  place_exit: 'Left place',
  data_gap: 'No data (gap)',
};

const HARSH_LABEL: Record<number, string> = { 1: 'Harsh acceleration', 2: 'Harsh braking', 3: 'Harsh cornering' };
const HARSH_KIND: Record<number, EventKind> = { 1: 'harsh_accel', 2: 'harsh_brake', 3: 'harsh_corner' };

export interface PlaceVisit { place: string; placeType: PlaceType; depot: string; start: number; end: number }

export interface DayAnalysis {
  points: number;
  first?: number; last?: number;
  km: number;
  /** where km came from: the tracker's odometer, or GPS distance */
  kmSource: 'odometer' | 'gps' | 'none';
  odoStartKm?: number; odoEndKm?: number;
  drivingSec: number;
  engineSec: number;
  idleSec: number;
  maxSpeed: number;
  avgSpeed: number;
  trips: Trip[];
  parkings: Parking[];
  idling: Interval[];
  speeding: Interval[];
  events: TrackEvent[];
  visits: PlaceVisit[];
  harsh: { accel: number; brake: number; corner: number };
  alarms: number;
  /** 0–10, 10 = no harsh driving or speeding */
  ecoScore: number;
  fuelLitres: number | null;
  /** first time the engine came on / first trip start / last trip end (UTC ms) */
  firstIgnition?: number;
  firstDeparture?: number;
  lastArrival?: number;
  avgSatellites: number;
  dataGaps: number;
}

/** Longest gap between two records that still counts as continuous (engine hours, idling) */
const MAX_STEP_MS = 5 * 60_000;
const MOVING_KMH = 3;

export function analyzeDay(raw: TrackPoint[], settings: TrackingSettings = DEFAULT_TRACKING_SETTINGS, vehicleNo = ''): DayAnalysis {
  const pts = raw.filter(hasFix).sort((a, b) => a.t - b.t);
  const all = [...raw].sort((a, b) => a.t - b.t);
  const out: DayAnalysis = {
    points: raw.length, km: 0, kmSource: 'none', drivingSec: 0, engineSec: 0, idleSec: 0, maxSpeed: 0, avgSpeed: 0,
    trips: [], parkings: [], idling: [], speeding: [], events: [], visits: [], harsh: { accel: 0, brake: 0, corner: 0 },
    alarms: 0, ecoScore: 10, fuelLitres: null, avgSatellites: 0, dataGaps: 0,
  };
  if (!all.length) return out;
  out.first = all[0].t;
  out.last = all[all.length - 1].t;
  out.avgSatellites = Math.round((all.reduce((s, p) => s + p.sat, 0) / all.length) * 10) / 10;

  const moving = (p: TrackPoint) => p.spd >= MOVING_KMH;

  // engine hours, driving time, max speed
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    const next = all[i + 1];
    const step = next ? Math.min(next.t - p.t, MAX_STEP_MS) : 0;
    if (ignitionOn(p)) {
      out.engineSec += step / 1000;
      if (out.firstIgnition === undefined) out.firstIgnition = p.t;
    }
    if (moving(p)) out.drivingSec += step / 1000;
    if (p.spd > out.maxSpeed) out.maxSpeed = p.spd;
  }

  // idling: engine on and standing still, records no more than MAX_STEP_MS apart
  let run: TrackPoint[] = [];
  const flushIdle = (endT: number) => {
    const s = run[0];
    if (s && (endT - s.t) / 1000 >= settings.minIdleSec) {
      out.idling.push({ start: s.t, end: endT, lat: s.lat, lng: s.lng });
      out.idleSec += (endT - s.t) / 1000;
    }
    run = [];
  };
  for (const p of all) {
    const lastIdle = run[run.length - 1];
    if (lastIdle && p.t - lastIdle.t > MAX_STEP_MS) flushIdle(lastIdle.t);
    if (ignitionOn(p) && !moving(p)) run.push(p);
    else if (run.length) flushIdle(p.t);
  }
  if (run.length) flushIdle(run[run.length - 1].t);

  // trips and parkings: a trip ends when the truck stands still for minParkingSec
  let tripStart = -1;
  let lastMove = -1;
  const closeTrip = (endIdx: number) => {
    const a = pts[tripStart], b = pts[endIdx];
    let gpsM = 0, max = 0;
    for (let k = tripStart; k <= endIdx; k++) {
      if (k > tripStart) {
        const d = distanceM(pts[k - 1].lat, pts[k - 1].lng, pts[k].lat, pts[k].lng);
        const dt = (pts[k].t - pts[k - 1].t) / 3600_000;
        // ignore GPS jumps (faster than 200 km/h)
        if (dt > 0 && d / 1000 / dt < 200) gpsM += d;
      }
      max = Math.max(max, pts[k].spd);
    }
    const oa = odometerM(a), ob = odometerM(b);
    const km = oa !== undefined && ob !== undefined && ob >= oa && ob - oa < gpsM * 2 + 2000 ? (ob - oa) / 1000 : gpsM / 1000;
    const dur = (b.t - a.t) / 1000;
    let idle = 0;
    for (const it of out.idling) if (it.start >= a.t && it.end <= b.t) idle += (it.end - it.start) / 1000;
    out.trips.push({
      start: a.t, end: b.t, startLat: a.lat, startLng: a.lng, endLat: b.lat, endLng: b.lng,
      km: Math.round(km * 100) / 100, maxSpeed: max, avgSpeed: dur > 0 ? Math.round((km / (dur / 3600)) * 10) / 10 : 0, idleSec: idle,
      fromPlace: placeAt(settings.places, a.lat, a.lng)?.name, toPlace: placeAt(settings.places, b.lat, b.lng)?.name,
      i0: tripStart, i1: endIdx,
    });
    tripStart = -1;
  };
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (moving(p)) {
      if (tripStart >= 0 && lastMove >= 0 && p.t - pts[lastMove].t >= settings.minParkingSec * 1000) closeTrip(lastMove + 1 < i ? lastMove + 1 : lastMove);
      if (tripStart < 0) tripStart = Math.max(0, i - 1);
      lastMove = i;
    }
  }
  if (tripStart >= 0) closeTrip(Math.min(pts.length - 1, lastMove + 1));

  // parkings: the time between trips (and before the first / after the last)
  const engineOnBetween = (s: number, e: number) => {
    let sec = 0;
    for (let i = 0; i < all.length - 1; i++) {
      const p = all[i];
      if (p.t >= s && p.t < e && ignitionOn(p)) sec += Math.min(all[i + 1].t - p.t, MAX_STEP_MS, e - p.t) / 1000;
    }
    return sec;
  };
  const addParking = (s: number, e: number, lat: number, lng: number) => {
    if ((e - s) / 1000 < settings.minParkingSec) return;
    out.parkings.push({ start: s, end: e, lat, lng, engineOnSec: engineOnBetween(s, e), place: placeAt(settings.places, lat, lng)?.name });
  };
  if (pts.length) {
    if (!out.trips.length) addParking(pts[0].t, pts[pts.length - 1].t, pts[pts.length - 1].lat, pts[pts.length - 1].lng);
    else {
      addParking(pts[0].t, out.trips[0].start, out.trips[0].startLat, out.trips[0].startLng);
      for (let k = 0; k < out.trips.length - 1; k++) addParking(out.trips[k].end, out.trips[k + 1].start, out.trips[k].endLat, out.trips[k].endLng);
      const lastTrip = out.trips[out.trips.length - 1];
      addParking(lastTrip.end, pts[pts.length - 1].t, lastTrip.endLat, lastTrip.endLng);
    }
  }

  // mileage: the tracker's odometer when it has one, else the trips' GPS distance
  const odos = all.map(odometerM).filter((v): v is number => v !== undefined);
  const tripKm = out.trips.reduce((s, t) => s + t.km, 0);
  if (odos.length >= 2 && odos[odos.length - 1] >= odos[0]) {
    out.kmSource = 'odometer';
    out.odoStartKm = Math.round(odos[0] / 100) / 10;
    out.odoEndKm = Math.round(odos[odos.length - 1] / 100) / 10;
    out.km = Math.round((odos[odos.length - 1] - odos[0]) / 10) / 100;
  } else if (out.trips.length) {
    out.kmSource = 'gps';
    out.km = Math.round(tripKm * 100) / 100;
  }
  out.avgSpeed = out.drivingSec > 0 ? Math.round((out.km / (out.drivingSec / 3600)) * 10) / 10 : 0;
  if (out.trips.length) {
    out.firstDeparture = out.trips[0].start;
    out.lastArrival = out.trips[out.trips.length - 1].end;
  }

  // speeding: above the limit for at least speedingMinSec
  let spStart = -1, spMax = 0;
  for (let i = 0; i <= pts.length; i++) {
    const p = pts[i];
    const over = p && p.spd > settings.speedLimit;
    if (over) {
      if (spStart < 0) { spStart = i; spMax = 0; }
      spMax = Math.max(spMax, p.spd);
    } else if (spStart >= 0) {
      const s = pts[spStart], e = pts[Math.min(i, pts.length - 1)];
      if ((e.t - s.t) / 1000 >= settings.speedingMinSec) {
        out.speeding.push({ start: s.t, end: e.t, lat: s.lat, lng: s.lng, max: spMax });
        out.events.push({ t: s.t, kind: 'speeding', lat: s.lat, lng: s.lng, speed: spMax, detail: `max ${spMax} km/h (limit ${settings.speedLimit})`, severity: 'warning' });
      }
      spStart = -1;
    }
  }

  // events the tracker reports
  let prevVolts: number | undefined;
  for (const p of all) {
    const harsh = num(p, 253);
    if (harsh && HARSH_KIND[harsh] && (p.ev === 253 || p.ev === 0)) {
      out.events.push({ t: p.t, kind: HARSH_KIND[harsh], lat: p.lat, lng: p.lng, speed: p.spd, detail: num(p, 254) !== undefined ? `${num(p, 254)} mG` : undefined, severity: 'warning' });
      if (harsh === 1) out.harsh.accel++; else if (harsh === 2) out.harsh.brake++; else out.harsh.corner++;
    }
    if ((num(p, 247) || 0) > 0 && (p.ev === 247 || p.ev === 0)) out.events.push({ t: p.t, kind: 'crash', lat: p.lat, lng: p.lng, speed: p.spd, severity: 'critical' });
    if (num(p, 246) === 1 && p.ev === 246) out.events.push({ t: p.t, kind: 'towing', lat: p.lat, lng: p.lng, speed: p.spd, severity: 'critical' });
    if (num(p, 249) === 1 && p.ev === 249) out.events.push({ t: p.t, kind: 'jamming', lat: p.lat, lng: p.lng, speed: p.spd, severity: 'critical' });
    if (num(p, 252) === 1 && p.ev === 252) out.events.push({ t: p.t, kind: 'unplug', lat: p.lat, lng: p.lng, speed: p.spd, severity: 'critical' });
    const v = externalVolts(p);
    if (v !== undefined) {
      if (v < 6 && (prevVolts === undefined || prevVolts >= 6)) out.events.push({ t: p.t, kind: 'power_lost', lat: p.lat, lng: p.lng, speed: p.spd, detail: `${v.toFixed(1)} V`, severity: 'critical' });
      else if (v >= 6 && v < 11.5 && !ignitionOn(p) && (prevVolts === undefined || prevVolts >= 11.5)) out.events.push({ t: p.t, kind: 'low_voltage', lat: p.lat, lng: p.lng, speed: p.spd, detail: `${v.toFixed(1)} V`, severity: 'warning' });
      prevVolts = v;
    }
  }

  // data gaps while the engine was on (tracker or network trouble)
  for (let i = 1; i < all.length; i++) {
    const gap = all[i].t - all[i - 1].t;
    if (ignitionOn(all[i - 1]) && gap > 10 * 60_000) {
      out.dataGaps++;
      out.events.push({ t: all[i - 1].t, kind: 'data_gap', lat: all[i - 1].lat, lng: all[i - 1].lng, speed: all[i - 1].spd, detail: `${Math.round(gap / 60_000)} min without data`, severity: 'info' });
    }
  }

  // geofence visits
  if (settings.places.length) {
    let cur: { pl: Place; start: number; last: number } | null = null;
    for (const p of pts) {
      const pl = placeAt(settings.places, p.lat, p.lng);
      if (cur && pl?.id === cur.pl.id) { cur.last = p.t; continue; }
      if (cur) {
        out.visits.push({ place: cur.pl.name, placeType: cur.pl.type, depot: cur.pl.depot, start: cur.start, end: cur.last });
        out.events.push({ t: p.t, kind: 'place_exit', lat: p.lat, lng: p.lng, speed: p.spd, detail: cur.pl.name, severity: 'info' });
      }
      cur = pl ? { pl, start: p.t, last: p.t } : null;
      if (pl && p !== pts[0]) out.events.push({ t: p.t, kind: 'place_enter', lat: p.lat, lng: p.lng, speed: p.spd, detail: pl.name, severity: 'info' });
    }
    if (cur) out.visits.push({ place: cur.pl.name, placeType: cur.pl.type, depot: cur.pl.depot, start: cur.start, end: cur.last });
  }

  out.events.sort((a, b) => a.t - b.t);
  out.alarms = out.events.filter((e) => e.severity === 'critical').length;
  out.ecoScore = ecoScore(out.km, out.harsh, out.speeding.length);

  const rate = settings.fuel[vehicleNo.toUpperCase()];
  if (rate && (rate.per100km > 0 || rate.idlePerHour > 0)) {
    out.fuelLitres = Math.round((out.km * rate.per100km / 100 + (out.idleSec / 3600) * rate.idlePerHour) * 10) / 10;
  }
  out.engineSec = Math.round(out.engineSec);
  out.drivingSec = Math.round(out.drivingSec);
  out.idleSec = Math.round(out.idleSec);
  return out;
}

/** 10 = perfect. Penalty points per 100 km: harsh braking 3, acceleration 2, cornering 2, speeding 2. */
export function ecoScore(km: number, harsh: { accel: number; brake: number; corner: number }, speedings: number): number {
  const penalty = harsh.brake * 3 + harsh.accel * 2 + harsh.corner * 2 + speedings * 2;
  if (!penalty) return 10;
  const per100 = (penalty / Math.max(km, 20)) * 100;
  return Math.max(0, Math.round((10 - per100 / 5) * 10) / 10);
}

// ───────────── live status ─────────────

export type LiveState = 'moving' | 'idling' | 'parked' | 'offline' | 'no_data';

export function liveState(last: TrackPoint | undefined, now: number, offlineAfterMin = 30): LiveState {
  if (!last) return 'no_data';
  if (now - last.t > offlineAfterMin * 60_000) return 'offline';
  if (last.spd >= MOVING_KMH) return 'moving';
  if (ignitionOn(last)) return 'idling';
  return 'parked';
}

export const LIVE_STATE_LABEL: Record<LiveState, string> = {
  moving: 'Moving', idling: 'Engine on, stopped', parked: 'Parked', offline: 'Offline', no_data: 'No data yet',
};

// ───────────── formatting ─────────────

export function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : m ? `${m}m` : `${s % 60}s`;
}

const klTimeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const klDateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
export const klTime = (ms: number) => klTimeFmt.format(new Date(ms));
export const klDate = (ms: number) => klDateFmt.format(new Date(ms));

/** Malaysia day (YYYY-MM-DD) → UTC ms range [from, to) */
export function klDayRange(day: string): { from: number; to: number } {
  const from = Date.parse(`${day}T00:00:00+08:00`);
  return { from, to: from + 86_400_000 };
}

export const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** Days from a to b inclusive (YYYY-MM-DD) */
export function daysBetween(a: string, b: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${a}T00:00:00Z`); t <= Date.parse(`${b}T00:00:00Z`) && out.length < 400; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Fewer points for drawing a long track: keeps every event, every stop/start, and at most ~maxPoints */
export function thinForMap(points: TrackPoint[], maxPoints = 4000): TrackPoint[] {
  if (points.length <= maxPoints) return points;
  const step = Math.ceil(points.length / maxPoints);
  return points.filter((p, i) => i % step === 0 || p.ev !== 0 || i === points.length - 1);
}
