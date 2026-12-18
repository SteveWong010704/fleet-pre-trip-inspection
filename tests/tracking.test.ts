import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createServer } from 'node:net';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import { encodeImei, encodePacket, type AvlRecord } from '../server/tracker/codec';
import { cleanSettings } from '../server/tracker/trackingService';
import {
  analyzeDay, DEFAULT_TRACKING_SETTINGS, ecoScore, klDayRange, liveState, placeAt, type TrackPoint, type TrackingSettings,
} from '../src/lib/trackingModel';

// ───────────── analysis ─────────────

const T0 = klDayRange('2026-01-05').from + 8 * 3600_000; // 08:00 Malaysia time
const MIN = 60_000;
const BASE = { lat: 3.0, lng: 101.5 };

/** n records every `stepS` seconds driving east at `spd` km/h from (lat,lng) */
function drive(start: number, n: number, spd: number, from = BASE, stepS = 10, odoStart = 1_000_000): TrackPoint[] {
  const out: TrackPoint[] = [];
  const degPerStep = (spd / 3.6) * stepS / 111_320;
  for (let i = 0; i < n; i++) {
    out.push({ t: start + i * stepS * 1000, lat: from.lat, lng: from.lng + degPerStep * i, spd, ang: 90, sat: 12, alt: 30, ev: 0,
      io: { 239: 1, 240: 1, 16: Math.round(odoStart + (spd / 3.6) * stepS * i), 66: 13800 } });
  }
  return out;
}
function still(start: number, minutes: number, at = BASE, ignition = 0, odo = 1_000_000): TrackPoint[] {
  const out: TrackPoint[] = [];
  for (let m = 0; m <= minutes; m++) out.push({ t: start + m * MIN, lat: at.lat, lng: at.lng, spd: 0, ang: 0, sat: 12, alt: 30, ev: 0, io: { 239: ignition, 240: 0, 16: odo, 66: ignition ? 13800 : 12700 } });
  return out;
}

test('trips split at a long stop; parking, idling, mileage from the odometer', () => {
  // 10 min parked, 5 min idling, 30 min driving at 60 km/h, 20 min parked, 10 min driving
  const a = still(T0, 10);
  const b = still(T0 + 11 * MIN, 5, BASE, 1);
  const c = drive(T0 + 17 * MIN, 180, 60);
  const endC = c[c.length - 1];
  const d = still(endC.t + MIN, 20, { lat: endC.lat, lng: endC.lng }, 0, endC.io[16] as number);
  const e = drive(d[d.length - 1].t + MIN, 60, 60, { lat: endC.lat, lng: endC.lng }, 10, endC.io[16] as number);
  const r = analyzeDay([...a, ...b, ...c, ...d, ...e]);
  assert.equal(r.trips.length, 2);
  assert.ok(Math.abs(r.km - 40) < 1, `km ${r.km}`);
  assert.equal(r.kmSource, 'odometer');
  assert.ok(r.idling.length >= 1, 'idling found');
  assert.ok(r.idleSec >= 5 * 60 - 1, `idle ${r.idleSec}`);
  assert.ok(r.parkings.some((p) => p.end - p.start >= 20 * MIN), 'the 20-minute stop is a parking');
  assert.equal(r.maxSpeed, 60);
  assert.equal(r.firstDeparture, r.trips[0].start);
  assert.equal(r.speeding.length, 0);
  assert.equal(r.ecoScore, 10);
});

test('speeding needs the minimum time; harsh events and alarms are counted', () => {
  const pts = drive(T0, 60, 50);
  // 30 s at 95 km/h, then 5 s at 90 (too short)
  for (let i = 10; i < 14; i++) pts[i].spd = 95;
  pts[30].spd = 90;
  pts[40] = { ...pts[40], ev: 253, io: { ...pts[40].io, 253: 2, 254: 420 } };
  pts[41] = { ...pts[41], ev: 247, io: { ...pts[41].io, 247: 1 } };
  pts[50] = { ...pts[50], io: { ...pts[50].io, 66: 0 } };
  const r = analyzeDay(pts, { ...DEFAULT_TRACKING_SETTINGS, speedLimit: 80, speedingMinSec: 20 });
  assert.equal(r.speeding.length, 1);
  assert.equal(r.speeding[0].max, 95);
  assert.equal(r.harsh.brake, 1);
  assert.ok(r.events.some((e) => e.kind === 'crash' && e.severity === 'critical'));
  assert.ok(r.events.some((e) => e.kind === 'power_lost'));
  assert.equal(r.alarms, 2);
  assert.ok(r.ecoScore < 10);
});

test('geofence visits, GPS-only mileage, no-fix records, fuel estimate', () => {
  const depot = { id: 'P1', name: 'Depot A', type: 'depot' as const, depot: 'ZT1', lat: BASE.lat, lng: BASE.lng, radius: 200 };
  const settings: TrackingSettings = { ...DEFAULT_TRACKING_SETTINGS, places: [depot], fuel: { VTEST1: { per100km: 30, idlePerHour: 2 } } };
  const pts = still(T0, 3, BASE, 0).concat(drive(T0 + 4 * MIN, 120, 60));
  for (const p of pts) delete p.io[16];
  pts.push({ ...pts[5], t: pts[pts.length - 1].t + 1000, lat: 0, lng: 0 });
  const r = analyzeDay(pts, settings, 'vtest1');
  assert.equal(r.kmSource, 'gps');
  assert.ok(r.km > 19 && r.km < 21, `km ${r.km}`);
  assert.equal(r.trips[0].fromPlace, 'Depot A');
  assert.ok(r.events.some((e) => e.kind === 'place_exit' && e.detail === 'Depot A'));
  assert.equal(r.visits[0].place, 'Depot A');
  assert.ok(r.fuelLitres !== null && r.fuelLitres > 5.5 && r.fuelLitres < 6.5, `fuel ${r.fuelLitres}`);
  assert.equal(placeAt([depot], BASE.lat + 0.01, BASE.lng), undefined);
});

test('live state, eco score, empty day, settings cleaning', () => {
  const p = drive(T0, 1, 40)[0];
  assert.equal(liveState(p, p.t + MIN), 'moving');
  assert.equal(liveState({ ...p, spd: 0 }, p.t + MIN), 'idling');
  assert.equal(liveState({ ...p, spd: 0, io: { 239: 0 } }, p.t + MIN), 'parked');
  assert.equal(liveState(p, p.t + 31 * MIN), 'offline');
  assert.equal(liveState(undefined, 0), 'no_data');
  assert.equal(ecoScore(100, { accel: 0, brake: 0, corner: 0 }, 0), 10);
  assert.ok(ecoScore(100, { accel: 0, brake: 5, corner: 0 }, 0) < ecoScore(100, { accel: 0, brake: 1, corner: 0 }, 0));
  const empty = analyzeDay([]);
  assert.equal(empty.points, 0);
  assert.equal(empty.km, 0);
  const s = cleanSettings({ speedLimit: 9999, places: [{ name: '<b>x</b>', lat: 3, lng: 101, radius: 1 }, { name: 'bad', lat: 'x', lng: 1 }], fuel: { ' vx1 ': { per100km: 25 } } });
  assert.equal(s.speedLimit, 200);
  assert.equal(s.places.length, 1);
  assert.equal(s.places[0].radius, 30);
  assert.equal(s.places[0].type, 'other');
  assert.deepEqual(s.fuel.VX1, { per100km: 25, idlePerHour: 0 });
});

// ───────────── API: a fake tracker sends data, the Tracking tab reads it ─────────────

const IMEI = '350000000000011';
let srv: TestServer;
let admin = '';
let trackerPort = 0;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); });
  });
}

const call = (method: string, url: string, body?: unknown, token = admin) => api(srv.base, method, url, { token, body });
async function ok(method: string, url: string, body?: unknown, token = admin) {
  const r = await call(method, url, body, token);
  assert.ok(r.status === 200 || r.status === 201, `${method} ${url}: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}

async function staffWith(username: string, permissions: string[], depot: string) {
  await ok('POST', '/api/rbac/roles', { name: `Role ${username}`, permissions });
  await ok('POST', '/api/rbac/users', { username, name: username, password: `${username}-pass-1`, role: `Role ${username}`, assignedDepot: depot });
  return (await api(srv.base, 'POST', '/api/admin/login', { body: { username, password: `${username}-pass-1` } })).json.token as string;
}

function sendRecords(records: AvlRecord[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(trackerPort, '127.0.0.1');
    let stage = 0;
    sock.on('data', (b) => {
      if (stage === 0) { assert.equal(b[0], 1); stage = 1; sock.write(encodePacket(records)); }
      else { assert.equal(b.readUInt32BE(0), records.length); sock.end(); resolve(); }
    });
    sock.on('error', reject);
    sock.write(encodeImei(IMEI));
  });
}

before(async () => {
  trackerPort = await freePort();
  srv = await startServer({ TRACKER_PORT: String(trackerPort), TRACKER_HOST: '127.0.0.1', TRACKER_IMEIS: `${IMEI}:VTRK1` });
  admin = (await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
});
after(async () => { await srv?.stop(); });

test('tracker data shows in the Tracking API, scoped to the depot', async () => {
  await ok('POST', '/api/vehicles/create', { vehicleNo: 'VTRK1', branch: 'TK1', assignedRoute: 'TK101' });
  await ok('POST', '/api/vehicles/create', { vehicleNo: 'VTRK2', branch: 'TK2' });
  const now = Date.now();
  const recs: AvlRecord[] = [];
  for (let i = 0; i < 40; i++) {
    recs.push({ timestamp: now - (40 - i) * 10_000, priority: 0, lat: 3.1, lng: 101.6 + i * 0.0015, altitude: 20, angle: 90, satellites: 11, speed: i < 38 ? 55 : 0, eventIoId: i === 20 ? 253 : 0,
      io: { 239: 1, 240: 1, 16: 5_000_000 + i * 160, 66: 13700, ...(i === 20 ? { 253: 2, 254: 400 } : {}) } });
  }
  await sendRecords(recs);

  const fleet = (await ok('GET', '/api/tracking/fleet')).data;
  const row = fleet.vehicles.find((v: any) => v.vehicleNo === 'VTRK1');
  assert.ok(row, 'tracked truck listed');
  assert.equal(row.depot, 'TK1');
  assert.equal(row.route, 'TK101');
  assert.equal(row.last.spd, 0);
  assert.equal(row.state, 'idling');
  assert.equal(row.droveWithoutInspection, true);
  assert.ok(fleet.untracked >= 1);

  const day = (await ok('GET', `/api/tracking/day?vehicle=VTRK1&date=${fleet.today}`)).data;
  assert.equal(day.points.length, 40);
  assert.equal(day.analysis.harsh.brake, 1);
  assert.ok(day.analysis.km > 6 && day.analysis.km < 6.5, `km ${day.analysis.km}`);

  const msgs = (await ok('GET', `/api/tracking/messages?vehicle=VTRK1&from=${fleet.today}&to=${fleet.today}`)).data;
  assert.equal(msgs.total, 40);
  const rep = (await ok('GET', `/api/tracking/report?from=${fleet.today}&to=${fleet.today}`)).data;
  assert.equal(rep.rows.length, 1);
  assert.equal(rep.rows[0].harshBrake, 1);
  const ev = (await ok('GET', `/api/tracking/events?from=${fleet.today}&to=${fleet.today}`)).data;
  assert.ok(ev.events.some((e: any) => e.kind === 'harsh_brake' && e.vehicleNo === 'VTRK1'));

  // bad input
  assert.equal((await call('GET', '/api/tracking/day?vehicle=VTRK1&date=nope')).status, 400);
  assert.equal((await call('GET', `/api/tracking/day?vehicle=VTRK2&date=${fleet.today}`)).status, 404);
  assert.equal((await call('GET', '/api/tracking/report?from=2026-01-01&to=2026-03-01')).status, 400);

  // depot staff see only their depot's trucks; no permission = 403; no login = 401
  const viewer = await staffWith('tkview', ['tracking'], 'TK2');
  assert.equal((await ok('GET', '/api/tracking/fleet', undefined, viewer)).data.vehicles.length, 0);
  assert.equal((await call('GET', `/api/tracking/day?vehicle=VTRK1&date=${fleet.today}`, undefined, viewer)).status, 404);
  const own = await staffWith('tkown', ['tracking'], 'TK1');
  assert.equal((await ok('GET', '/api/tracking/fleet', undefined, own)).data.vehicles.length, 1);
  assert.equal((await call('PUT', '/api/tracking/settings', { speedLimit: 60 }, own)).status, 403);
  const none = await staffWith('tknone', ['analytics'], 'TK1');
  assert.equal((await call('GET', '/api/tracking/fleet', undefined, none)).status, 403);
  assert.equal((await call('GET', '/api/tracking/fleet', undefined, '')).status, 401);
});

test('settings: save, audit, validation', async () => {
  const saved = (await ok('PUT', '/api/tracking/settings', { speedLimit: 70, places: [{ name: 'Depot TK1', type: 'depot', depot: 'TK1', lat: 3.1, lng: 101.6, radius: 300 }] })).data;
  assert.equal(saved.speedLimit, 70);
  assert.equal(saved.places.length, 1);
  const fleet = (await ok('GET', '/api/tracking/fleet')).data;
  assert.equal(fleet.settings.places[0].name, 'Depot TK1');
  const day = (await ok('GET', `/api/tracking/day?vehicle=VTRK1&date=${fleet.today}`)).data;
  assert.equal(day.analysis.trips[0]?.fromPlace, 'Depot TK1');
});
