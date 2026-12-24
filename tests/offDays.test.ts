import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import { buildReportScope, cleanOffDays, isOffDay, offDaysLabel, routeOffDays } from '../src/lib/reportScope';
import { cleanOperationWindow, operationPhase, operationWindowProblems } from '../src/lib/operationWindow';

// ---------------------------------------------------------------- the rules

test('off days: a route follows its depot unless it has its own', () => {
  const scope = buildReportScope(
    [{ code: 'ZA', offDays: [5] }, { code: 'ZB' }],
    [
      { code: 'ZA01', depotId: 'ZA' },
      { code: 'FZA', depotId: 'ZA', offDays: [4] },   // feeder: off Thursday instead
      { code: 'FZZ3', depotId: 'ZB', offDays: [6, 4] }, // off Thursday and Saturday
      { code: 'ZA02', depotId: 'ZA', offDays: [] },    // works every day
    ],
  );
  // 2026-12-24 is a Thursday, 2026-12-25 a Friday, 2026-12-26 a Saturday
  assert.equal(isOffDay(scope, 'ZA01', 'ZA', '2026-12-25'), true);
  assert.equal(isOffDay(scope, 'ZA01', 'ZA', '2026-12-24'), false);
  assert.equal(isOffDay(scope, 'FZA', 'ZA', '2026-12-25'), false);
  assert.equal(isOffDay(scope, 'FZA', 'ZA', '2026-12-24'), true);
  assert.equal(isOffDay(scope, 'FZZ3', 'ZB', '2026-12-26'), true);
  assert.equal(isOffDay(scope, 'ZA02', 'ZA', '2026-12-25'), false);
  // a route that is only on a truck (not in the route table) follows the depot it is given
  assert.equal(isOffDay(scope, 'ZA99', 'ZA', '2026-12-25'), true);
  assert.equal(isOffDay(scope, 'ZB01', 'ZB', '2026-12-25'), false);
  assert.deepEqual(routeOffDays(scope, 'FZZ3'), [4, 6]);
  assert.deepEqual(cleanOffDays([5, '5', 9, -1, 1.5, 0]), [0, 5]);
  assert.equal(cleanOffDays('Fri'), undefined);
  assert.equal(offDaysLabel([4, 6]), 'Thu, Sat');
});

test('operation: before 08:00, 08:00-12:59 during, from 13:00 after (Malaysia time); times can change', () => {
  // Malaysia is UTC+8: 23:59 UTC the day before = 07:59 in Malaysia
  assert.equal(operationPhase('2026-12-22T23:59:00Z'), 'Before operation');
  assert.equal(operationPhase('2026-12-23T00:00:00Z'), 'During operation');
  assert.equal(operationPhase('2026-12-23T04:59:59Z'), 'During operation');
  assert.equal(operationPhase('2026-12-23T05:00:00Z'), 'After operation');
  assert.equal(operationPhase('2026-12-23T08:30:00+08:00'), 'During operation');
  assert.equal(operationPhase('not a date'), '');
  const later = { beforeEnd: '09:30', afterStart: '14:00' };
  assert.equal(operationPhase('2026-12-23T09:00:00+08:00', later), 'Before operation');
  assert.equal(operationPhase('2026-12-23T13:30:00+08:00', later), 'During operation');
  assert.equal(operationPhase('2026-12-23T14:00:00+08:00', later), 'After operation');
  assert.ok(operationWindowProblems({ beforeEnd: '13:00', afterStart: '08:00' }).length > 0);
  assert.ok(operationWindowProblems({ beforeEnd: '25:00', afterStart: '13:00' }).length > 0);
  assert.deepEqual(cleanOperationWindow({ beforeEnd: '8:00', afterStart: '13:00' }), { beforeEnd: '08:00', afterStart: '13:00' });
  assert.deepEqual(cleanOperationWindow(null), { beforeEnd: '08:00', afterStart: '13:00' });
});

// ---------------------------------------------------------------- through the server

let srv: TestServer;
let admin = '';
/** Today's weekday in Malaysia, the day the reports below look at */
const todayKl = new Date(Date.now() + 8 * 3600_000).getUTCDay();

async function route(code: string, depotId: string, plate: string) {
  const r = await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo: plate, branch: depotId, assignedRoute: code } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}
const putDepot = (code: string, body: Record<string, unknown>) =>
  api(srv.base, 'PUT', `/api/operations/depots/${code}`, { token: admin, body: { code, regionId: 'CENTRAL', active: true, ...body } });
const putRoute = (code: string, depotId: string, body: Record<string, unknown>) =>
  api(srv.base, 'PUT', `/api/operations/routes/${code}`, { token: admin, body: { code, depotId, ...body } });
const preview = async (depotCodes: string[]) => {
  const tpl = (await api(srv.base, 'GET', '/api/email-reports', { token: admin })).json.templates.find((t: any) => t.id === 'tpl_daily_missing');
  return (await api(srv.base, 'POST', '/api/email-reports/preview', {
    token: admin, body: { template: tpl, scope: { mode: 'depots', depots: depotCodes }, period: { type: 'today' } },
  })).json;
};
const analytics = async (branch: string) =>
  (await api(srv.base, 'GET', `/api/analytics?timeframe=today&branch=${branch}`, { token: admin })).json.data;

before(async () => {
  srv = await startServer();
  admin = (await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
  const s = (await api(srv.base, 'GET', '/api/email-reports', { token: admin })).json.settings;
  await api(srv.base, 'PUT', '/api/email-reports/settings', { token: admin, body: { settings: { ...s, workDays: [0, 1, 2, 3, 4, 5, 6] } } });

  const d = await api(srv.base, 'POST', '/api/operations/depots', { token: admin, body: { code: 'OD1', regionId: 'CENTRAL' } });
  assert.equal(d.status, 200, JSON.stringify(d.json));
  await route('OD1R01', 'OD1', 'ODV001');
  await route('OD1R02', 'OD1', 'ODV002');
  await route('OD1R03', 'OD1', 'ODV003');
  // OD1R01 is inspected today, even though it will be its depot's off day
  const c = await api(srv.base, 'POST', '/api/drivers/create', {
    token: admin, body: { loginId: 'OD01', employeeId: 'EOD01', name: 'Driver OD01', password: 'pw-OD01', designation: 'SALESMAN', depot: 'OD1' },
  });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  const token = (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId: 'OD01', password: 'pw-OD01' } })).json.token;
  const i = await api(srv.base, 'POST', '/api/inspections', { token, body: { vehicleNo: 'ODV001', items: [{ id: 'brake_system', status: 'Pass' }], overallResult: 'Pass' } });
  assert.equal(i.status, 200, JSON.stringify(i.json));
});
after(async () => {
  await srv?.stop();
});

test('off days: a route on its off day is not expected; one inspected anyway still counts; a route can opt out', async () => {
  const workday = await preview(['OD1']);
  assert.equal(workday.totals.routes, 3);
  assert.match(workday.html, /2 of 3 routes were not inspected/);
  assert.equal((await analytics('OD1')).summary.totalRoutes, 3);

  // today becomes OD1's off day; OD1R03 is a feeder that works every day
  assert.equal((await putDepot('OD1', { offDays: [todayKl] })).status, 200);
  const r3 = await putRoute('OD1R03', 'OD1', { offDays: [] });
  assert.equal(r3.status, 200, JSON.stringify(r3.json));
  const depot = (await api(srv.base, 'GET', '/api/operations/depots', { token: admin })).json.data.find((x: any) => x.code === 'OD1');
  assert.deepEqual(depot.offDays, [todayKl]);

  const offday = await preview(['OD1']);
  assert.equal(offday.totals.routes, 2); // OD1R01 (inspected) and OD1R03 (works every day)
  assert.match(offday.html, /1 of 2 routes were not inspected/);
  assert.match(offday.html, /OD1R03/);
  assert.doesNotMatch(offday.html, /OD1R02/);
  const a = await analytics('OD1');
  assert.equal(a.summary.totalRoutes, 2);
  assert.equal(a.summary.complianceRate, 50);

  // null = follow the depot again
  assert.equal((await putRoute('OD1R03', 'OD1', { offDays: null })).status, 200);
  const routes = (await api(srv.base, 'GET', '/api/operations/routes', { token: admin })).json.data;
  assert.equal(routes.find((x: any) => x.code === 'OD1R03').offDays, undefined);
  const all = await preview(['OD1']);
  assert.equal(all.totals.routes, 1);
  assert.match(all.html, /All completed/);

  // a route edit that does not send offDays keeps them
  await putRoute('OD1R02', 'OD1', { offDays: [1, 2] });
  await putRoute('OD1R02', 'OD1', { active: true });
  const kept = (await api(srv.base, 'GET', '/api/operations/routes', { token: admin })).json.data.find((x: any) => x.code === 'OD1R02');
  assert.deepEqual(kept.offDays, [1, 2]);
});

test('operation times: default 08:00 / 13:00, saved, bad times refused', async () => {
  const g = await api(srv.base, 'GET', '/api/operations/operation-window', { token: admin });
  assert.deepEqual(g.json.data, { beforeEnd: '08:00', afterStart: '13:00', depots: {}, routes: {} });
  const bad = await api(srv.base, 'PUT', '/api/operations/operation-window', { token: admin, body: { beforeEnd: '14:00', afterStart: '13:00' } });
  assert.equal(bad.status, 400);
  const ok = await api(srv.base, 'PUT', '/api/operations/operation-window', { token: admin, body: { beforeEnd: '07:30', afterStart: '13:30' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  const g2 = await api(srv.base, 'GET', '/api/operations/operation-window', { token: admin });
  assert.deepEqual(g2.json.data, { beforeEnd: '07:30', afterStart: '13:30', depots: {}, routes: {} });
  const anon = await api(srv.base, 'PUT', '/api/operations/operation-window', { body: { beforeEnd: '07:00', afterStart: '13:00' } });
  assert.ok(anon.status === 401 || anon.status === 403);
});

test('a route whose code has "/" (a feeder shared by two branches) can be edited and deleted', async () => {
  const c = await api(srv.base, 'POST', '/api/operations/routes', { token: admin, body: { code: 'FZQ/ZR', depotId: 'OD1' } });
  assert.equal(c.status, 200, JSON.stringify(c.json));
  // the server in front of FOMS may turn %2F into "/": both must work
  const raw = await api(srv.base, 'PUT', '/api/operations/routes/FZQ/ZR', { token: admin, body: { code: 'FZQ/ZR', depotId: 'OD1', offDays: [4] } });
  assert.equal(raw.status, 200, JSON.stringify(raw.json));
  assert.deepEqual(raw.json.data.offDays, [4]);
  const enc = await api(srv.base, 'PUT', `/api/operations/routes/${encodeURIComponent('FZQ/ZR')}`, { token: admin, body: { code: 'FZQ/ZR', depotId: 'OD1', offDays: [4, 6] } });
  assert.equal(enc.status, 200, JSON.stringify(enc.json));
  assert.deepEqual(enc.json.data.offDays, [4, 6]);
  const routes = (await api(srv.base, 'GET', '/api/operations/routes', { token: admin })).json.data;
  assert.equal(routes.filter((x: any) => x.code === 'FZQ/ZR').length, 1);
  const del = await api(srv.base, 'DELETE', '/api/operations/routes/FZQ/ZR', { token: admin });
  assert.equal(del.status, 200, JSON.stringify(del.json));
  assert.ok(!(await api(srv.base, 'GET', '/api/operations/routes', { token: admin })).json.data.some((x: any) => x.code === 'FZQ/ZR'));
  // ordinary codes still work
  assert.equal((await api(srv.base, 'PUT', '/api/operations/routes/OD1R01', { token: admin, body: { code: 'OD1R01', depotId: 'OD1' } })).status, 200);
});
