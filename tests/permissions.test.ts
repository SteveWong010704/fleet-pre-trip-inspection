import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS, MASTER_PASS } from './helpers/server';

// Every function of the admin portal belongs to a permission. The server checks it as well, not
// only the menu.

let srv: TestServer;
let admin = '';
let driver = '';
const tokens = new Map<string, string>();

const call = (method: string, url: string, token?: string, body?: unknown, headers?: Record<string, string>) => api(srv.base, method, url, { token, body, headers });

/** A staff account that has exactly these permissions */
async function staff(...permissions: string[]): Promise<string> {
  const key = permissions.join('_') || 'none';
  if (!tokens.has(key)) {
    const username = `u${tokens.size + 1}`;
    const role = await call('POST', '/api/rbac/roles', admin, { name: `Only ${key}`, permissions });
    assert.equal(role.status, 201, JSON.stringify(role.json));
    assert.equal((await call('POST', '/api/rbac/users', admin, { username, name: username, password: `${username}-pass-1`, role: `Only ${key}`, assignedDepot: 'ALL' })).status, 201);
    tokens.set(key, (await call('POST', '/api/admin/login', undefined, { username, password: `${username}-pass-1` })).json.token);
  }
  return tokens.get(key)!;
}

before(async () => {
  srv = await startServer();
  admin = (await call('POST', '/api/admin/login', undefined, { username: ADMIN_USER, password: ADMIN_PASS })).json.token;
  await call('POST', '/api/vehicles/create', admin, { vehicleNo: 'PRM1001', branch: 'BL', pinNo: '4711' });
  for (const id of ['R1', 'R2']) await call('POST', '/api/drivers/create', admin, { loginId: id, employeeId: `E${id}`, name: `Test ${id}`, password: `pw-${id}`, designation: 'DRIVER', depot: 'BL' });
  driver = (await call('POST', '/api/drivers/login', undefined, { loginId: 'R1', password: 'pw-R1' })).json.token;
});
after(async () => { await srv?.stop(); });

/** [method, address, permission that opens it, body] */
const FUNCTIONS: [string, string, string, unknown?][] = [
  ['GET', '/api/analytics', 'analytics'],
  ['GET', '/api/inspections', 'history'],
  ['DELETE', '/api/inspections', 'history'],
  ['GET', '/api/admin/uninspected-drivers', 'history'],
  ['GET', '/api/admin/driver-qa-patterns', 'qa_pattern'],
  ['PUT', '/api/inspections/none/photo-qa', 'qa_pattern', {}],
  ['POST', '/api/inspections/bulk', 'bulk', {}],
  ['POST', '/api/inspections', 'bulk', {}],
  ['POST', '/api/vehicles/create', 'fleet', {}],
  ['POST', '/api/vehicles/update', 'fleet', {}],
  ['POST', '/api/vehicles/bulk', 'bulk', {}],
  ['POST', '/api/vehicles/clear-all', 'bulk', {}],
  ['POST', '/api/drivers/create', 'drivers', {}],
  ['POST', '/api/drivers/update', 'drivers', {}],
  ['POST', '/api/drivers/bulk', 'bulk', {}],
  ['POST', '/api/drivers/clear-all', 'bulk', {}],
  ['POST', '/api/storage/clear-all', 'bulk', {}],
  ['POST', '/api/operations/regions', 'operations', {}],
  ['POST', '/api/operations/depots', 'operations', {}],
  ['POST', '/api/operations/routes', 'operations', {}],
  ['GET', '/api/audit-logs', 'logs'],
  ['GET', '/api/system/logs', 'logs'],
  ['GET', '/api/system/logs/download?type=app', 'logs'],
  ['GET', '/api/backup/status', 'backup'],
  ['POST', '/api/storage/prune-inspections', 'backup', { maxDays: 9999 }],
  ['POST', '/api/settings/public-url', 'qr', {}],
  ['GET', '/api/rbac/users', 'users'],
  ['GET', '/api/rbac/roles', 'users'],
];

test('a function opens with its own permission and with no other', async () => {
  const none = await staff('checklist');
  for (const [method, url, permission, body] of FUNCTIONS) {
    const name = `${method} ${url}`;
    assert.equal((await call(method, url, undefined, body)).status, 401, `${name} without signing in`);
    assert.equal((await call(method, url, none, body)).status, 403, `${name} without "${permission}"`);
    const allowed = await call(method, url, await staff(permission), body);
    // Past the permission: done, or refused for what was sent (no master password, empty form)
    assert.doesNotMatch(String(allowed.json?.message || ''), /your role does not have/, `${name} with "${permission}"`);
    assert.notEqual(allowed.status, 401, name);
  }
});

test('a driver opens none of them, and only their own inspections and daily check', async () => {
  for (const [method, url, , body] of FUNCTIONS) {
    if (url === '/api/inspections' && method !== 'DELETE') continue;
    assert.equal((await call(method, url, driver, body)).status, 403, `${method} ${url}`);
  }
  assert.equal((await call('GET', '/api/inspections', driver)).status, 200);
  assert.equal((await call('GET', '/api/drivers/daily-check/R1', driver)).status, 200);
  assert.equal((await call('GET', '/api/drivers/daily-check/ER1', driver)).status, 200, 'by employee number');
  assert.equal((await call('GET', '/api/drivers/daily-check/R2', driver)).status, 403);
  assert.equal((await call('GET', '/api/drivers/daily-check/R1')).status, 401);
});

test('lists that several screens need stay readable for staff, without what only one of them needs', async () => {
  const other = await staff('checklist');
  const vehicles = await call('GET', '/api/vehicles', other);
  assert.equal(vehicles.status, 200);
  const truck = (list: any[]) => list.find((v) => v.vehicleNo === 'PRM1001');
  assert.equal(truck(vehicles.json.vehicles).pinNo, '****');
  assert.equal(truck(vehicles.json.vehicles).qrToken, '****');
  assert.equal(truck((await call('GET', '/api/vehicles', await staff('fleet'))).json.vehicles).pinNo, '4711');
  assert.notEqual(truck((await call('GET', '/api/vehicles', await staff('qr'))).json.vehicles).qrToken, '****');

  for (const url of ['/api/stats', '/api/operations/regions', '/api/operations/depots', '/api/operations/routes']) {
    assert.equal((await call('GET', url, other)).status, 200, url);
  }
  const noDrivers = await call('GET', '/api/drivers', other);
  assert.equal(noDrivers.status, 200);
  assert.deepEqual(noDrivers.json.drivers, []);
  assert.ok((await call('GET', '/api/drivers', await staff('drivers'))).json.drivers.length > 0);
});

test('someone who only scanned a truck sees the truck, not its card number or sticker code', async () => {
  const shown = await call('GET', '/api/vehicles/PRM1001');
  assert.equal(shown.status, 200);
  assert.equal(shown.json.vehicle.vehicleNo, 'PRM1001');
  assert.ok(!JSON.stringify(shown.json).includes('4711'));
  for (const secret of ['pinNo', 'cardNo', 'qrToken', 'engineNo', 'chassisNo']) assert.ok([undefined, '****'].includes(shown.json.vehicle[secret]), secret);
  assert.equal((await call('GET', '/api/vehicles')).status, 401);
});

test('today\'s inspection of a truck: in short before signing in, in full afterwards or with the sticker', async () => {
  const done = await call('POST', '/api/inspections', driver, { vehicleNo: 'PRM1001', odometer: 70123, items: [{ id: 'brake_system', status: 'Pass' }] });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  const outside = (await call('GET', '/api/vehicles/daily-check/PRM1001')).json;
  assert.equal(outside.hasInspectedToday, true);
  assert.equal(outside.full, false);
  assert.equal(outside.inspection.driverName, 'Test R1');
  assert.deepEqual([outside.inspection.items, outside.inspection.photos, outside.inspection.odometer], [[], [], undefined]);

  const inside = (await call('GET', '/api/vehicles/daily-check/PRM1001', driver)).json;
  assert.equal(inside.full, true);
  assert.equal(inside.inspection.odometer, 70123);

  const token = (await call('GET', '/api/vehicles', await staff('qr'))).json.vehicles.find((v: any) => v.vehicleNo === 'PRM1001').qrToken;
  assert.equal((await call('GET', `/api/vehicles/daily-check/PRM1001?token=${token}`)).json.full, true);
  assert.equal((await call('GET', '/api/vehicles/daily-check/PRM1001?token=WRONG')).json.full, false);
});

test('a driver hears everything about the day with the sign-in itself', async () => {
  const r = await call('POST', '/api/drivers/login', undefined, { loginId: 'R2', password: 'pw-R2', plate: 'PRM1001' });
  assert.equal(r.status, 200);
  assert.equal(r.json.daily.inspectionCount, 0);
  assert.ok(r.json.daily.maxAllowed >= 1);
  assert.equal(r.json.truck.hasInspectedToday, true);
  assert.equal(r.json.truck.inspection.driverName, 'Test R1');
  assert.equal(r.json.driver.password, undefined);
});

test('nobody can give a position, or themselves, more than they may do', async () => {
  const manager = await staff('users', 'fleet');
  const make = (name: string, permissions: string[]) => call('POST', '/api/rbac/roles', manager, { name, permissions });
  assert.equal((await make('Too much', ['users', 'backup'])).status, 403);
  const own = await make('Within rights', ['fleet']);
  assert.equal(own.status, 201);
  assert.equal((await call('PUT', `/api/rbac/roles/${own.json.role.id}`, manager, { permissions: ['fleet', 'logs'] })).status, 403);

  const roles = (await call('GET', '/api/rbac/roles', manager)).json.roles as any[];
  const mine = roles.find((r) => r.name === 'Only users_fleet');
  assert.equal((await call('PUT', `/api/rbac/roles/${mine.id}`, manager, { permissions: ['users', 'fleet', 'backup'] })).status, 403);
  const me = (await call('GET', '/api/rbac/users', manager)).json.users.find((u: any) => u.role === mine.name).username;
  assert.equal((await call('PUT', `/api/rbac/users/${me}`, manager, { role: 'Only backup' })).status, 403);
  assert.equal((await call('PUT', `/api/rbac/users/${me}`, manager, { name: 'New name', role: mine.name })).status, 200);
});

test('a new password ends the sessions that were opened with the old one', async () => {
  const login = async (password: string) => (await call('POST', '/api/admin/login', undefined, { username: 'phoneloss', password })).json.token;
  await call('POST', '/api/rbac/users', admin, { username: 'phoneloss', name: 'P', password: 'first-pass-1', role: 'Only users_fleet', assignedDepot: 'ALL' });
  const lost = await login('first-pass-1');
  const here = await login('first-pass-1');
  assert.equal((await call('GET', '/api/stats', lost)).status, 200);

  const changed = await call('PUT', '/api/rbac/users/phoneloss', here, { password: 'second-pass-2' });
  assert.equal(changed.status, 200, JSON.stringify(changed.json));
  assert.equal((await call('GET', '/api/stats', lost)).status, 401);
  assert.equal((await call('GET', '/api/stats', changed.json.token)).status, 200, 'whoever changed it goes on working');
  assert.equal((await call('GET', '/api/stats', await login('second-pass-2'))).status, 200);

  // Any other change leaves the sessions alone
  await call('PUT', '/api/rbac/users/phoneloss', admin, { name: 'Renamed' });
  assert.equal((await call('GET', '/api/stats', changed.json.token)).status, 200);
});

test('a driver who left, or got a new password, has to sign in again', async () => {
  await call('POST', '/api/drivers/create', admin, { loginId: 'R3', employeeId: 'ER3', name: 'Test R3', password: 'pw-R3', designation: 'DRIVER', depot: 'BL' });
  const signIn = (password: string) => call('POST', '/api/drivers/login', undefined, { loginId: 'R3', password });
  const session = (await signIn('pw-R3')).json.token;
  const works = async (token: string) => (await call('GET', '/api/drivers/daily-check/R3', token)).status;
  const change = (updates: unknown) => call('POST', '/api/drivers/update', admin, { identifier: 'ER3', originalEmployeeId: 'ER3', updates });
  assert.equal(await works(session), 200);
  assert.equal((await change({ password: 'pw-new' })).status, 200);
  assert.equal(await works(session), 401);
  const next = (await signIn('pw-new')).json.token;
  assert.equal(await works(next), 200);
  assert.equal((await change({ status: 'I' })).status, 200);
  assert.equal(await works(next), 401);
  const refused = await signIn('pw-new');
  assert.notEqual(refused.json.success, true);
  assert.match(refused.json.message, /not active/);
});

test('staff keep their passwords; only a new one shorter than 4 characters is refused', async () => {
  const add = (password: string) => call('POST', '/api/rbac/users', admin, { username: 'shorty', name: 'S', password, role: 'Only users_fleet', assignedDepot: 'ALL' });
  const refused = await add('123');
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /at least 4/);
  const added = await add('1234');
  assert.equal(added.status, 201, JSON.stringify(added.json));

  const change = (body: object) => call('PUT', '/api/rbac/users/shorty', admin, body);
  const signIn = async (password: string) => (await call('POST', '/api/admin/login', undefined, { username: 'shorty', password })).json.success;
  assert.equal((await change({ name: 'Short' })).status, 200);
  assert.equal(await signIn('1234'), true, 'editing the account leaves its password alone');
  assert.equal((await change({ password: '123' })).status, 400);
  assert.equal(await signIn('1234'), true, 'a refused password changes nothing');
});

test('deleting everything needs the permission and the master password', async () => {
  const bulk = await staff('bulk');
  assert.equal((await call('POST', '/api/vehicles/clear-all', bulk, {})).status, 403);
  assert.equal((await call('POST', '/api/vehicles/clear-all', await staff('checklist'), {}, { 'x-security-password': MASTER_PASS })).status, 403);
  assert.ok((await call('GET', '/api/vehicles', admin)).json.vehicles.length > 0, 'nothing was deleted');
  assert.equal((await call('POST', '/api/vehicles/clear-all', bulk, {}, { 'x-security-password': MASTER_PASS })).status, 200);
  assert.equal((await call('GET', '/api/vehicles', admin)).json.vehicles.length, 0);
});
