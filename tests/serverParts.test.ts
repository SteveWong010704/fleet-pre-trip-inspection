import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { SqlBacklog, type SqlKind } from '../server/sqlBacklog';
import { mergeFromSql, type SqlData } from '../server/sqlMerge';
import { readSubmission, SubmissionError, numberOrNull } from '../server/submission';
import { timeRequest, type RequestTiming } from '../server/http/requestTiming';
import { WebFiles } from '../server/http/webFiles';
import { getClientVersion } from '../server/http/version';
import { knownPosition, mapLink, positionText } from '../src/lib/position';
import { fuelText, knownOdometer, odometerHint, odometerText } from '../src/lib/readings';

const folder = (t: { after: (fn: () => void) => void }) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpti-parts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
};
const listen = async (t: { after: (fn: () => void) => void }, app: express.Express) => {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

// ---------------- changes SQL Server does not have yet ----------------

function sqlServer() {
  const state = { up: true, remembered: [] as string[], written: [] as string[] };
  const backlog = new SqlBacklog({
    connected: () => state.up,
    write: async (kind: SqlKind, id: string) => {
      await new Promise((r) => setImmediate(r));
      if (id.startsWith('BAD')) return false;
      state.written.push(`${kind}:${id}`);
      return true;
    },
    remember: (keys) => { state.remembered = keys; },
  });
  return { state, backlog };
}

test('a change SQL Server did not take is kept, survives a restart and is written later', async () => {
  const { state, backlog } = sqlServer();
  state.up = false;
  assert.equal(await backlog.push('vehicle', 'AAA1'), false);
  assert.equal(await backlog.push('driver', 'E1'), false);
  assert.deepEqual(state.remembered, ['vehicle:AAA1', 'driver:E1']);

  const next = sqlServer();
  next.backlog.restore(state.remembered);
  next.backlog.restore('not a list');
  next.backlog.restore(['nonsense', null, 'vehicle:']);
  assert.equal(next.backlog.size, 2);
  await next.backlog.flush();
  assert.deepEqual(next.state.written, ['vehicle:AAA1', 'driver:E1']);
  assert.equal(next.backlog.size, 0);
  assert.deepEqual(next.state.remembered, []);
});

test('changes of one record are written one after the other, the last state always last', async () => {
  let value = 'first';
  const written: string[] = [];
  let atOnce = 0;
  const backlog = new SqlBacklog({
    connected: () => true,
    remember: () => {},
    write: async () => {
      assert.equal(++atOnce, 1, 'two writes of the same record at once');
      const now = value;
      await new Promise((r) => setTimeout(r, 5));
      written.push(now);
      atOnce--;
      return true;
    },
  });
  const one = backlog.push('vehicle', 'AAA1');
  await new Promise((r) => setTimeout(r, 1));
  value = 'second';
  const two = backlog.push('vehicle', 'AAA1');
  value = 'third';
  const three = backlog.push('vehicle', 'AAA1');
  assert.deepEqual(await Promise.all([one, two, three]), [true, true, true]);
  assert.deepEqual(written, ['first', 'third']);
});

test('one record SQL Server never accepts does not hold up the others', async () => {
  const { state, backlog } = sqlServer();
  backlog.restore(['vehicle:BAD1', 'vehicle:BAD2', 'vehicle:BAD3', 'vehicle:GOOD1', 'vehicle:GOOD2']);
  await backlog.flush();
  await backlog.flush();
  assert.deepEqual(state.written, ['vehicle:GOOD1', 'vehicle:GOOD2']);
  assert.equal(backlog.size, 3);
  assert.equal(await backlog.pushAll('driver', ['A', 'B', 'BAD', 'A']), 2);
});

test('what changed while the data was being loaded is known', async () => {
  const { backlog } = sqlServer();
  backlog.restore(['inspection:I1']);
  const { changed, stop } = backlog.watch();
  await backlog.push('vehicle', 'AAA1');
  stop();
  await backlog.push('vehicle', 'AAA2');
  assert.deepEqual([...changed], ['inspection:I1', 'vehicle:AAA1']);
});

// ---------------- loading from SQL Server ----------------

const empty = (): SqlData => ({ vehicles: [], drivers: [], inspections: [], auditLogs: [] });
const vehicle = (vehicleNo: string, brand: string) => ({ vehicleNo, brand } as any);
const inspection = (id: string, day: number, more = {}) => ({ id, timestamp: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`, items: [], photos: [], ...more } as any);

test('SQL Server is the master, except for what it does not have yet', () => {
  const own = { ...empty(), vehicles: [vehicle('AAA 1', 'here'), vehicle('BBB2', 'here'), vehicle('NEW9', 'here')] };
  const fromSql = { ...empty(), vehicles: [vehicle('AAA1', 'sql'), vehicle('BBB2', 'sql'), vehicle('DEL3', 'sql'), vehicle('CCC4', 'sql')] };
  const merged = mergeFromSql(own, fromSql, new Set(['vehicle:BBB2', 'vehicle:NEW9', 'vehicle:DEL3']));
  assert.deepEqual(merged.vehicles.map((v) => `${v.vehicleNo} ${v.brand}`), ['AAA1 sql', 'BBB2 here', 'CCC4 sql', 'NEW9 here']);
});

test('inspections only this side has are kept, and photo reviews are not lost', () => {
  const review = { photoQuality: 'wrong_part' };
  const own = {
    ...empty(),
    inspections: [inspection('I1', 1, { photos: [{ url: '/a.jpg', qaAudit: review }] }), inspection('ONLY-HERE', 3)],
    auditLogs: [{ id: 'L2', timestamp: '2026-12-02' }, { id: 'L1', timestamp: '2026-12-01' }] as any[],
  };
  const fromSql = {
    ...empty(),
    inspections: [inspection('I1', 1, { odometer: 5, photos: [{ url: '/a.jpg' }] }), inspection('I2', 5)],
    auditLogs: [{ id: 'L1', timestamp: '2026-12-01' }] as any[],
  };
  const merged = mergeFromSql(own, fromSql, new Set());
  assert.deepEqual(merged.inspections.map((i) => i.id), ['I2', 'ONLY-HERE', 'I1']);
  const first = merged.inspections[2];
  assert.equal(first.odometer, 5);
  assert.deepEqual(first.photos[0].qaAudit, review);
  assert.deepEqual(merged.auditLogs.map((l) => l.id), ['L2', 'L1']);
});

// ---------------- what a phone sends ----------------

const who = { driverId: 'E1', driverName: 'Test', driver: { designation: 'SPV', depot: 'BL' } as any };
const truck = { vehicleNo: 'AAA1', branch: 'KL', brand: 'HINO', model: 'X', truckCategory: 'Feeder', area: 'KL01' } as any;

test('the account and the truck come from the system, never from the phone', () => {
  const read = readSubmission({
    vehicleNo: 'AAA1', driverDesignation: 'BOSS', vehicleBranch: 'XX', vehicleBrand: 'Fake', truckCategory: 'Small Truck', route: 'XX99',
    overallResult: 'Pass', defectCount: 0, id: 'INSP-1', qaAudits: { x: 1 }, timestamp: '2020-01-01',
    items: [{ id: 'brake_system', title: 'Brakes', status: 'Fail', defectNote: 'worn' }],
  }, who, truck);
  assert.deepEqual([read.driverDesignation, read.vehicleBranch, read.vehicleBrand, read.truckCategory, read.route], ['SPV', 'KL', 'HINO', 'Feeder', 'KL01']);
  assert.deepEqual([read.overallResult, read.defectCount, read.defectSummary], ['Fail', 1, 'Brakes: worn'], 'a failed check point makes a failed inspection');
  for (const extra of ['id', 'qaAudits', 'timestamp']) assert.ok(!(extra in read), extra);
});

test('odd values never get into the data', () => {
  const read = readSubmission({
    vehicleNo: 'AAA1', odometer: 'abc', fuelLevel: 400, gpsLocation: { lat: 'x', lng: 1 }, signature: 'javascript:alert(1)',
    items: [{ id: { a: 1 }, status: 'whatever', systemChecks: { ok: 'yes' }, photoUrl: 'http://elsewhere/x.jpg' }], photos: 'none',
  }, who, truck);
  assert.deepEqual([read.odometer, read.fuelLevel, read.gpsLocation, read.signature, read.photos], [null, null, undefined, undefined, []]);
  assert.deepEqual([read.items[0].id, read.items[0].status, read.items[0].systemChecks, read.items[0].photoUrl], ['', 'Pass', { ok: true }, undefined]);
  assert.deepEqual([numberOrNull('', 0, 9), numberOrNull(' 7 ', 0, 9), numberOrNull(0, 0, 9), numberOrNull(true, 0, 9), numberOrNull(NaN, 0, 9)], [null, 7, 0, null, null]);
});

test('a failed check point needs a remark, and a photo needs its picture', () => {
  assert.throws(() => readSubmission({ items: [{ id: 'a', title: 'Tyres', status: 'Fail', defectNote: '  ' }] }, who, truck), SubmissionError);
  assert.throws(() => readSubmission({ photos: [{ url: 'http://elsewhere/x.jpg', itemTitle: 'Tyres' }] }, who, truck), /Tyres/);
  assert.throws(() => readSubmission({ photos: Array.from({ length: 81 }, () => ({ uploadId: 'x' })) }, who, truck), /Too many photos/);
});

// ---------------- kilometres, fuel, place ----------------

test('the place the app used to fill in counts as not known', () => {
  assert.equal(knownPosition({ lat: 3.0319, lng: 101.7482 }), undefined);
  assert.equal(knownPosition({ lat: '3.0319', lng: '101.7482', address: 'Depot' }), undefined);
  assert.equal(knownPosition({ lat: 0, lng: 0 }), undefined);
  assert.equal(knownPosition({ lat: null, lng: null }), undefined);
  assert.deepEqual(knownPosition({ lat: '5.4', lng: 100.3, accuracy: 12, address: ' Penang ' }), { lat: 5.4, lng: 100.3, accuracy: 12, address: 'Penang' });
  assert.equal(positionText({ lat: 5.4, lng: 100.3 }), '5.40000, 100.30000');
  assert.equal(positionText(undefined), '');
  assert.equal(mapLink({ lat: 3.0319, lng: 101.7482 }), null);
  assert.match(mapLink({ lat: 5.4, lng: 100.3 })!, /query=5\.4,100\.3$/);
});

test('a reading nobody entered is shown as such', () => {
  for (const none of [null, undefined, 0, 50000, '', 'x']) assert.equal(odometerText(none), 'Not entered', String(none));
  assert.equal(odometerText(50001), '50,001 KM');
  assert.equal(knownOdometer('81234'), 81234);
  assert.deepEqual([fuelText(null), fuelText(undefined), fuelText(0), fuelText(75)], ['Not entered', 'Not entered', '0%', '75%']);
});

test('a number that looks like a typing mistake is pointed out', () => {
  assert.equal(odometerHint(81300, 81234), null);
  assert.match(odometerHint(8130, 81234)!, /lower/);
  assert.match(odometerHint(813000, 81234)!, /more than the last/);
  assert.equal(odometerHint(8130, 50000), null, 'the last one was never read');
  assert.equal(odometerHint(null, 81234), null);
});

// ---------------- where the time of a request goes ----------------

test('a slow phone and a slow server are told apart', async (t) => {
  const seen: RequestTiming[] = [];
  const app = express();
  app.use((req, res, next) => { const timing = timeRequest(req, res); res.on('finish', () => seen.push(timing())); next(); });
  app.use(express.json());
  app.post('/slow-phone', (_req, res) => { res.json({}); });
  app.post('/slow-server', (_req, res) => { setTimeout(() => res.json({}), 400); });
  const base = await listen(t, app);

  // The second half of the body is only read, and so sent, 400 ms after the first
  const halves = ['{"a":', '1}'];
  const slowBody = new ReadableStream({
    async pull(c) {
      if (halves.length === 1) await new Promise((r) => setTimeout(r, 400));
      c.enqueue(new TextEncoder().encode(halves.shift()));
      if (halves.length === 0) c.close();
    },
  }, { highWaterMark: 0 });
  await (await fetch(`${base}/slow-phone`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: slowBody, duplex: 'half' } as any)).text();
  await (await fetch(`${base}/slow-server`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' })).text();
  const [phone, server] = seen;
  assert.ok(phone.receiving > 200 && phone.receiving > phone.working, JSON.stringify(phone));
  assert.ok(server.working > 200 && server.working > server.receiving, JSON.stringify(server));
});

// ---------------- the page and its scripts ----------------

function build(dist: string, script: string, code: string, page = `<script type="module" src="/assets/${script}"></script>`) {
  fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
  for (const old of fs.readdirSync(path.join(dist, 'assets'))) fs.rmSync(path.join(dist, 'assets', old));
  fs.writeFileSync(path.join(dist, 'assets', script), code);
  fs.writeFileSync(path.join(dist, 'index.html'), page);
}

test('the page and its scripts come from memory, compressed, and old scripts stay for open pages', async (t) => {
  const dist = folder(t);
  build(dist, 'index-aaa.js', 'console.log("one");'.repeat(200));
  const web = new WebFiles(dist);
  assert.equal(await web.load(), true);
  const firstVersion = getClientVersion();
  const app = express();
  app.use(web.handler);
  app.get('*', web.page);
  const base = await listen(t, app);

  const script = await fetch(`${base}/assets/index-aaa.js`, { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(script.headers.get('content-encoding'), 'gzip');
  assert.match(script.headers.get('cache-control')!, /immutable/);
  assert.match(await script.text(), /^console\.log\("one"\);/);
  const page = await fetch(`${base}/anything?plate=X`);
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  assert.match(await page.text(), /index-aaa/);
  assert.match(page.headers.get('content-security-policy')!, /script-src 'self';/);
  assert.equal((await fetch(`${base}/`, { headers: { 'if-none-match': page.headers.get('etag')! } })).status, 304);
  const missing = await fetch(`${base}/assets/index-zzz.js`);
  assert.equal(missing.status, 404, 'never the page instead of a script');

  // An update that is only half copied is not used yet
  build(dist, 'index-bbb.js', 'console.log("two");', '<script src="/assets/index-ccc.js"></script>');
  assert.equal(await web.load(), false);
  assert.match(await (await fetch(`${base}/`)).text(), /index-aaa/);
  assert.equal(getClientVersion(), firstVersion);

  build(dist, 'index-bbb.js', 'console.log("two");');
  assert.equal(await web.load(), true);
  assert.notEqual(getClientVersion(), firstVersion);
  assert.match(await (await fetch(`${base}/`)).text(), /index-bbb/);
  assert.equal((await fetch(`${base}/assets/index-aaa.js`)).status, 200, 'a page that is still open may need it');
});

test('without a build nothing is served', async (t) => {
  assert.equal(await new WebFiles(path.join(folder(t), 'none')).load(), false);
});
