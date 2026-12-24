import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import { parseDriverCsv } from '../src/lib/csvParser';
import { getDriverDepots, isMultiDepotRole, isSupervisor } from '../src/types';

let srv: TestServer;
let adminToken = '';

before(async () => {
  srv = await startServer();
  const r = await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } });
  assert.equal(r.status, 200);
  adminToken = r.json.token;
});

after(async () => {
  await srv?.stop();
});

const create = (id: string, extra: Record<string, unknown>) =>
  api(srv.base, 'POST', '/api/drivers/create', {
    token: adminToken,
    body: { loginId: id, employeeId: `E${id}`, name: `Driver ${id}`, password: 'pw-' + id, ...extra },
  });

const update = (id: string, updates: Record<string, unknown>) =>
  api(srv.base, 'POST', '/api/drivers/update', { token: adminToken, body: { identifier: `E${id}`, updates } });

const list = async (query = '') =>
  (await api(srv.base, 'GET', `/api/drivers${query}`, { token: adminToken })).json.drivers as any[];

const find = async (id: string) => (await list()).find((d) => d.loginId === id);

const login = (id: string) => api(srv.base, 'POST', '/api/drivers/login', { body: { loginId: id, password: 'pw-' + id } });

test('Senior SPV and Executive SPV cover several depots and count as supervisors; others do not', () => {
  for (const name of ['SENIOR SPV', 'Executive SPV']) {
    assert.ok(isMultiDepotRole(name), name);
    assert.ok(isSupervisor(name), name);
  }
  for (const name of ['SPV', 'DRIVER', 'SALESMAN', '']) assert.ok(!isMultiDepotRole(name), name);
  assert.deepEqual(getDriverDepots({ depot: 'bl', depots: 'BL,KL', designation: 'SENIOR SPV' }), ['BL', 'KL']);
  assert.deepEqual(getDriverDepots({ depot: 'BL', depots: 'BL,KL', designation: 'SPV' }), ['BL']);
});

test('a multi-depot driver is saved with every depot and listed under each of them', async () => {
  assert.equal((await create('M100', { designation: 'SENIOR SPV', depot: 'YA', depots: 'YA,YB' })).status, 200);
  const d = await find('M100');
  assert.equal(d.depot, 'YA');
  assert.equal(d.depots, 'YA,YB');
  for (const depot of ['YA', 'YB']) {
    assert.deepEqual((await list(`?depot=${depot}`)).map((x) => x.loginId), ['M100'], depot);
  }
  assert.equal((await list('?depot=YC')).length, 0);

  const session = await login('M100');
  assert.equal(session.json.driver.depots, 'YA,YB');
  const daily = await api(srv.base, 'GET', '/api/drivers/daily-check/M100', { token: session.json.token });
  assert.equal(daily.json.maxAllowed, 3);
});

test('the uninspected report matches any of the depots and counts the driver once', async () => {
  const report = async (depot: string) =>
    (await api(srv.base, 'GET', `/api/admin/uninspected-drivers?depot=${depot}`, { token: adminToken })).json;
  for (const q of ['YB', 'YA,YB']) {
    const r = await report(q);
    assert.deepEqual(r.drivers.map((d: any) => d.loginId), ['M100'], q);
    assert.equal(r.summary.totalActiveDrivers, 1, q);
    assert.equal(r.drivers[0].depot, 'YA, YB');
  }
});

test('only Senior / Executive SPV keep extra depots', async () => {
  assert.equal((await create('M101', { designation: 'SPV', depot: 'YD', depots: 'YD,YE' })).status, 200);
  const d = await find('M101');
  assert.equal(d.depot, 'YD');
  assert.equal(d.depots, undefined);
});

test('editing designation and depots without a password keeps the password', async () => {
  assert.equal((await create('M102', { designation: 'DRIVER', depot: 'YF' })).status, 200);

  assert.equal((await update('M102', { designation: 'EXECUTIVE SPV', depot: 'YG', depots: 'YG,YF' })).status, 200);
  let d = await find('M102');
  assert.equal(d.depot, 'YG');
  assert.equal(d.depots, 'YG,YF');

  // An unrelated change (like unlocking) keeps the depots
  assert.equal((await update('M102', { failedAttempts: 0 })).status, 200);
  assert.equal((await find('M102')).depots, 'YG,YF');

  // Changing only the single depot field replaces the coverage
  assert.equal((await update('M102', { depot: 'YH' })).status, 200);
  d = await find('M102');
  assert.equal(d.depot, 'YH');
  assert.equal(d.depots, 'YH');

  assert.equal((await update('M102', { designation: 'DRIVER', depot: 'YH', depots: '' })).status, 200);
  assert.equal((await find('M102')).depots, undefined);
  assert.equal((await login('M102')).status, 200);
});

test('phone and licence left blank stay blank', async () => {
  assert.equal((await create('M103', { designation: 'DRIVER', depot: 'YI', phone: '', licenseType: '' })).status, 200);
  const d = await find('M103');
  assert.equal(d.phone, '');
  assert.equal(d.licenseType, '');
});

test('CSV: a depot cell like BL/KL is split for Senior / Executive SPV only', async () => {
  const csv = [
    'EMPLOYEE ID,LOGIN ID,PASSWORD,NAME,DESIGNATION,DEPOT',
    'EM200,M200,pw-M200,Csv Exec,Executive SPV,yj/yk',
    'EM201,M201,pw-M201,Csv Senior,SENIOR SPV,"YJ, YK"',
    'EM202,M202,pw-M202,Csv Driver,DRIVER,YL',
  ].join('\n');
  const rows = parseDriverCsv(csv).drivers;
  assert.deepEqual(rows.map((r) => [r.depot, r.depots]), [['YJ', 'YJ,YK'], ['YJ', 'YJ,YK'], ['YL', undefined]]);

  const bulk = (drivers: unknown[]) => api(srv.base, 'POST', '/api/drivers/bulk', { token: adminToken, body: { drivers } });
  assert.equal((await bulk(rows)).status, 200);
  assert.deepEqual((await list('?depot=YK')).map((d) => d.loginId).sort(), ['M200', 'M201']);

  // Importing the row again with one depot narrows the coverage to that depot
  assert.equal((await bulk(parseDriverCsv(csv.replace('yj/yk', 'YK')).drivers)).status, 200);
  const d = await find('M200');
  assert.equal(d.depot, 'YK');
  assert.equal(d.depots, 'YK');
});

test('the Senior SPV staff role exists and can be assigned several depots', async () => {
  const roles = await api(srv.base, 'GET', '/api/rbac/roles', { token: adminToken });
  assert.ok(roles.json.roles.some((r: any) => r.name === 'Senior SPV'));
  const created = await api(srv.base, 'POST', '/api/rbac/users', {
    token: adminToken,
    body: { username: 'senior1', name: 'Senior One', password: 'senior-pass-1', role: 'Senior SPV', assignedDepot: 'BL,KL' },
  });
  assert.equal(created.status, 201);
  const users = await api(srv.base, 'GET', '/api/rbac/users', { token: adminToken });
  assert.equal(users.json.users.find((u: any) => u.username === 'senior1').assignedDepot, 'BL,KL');
});

test('an import keeps an existing driver\'s Date Created, and refuses a designation that is a route code', async () => {
  const bulk = (drivers: unknown[]) => api(srv.base, 'POST', '/api/drivers/bulk', { token: adminToken, body: { drivers } });
  const row = { employeeId: 'EM300', loginId: 'M300', password: 'pw-M300', name: 'Date Keep', designation: 'SALESMAN', depot: 'BL' };
  assert.equal((await bulk([{ ...row, dateCreated: '01/01/2020' }])).status, 200);
  assert.equal((await find('M300')).dateCreated, '01/01/2020');
  assert.equal((await bulk([{ ...row, dateCreated: '02/02/2021', name: 'Date Keep 2' }])).status, 200);
  const d = await find('M300');
  assert.equal(d.name, 'Date Keep 2'); // other fields still update
  assert.equal(d.dateCreated, '01/01/2020');

  const bad = await bulk([{ ...row, loginId: 'M301', employeeId: 'EM301', designation: 'BL11' }]);
  assert.notEqual(bad.status, 200);
  assert.match(String(bad.json.message), /BL11/);
  assert.equal(await find('M301'), undefined); // nothing saved
});

test('Check & Fix Data: preview changes nothing, apply fixes depot name, designation and date', async () => {
  const bulk = (drivers: unknown[]) => api(srv.base, 'POST', '/api/drivers/bulk', { token: adminToken, body: { drivers } });
  // Bad designations and depot names can no longer be saved at all (the server process is separate,
  // so only the US-style date an old import wrote can still be put in from here)
  assert.equal((await bulk([{ employeeId: 'E400', loginId: '400', password: 'pw-400', name: 'Old Date', designation: 'SALESMAN', depot: 'BL', depotName: 'BL02', dateCreated: '11/28/2026' }])).status, 200);
  const stored = await find('400');
  assert.notEqual(stored.depotName, 'BL02'); // a route code as depot name is refused on import

  const preview = await api(srv.base, 'GET', '/api/drivers/repair/preview', { token: adminToken });
  assert.equal(preview.status, 200);
  const mine = (preview.json.changes as any[]).filter((c) => c.employeeId === 'E400');
  assert.deepEqual(mine.map((c) => [c.field, c.from, c.to]), [['dateCreated', '11/28/2026', '28/11/2026']]);
  assert.equal((await find('400')).dateCreated, '11/28/2026'); // preview changed nothing

  const applied = await api(srv.base, 'POST', '/api/drivers/repair', { token: adminToken, body: {} });
  assert.equal(applied.status, 200);
  assert.equal((await find('400')).dateCreated, '28/11/2026');

  const noAuth = await api(srv.base, 'POST', '/api/drivers/repair', { body: {} });
  assert.equal(noAuth.status, 401);
});
