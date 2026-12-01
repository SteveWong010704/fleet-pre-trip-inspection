import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';

let srv: TestServer;
let admin = '';
let today = '';

const login = async (username: string, password: string) =>
  (await api(srv.base, 'POST', '/api/admin/login', { body: { username, password } })).json.token as string;

async function driver(loginId: string, depot: string, designation = 'SALESMAN') {
  const r = await api(srv.base, 'POST', '/api/drivers/create', {
    token: admin,
    body: { loginId, employeeId: `E${loginId}`, name: `Driver ${loginId}`, password: 'pw-' + loginId, designation, depot },
  });
  assert.equal(r.status, 200);
  return (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId, password: 'pw-' + loginId } })).json.token as string;
}

async function inspect(token: string, plate: string) {
  await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo: plate } });
  const r = await api(srv.base, 'POST', '/api/inspections', { token, body: { vehicleNo: plate, items: [{ id: 'brake_system', status: 'Pass' }] } });
  assert.equal(r.status, 200);
}

const state = async () => (await api(srv.base, 'GET', '/api/email-reports', { token: admin })).json;
async function saveSettings(change: (s: any) => void) {
  const s = (await state()).settings;
  change(s);
  const r = await api(srv.base, 'PUT', '/api/email-reports/settings', { token: admin, body: { settings: s } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}

before(async () => {
  srv = await startServer();
  admin = await login(ADMIN_USER, ADMIN_PASS);
  today = (await state()).now.date;
  // Depot ZE1: one did it, one did not. ZE2: nobody. ZE3: everybody.
  await inspect(await driver('M01', 'ZE1'), 'EMR001');
  await driver('M02', 'ZE1', 'DRIVER');
  await driver('M03', 'ZE2');
  await inspect(await driver('M04', 'ZE3'), 'EMR002');
});
after(async () => {
  await srv?.stop();
});

test('defaults: daily at 07:00 for yesterday, Excel attached, Monday-Saturday', async () => {
  const s = (await state()).settings;
  const d = s.schedules[0];
  assert.deepEqual(
    { time: d.time, frequency: d.frequency, dataDay: d.dataDay, attachment: d.attachment, body: d.includeBodyTable, allDone: d.sendWhenAllDone },
    { time: '07:00', frequency: 'daily', dataDay: 'yesterday', attachment: 'xlsx', body: true, allDone: true }
  );
  assert.deepEqual(s.workDays, [1, 2, 3, 4, 5, 6]);
  // the rest of the tests send for "today", whatever day of the week the tests run on
  await saveSettings((x) => (x.workDays = [0, 1, 2, 3, 4, 5, 6]));
});

test('only staff with the Email Reports permission can open or change it', async () => {
  await api(srv.base, 'POST', '/api/rbac/roles', { token: admin, body: { name: 'No Email', permissions: ['analytics'] } });
  await api(srv.base, 'POST', '/api/rbac/users', {
    token: admin,
    body: { username: 'noemail', name: 'No Email', password: 'noemail-pass-1', role: 'No Email', assignedDepot: 'ALL' },
  });
  const t = await login('noemail', 'noemail-pass-1');
  assert.equal((await api(srv.base, 'GET', '/api/email-reports', { token: t })).status, 403);
  assert.equal((await api(srv.base, 'POST', '/api/email-reports/send-now', { token: t, body: {} })).status, 403);
});

test('staff email: invalid addresses are refused; the toggle is saved', async () => {
  const bad = await api(srv.base, 'POST', '/api/rbac/users', {
    token: admin,
    body: { username: 'bademail', name: 'Bad', password: 'bad-pass-123', role: 'Logistic Admin', assignedDepot: 'ZE1', email: 'not-an-email' },
  });
  assert.equal(bad.status, 400);
  const ok = await api(srv.base, 'POST', '/api/rbac/users', {
    token: admin,
    body: { username: 'ze1boss', name: 'ZE1 Boss', password: 'boss-pass-123', role: 'Logistic Admin', assignedDepot: 'ZE1', email: 'Boss.ZE1@Example.com', receiveReports: true },
  });
  assert.equal(ok.status, 201);
  const find = async () => (await api(srv.base, 'GET', '/api/rbac/users', { token: admin })).json.users.find((x: any) => x.username === 'ze1boss');
  let u = await find();
  assert.equal(u.email, 'boss.ze1@example.com');
  assert.equal(u.receiveReports, true);
  // switching it off keeps the email
  await api(srv.base, 'PUT', '/api/rbac/users/ze1boss', { token: admin, body: { receiveReports: false } });
  u = await find();
  assert.equal(u.receiveReports, undefined);
  assert.equal(u.email, 'boss.ze1@example.com');
  await api(srv.base, 'PUT', '/api/rbac/users/ze1boss', { token: admin, body: { receiveReports: true } });
});

test('the report lists who did not inspect, per depot, every designation', async () => {
  const r = await api(srv.base, 'POST', '/api/email-reports/preview', { token: admin, body: { date: today, depots: 'ZE1,ZE2,ZE3' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const byDepot = Object.fromEntries(r.json.report.depots.map((d: any) => [d.depot, d]));
  assert.deepEqual(byDepot.ZE1.missing.map((m: any) => [m.name, m.designation]), [['Driver M02', 'DRIVER']]);
  assert.equal(byDepot.ZE1.totalDrivers, 2);
  assert.equal(byDepot.ZE1.missing[0].lastInspection, 'Never');
  assert.equal(byDepot.ZE2.missing.length, 1);
  assert.equal(byDepot.ZE3.missing.length, 0);
  assert.match(r.json.html, /Driver M02/);
  assert.doesNotMatch(r.json.html, /Driver M01/);
});

test('a depot where everybody inspected says "All completed"', async () => {
  const r = await api(srv.base, 'POST', '/api/email-reports/preview', { token: admin, body: { date: today, depots: 'ZE3' } });
  assert.match(r.json.html, /All completed ✓ 全部完成/);
});

test('Excel download: a summary sheet and the list of who did not inspect', async () => {
  const res = await fetch(`${srv.base}/api/email-reports/download?date=${today}&depots=ZE1,ZE2&format=xlsx`, {
    headers: { Authorization: `Bearer ${admin}` },
  });
  assert.equal(res.status, 200);
  const book = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Summary', 'Not done']);
  const rows = XLSX.utils.sheet_to_json<any>(book.Sheets['Not done']);
  assert.deepEqual(rows.map((x) => x.Name).sort(), ['Driver M02', 'Driver M03']);
});

test('send now: each recipient gets only their own depots (staff + extra address)', async () => {
  await saveSettings((s) => (s.schedules[0].extraRecipients = [{ email: 'ze2-manager@example.com', depots: 'ze2' }]));
  const r = await api(srv.base, 'POST', '/api/email-reports/send-now', {
    token: admin,
    body: { scheduleId: 'daily_missing_inspection', date: today },
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const sent = Object.fromEntries(r.json.results.map((x: any) => [x.to, x]));
  assert.equal(sent['boss.ze1@example.com'].status, 'sent');
  assert.equal(sent['boss.ze1@example.com'].depots, 'ZE1');
  assert.match(sent['boss.ze1@example.com'].detail, /^1 not done of 2/);
  assert.equal(sent['ze2-manager@example.com'].depots, 'ZE2');
  const logs = JSON.stringify((await api(srv.base, 'GET', '/api/audit-logs', { token: admin })).json);
  assert.match(logs, /EMAIL_REPORT_SENT_MANUALLY/);
});

test('public holidays are skipped, not sent', async () => {
  await saveSettings((s) => (s.holidays = [{ date: today, name: 'Test Holiday' }]));
  const r = await api(srv.base, 'POST', '/api/email-reports/send-now', {
    token: admin,
    body: { scheduleId: 'daily_missing_inspection', date: today },
  });
  assert.equal(r.json.results.length, 1);
  assert.equal(r.json.results[0].status, 'skipped');
  assert.match(r.json.results[0].detail, /Test Holiday/);
  await saveSettings((s) => (s.holidays = []));
});

test('settings are checked: bad time, bad holiday date, bad email, no working day', async () => {
  const s = (await state()).settings;
  const put = (settings: any) => api(srv.base, 'PUT', '/api/email-reports/settings', { token: admin, body: { settings } });
  assert.equal((await put({ ...s, schedules: [{ ...s.schedules[0], time: '25:00' }] })).status, 400);
  assert.equal((await put({ ...s, holidays: [{ date: '31-12-2026', name: 'x' }] })).status, 400);
  assert.equal((await put({ ...s, schedules: [{ ...s.schedules[0], extraRecipients: [{ email: 'nope', depots: 'ALL' }] }] })).status, 400);
  assert.equal((await put({ ...s, workDays: [] })).status, 400);
});

test('test email: built and logged', async () => {
  const r = await api(srv.base, 'POST', '/api/email-reports/test', { token: admin, body: { to: 'it@example.com' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.entry.status, 'sent');
});
