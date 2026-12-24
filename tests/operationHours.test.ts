import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import {
  cleanOperationHours, exceptionsLabel, hoursProblems, operationPhase, operationWindowFor, operationWindowOf, phaseHours, windowLabel, withStart,
} from '../src/lib/operationWindow';

// ---------------------------------------------------------------- the rules

const window = (beforeEnd: string, afterStart: string) => ({ beforeEnd, afterStart });
const label = (hours: any, route: string, depot: string, day: string) => windowLabel(operationWindowFor(hours, route, depot, day));

test('hours: a date counts before a weekday before every day; a route before its depot before all depots', () => {
  const hours = cleanOperationHours({
    beforeEnd: '08:00', afterStart: '13:00',
    dates: { '2026-12-31': window('09:00', '12:00') },
    depots: {
      ZL: { ...window('12:00', '17:00'), weekdays: { 5: window('10:00', '15:00') }, dates: { '2026-12-25': window('14:00', '19:00') } },
      ZM: { weekdays: { 6: window('07:00', '12:00') } },
    },
    routes: { FZL: window('20:00', '06:00') },
  });
  // 2026-12-24 is a Thursday, 2026-12-25 a Friday, 2026-12-26 a Saturday
  assert.equal(label(hours, 'ZL01', 'ZL', '2026-12-24'), '12:00 – 17:00');
  assert.equal(label(hours, 'ZL01', 'ZL', '2026-12-25'), '14:00 – 19:00');
  assert.equal(label(hours, 'ZL01', 'ZL', '2026-12-18'), '10:00 – 15:00');
  assert.equal(label(hours, 'fzl ', 'ZL', '2026-12-25'), '20:00 – 06:00 (next day)');
  // only an exception: the other days follow all depots
  assert.equal(label(hours, 'ZM01', 'ZM', '2026-12-26'), '07:00 – 12:00');
  assert.equal(label(hours, 'ZM01', 'ZM', '2026-12-25'), '08:00 – 13:00');
  assert.equal(label(hours, 'ZM01', 'ZM', '2026-12-31'), '09:00 – 12:00');
  // no hours of its own
  assert.equal(label(hours, 'ZZ01', 'ZZ', '2026-12-25'), '08:00 – 13:00');
  // a weekday, and the usual hours
  assert.equal(label(hours, '', 'ZL', '5'), '10:00 – 15:00');
  assert.equal(label(hours, '', 'ZL', ''), '12:00 – 17:00');
  // the day of an inspection is the day in Malaysia: 24/12 17:30 UTC = 25/12 01:30
  assert.deepEqual(operationWindowOf(hours, { timestamp: '2026-12-24T17:30:00Z', route: 'ZL01', depot: 'ZL' }), window('14:00', '19:00'));
  assert.equal(exceptionsLabel(hours.depots.ZL), 'Fri, 1 date');
  assert.equal(exceptionsLabel(undefined), '');
});

test('hours: an operation through the night', () => {
  const night = window('20:00', '06:00');
  const phase = (time: string) => operationPhase(`2026-12-24T${time}:00+08:00`, night);
  assert.equal(phase('19:59'), 'Before operation');
  assert.equal(phase('20:00'), 'During operation');
  assert.equal(phase('02:00'), 'During operation');
  assert.equal(phase('06:00'), 'After operation');
  assert.equal(phase('12:59'), 'After operation');
  assert.equal(phase('13:00'), 'Before operation');
  assert.deepEqual(phaseHours(night).map((x) => x[1]), ['13:00 – 20:00', '20:00 – 06:00 (next day)', '06:00 – 13:00']);
  assert.deepEqual(phaseHours(window('08:00', '13:00')).map((x) => x[1]), ['until 08:00', '08:00 – 13:00', 'from 13:00']);
});

test('hours: a stored file from before, and what is not valid', () => {
  assert.deepEqual(cleanOperationHours({ beforeEnd: '07:30', afterStart: '13:30' }), { beforeEnd: '07:30', afterStart: '13:30', depots: {}, routes: {} });
  assert.deepEqual(cleanOperationHours(undefined), { beforeEnd: '08:00', afterStart: '13:00', depots: {}, routes: {} });
  assert.deepEqual(
    cleanOperationHours({ beforeEnd: 'x', depots: { zl: { dates: { '2026-02-30': window('08:00', '13:00'), '2026-12-02': window('9:00', '14:00'), '2026-12-01': window('08:00', '13:00') } }, ZM: { weekdays: { 7: window('08:00', '13:00') } } }, routes: 'no' }),
    { beforeEnd: '08:00', afterStart: '13:00', depots: { ZL: { dates: { '2026-12-01': window('08:00', '13:00'), '2026-12-02': window('09:00', '14:00') } } }, routes: {} },
  );
  assert.deepEqual(hoursProblems({}), []);
  assert.match(hoursProblems({ dates: { '2026-12-24': window('14:00', '') } })[0], /^24\/12\/2026: The end/);
  assert.match(hoursProblems({ weekdays: { 5: window('12:00', '12:00') } })[0], /^Fri: The operation starts and ends/);
  assert.match(hoursProblems({ dates: { '2026-13-01': window('08:00', '13:00') } })[0], /not a date/);
  assert.match(hoursProblems({ weekdays: { '': window('08:00', '13:00') } })[0], /not a weekday/);
  assert.match(hoursProblems(window('13:00', '08:00'))[0], /19 hours/);
});

test('hours: another start moves the end along', () => {
  const usual = window('12:00', '17:00');
  assert.deepEqual(withStart('14:00', undefined, usual), window('14:00', '19:00'));
  assert.deepEqual(withStart('14:00', window('10:00', '12:00'), usual), window('14:00', '16:00'));
  assert.deepEqual(withStart('22:00', undefined, usual), window('22:00', '03:00'));
  assert.deepEqual(withStart('', window('10:00', '12:00'), usual), window('', '12:00'));
  assert.deepEqual(withStart('09:30', window('', '12:00'), usual), window('09:30', '14:30'));
});

// ---------------------------------------------------------------- through the server

let srv: TestServer;
let admin = '';
const URL = '/api/operations/operation-window';
const get = async () => (await api(srv.base, 'GET', URL, { token: admin })).json.data;
const put = (body: any, token = admin) => api(srv.base, 'PUT', URL, { token, body });

before(async () => {
  srv = await startServer();
  admin = (await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
  for (const code of ['ZL', 'ZM']) {
    assert.equal((await api(srv.base, 'POST', '/api/operations/depots', { token: admin, body: { code, regionId: 'NORTHERN' } })).status, 200);
  }
  assert.equal((await api(srv.base, 'POST', '/api/operations/routes', { token: admin, body: { code: 'FZL', depotId: 'ZM' } })).status, 200);
});
after(() => srv.stop());

test('hours of a depot and a route: saved, kept in the file, in the audit log; what is wrong is refused', async () => {
  const ok = await put({ depot: 'zl', ...window('12:00', '17:00'), weekdays: { 5: window('10:00', '15:00') }, dates: { '2026-12-24': window('14:00', '19:00') } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal((await put({ route: 'FZL', ...window('20:00', '06:00') })).status, 200);
  const hours = await get();
  assert.deepEqual(Object.keys(hours.depots), ['ZL']);
  assert.deepEqual(hours.depots.ZL.dates, { '2026-12-24': window('14:00', '19:00') });
  assert.deepEqual(hours.routes, { FZL: window('20:00', '06:00') });
  assert.deepEqual([hours.beforeEnd, hours.afterStart], ['08:00', '13:00']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(srv.cwd, 'data', 'operation_window.json'), 'utf8')), hours);

  const unknown = await put({ depot: 'NOPE', ...window('12:00', '17:00') });
  assert.equal(unknown.status, 400);
  const wrong = await put({ depot: 'ZL', ...window('12:00', '17:00'), dates: { '2026-12-24': window('14:00', '') } });
  assert.equal(wrong.status, 400);
  assert.match(wrong.json.error, /24\/12\/2026/);
  assert.deepEqual(await get(), hours, 'a refused change must leave everything as it was');

  const logs = (await api(srv.base, 'GET', '/api/audit-logs', { token: admin })).json;
  const text = JSON.stringify(logs);
  assert.match(text, /Operation hours of depot ZL changed: every day 12:00 – 17:00, Fri 10:00 – 15:00, 1 date\(s\)/);
});

test('hours of all depots: a page from before only sends two times and keeps the exceptions; empty lists remove them', async () => {
  assert.equal((await put({ ...window('08:00', '13:00'), weekdays: { 0: window('09:00', '14:00') }, dates: { '2027-01-01': window('10:00', '12:00') } })).status, 200);
  assert.equal((await put(window('07:30', '13:30'))).status, 200);
  let hours = await get();
  assert.deepEqual([hours.beforeEnd, hours.afterStart, Object.keys(hours.weekdays), Object.keys(hours.dates)], ['07:30', '13:30', ['0'], ['2027-01-01']]);
  assert.ok(hours.depots.ZL && hours.routes.FZL, 'the hours of depots and routes stay');
  assert.equal((await put({ ...window('08:00', '13:00'), weekdays: {}, dates: {} })).status, 200);
  hours = await get();
  assert.deepEqual([hours.weekdays, hours.dates], [undefined, undefined]);
  assert.equal((await put({ weekdays: {}, dates: {} })).status, 400, 'all depots always need the two times');
});

test('hours go with a depot or route that gets another code, and away with a deleted one', async () => {
  assert.equal((await api(srv.base, 'PUT', '/api/operations/depots/ZL', { token: admin, body: { code: 'ZL2' } })).status, 200);
  assert.equal((await api(srv.base, 'PUT', '/api/operations/routes/FZL', { token: admin, body: { code: 'FZL2', depotId: 'ZM' } })).status, 200);
  let hours = await get();
  assert.deepEqual([Object.keys(hours.depots), Object.keys(hours.routes)], [['ZL2'], ['FZL2']]);
  // an edit that does not change the code leaves them alone
  await api(srv.base, 'PUT', '/api/operations/depots/ZL2', { token: admin, body: { code: 'ZL2', offDays: [5] } });
  assert.equal((await get()).depots.ZL2.beforeEnd, '12:00');
  await api(srv.base, 'DELETE', '/api/operations/routes/FZL2', { token: admin });
  await api(srv.base, 'DELETE', '/api/operations/depots/ZL2', { token: admin });
  hours = await get();
  assert.deepEqual([hours.depots, hours.routes], [{}, {}]);
});

test('hours: nothing set = the depot follows all depots again', async () => {
  await put({ depot: 'ZM', ...window('12:00', '17:00') });
  assert.ok((await get()).depots.ZM);
  assert.equal((await put({ depot: 'ZM', weekdays: {}, dates: {} })).status, 200);
  assert.deepEqual((await get()).depots, {});
});
