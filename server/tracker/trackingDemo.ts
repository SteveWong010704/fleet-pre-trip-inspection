/**
 * Made-up tracker data for the hosted preview (and TRACKING_DEMO=1), so the Tracking tab can be
 * tried without a real tracker. Never used when trackers are configured for real.
 *
 * Every demo truck drives a fixed daily round around Klang Valley: depot → outlets → depot,
 * with a few harsh events and one speeding. The same IMEI and day always give the same data.
 */
import type { TrackPoint } from '../../src/lib/trackingModel';
import { getVehicles } from '../storage';

export const isTrackingDemo = () => process.env.TRACKING_DEMO === '1' || process.env.FPTI_SERVERLESS === '1';

const DEMO_IMEIS = ['350000000000101', '350000000000102', '350000000000103', '350000000000104'];

/** Demo depot: the round starts and ends here */
export const DEMO_DEPOT = { lat: 3.0108, lng: 101.7403 };

const ROUNDS: [number, number][][] = [
  [[3.0108, 101.7403], [3.0453, 101.7189], [3.0739, 101.6058], [3.1390, 101.6869], [3.0108, 101.7403]],
  [[3.0108, 101.7403], [2.9926, 101.7909], [2.9264, 101.6964], [3.0319, 101.7720], [3.0108, 101.7403]],
  [[3.0108, 101.7403], [3.1579, 101.7116], [3.2033, 101.7223], [3.1073, 101.6067], [3.0108, 101.7403]],
  [[3.0108, 101.7403], [3.0566, 101.5851], [3.0441, 101.4456], [3.0733, 101.5185], [3.0108, 101.7403]],
];

export function demoTrackers(): { imei: string; vehicleNo: string }[] {
  const vehicles = getVehicles().slice(0, DEMO_IMEIS.length);
  return vehicles.map((v, i) => ({ imei: DEMO_IMEIS[i], vehicleNo: String(v.vehicleNo).toUpperCase() }));
}

function rng(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

const dayCache = new Map<string, TrackPoint[]>();

/** One Malaysia day of demo records (dayStart = UTC ms of 00:00 Malaysia time) */
function demoDay(imei: string, dayStart: number): TrackPoint[] {
  const key = `${imei}:${dayStart}`;
  const hit = dayCache.get(key);
  if (hit) return hit;
  const idx = Math.max(0, DEMO_IMEIS.indexOf(imei));
  const rand = rng(key);
  const round = ROUNDS[idx % ROUNDS.length];
  const pts: TrackPoint[] = [];
  let odo = 120_000_000 + idx * 7_000_000 + Math.floor((dayStart / 86_400_000) % 1000) * 95_000;
  const base = (t: number, lat: number, lng: number, spd: number, ign: number, ang = 0, ev = 0, extra: Record<string, number> = {}): TrackPoint => ({
    t, lat, lng, spd, ang, sat: 10 + Math.floor(rand() * 6), alt: 40, ev,
    io: { 239: ign, 240: spd > 0 ? 1 : 0, 21: 4 + Math.round(rand()), 69: 1, 66: ign ? 13600 + Math.round(rand() * 400) : 12600 + Math.round(rand() * 200), 67: 4100, 16: odo, 181: 8, 182: 6, 200: 0, ...extra },
  });

  // parked overnight: a record every 10 minutes
  const startT = dayStart + (7 * 60 + 20 + Math.floor(rand() * 30)) * 60_000;
  for (let t = dayStart; t < startT; t += 10 * 60_000) pts.push(base(t, round[0][0], round[0][1], 0, 0));
  // engine on, warm up at the depot
  let t = startT;
  pts.push(base(t, round[0][0], round[0][1], 0, 1, 0, 239));
  for (let k = 0; k < 8; k++) { t += 60_000; pts.push(base(t, round[0][0], round[0][1], 0, 1)); }

  let harshLeft = 1 + Math.floor(rand() * 3);
  let speedingDone = idx % 2 === 1;
  for (let leg = 0; leg < round.length - 1; leg++) {
    const [aLat, aLng] = round[leg];
    const [bLat, bLng] = round[leg + 1];
    const distKm = Math.hypot((bLat - aLat) * 111, (bLng - aLng) * 111);
    const steps = Math.max(20, Math.round((distKm / 45) * 360)); // ~45 km/h, a record every 10 s
    const ang = Math.round(((Math.atan2(bLng - aLng, bLat - aLat) * 180) / Math.PI + 360) % 360);
    for (let s = 1; s <= steps; s++) {
      t += 10_000;
      const f = s / steps;
      const wobble = Math.sin(f * Math.PI * 6) * 0.002;
      const lat = aLat + (bLat - aLat) * f + wobble;
      const lng = aLng + (bLng - aLng) * f - wobble;
      let spd = s === steps ? 0 : Math.round(22 + rand() * 30 + Math.sin(f * Math.PI) * 18);
      const extra: Record<string, number> = {};
      let ev = 0;
      if (!speedingDone && leg === 1 && f > 0.4 && f < 0.46) { spd = 86 + Math.round(rand() * 6); if (f > 0.45) speedingDone = true; }
      if (harshLeft > 0 && s % 97 === 13 && rand() < 0.5) { ev = 253; extra[253] = 1 + Math.floor(rand() * 3); extra[254] = 300 + Math.round(rand() * 250); harshLeft--; }
      odo += Math.round((spd / 3.6) * 10);
      pts.push(base(t, lat, lng, spd, 1, ang, ev, extra));
    }
    // delivery stop: engine off 15-35 minutes (2-4 minutes idling first)
    const idle = 2 + Math.floor(rand() * 3);
    for (let k = 0; k < idle; k++) { t += 60_000; pts.push(base(t, bLat, bLng, 0, 1)); }
    if (leg < round.length - 2) {
      t += 1000; pts.push(base(t, bLat, bLng, 0, 0, 0, 239));
      const stop = 15 + Math.floor(rand() * 20);
      for (let k = 0; k < stop; k += 2) { t += 120_000; pts.push(base(t, bLat, bLng, 0, 0)); }
      t += 1000; pts.push(base(t, bLat, bLng, 0, 1, 0, 239));
    }
  }
  t += 1000; pts.push(base(t, round[0][0], round[0][1], 0, 0, 0, 239));
  for (t += 10 * 60_000; t < dayStart + 86_400_000; t += 10 * 60_000) pts.push(base(t, round[0][0], round[0][1], 0, 0));

  if (dayCache.size > 200) dayCache.clear();
  dayCache.set(key, pts);
  return pts;
}

export function demoPoints(imei: string, from: number, to: number): TrackPoint[] {
  if (!DEMO_IMEIS.includes(imei)) return [];
  const now = Date.now();
  const out: TrackPoint[] = [];
  const firstDay = Date.parse(`${new Date(from + 8 * 3600_000).toISOString().slice(0, 10)}T00:00:00+08:00`);
  for (let d = firstDay; d < to; d += 86_400_000) {
    for (const p of demoDay(imei, d)) if (p.t >= from && p.t < to && p.t <= now) out.push(p);
  }
  return out;
}

export function demoLatest() {
  const out = new Map<string, { vehicleNo: string; point: TrackPoint; receivedAt: number }>();
  const now = Date.now();
  for (const { imei, vehicleNo } of demoTrackers()) {
    const pts = demoPoints(imei, now - 86_400_000, now + 1);
    const last = pts[pts.length - 1];
    if (last) out.set(imei, { vehicleNo, point: last, receivedAt: last.t });
  }
  return out;
}
