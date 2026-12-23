import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import { cleanDailyLimits, cleanLimitExceptions, dailyLimitFor, limitExceptionProblems, type DailyLimitException } from '../src/lib/dailyLimits';

// ───────────── rules ─────────────

const rules = cleanDailyLimits(undefined);
const ex = (over: Partial<DailyLimitException>): DailyLimitException => ({
  id: 'EX-1', designation: 'ATS', depots: ['BL', 'KL'], perDay: 3, recheck: false, from: '', to: '', note: '', ...over,
});

test('an exception applies only to its position, depots and dates', () => {
  const list = [ex({}), ex({ id: 'EX-2', designation: 'FEEDER', depots: ['KJ'], perDay: 4, recheck: true, from: '2026-12-01', to: '2026-12-31' })];
  const at = (designation: string, depots: string, day: string) => dailyLimitFor(rules, designation, { depots, exceptions: list, day });
  assert.deepEqual(at('ATS', 'BL', '2026-12-23'), { perDay: 3, recheck: false });
  assert.deepEqual(at('ats', ' kl ', '2026-12-23'), { perDay: 3, recheck: false });
  assert.deepEqual(at('ATS', 'KJ', '2026-12-23'), rules.ATS);
  assert.deepEqual(at('SALESMAN', 'BL', '2026-12-23'), rules.SALESMAN);
  assert.deepEqual(at('FEEDER', 'KJ', '2026-12-31'), { perDay: 4, recheck: true });
  assert.deepEqual(at('FEEDER', 'KJ', '2027-01-01'), rules.FEEDER);
  assert.deepEqual(at('FEEDER', 'KJ', '2026-11-30'), rules.FEEDER);
  // a multi-depot SPV's other depot counts; empty driver depot never matches
  assert.deepEqual(at('ATS', 'GB,BL', '2026-12-23'), { perDay: 3, recheck: false });
  assert.deepEqual(at('ATS', '', '2026-12-23'), rules.ATS);
  // several matching: the most generous wins
  const two = [ex({}), ex({ id: 'EX-3', depots: ['BL'], perDay: 2, recheck: true })];
  assert.deepEqual(dailyLimitFor(rules, 'ATS', { depots: 'BL', exceptions: two, day: '2026-12-23' }), { perDay: 3, recheck: true });
  // without exception info: unchanged behaviour
  assert.deepEqual(dailyLimitFor(rules, 'ATS'), rules.ATS);
});

test('exception checks and cleaning', () => {
  assert.deepEqual(limitExceptionProblems([ex({})]), []);
  assert.equal(limitExceptionProblems('x').length, 1);
  const bad = limitExceptionProblems([{ designation: 'NOBODY', depots: [], perDay: 0, from: '2026-13-01', to: '2026-01-01' }]);
  assert.ok(bad.length >= 4, bad.join(' | '));
  assert.match(limitExceptionProblems([ex({ from: '2026-12-10', to: '2026-12-01' })])[0], /before the start/);
  const cleaned = cleanLimitExceptions([{ designation: 'ats', depots: 'bl; kl,bl', perDay: 2, recheck: 'yes', note: 'x'.repeat(300) }, { designation: 'ATS', depots: [], perDay: 2 }]);
  assert.equal(cleaned.length, 1);
  assert.deepEqual(cleaned[0].depots, ['BL', 'KL']);
  assert.equal(cleaned[0].designation, 'ATS');
  assert.equal(cleaned[0].recheck, false);
  assert.equal(cleaned[0].note.length, 120);
  assert.deepEqual(cleanLimitExceptions(undefined), []);
});

// ───────────── API: the limit is enforced ─────────────

let srv: TestServer;
let admin = '';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
const call = (method: string, url: string, body?: unknown, token = admin) => api(srv.base, method, url, { token, body });
async function ok(method: string, url: string, body?: unknown, token = admin) {
  const r = await call(method, url, body, token);
  assert.ok(r.status === 200 || r.status === 201, `${method} ${url}: ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}
async function driver(loginId: string, designation: string, depot: string) {
  await ok('POST', '/api/drivers/create', { loginId, employeeId: `E${loginId}`, name: `Driver ${loginId}`, password: `pw-${loginId}`, designation, depot });
  return (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId, password: `pw-${loginId}` } })).json.token as string;
}
const submit = (token: string, vehicleNo: string) =>
  call('POST', '/api/inspections', { vehicleNo, items: [{ id: 'brake_system', status: 'Pass' }], overallResult: 'Pass' }, token);

before(async () => {
  srv = await startServer();
  admin = (await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
});
after(async () => { await srv?.stop(); });

test('ATS in an exception depot may do 3 a day; ATS elsewhere stays at 1', async () => {
  for (let i = 1; i <= 6; i++) await ok('POST', '/api/vehicles/create', { vehicleNo: `XEL${i}`, branch: 'XE1' });
  assert.deepEqual((await ok('GET', '/api/inspection-limits/exceptions')).data, []);

  const saved = (await ok('PUT', '/api/inspection-limits/exceptions', { exceptions: [{ designation: 'ATS', depots: ['XE1'], perDay: 3, recheck: false, from: '', to: '', note: 'year-end' }] })).data;
  assert.equal(saved.length, 1);
  const logs = await ok('GET', '/api/audit-logs');
  assert.ok(JSON.stringify(logs).includes('ATS in XE1: 3 a day'), 'audit log written');

  const inDepot = await driver('XE10', 'ATS', 'XE1');
  for (let i = 1; i <= 3; i++) assert.equal((await submit(inDepot, `XEL${i}`)).status, 200, `inspection ${i}`);
  const over = await submit(inDepot, 'XEL4');
  assert.equal(over.status, 409);
  assert.match(over.json.message, /3 of 3/);
  assert.equal((await ok('GET', '/api/drivers/daily-check/XE10')).maxAllowed, 3);

  const otherDepot = await driver('XE11', 'ATS', 'XE2');
  assert.equal((await submit(otherDepot, 'XEL5')).status, 200);
  assert.equal((await submit(otherDepot, 'XEL6')).status, 409);
  assert.equal((await ok('GET', '/api/drivers/daily-check/XE11')).maxAllowed, 1);

  // an exception that ended yesterday no longer applies
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await ok('PUT', '/api/inspection-limits/exceptions', { exceptions: [{ designation: 'ATS', depots: ['XE1'], perDay: 3, from: '', to: yesterday }] });
  assert.equal((await ok('GET', '/api/drivers/daily-check/XE10')).maxAllowed, 1);
});

test('bad exceptions are refused; the position limits stay as they were', async () => {
  const before = (await ok('GET', '/api/inspection-limits')).data;
  const r = await call('PUT', '/api/inspection-limits/exceptions', { exceptions: [{ designation: 'ATS', depots: [], perDay: 99 }] });
  assert.equal(r.status, 400);
  assert.match(r.json.message, /depot/);
  assert.deepEqual((await ok('GET', '/api/inspection-limits')).data, before);
  assert.equal((await call('GET', '/api/inspection-limits/exceptions', undefined, '')).status, 401);
});
