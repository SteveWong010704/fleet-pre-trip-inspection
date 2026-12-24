import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import { clientIpOf } from '../server/http/clientIp';

let srv: TestServer;
let admin = '';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
const post = (url: string, body: unknown, token = admin, headers?: Record<string, string>) => api(srv.base, 'POST', url, { token, body, headers });
const driversNow = async () => (await api(srv.base, 'GET', '/api/drivers', { token: admin })).json.drivers as any[];

before(async () => {
  srv = await startServer();
  admin = (await post('/api/admin/login', { username: ADMIN_USER, password: ADMIN_PASS }, '')).json.token;
  for (const id of ['H1', 'H2']) {
    assert.equal((await post('/api/drivers/create', { loginId: id, employeeId: `E${id}`, name: `Test ${id}`, password: `pw-${id}`, designation: 'SPV' })).status, 200);
  }
});
after(async () => { await srv?.stop(); });

test('the caller is recognised without the port the web server adds', () => {
  const ip = (value: string) => clientIpOf({ ip: value } as any);
  assert.equal(ip('203.0.113.7:51234'), '203.0.113.7');
  assert.equal(ip('203.0.113.7'), '203.0.113.7');
  assert.equal(ip('::ffff:10.0.0.5'), '10.0.0.5');
  assert.equal(ip('[2001:db8::1]:443'), '2001:db8::1');
  assert.equal(ip('2001:db8::1'), '2001:db8::1');
});

test('sign-in attempts are counted per caller, also over many connections', async () => {
  let last = 0;
  for (let i = 0; i < 26; i++) {
    last = (await post('/api/drivers/login', { loginId: 'H1', password: 'wrong' }, '', { 'X-Forwarded-For': `203.0.113.7:${40000 + i}` })).status;
  }
  assert.equal(last, 429);
  // Somebody else at the same time is not affected
  const other = await post('/api/drivers/login', { loginId: 'H2', password: 'pw-H2' }, '', { 'X-Forwarded-For': '203.0.113.8:40000' });
  assert.equal(other.status, 200);
});

test('a staff account that is switched off stops working at once', async () => {
  assert.equal((await post('/api/rbac/users', { username: 'leaver', name: 'Leaver', password: 'leaver-pass-1', role: 'Logistic Admin' })).status, 201);
  const token = (await post('/api/admin/login', { username: 'leaver', password: 'leaver-pass-1' }, '')).json.token;
  assert.equal((await api(srv.base, 'GET', '/api/audit-logs', { token })).status, 200);
  assert.equal((await api(srv.base, 'PUT', '/api/rbac/users/leaver', { token: admin, body: { active: false } })).status, 200);
  assert.equal((await api(srv.base, 'GET', '/api/audit-logs', { token })).status, 403);
});

test('editing a driver never changes another one', async () => {
  const [one, two] = (await driversNow()).filter((d) => ['EH1', 'EH2'].includes(d.employeeId)).sort((a, b) => (a.employeeId < b.employeeId ? -1 : 1));
  const saved = await post('/api/drivers/update', { identifier: 'EH2', originalEmployeeId: 'EH2', originalLoginId: 'H2', updates: { no: one.no, name: 'Renamed' } });
  assert.equal(saved.status, 200);
  let list = await driversNow();
  assert.equal(list.find((d) => d.employeeId === 'EH2').name, 'Renamed');
  assert.equal(list.find((d) => d.employeeId === 'EH1').name, one.name);

  const clash = await post('/api/drivers/update', { identifier: 'EH2', originalEmployeeId: 'EH2', updates: { employeeId: 'EH1' } });
  assert.notEqual(clash.json.success, true);
  list = await driversNow();
  assert.equal(list.filter((d) => d.employeeId === 'EH1').length, 1);
  assert.equal(list.find((d) => d.employeeId === 'EH2').loginId, two.loginId);
});

test('a second inspection of the same truck keeps the photos of the first', async () => {
  assert.equal((await post('/api/vehicles/create', { vehicleNo: 'HRD1001' })).status, 200);
  const urls: string[] = [];
  for (const id of ['H1', 'H2']) {
    const token = (await post('/api/drivers/login', { loginId: id, password: `pw-${id}` }, '')).json.token;
    const r = await post('/api/inspections', { vehicleNo: 'HRD1001', items: [{ id: 'brake_system', status: 'Pass' }], photos: [{ url: JPEG, itemId: 'tires_wheels', timestamp: new Date().toISOString() }] }, token);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    urls.push(r.json.inspection.photos[0].url);
  }
  assert.match(urls[0], /\/HRD1001\/01_.+\.jpg$/);
  assert.match(urls[1], /_r2\.jpg$/);
  assert.notEqual(urls[0], urls[1]);
});

test('an uploaded photo gets its name from the server', async () => {
  const r = await post('/api/upload-photo', { imageBase64: JPEG, vehicleNo: 'HRD1001', dateStr: '2020-01-01', fileName: 'page.html' });
  assert.equal(r.status, 200);
  assert.match(r.json.url, /\/HRD1001\/photo_\d+_\d+\.jpg$/);
  assert.ok(!r.json.url.includes('2020-01-01'));
});

test('the demo tools do nothing on a system in real use', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-real-'));
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data', 'fleet_store.json'), JSON.stringify({
    vehicles: [{ id: 'V1', vehicleNo: 'HRD2002', branch: 'BL', status: 'Active', qrToken: 'tok-1' }],
    drivers: [], inspections: [], auditLogs: [], settings: { productionDbActive: true, demoPurged: true },
  }));
  const real = await startServer({ FPTI_DATA_ROOT: root });
  try {
    const token = (await api(real.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
    for (const url of ['/api/storage/purge-demo', '/api/analytics/seed-demo', '/api/admin/driver-qa-seed']) {
      const r = await api(real.base, 'POST', url, { token, body: {} });
      assert.equal(r.status, 403, url);
      assert.match(r.json.message, /Demo tools are switched off/, url);
    }
    const left = (await api(real.base, 'GET', '/api/vehicles', { token })).json;
    assert.deepEqual((left.vehicles || left).map((v: any) => v.vehicleNo), ['HRD2002']);
  } finally {
    await real.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
