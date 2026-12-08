import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import { buildReportScope, cleanReportsFrom, countsOn, isReportedDepot } from '../src/lib/reportScope';

// ---------------------------------------------------------------- the rule itself

test('report scope: a depot counts unless switched off; days before its start date do not count', () => {
  const scope = buildReportScope([
    { code: 'BL' },
    { code: 'ab', countInReports: false },
    { code: 'KL', reportsFrom: '2026-12-15' },
    { code: 'KJ', reportsFrom: 'not-a-date' },
  ]);
  assert.equal(isReportedDepot(scope, 'BL'), true);
  assert.equal(isReportedDepot(scope, 'AB'), false);
  assert.equal(isReportedDepot(scope, 'NEW'), true); // a depot nobody set up counts, as before
  assert.equal(countsOn(scope, 'AB', '2026-12-20'), false);
  assert.equal(countsOn(scope, 'KL', '2026-12-14'), false);
  assert.equal(countsOn(scope, 'KL', '2026-12-15'), true);
  assert.equal(countsOn(scope, 'KJ', '2026-01-01'), true); // a bad date is ignored
  assert.equal(cleanReportsFrom('2026-02-30'), '');
  assert.equal(cleanReportsFrom(' 2026-12-15 '), '2026-12-15');
});

// ---------------------------------------------------------------- through the server

let srv: TestServer;
let admin = '';
const TODAY = { type: 'today' };

async function depot(code: string, extra: Record<string, unknown> = {}) {
  const r = await api(srv.base, 'POST', '/api/operations/depots', { token: admin, body: { code, regionId: 'CENTRAL', ...extra } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}
async function route(code: string, depotId: string, plate: string) {
  // a truck created with its route also creates the route in Manage Route, Depo, Region
  const r = await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo: plate, branch: depotId, assignedRoute: code } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const routes = (await api(srv.base, 'GET', '/api/operations/routes', { token: admin })).json.data;
  assert.ok(routes.some((x: any) => x.code === code && x.depotId === depotId), code);
}
async function inspect(loginId: string, depotCode: string, plate: string) {
  const c = await api(srv.base, 'POST', '/api/drivers/create', {
    token: admin, body: { loginId, employeeId: `E${loginId}`, name: `Driver ${loginId}`, password: 'pw-' + loginId, designation: 'SALESMAN', depot: depotCode },
  });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const token = (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId, password: 'pw-' + loginId } })).json.token;
  const r = await api(srv.base, 'POST', '/api/inspections', { token, body: { vehicleNo: plate, items: [{ id: 'brake_system', status: 'Pass' }], overallResult: 'Pass' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}
const depots = async () => (await api(srv.base, 'GET', '/api/operations/depots', { token: admin })).json.data as any[];
const dailyTemplate = async () => (await api(srv.base, 'GET', '/api/email-reports', { token: admin })).json.templates.find((t: any) => t.id === 'tpl_daily_missing');
const preview = async (depotCodes: string[]) =>
  (await api(srv.base, 'POST', '/api/email-reports/preview', {
    token: admin, body: { template: await dailyTemplate(), scope: { mode: 'depots', depots: depotCodes }, period: TODAY },
  })).json;

before(async () => {
  srv = await startServer();
  admin = (await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
  // every day is a working day, whatever day the tests run on
  const s = (await api(srv.base, 'GET', '/api/email-reports', { token: admin })).json.settings;
  await api(srv.base, 'PUT', '/api/email-reports/settings', { token: admin, body: { settings: { ...s, workDays: [0, 1, 2, 3, 4, 5, 6] } } });

  await depot('ZT1');
  await depot('ZT2', { countInReports: false }); // testing depot, like AB
  await route('ZT1R01', 'ZT1', 'ZTV001');
  await route('ZT1R02', 'ZT1', 'ZTV002');
  await route('ZT2R01', 'ZT2', 'ZTV003');
  await inspect('ZT01', 'ZT1', 'ZTV001');
  await inspect('ZT02', 'ZT2', 'ZTV003');
});
after(async () => {
  await srv?.stop();
});

test('depot form: the switch and the start date are saved; editing keeps the depot name', async () => {
  const zt2 = (await depots()).find((d) => d.code === 'ZT2');
  assert.equal(zt2.countInReports, false);
  await depot('ZT9', { name: 'Zeta Nine', reportsFrom: '2026-13-01' });
  let zt9 = (await depots()).find((d) => d.code === 'ZT9');
  assert.equal(zt9.countInReports, true);
  assert.equal(zt9.reportsFrom, ''); // an impossible date is not stored
  const u = await api(srv.base, 'PUT', '/api/operations/depots/ZT9', { token: admin, body: { code: 'ZT9', regionId: 'CENTRAL', active: true, countInReports: false, reportsFrom: '2026-12-15' } });
  assert.equal(u.status, 200, JSON.stringify(u.json));
  zt9 = (await depots()).find((d) => d.code === 'ZT9');
  assert.deepEqual([zt9.name, zt9.countInReports, zt9.reportsFrom], ['ZETA NINE', false, '2026-12-15']);
});

test('Executive Dashboard: a depot switched off is left out of the numbers and the ranking', async () => {
  const all = (await api(srv.base, 'GET', '/api/analytics?timeframe=today', { token: admin })).json.data;
  const ranked = all.depotRankings.map((d: any) => d.depot);
  assert.ok(ranked.includes('ZT1'), JSON.stringify(ranked));
  assert.ok(!ranked.includes('ZT2'));
  const zt1 = (await api(srv.base, 'GET', '/api/analytics?timeframe=today&branch=ZT1', { token: admin })).json.data;
  assert.equal(zt1.summary.totalRoutes, 2);
  assert.equal(zt1.summary.totalInspections, 1);
  const zt2 = (await api(srv.base, 'GET', '/api/analytics?timeframe=today&branch=ZT2', { token: admin })).json.data;
  assert.equal(zt2.summary.totalInspections, 0); // the record is kept, just not counted
  const audit = (await api(srv.base, 'GET', '/api/inspections?branch=ZT2', { token: admin })).json;
  assert.ok(JSON.stringify(audit).includes('ZTV003')); // still in Inspection Audit
});

test('email: counts routes, not drivers, and leaves out a depot that is switched off', async () => {
  const r = await preview(['ZT1', 'ZT2']);
  assert.equal(r.totals.routes, 2); // ZT1 only
  assert.match(r.html, /1 of 2 routes were not inspected/);
  assert.match(r.html, /ZT1R02/);
  assert.doesNotMatch(r.html, /ZT1R01|ZT2R01|<b>ZT2<\/b>/);
});

test('email: a depot that starts later is not counted before its start date', async () => {
  const before = await preview(['ZT1']);
  assert.equal(before.totals.routes, 2);
  const later = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const u = await api(srv.base, 'PUT', '/api/operations/depots/ZT1', { token: admin, body: { code: 'ZT1', regionId: 'CENTRAL', active: true, countInReports: true, reportsFrom: later } });
  assert.equal(u.status, 200, JSON.stringify(u.json));
  const after = await preview(['ZT1']);
  assert.equal(after.totals.routes, 0);
  assert.match(after.html, /No active routes in this report/);
  await api(srv.base, 'PUT', '/api/operations/depots/ZT1', { token: admin, body: { code: 'ZT1', regionId: 'CENTRAL', active: true, countInReports: true, reportsFrom: '' } });
});

test('depot code change: refused while trucks, drivers or inspections use it; allowed when only routes do', async () => {
  // ZT2 has a truck, a driver and an inspection: renaming would strand them
  const r = await api(srv.base, 'PUT', '/api/operations/depots/ZT2', { token: admin, body: { code: 'ZT8', regionId: 'CENTRAL', active: true } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /1 truck\(s\), 1 driver\(s\), 1 inspection record\(s\).*Add Depot/);
  assert.ok((await depots()).some((d) => d.code === 'ZT2'));

  // a code that already exists is refused
  await depot('ZT7');
  const dup = await api(srv.base, 'PUT', '/api/operations/depots/ZT7', { token: admin, body: { code: 'ZT1', regionId: 'CENTRAL', active: true } });
  assert.equal(dup.status, 400);
  assert.match(dup.json.error, /ZT1 already exists/);

  // only a route: the code changes and the route follows
  const c = await api(srv.base, 'POST', '/api/operations/routes', { token: admin, body: { code: 'ZT7R01', depotId: 'ZT7' } });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const ok = await api(srv.base, 'PUT', '/api/operations/depots/ZT7', { token: admin, body: { code: 'ZT6', regionId: 'CENTRAL', active: true } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const routes = (await api(srv.base, 'GET', '/api/operations/routes', { token: admin })).json.data;
  assert.equal(routes.find((x: any) => x.code === 'ZT7R01')?.depotId, 'ZT6');

  // editing other fields with the same code still works
  const same = await api(srv.base, 'PUT', '/api/operations/depots/ZT2', { token: admin, body: { code: 'ZT2', regionId: 'CENTRAL', active: true, countInReports: false } });
  assert.equal(same.status, 200, JSON.stringify(same.json));
});
