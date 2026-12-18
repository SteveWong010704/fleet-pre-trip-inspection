import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import { calculateExecutiveAnalytics } from '../server/analyticsService';
import { offRoadLookup, routeOffRoad, shiftDay, type TruckStatusEntry } from '../src/lib/truckStatusModel';
import { cleanDailyLimits, dailyLimitFor } from '../src/lib/dailyLimits';
import { isBadDepotName, normalizeDesignation } from '../src/lib/driverRules';
import { normalizeTemplate } from '../src/lib/emailTemplateModel';

let srv: TestServer;
let admin = '';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());

const call = (method: string, url: string, body?: unknown, token = admin) => api(srv.base, method, url, { token, body });
async function ok(method: string, url: string, body?: unknown, token = admin) {
  const r = await call(method, url, body, token);
  assert.ok(r.status === 200 || r.status === 201, `${method} ${url}: ${JSON.stringify(r.json)}`);
  return r.json;
}
async function staff(username: string, role: string, assignedDepot: string) {
  await ok('POST', '/api/rbac/users', { username, name: username, password: `${username}-pass-1`, role, assignedDepot });
  return (await api(srv.base, 'POST', '/api/admin/login', { body: { username, password: `${username}-pass-1` } })).json.token as string;
}
async function driver(loginId: string, designation: string, depot = 'ZT1') {
  await ok('POST', '/api/drivers/create', { loginId, employeeId: `E${loginId}`, name: `Driver ${loginId}`, password: `pw-${loginId}`, designation, depot });
  return (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId, password: `pw-${loginId}` } })).json.token as string;
}
const truck = (vehicleNo: string, branch: string, assignedRoute?: string) => ok('POST', '/api/vehicles/create', { vehicleNo, branch, assignedRoute });
const submit = (token: string, vehicleNo: string, extra: Record<string, unknown> = {}) =>
  call('POST', '/api/inspections', { vehicleNo, items: [{ id: 'brake_system', status: 'Pass' }], overallResult: 'Pass', ...extra }, token);

before(async () => {
  srv = await startServer();
  admin = (await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
});
after(async () => { await srv?.stop(); });

// ───────────── positions and limits ─────────────

test('DRIVER is FEEDER now; FEEDER stays a valid depot name; default limits', () => {
  assert.equal(normalizeDesignation('driver'), 'FEEDER');
  assert.equal(normalizeDesignation('Feeder Supervisor'), 'FEEDER SPV');
  assert.equal(isBadDepotName('FEEDER'), false);
  assert.equal(isBadDepotName('SPARE FEEDER'), true);
  const rules = cleanDailyLimits(undefined);
  const perDay = (d: string) => dailyLimitFor(rules, d).perDay;
  assert.deepEqual(['FEEDER', 'DRIVER', 'SPARE FEEDER', 'FEEDER SPV', 'SPV', 'SALESMAN', ''].map(perDay), [2, 2, 5, 5, 3, 1, 1]);
});

test('feeder 2, spare feeder and feeder SPV 5 a day; the next one is 409', async () => {
  for (let i = 1; i <= 13; i++) await truck(`ZTL${i}`, 'ZT1');
  let n = 1;
  for (const [id, designation, max] of [['ZT10', 'DRIVER', 2], ['ZT11', 'SPARE FEEDER', 5], ['ZT12', 'FEEDER SPV', 5]] as const) {
    const t = await driver(id, designation);
    for (let i = 0; i < max; i++) assert.equal((await submit(t, `ZTL${n++}`)).status, 200, `${designation} ${i + 1}`);
    const over = await submit(t, 'ZTL13');
    assert.equal(over.status, 409, designation);
    assert.match(over.json.message, new RegExp(`${max} of ${max}`));
    const check = await ok('GET', `/api/drivers/daily-check/${id}`);
    assert.equal(check.maxAllowed, max);
    assert.equal(check.hasReachedLimit, true);
  }
});

test('the setup changes the limit at once; bad numbers and missing permission are refused', async () => {
  const rules = (await ok('GET', '/api/inspection-limits')).data;
  for (const perDay of [0, 1.5, 999, 'x']) {
    assert.equal((await call('PUT', '/api/inspection-limits', { rules: { ...rules, SALESMAN: { perDay, recheck: false } } })).status, 400, String(perDay));
  }
  const t = await driver('ZT20', 'SALESMAN');
  await truck('ZTM1', 'ZT1'); await truck('ZTM2', 'ZT1');
  assert.equal((await submit(t, 'ZTM1')).status, 200);
  assert.equal((await submit(t, 'ZTM2')).status, 409);
  await ok('PUT', '/api/inspection-limits', { rules: { ...rules, SALESMAN: { perDay: 2, recheck: false } } });
  assert.equal((await submit(t, 'ZTM2')).status, 200);
  await ok('PUT', '/api/inspection-limits', { rules });

  const clerk = await staff('ztclerk', 'Logistic Admin', 'ZT1');
  assert.equal((await call('PUT', '/api/inspection-limits', { rules }, clerk)).status, 403);
});

test('a driver can not claim a higher position from the phone', async () => {
  const t = await driver('ZT30', 'SALESMAN');
  await truck('ZTN1', 'ZT1'); await truck('ZTN2', 'ZT1');
  assert.equal((await submit(t, 'ZTN1', { driverDesignation: 'SPV' })).status, 200);
  assert.equal((await submit(t, 'ZTN2', { driverDesignation: 'SPV' })).status, 409);
});

// ───────────── truck status ─────────────

const entry = (plate: string, status: TruckStatusEntry['status'], from: string, to = ''): TruckStatusEntry =>
  ({ id: plate + from, plate, status, from, to, note: '', createdBy: 't', createdAt: '' });

test('a route is off the road only when every truck of it is', () => {
  const look = offRoadLookup([entry('A1', 'PUSPAKOM', '2026-12-01', '2026-12-03'), entry('A2', 'WORKSHOP', '2026-12-03')]);
  assert.equal(look('a 1', '2026-12-03'), 'PUSPAKOM');
  assert.equal(look('A1', '2026-12-04'), undefined);
  assert.equal(look('A2', '2027-01-01'), 'WORKSHOP');
  assert.equal(routeOffRoad(['A1', 'A2'], '2026-12-02', look), undefined);
  assert.ok(routeOffRoad(['A1', 'A2'], '2026-12-03', look));
  assert.equal(routeOffRoad([], '2026-12-03', look), undefined);
});

test('truck status: mark, move on, return, edit, delete, clashes, depots and permission', async () => {
  await truck('ZTS1', 'ZT2'); await truck('ZTS2', 'ZT2'); await truck('ZTS3', 'ZT3');
  const logi = await staff('ztlogi', 'Logistic Admin', 'ZT2');
  const sales = await staff('ztsales', 'Senior SPV', 'ZT2');
  assert.equal((await call('GET', '/api/truck-status', undefined, sales)).status, 403);
  assert.equal((await call('GET', '/api/truck-status', undefined, '')).status, 401);

  const rows = (await ok('GET', '/api/truck-status', undefined, logi)).data.trucks.map((t: any) => t.plate);
  assert.ok(rows.includes('ZTS1') && !rows.includes('ZTS3'), 'only the own depot');
  assert.equal((await call('POST', '/api/truck-status/out', { plates: ['ZTS3'], status: 'WORKSHOP' }, logi)).status, 404);
  assert.equal((await call('POST', '/api/truck-status/out', { plates: ['ZTS1'], status: 'BEACH' }, logi)).status, 400);
  assert.equal((await call('POST', '/api/truck-status/out', { plates: ['ZTS1'], status: 'WORKSHOP', from: '2026-02-31' }, logi)).status, 400);

  const d = (n: number) => shiftDay(today, n);
  await ok('POST', '/api/truck-status/out', { plates: ['ZTS1', 'zts2'], status: 'WORKSHOP', from: d(-5), note: 'gearbox' }, logi);
  // workshop, then on to Puspakom: the workshop record ends the day before
  await ok('POST', '/api/truck-status/out', { plates: ['ZTS1'], status: 'PUSPAKOM', from: d(-2) }, logi);
  const get = async (plate: string) => {
    const { trucks, history } = (await ok('GET', '/api/truck-status', undefined, logi)).data;
    return { row: trucks.find((t: any) => t.plate === plate), history: history.filter((e: any) => e.plate === plate) };
  };
  let s = await get('ZTS1');
  assert.equal(s.row.current.status, 'PUSPAKOM');
  assert.deepEqual(s.history.map((e: any) => [e.status, e.from, e.to]), [['PUSPAKOM', d(-2), ''], ['WORKSHOP', d(-5), d(-3)]]);

  // one truck with a clash stops the whole change
  const clash = await call('POST', '/api/truck-status/out', { plates: ['ZTS2', 'ZTS1'], status: 'PUSPAKOM', from: d(-4) }, logi);
  assert.equal(clash.status, 409);
  assert.equal((await get('ZTS2')).row.current.status, 'WORKSHOP');

  await ok('POST', '/api/truck-status/return', { plates: ['ZTS1'], from: today }, logi);
  s = await get('ZTS1');
  assert.equal(s.row.current, null);
  assert.equal(s.history[0].to, d(-1));
  assert.equal((await call('POST', '/api/truck-status/return', { plates: ['ZTS1'], from: today }, logi)).status, 409);

  // marked by mistake and returned the same day: nothing remains
  await ok('POST', '/api/truck-status/out', { plates: ['ZTS1'], status: 'WORKSHOP' }, logi);
  await ok('POST', '/api/truck-status/return', { plates: ['ZTS1'] }, logi);
  s = await get('ZTS1');
  assert.equal(s.history.length, 2);

  const id = s.history[0].id;
  assert.equal((await call('PUT', `/api/truck-status/${id}`, { from: d(-4) }, logi)).status, 409, 'overlaps the workshop record');
  assert.equal((await call('PUT', `/api/truck-status/${id}`, { from: d(-1), to: d(-2) }, logi)).status, 400);
  await ok('PUT', `/api/truck-status/${id}`, { note: 'passed' }, logi);
  assert.equal((await get('ZTS1')).history[0].note, 'passed');
  await ok('DELETE', `/api/truck-status/${id}`, undefined, logi);
  assert.equal((await get('ZTS1')).history.length, 1);
  assert.equal((await call('DELETE', `/api/truck-status/${id}`, undefined, logi)).status, 404);
});

test('the depot FEEDER stays a depot: its drivers (position FEEDER) and trucks work as before', async () => {
  const t = await driver('ZT60', 'FEEDER', 'FEEDER');
  const d = (await ok('GET', '/api/drivers')).drivers.find((x: any) => x.loginId === 'ZT60');
  assert.deepEqual([d.depot, d.depotName, d.designation], ['FEEDER', 'FEEDER', 'FEEDER']);
  await truck('ZTF1', 'FEEDER');
  assert.equal((await submit(t, 'ZTF1')).status, 200);
  await ok('POST', '/api/truck-status/out', { plates: ['ZTF1'], status: 'PUSPAKOM' });
  const row = (await ok('GET', '/api/truck-status')).data.trucks.find((x: any) => x.plate === 'ZTF1');
  assert.deepEqual([row.depot, row.current.status, row.inspectedToday], ['FEEDER', 'PUSPAKOM', true]);
});

// ───────────── the calculation ─────────────

test('completion rate and daily report leave out Puspakom, workshop and HQ; an inspection always counts', async () => {
  // 6 routes: one done, one Puspakom, one workshop, one workshop but inspected anyway, one not done, one parked in HQ
  for (const i of [1, 2, 3, 4, 5, 6]) await truck(`ZTR${i}`, 'ZT5', `ZT50${i}`);
  const spv = await driver('ZT50', 'SPV', 'ZT5');
  assert.equal((await submit(spv, 'ZTR1')).status, 200);
  assert.equal((await submit(spv, 'ZTR4')).status, 200);
  await ok('POST', '/api/truck-status/out', { plates: ['ZTR2'], status: 'PUSPAKOM' });
  await ok('POST', '/api/truck-status/out', { plates: ['ZTR6'], status: 'PARKED' });
  await ok('POST', '/api/truck-status/out', { plates: ['ZTR3', 'ZTR4'], status: 'WORKSHOP' });

  const a = (await ok('GET', `/api/analytics?branch=ZT5&dateFrom=${today}&dateTo=${today}`)).data;
  assert.deepEqual([a.summary.completedRoutes, a.summary.totalRoutes, a.summary.puspakomRoutes, a.summary.workshopRoutes, a.summary.parkedRoutes, a.summary.complianceRate], [2, 3, 1, 1, 1, 66.7]);
  const day = a.dailyDepotMetrics.find((m: any) => m.depot === 'ZT5' && m.date === today);
  assert.deepEqual([day.completedRoutes, day.totalRoutes, day.puspakomRoutes, day.workshopRoutes, day.parkedRoutes], [2, 3, 1, 1, 1]);
  const rank = a.depotRankings.find((m: any) => m.depot === 'ZT5');
  assert.deepEqual([rank.completedRoutes, rank.totalRoutes, rank.complianceRate], [2, 3, 66.7]);

  // Vehicles Catalog card
  const stats = (await ok('GET', '/api/stats?branch=ZT5')).stats;
  assert.deepEqual([stats.inspectedCount, stats.expectedVehicles, stats.puspakomVehicles, stats.workshopVehicles, stats.parkedVehicles, stats.completionRate], [2, 3, 1, 1, 1, 66.7]);

  // the email: routes = inspected + Puspakom + workshop + HQ + not done
  const tpl = (await ok('GET', '/api/email-reports')).templates.find((t: any) => t.id === 'tpl_manager_summary');
  const mail = await ok('POST', '/api/email-reports/preview', { template: tpl, scope: { mode: 'depots', depots: ['ZT5'] }, period: { type: 'today' } });
  const html = String(mail.html);
  const order = ['Inspected', 'In Puspakom', 'In workshop', 'Parking in HQ', 'Not done'].map((l) => html.indexOf(l));
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1])), `column order ${order}`);
  assert.ok(html.includes('66.7%') || html.includes('67%'), 'rate without the three trucks');
});

test('over several days a route is left out only when its truck was out all the time', () => {
  const vehicles: any[] = ['P1', 'P2'].map((p, i) => ({ vehicleNo: p, branch: 'QQ', assignedRoute: `QQ0${i + 1}`, status: 'Pending' }));
  const routes: any[] = vehicles.map((v) => ({ code: v.assignedRoute, depotId: 'QQ', active: true, assignedVehiclePlate: v.vehicleNo }));
  const run = (entries: TruckStatusEntry[]) =>
    calculateExecutiveAnalytics([], vehicles, [], routes, { dateFrom: '2026-11-02', dateTo: '2026-11-04' }, offRoadLookup(entries)).summary;
  assert.deepEqual([run([]).totalRoutes, run([]).complianceRate], [2, 0]);
  const part = run([entry('P1', 'WORKSHOP', '2026-11-02', '2026-11-03')]);
  assert.deepEqual([part.totalRoutes, part.workshopRoutes], [2, 0]);
  const whole = run([entry('P1', 'WORKSHOP', '2026-11-01')]);
  assert.deepEqual([whole.totalRoutes, whole.workshopRoutes], [1, 1]);
  const all = run([entry('P1', 'WORKSHOP', '2026-11-01'), entry('P2', 'PUSPAKOM', '2026-11-01')]);
  assert.deepEqual([all.totalRoutes, all.complianceRate], [0, 100]);
});

test('saved email templates get the three columns once, after Inspected, and they can be removed again', () => {
  const old: any = { id: 'x', name: 'Old', subject: 's', blocks: [{ id: 'b', type: 'depotTable', props: { columns: ['routes', 'inspected', 'missing', 'rate'] } }] };
  const first: any = normalizeTemplate(old);
  assert.deepEqual(first.blocks[0].props.columns, ['routes', 'inspected', 'puspakom', 'workshop', 'parked', 'missing', 'rate']);
  first.blocks[0].props.columns = ['routes', 'inspected', 'missing', 'rate'];
  assert.deepEqual((normalizeTemplate(first) as any).blocks[0].props.columns, ['routes', 'inspected', 'missing', 'rate']);

  // Saved after Puspakom / workshop but before Parking in HQ: only the new column is added, unless they were taken out
  const mid = (columns: string[]): any => normalizeTemplate({ ...old, blocks: [{ id: 'b', type: 'depotTable', props: { columns, offRoad: true } }] } as any);
  assert.deepEqual(mid(['routes', 'workshop', 'missing']).blocks[0].props.columns, ['routes', 'workshop', 'parked', 'missing']);
  assert.deepEqual(mid(['routes', 'inspected', 'missing']).blocks[0].props.columns, ['routes', 'inspected', 'missing']);
});
