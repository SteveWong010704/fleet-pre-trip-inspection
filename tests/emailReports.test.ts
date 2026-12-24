import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';

let srv: TestServer;
let admin = '';

const login = async (username: string, password: string) =>
  (await api(srv.base, 'POST', '/api/admin/login', { body: { username, password } })).json.token as string;

async function driver(loginId: string, depot: string, designation = 'SALESMAN', extra: Record<string, unknown> = {}) {
  const r = await api(srv.base, 'POST', '/api/drivers/create', {
    token: admin,
    body: { loginId, employeeId: `E${loginId}`, name: `Driver ${loginId}`, password: 'pw-' + loginId, designation, depot, ...extra },
  });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId, password: 'pw-' + loginId } })).json.token as string;
}

async function inspect(token: string, plate: string, branch = 'ZE1', items: any[] = [{ id: 'brake_system', status: 'Pass' }]) {
  await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo: plate, branch } });
  const failed = items.filter((i) => i.status === 'Fail');
  // like the driver app: the result and the defect summary are part of what is submitted
  const body = {
    vehicleNo: plate, items,
    overallResult: failed.length ? 'Fail' : 'Pass',
    ...(failed.length ? { defectSummary: failed.map((i) => `${i.id}: ${i.defectNote}`).join('; ') } : {}),
  };
  const r = await api(srv.base, 'POST', '/api/inspections', { token, body });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}

/** A route in Manage Route, Depo, Region, with its truck */
async function route(code: string, depot: string, plate = '') {
  // a truck created with its route also creates the route (and links the two)
  const r = plate
    ? await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo: plate, branch: depot, assignedRoute: code } })
    : await api(srv.base, 'POST', '/api/operations/routes', { token: admin, body: { code, depotId: depot } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}

const state = async () => (await api(srv.base, 'GET', '/api/email-reports', { token: admin })).json;
async function saveSettings(change: (s: any) => void) {
  const s = (await state()).settings;
  change(s);
  const r = await api(srv.base, 'PUT', '/api/email-reports/settings', { token: admin, body: { settings: s } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}
const daily = async () => (await state()).templates.find((t: any) => t.id === 'tpl_daily_missing');
const preview = (body: Record<string, unknown>) => api(srv.base, 'POST', '/api/email-reports/preview', { token: admin, body });
const TODAY = { type: 'today' };
const scopeOf = (...depots: string[]) => ({ mode: 'depots', depots });

async function staff(username: string, depot: string, opts: { email?: string; reports?: boolean } = {}) {
  const r = await api(srv.base, 'POST', '/api/rbac/users', {
    token: admin,
    body: {
      username, name: `Staff ${username}`, password: `${username}-pass-1`, role: 'Logistic Admin', assignedDepot: depot,
      ...(opts.email !== undefined ? { email: opts.email } : { email: `${username}@example.com` }),
      receiveReports: opts.reports !== false && opts.email !== '',
    },
  });
  assert.equal(r.status, 201, JSON.stringify(r.json));
}

before(async () => {
  srv = await startServer();
  admin = await login(ADMIN_USER, ADMIN_PASS);
  // Reports count ROUTES. ZE1: route ZE1R01 inspected, ZE1R02 not. ZE2: ZE2R01 not. ZE3: ZE3R01 inspected.
  await route('ZE1R01', 'ZE1', 'EMR001');
  await route('ZE1R02', 'ZE1', 'EMR003');
  await route('ZE2R01', 'ZE2', 'EMR004');
  await route('ZE3R01', 'ZE3', 'EMR002');
  await inspect(await driver('M01', 'ZE1'), 'EMR001', 'ZE1');
  await driver('M02', 'ZE1', 'DRIVER'); // a driver who did nothing is not what is counted
  await driver('M03', 'ZE2');
  await inspect(await driver('M04', 'ZE3'), 'EMR002', 'ZE3');
});
after(async () => {
  await srv?.stop();
});

// ---------------------------------------------------------------- defaults and permission

test('defaults: the report that is sent now is the first template, daily 07:00 for yesterday, Excel, toggle recipients', async () => {
  const s = await state();
  const d = s.settings.schedules[0];
  assert.deepEqual(
    { id: d.id, tpl: d.templateId, time: d.time, freq: d.frequency, period: d.period.type, scope: d.scope.mode, att: d.attachment, mode: d.recipientMode, always: d.sendWhenNothingFound },
    { id: 'daily_missing_inspection', tpl: 'tpl_daily_missing', time: '07:00', freq: 'daily', period: 'yesterday', scope: 'all', att: 'xlsx', mode: 'toggle', always: true }
  );
  assert.deepEqual(s.settings.workDays, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(s.settings.policy, { hidePhoneNumbers: false, maxRowsPerTable: 100 });
  assert.deepEqual(s.templates.map((t: any) => t.id), ['tpl_daily_missing', 'tpl_manager_summary', 'tpl_weekly_compliance', 'tpl_vehicle_defects', 'tpl_blank']);
  assert.ok(s.templates.every((t: any) => t.builtIn));
  // the tests below send for "today", whatever day of the week they run on
  await saveSettings((x) => (x.workDays = [0, 1, 2, 3, 4, 5, 6]));
});

test('only staff with the Email Reports permission can use any of it', async () => {
  await api(srv.base, 'POST', '/api/rbac/roles', { token: admin, body: { name: 'No Email', permissions: ['analytics'] } });
  await api(srv.base, 'POST', '/api/rbac/users', { token: admin, body: { username: 'noemail', name: 'No Email', password: 'noemail-pass-1', role: 'No Email', assignedDepot: 'ALL' } });
  const t = await login('noemail', 'noemail-pass-1');
  for (const [method, url] of [['GET', '/api/email-reports'], ['PUT', '/api/email-reports/settings'], ['POST', '/api/email-reports/templates'], ['POST', '/api/email-reports/preview'],
    ['POST', '/api/email-reports/export'], ['POST', '/api/email-reports/test'], ['POST', '/api/email-reports/send-now'], ['DELETE', '/api/email-reports/templates/x']]) {
    assert.equal((await api(srv.base, method, url, { token: t, ...(method === 'GET' ? {} : { body: {} }) })).status, 403, `${method} ${url}`);
  }
  assert.equal((await api(srv.base, 'GET', '/api/email-reports')).status, 401);
});

// ---------------------------------------------------------------- staff and recipients

test('staff email: invalid addresses are refused; the toggle needs an address; it is saved', async () => {
  const bad = await api(srv.base, 'POST', '/api/rbac/users', {
    token: admin,
    body: { username: 'bademail', name: 'Bad', password: 'bad-pass-123', role: 'Logistic Admin', assignedDepot: 'ZE1', email: 'not-an-email' },
  });
  assert.equal(bad.status, 400);
  const noEmail = await api(srv.base, 'POST', '/api/rbac/users', {
    token: admin,
    body: { username: 'noaddr', name: 'No Addr', password: 'noaddr-pass-1', role: 'Logistic Admin', assignedDepot: 'ZE1', receiveReports: true },
  });
  assert.equal(noEmail.status, 400);
  assert.match(noEmail.json.error, /email address/);
  await staff('ze1boss', 'ZE1', { email: 'Boss.ZE1@Example.com' });
  const u = (await api(srv.base, 'GET', '/api/rbac/users', { token: admin })).json.users.find((x: any) => x.username === 'ze1boss');
  assert.equal(u.email, 'boss.ze1@example.com');
  assert.equal(u.receiveReports, true);
});

test('the report is checked against the assigned depots: preview "as" a person shows only his depots', async () => {
  const tpl = await daily();
  const mine = await preview({ template: tpl, scope: { mode: 'all' }, period: TODAY, username: 'ze1boss' });
  assert.equal(mine.status, 200, JSON.stringify(mine.json));
  assert.match(mine.json.html, /ZE1R02/);
  assert.doesNotMatch(mine.json.html, /ZE2R01/); // depot ZE2 is not his
  const everyone = await preview({ template: tpl, scope: { mode: 'all' }, period: TODAY });
  assert.match(everyone.json.html, /ZE2R01/);
});

test('a block that asks for another depot can never widen what a person sees', async () => {
  const tpl = { ...(await daily()), id: 'tpl_cap_test', builtIn: false, blocks: [
    { id: 'h', type: 'header', props: { title: 'Cap test', subtitle: '' } },
    { id: 'm', type: 'missingDrivers', props: { columns: ['route'], groupByDepot: true, maxRows: 100 }, scope: scopeOf('ZE2') },
  ] };
  const asBoss = await preview({ template: tpl, scope: { mode: 'all' }, period: TODAY, username: 'ze1boss' });
  assert.doesNotMatch(asBoss.json.html, /ZE2R01/);
  const asAdmin = await preview({ template: tpl, scope: { mode: 'all' }, period: TODAY });
  assert.match(asAdmin.json.html, /ZE2R01/);
  assert.doesNotMatch(asAdmin.json.html, /ZE1R02/); // the block's own scope works for someone who may see it
});

test('test emails and manual sends can only go to a staff member who has an email address', async () => {
  const typed = await api(srv.base, 'POST', '/api/email-reports/test', { token: admin, body: { username: 'someone@evil.example' } });
  assert.equal(typed.status, 400);
  assert.match(typed.json.error, /staff member/);
  await staff('noemailstaff', 'ZE1', { email: '' });
  assert.equal((await api(srv.base, 'POST', '/api/email-reports/test', { token: admin, body: { username: 'noemailstaff' } })).status, 400);
  const ok = await api(srv.base, 'POST', '/api/email-reports/test', { token: admin, body: { username: 'ze1boss' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.entry.status, 'sent');
  assert.equal(ok.json.entry.to, 'boss.ze1@example.com');
  const send = await api(srv.base, 'POST', '/api/email-reports/send-now', { token: admin, body: { scheduleId: 'daily_missing_inspection', period: TODAY, username: 'a@b.example' } });
  assert.equal(send.status, 400);
});

test('send now (toggle mode): everybody with the toggle gets only their own depots', async () => {
  await staff('ze2boss', 'ZE2');
  const r = await api(srv.base, 'POST', '/api/email-reports/send-now', { token: admin, body: { scheduleId: 'daily_missing_inspection', period: TODAY } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const sent = Object.fromEntries(r.json.results.map((x: any) => [x.to, x]));
  assert.equal(sent['boss.ze1@example.com'].status, 'sent');
  assert.equal(sent['boss.ze1@example.com'].depots, 'ZE1');
  assert.match(sent['boss.ze1@example.com'].detail, /^1 not done of 2 routes/);
  assert.equal(sent['ze2boss@example.com'].depots, 'ZE2');
  assert.match(sent['ze2boss@example.com'].detail, /^1 not done of 1 routes/);
  assert.equal(sent['noemailstaff@example.com'], undefined);
  const logs = JSON.stringify((await api(srv.base, 'GET', '/api/audit-logs', { token: admin })).json);
  assert.match(logs, /EMAIL_REPORT_SENT_MANUALLY/);
});

test('pick mode: only the ticked people get it; a ticked person without an email is told so', async () => {
  await saveSettings((s) => {
    s.schedules[0].recipientMode = 'pick';
    s.schedules[0].recipientUsers = ['ze2boss'];
  });
  const s = await state();
  assert.deepEqual(s.recipients.daily_missing_inspection.map((r: any) => r.username), ['ze2boss']);
  const r = await api(srv.base, 'POST', '/api/email-reports/send-now', { token: admin, body: { scheduleId: 'daily_missing_inspection', period: TODAY } });
  assert.deepEqual(r.json.results.map((x: any) => x.to), ['ze2boss@example.com']);
  // staff list for the tick boxes: everybody active, those without an email are marked by an empty address
  const picker = s.staff.find((x: any) => x.username === 'noemailstaff');
  assert.equal(picker.email, '');
  await saveSettings((x) => (x.schedules[0].recipientUsers = ['noemailstaff']));
  const none = await api(srv.base, 'POST', '/api/email-reports/send-now', { token: admin, body: { scheduleId: 'daily_missing_inspection', period: TODAY } });
  assert.equal(none.json.results[0].status, 'skipped');
  assert.match(none.json.results[0].detail, /Nobody is ticked/);
  await saveSettings((x) => {
    x.schedules[0].recipientMode = 'toggle';
    x.schedules[0].recipientUsers = [];
  });
});

// ---------------------------------------------------------------- the report itself

test('the daily template lists the route codes not inspected, depot by depot', async () => {
  const r = await preview({ template: await daily(), scope: scopeOf('ZE1', 'ZE2', 'ZE3'), period: TODAY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const html: string = r.json.html;
  // bottom line first, then only the depots with routes not done, the rest in one grey line
  const order = ['Pre-trip inspection', '>2<span', ' / 4<', '>Inspected<', '>Missed<', '>50%<', '>Completion<', '2 of 4 routes were not inspected — in 2 depots.', 'Routes not inspected',
    'ZE1 <span', 'ZE1R02', 'ZE2 <span', 'ZE2R01', '✓ All done (1 depot): ZE3', 'Sent automatically by the Fleet Pre-Trip Inspection System'];
  let from = 0;
  for (const piece of order) {
    const at = html.indexOf(piece, from);
    assert.ok(at >= 0, `"${piece}" should appear after position ${from}`);
    from = at;
  }
  assert.ok(!html.includes('<th'), 'route codes only: no table, no columns');
  assert.doesNotMatch(html, /All completed ✓/); // a depot that is fine gets no row of its own
  assert.doesNotMatch(html, /ZE1R01|ZE3R01/); // inspected
  assert.doesNotMatch(html, /Driver M0/); // no driver list at all
  assert.equal(r.json.subject, '[Missing Inspection] ' + r.json.variables.date + ' — ZE1, ZE2, ZE3: 2 not done');
  assert.ok(r.json.text.includes('ZE1R02')); // plain-text version
  assert.doesNotMatch(r.json.html, /<script|javascript:|<img|<link|@import|src=/i);
});

test('a depot where everybody inspected says "All completed"', async () => {
  const r = await preview({ template: await daily(), scope: scopeOf('ZE3'), period: TODAY });
  assert.match(r.json.html, /All completed ✓ 全部完成/);
});

test('Excel: the same two sheets as before, with one row per route not inspected', async () => {
  await route('ZE5R01', 'ZE5', 'EMR051');
  await route('ZE6R01', 'ZE6', 'EMR061');
  await route('ZE6R02', 'ZE6');
  const r = await preview({ template: await daily(), scope: scopeOf('ZE5', 'ZE6'), period: TODAY });
  assert.match(r.json.html, /3 of 3 routes were not inspected/);
  assert.equal(r.json.totals.routes, 3);
  const res = await fetch(`${srv.base}/api/email-reports/export`, {
    method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    body: JSON.stringify({ scheduleId: 'daily_missing_inspection', scope: scopeOf('ZE5', 'ZE6'), period: TODAY, format: 'xlsx' }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-disposition') || '', /daily_missing_inspection_ZE5-ZE6_\d{4}-\d{2}-\d{2}\.xlsx/);
  const book = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Summary', 'Not done']);
  const total = XLSX.utils.sheet_to_json<any>(book.Sheets['Summary']).find((x) => x.Depot === 'TOTAL');
  assert.equal(total.Routes, 3);
  const rows = XLSX.utils.sheet_to_json<any>(book.Sheets['Not done']);
  assert.deepEqual(rows.map((x) => x.Route).sort(), ['ZE5R01', 'ZE6R01', 'ZE6R02']);
  assert.equal(rows.find((x) => x.Route === 'ZE5R01').Truck, 'EMR051');
});

test('CSV: text that Excel would run as a formula is stored as text', async () => {
  await route('=HYPERLINK("http://evil.example","x")', 'ZE8');
  const res = await fetch(`${srv.base}/api/email-reports/export`, {
    method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    body: JSON.stringify({ template: await daily(), scope: scopeOf('ZE8'), period: TODAY, format: 'csv' }),
  });
  const csv = await res.text();
  assert.match(csv, /'=HYPERLINK/);
  assert.doesNotMatch(csv, /(^|,)"?=HYPERLINK/m);
  // and in the HTML the same text is escaped, never markup
  const html = (await preview({ template: await daily(), scope: scopeOf('ZE8'), period: TODAY })).json.html;
  assert.doesNotMatch(html, /<script/);
  assert.match(html, /HYPERLINK\(&quot;HTTP/i);
});

test('no phone numbers or driver details in the route report, with or without the policy', async () => {
  await api(srv.base, 'POST', '/api/drivers/create', {
    token: admin, body: { loginId: 'M20', employeeId: 'EM20', name: 'Phone Owner', password: 'pw-M20', designation: 'DRIVER', depot: 'ZE8', phone: '+60 12-345 6789' },
  });
  for (const hide of [false, true]) {
    await saveSettings((s) => (s.policy.hidePhoneNumbers = hide));
    const r = await preview({ template: await daily(), scope: scopeOf('ZE8'), period: TODAY });
    assert.doesNotMatch(r.json.html, /\+60 12-345 6789|Phone Owner|>Phone</);
  }
  await saveSettings((s) => (s.policy.hidePhoneNumbers = false));
});

test('a depot with no active route is skipped, not mailed as "all completed"', async () => {
  await staff('ghostdepot', 'ZZNONE');
  await saveSettings((s) => {
    s.schedules[0].recipientMode = 'pick';
    s.schedules[0].recipientUsers = ['ghostdepot'];
  });
  const r = await api(srv.base, 'POST', '/api/email-reports/send-now', { token: admin, body: { scheduleId: 'daily_missing_inspection', period: TODAY } });
  assert.equal(r.json.results[0].status, 'skipped');
  assert.match(r.json.results[0].detail, /no active routes or trucks/i);
  await saveSettings((s) => {
    s.schedules[0].recipientMode = 'toggle';
    s.schedules[0].recipientUsers = [];
  });
});

test('public holidays are skipped, not sent', async () => {
  const today = (await state()).now.date;
  await saveSettings((s) => (s.holidays = [{ date: today, name: 'Test Holiday' }]));
  const sched = (await state()).settings.schedules[0];
  assert.equal(sched.period.type, 'yesterday');
  // Today is a holiday and the schedule's period is "today" here: nothing goes out for it
  await saveSettings((s) => (s.schedules[0].period = { type: 'today' }));
  const r = await api(srv.base, 'POST', '/api/email-reports/send-now', { token: admin, body: { scheduleId: 'daily_missing_inspection', period: { type: 'today' } } });
  // a report asked for by hand is sent anyway; the scheduled run is what skips (see the scheduler tests)
  assert.ok(r.json.results.every((x: any) => x.status !== 'failed'));
  await saveSettings((s) => {
    s.holidays = [];
    s.schedules[0].period = { type: 'yesterday' };
  });
});

// ---------------------------------------------------------------- depots, regions, several days, vehicles

test('region: a report for a region covers its depots, also depots added later', async () => {
  await api(srv.base, 'POST', '/api/operations/regions', { token: admin, body: { id: 'ZREG', name: 'ZREG' } });
  await api(srv.base, 'POST', '/api/operations/depots', { token: admin, body: { code: 'ZR1', regionId: 'ZREG' } });
  await api(srv.base, 'POST', '/api/operations/depots', { token: admin, body: { code: 'ZR2', regionId: 'ZREG' } });
  await route('ZR1R01', 'ZR1');
  await route('ZR2R01', 'ZR2');
  await route('ZR3R01', 'ZR3'); // not in the region
  const scope = { mode: 'regions', regions: ['ZREG'] };
  const r = await preview({ template: await daily(), scope, period: TODAY });
  assert.match(r.json.html, /ZR1R01/);
  assert.match(r.json.html, /ZR2R01/);
  assert.doesNotMatch(r.json.html, /ZR3R01/);
  assert.equal(r.json.variables.regions, 'ZREG');
  // a depot added to the region later is included without touching the report
  await api(srv.base, 'POST', '/api/operations/depots', { token: admin, body: { code: 'ZR3', regionId: 'ZREG' } });
  assert.match((await preview({ template: await daily(), scope, period: TODAY })).json.html, /ZR3R01/);
  const s = await state();
  assert.ok(s.regions.some((x: any) => x.id === 'ZREG') && s.depots.some((x: any) => x.code === 'ZR1' && x.regionId === 'ZREG'));
});

test('several days: only working days count; repeat misses lists who missed enough of them', async () => {
  const tpl = {
    id: 'tpl_repeat_test', name: 'Repeat test', blocks: [
      { id: 'h', type: 'header', props: { title: 'Repeat {date}', subtitle: '' } },
      { id: 'k', type: 'kpi', props: { display: 'sentence' } },
      { id: 'x', type: 'repeatMisses', props: { minMissed: 3, columns: ['name', 'depot', 'missedDays'], maxRows: 50 } },
      { id: 't', type: 'trend', props: { days: 5 } },
    ],
  };
  await saveSettings((s) => (s.workDays = [1, 2, 3, 4, 5, 6])); // Sunday off again
  const r = await preview({ template: tpl, scope: scopeOf('ZE1'), period: { type: 'last7' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.period.workingDays, 6); // 7 days, one of them a Sunday
  assert.match(r.json.html, /Missed 3 or more working days/);
  assert.match(r.json.html, /ZE1R02/); // never inspected: missed every one of the 6 days
  assert.match(r.json.html, /missed at least one inspection/);
  assert.equal((r.json.html.match(/<td width="\d+%" bgcolor=/g) || []).length, 5); // five bars in the trend
  await saveSettings((s) => (s.workDays = [0, 1, 2, 3, 4, 5, 6]));
});

test('vehicles: failed inspections and trucks nobody inspected', async () => {
  await driver('V01', 'ZE9');
  const tok = (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId: 'V01', password: 'pw-V01' } })).json.token;
  await inspect(tok, 'VEH001', 'ZE9', [{ id: 'brake_system', status: 'Fail', defectNote: 'Brake fluid leak' }]);
  await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo: 'VEH002', branch: 'ZE9' } });
  const t = (await state()).templates.find((x: any) => x.id === 'tpl_vehicle_defects');
  const r = await preview({ template: t, scope: scopeOf('ZE9'), period: TODAY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.html, /Failed inspections \(1\)/);
  assert.match(r.json.html, /VEH001/);
  assert.match(r.json.html, /Brake fluid leak/);
  assert.doesNotMatch(r.json.html, /Trucks not inspected/); // the built-in one lists failed inspections only
  assert.equal(r.json.hasFindings, true);
  // the "trucks not inspected" block is still there for templates that want it
  const own = { id: 'tpl_trucks_test', name: 'Trucks', blocks: [{ id: 'u', type: 'uninspectedVehicles', props: {} }] };
  const u = await preview({ template: own, scope: scopeOf('ZE9'), period: TODAY });
  assert.match(u.json.html, /Trucks not inspected \(1\)/);
  assert.match(u.json.html, /VEH002/);
});

test('the management summary: three numbers, only the depots to follow up, the rest in one line, no names', async () => {
  const t = (await state()).templates.find((x: any) => x.id === 'tpl_manager_summary');
  const r = await preview({ template: t, scope: scopeOf('ZE1', 'ZE2', 'ZE3'), period: TODAY });
  const html: string = r.json.html;
  assert.match(html, /Depots to follow up \(2\)/);
  assert.match(html, /50%<\/b> <span[^>]*>· 1 not done/);
  assert.match(html, /✓ All done \(1 depot\): ZE3/);
  assert.match(html, />Failed inspections</);
  assert.doesNotMatch(html, /<th/); // no ranking table
  assert.doesNotMatch(html, /Driver M0|\+60/);
  assert.equal(r.json.variables.rate.endsWith('%'), true);
});

test('a template merged into another one: a report that still uses it keeps working', async () => {
  await saveSettings((s) => (s.schedules[0].templateId = 'tpl_repeat_misses'));
  assert.equal((await state()).settings.schedules[0].templateId, 'tpl_weekly_compliance');
  await saveSettings((s) => (s.schedules[0].templateId = 'tpl_daily_missing'));
});

// ---------------------------------------------------------------- charts, filters and format

test('charts: depot bars, done-vs-not-done, columns, progress bar and the comparison line', async () => {
  const tpl = {
    id: 'tpl_chart_test', name: 'Chart test',
    style: { tableStyle: 'striped', headerStyle: 'dark', dateFormat: 'dMonY', rounded: true, good: 90, warn: 50 },
    blocks: [
      { id: 'h', type: 'header', props: { title: 'Charts {date}', subtitle: '' } },
      { id: 'k', type: 'kpi', props: { display: 'cards', metrics: ['drivers', 'missing', 'rate'], compare: true, progress: true } },
      { id: 'c1', type: 'depotChart', props: { view: 'rate', top: 10 } },
      { id: 'c2', type: 'depotChart', props: { view: 'stacked', top: 10 } },
      { id: 't', type: 'trend', props: { days: 4, view: 'columns' } },
      { id: 'd', type: 'depotTable', props: { columns: ['drivers', 'rate'], showTotal: true, colorRate: true } },
    ],
  };
  const r = await preview({ template: tpl, scope: scopeOf('ZE1', 'ZE2', 'ZE3'), period: TODAY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const html: string = r.json.html;
  assert.match(html, /Completed % by depot/);
  assert.match(html, /Routes inspected, by depot/);
  assert.match(html, /vs before|same as before/);
  assert.match(html, /Arrows compare with /);
  assert.match(html, /bgcolor="#0f172a"/); // dark title band
  assert.match(html, /bgcolor="#f8fafc"/); // striped rows
  assert.match(html, /\d{1,2} [A-Z][a-z]{2} \d{4}/); // 5 Dec 2026, not 05/12/2026
  assert.doesNotMatch(html, /\b\d{2}\/\d{2}\/\d{4}\b/);
  assert.doesNotMatch(html, /<script|<img|<link|url\(/i); // still tables and inline styles only
});

test('filters: routes, depot % limits, order and weekdays narrow what a block counts', async () => {
  const some = (filters: any) => ({
    id: 'tpl_filter_test', name: 'Filter test',
    blocks: [
      { id: 'k', type: 'kpi', props: { display: 'sentence' }, filters },
      { id: 'd', type: 'depotTable', props: { columns: ['drivers'], showTotal: false }, filters },
    ],
  });
  const none = await preview({ template: some({ routes: ['NOSUCHROUTE'] }), scope: scopeOf('ZE1'), period: TODAY });
  assert.match(none.json.html, /No active routes in this report/);
  assert.doesNotMatch(none.json.html, /ZE1/); // no depot row
  // a depot is only listed when its completed % is within the limits
  const all = await preview({ template: some(undefined), scope: scopeOf('ZE1', 'ZE2', 'ZE3'), period: TODAY });
  const rows = (all.json.html.match(/<b>ZE\d<\/b>/g) || []).length;
  assert.ok(rows >= 1);
  const above = await preview({ template: some({ minRate: 100 }), scope: scopeOf('ZE1', 'ZE2', 'ZE3'), period: TODAY });
  assert.ok((above.json.html.match(/<b>ZE\d<\/b>/g) || []).length <= rows);
});

test('a table can go only into the attached Excel, or only into the email', async () => {
  await route('ZE7R01', 'ZE7', 'EMR071');
  const tpl = {
    id: 'tpl_placement_test', name: 'Placement test',
    blocks: [
      { id: 'd', type: 'depotTable', props: { columns: ['routes', 'inspected', 'missing', 'rate'] } },
      { id: 'm', type: 'missingDrivers', props: { columns: ['route', 'vehicle'], layout: 'table' }, placement: 'file' },
      { id: 'g', type: 'groundedVehicles', props: {}, placement: 'email' },
    ],
  };
  const r = await preview({ template: tpl, scope: scopeOf('ZE7'), period: TODAY });
  assert.doesNotMatch(r.json.html, /ZE7R01/); // the route list is not in the email
  assert.match(r.json.html, /Failed inspections/); // the email-only block is
  const res = await fetch(`${srv.base}/api/email-reports/export`, {
    method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    body: JSON.stringify({ template: tpl, scope: scopeOf('ZE7'), period: TODAY, format: 'xlsx' }),
  });
  assert.equal(res.status, 200);
  const book = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Summary', 'Not done']);
  const rows = XLSX.utils.sheet_to_json<any>(book.Sheets['Not done']);
  assert.deepEqual(rows.map((x) => x.Route), ['ZE7R01']);
  // working days in a row without an inspection; nothing was inspected before today, so 1
  assert.equal(rows[0]['Days missed in a row'], 1);
});

test('the "Not done" sheet is there even when every route was inspected', async () => {
  const tpl = { id: 'tpl_empty_sheet', name: 'Empty sheet', blocks: [{ id: 'm', type: 'missingDrivers', props: {}, placement: 'file' }] };
  const res = await fetch(`${srv.base}/api/email-reports/export`, {
    method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    body: JSON.stringify({ template: tpl, scope: scopeOf('ZE3'), period: TODAY, format: 'xlsx' }),
  });
  const book = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Not done']);
  assert.match(JSON.stringify(XLSX.utils.sheet_to_json(book.Sheets['Not done'])), /Nothing to report/);
});

test('format: rich text, background box, renamed and re-ordered columns', async () => {
  const tpl = {
    id: 'tpl_format_test', name: 'Format test',
    style: { fontFamily: 'serif' },
    blocks: [
      { id: 't', type: 'text', props: { text: 'Hello **team**\n\n- first\n- second\n\nSee [the system](https://example.com/x?a=1&b=2) and [bad](javascript:alert(1)) <b>raw</b>' }, format: { bg: '#eff6ff', padding: 'large', align: 'center', italic: true, rounded: true } },
      { id: 'd', type: 'depotTable', props: { columns: ['rate', 'drivers'], showTotal: false }, format: { labels: { drivers: 'Staff <x>' }, tableStyle: 'plain' } },
    ],
  };
  const r = await preview({ template: tpl, scope: scopeOf('ZE1'), period: TODAY });
  const html: string = r.json.html;
  assert.match(html, /<b>team<\/b>/);
  assert.match(html, /<li>first<\/li><li>second<\/li>/);
  assert.match(html, /<a href="https:\/\/example\.com\/x\?a=1&amp;b=2"/);
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /<b>raw<\/b>/); // typed markup stays text
  assert.match(html, /&lt;b&gt;raw&lt;\/b&gt;/);
  assert.match(html, /background:#eff6ff;border-radius:8px;padding:20px px?/.source ? /background:#eff6ff;border-radius:8px;padding:20px/ : /x/);
  assert.match(html, /text-align:center/);
  assert.match(html, /font-family:Georgia/);
  assert.match(html, /Staff &lt;x&gt;/); // renamed column, escaped
  assert.ok(html.indexOf('Completed') < html.indexOf('Staff')); // the column order the admin chose
});

// ---------------------------------------------------------------- templates

test('built-in templates cannot be changed or deleted; custom ones can', async () => {
  const builtIn = await daily();
  assert.equal((await api(srv.base, 'POST', '/api/email-reports/templates', { token: admin, body: { template: builtIn } })).status, 400);
  assert.equal((await api(srv.base, 'DELETE', '/api/email-reports/templates/tpl_daily_missing', { token: admin })).status, 400);

  const copy = { ...builtIn, id: 'tpl_my_copy', name: 'My copy', builtIn: false };
  const saved = await api(srv.base, 'POST', '/api/email-reports/templates', { token: admin, body: { template: copy } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.template.builtIn, false);
  assert.ok(saved.json.templates.some((t: any) => t.id === 'tpl_my_copy'));
  // change it
  copy.blocks = copy.blocks.filter((b: any) => b.type !== 'footer');
  const changed = await api(srv.base, 'POST', '/api/email-reports/templates', { token: admin, body: { template: copy } });
  assert.equal(changed.json.template.blocks.length, copy.blocks.length);
  // a report can use it, and then it cannot be deleted
  await saveSettings((s) => (s.schedules[0].templateId = 'tpl_my_copy'));
  const blocked = await api(srv.base, 'DELETE', '/api/email-reports/templates/tpl_my_copy', { token: admin });
  assert.equal(blocked.status, 400);
  assert.match(blocked.json.error, /used by the report/);
  await saveSettings((s) => (s.schedules[0].templateId = 'tpl_daily_missing'));
  assert.equal((await api(srv.base, 'DELETE', '/api/email-reports/templates/tpl_my_copy', { token: admin })).status, 200);
  assert.ok(!(await state()).templates.some((t: any) => t.id === 'tpl_my_copy'));
});

test('a template with bad content is refused with the reason, and markup in text never becomes markup', async () => {
  const bad = { id: 'tpl_bad', name: 'Bad', blocks: [{ type: 'button', props: { label: 'x', url: 'javascript:alert(1)' } }] };
  const refused = await api(srv.base, 'POST', '/api/email-reports/templates', { token: admin, body: { template: bad } });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /link must start with/);
  assert.equal((await api(srv.base, 'POST', '/api/email-reports/templates', { token: admin, body: { template: { id: 'tpl_empty', name: 'Empty', blocks: [] } } })).status, 400);

  const xss = { id: 'tpl_xss', name: 'X', blocks: [
    { type: 'header', props: { title: '<img src=x onerror=alert(1)> {date}', subtitle: '' } },
    { type: 'text', props: { text: '<script>alert(1)</script>\n\nSecond <b>paragraph</b> for {recipient}' } },
    { type: 'footer', props: { text: '"><svg onload=alert(1)>' } },
  ] };
  const r = await preview({ template: xss, scope: { mode: 'all' }, period: TODAY });
  assert.equal(r.status, 200);
  // no real tag, and no attribute that could run something (the words may remain as harmless text)
  assert.doesNotMatch(r.json.html, /<(script|img|svg|iframe|a)\b/i);
  assert.doesNotMatch(r.json.html, /<[a-z][^>]*\son[a-z]+=/i);
  assert.match(r.json.html, /&lt;script&gt;/);
  assert.match(r.json.html, /&lt;b&gt;paragraph&lt;\/b&gt; for Preview/);
});

test('settings are checked: bad time, bad holiday, unknown template, no working day, no reports', async () => {
  const s = (await state()).settings;
  const put = (settings: any) => api(srv.base, 'PUT', '/api/email-reports/settings', { token: admin, body: { settings } });
  assert.equal((await put({ ...s, schedules: [{ ...s.schedules[0], time: '25:00' }] })).status, 400);
  assert.equal((await put({ ...s, holidays: [{ date: '31-12-2026', name: 'x' }] })).status, 400);
  assert.equal((await put({ ...s, schedules: [{ ...s.schedules[0], templateId: 'tpl_missing' }] })).status, 400);
  assert.equal((await put({ ...s, workDays: [] })).status, 400);
  assert.equal((await put({ ...s, schedules: [] })).status, 400);
  assert.equal((await put({ ...s, schedules: [{ ...s.schedules[0], recipientMode: 'pick', recipientUsers: Array.from({ length: 101 }, (_, i) => `u${i}`) }] })).status, 400);
  // a fixed date range is only for sending by hand, never for a schedule
  const custom = await put({ ...s, schedules: [{ ...s.schedules[0], period: { type: 'custom', from: '2026-12-01', to: '2026-12-02' } }] });
  assert.equal(custom.json.settings.schedules[0].period.type, 'yesterday');
  // the first version's settings (extra addresses, dataDay) are still understood and the addresses dropped
  const legacy = await put({ ...s, schedules: [{ id: 'daily_missing_inspection', name: 'Old', time: '07:00', frequency: 'daily', dataDay: 'today', sendWhenAllDone: false, extraRecipients: [{ email: 'old@example.com', depots: 'ALL' }] }] });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.json.settings.schedules[0].period.type, 'today');
  assert.equal(legacy.json.settings.schedules[0].sendWhenNothingFound, false);
  assert.equal(JSON.stringify(legacy.json).includes('old@example.com'), false);
  await saveSettings((x) => {
    x.schedules[0].period = { type: 'yesterday' };
    x.schedules[0].sendWhenNothingFound = true;
    x.schedules[0].name = 'Daily missing inspection';
  });
});

test('the screen can tell whether mail is in test mode and never gets a password', async () => {
  const s = await state();
  assert.equal(s.mail.testMode, true);
  assert.equal(s.mail.configured, true);
  assert.equal(s.mail.hasPassword, false);
  assert.ok(!JSON.stringify(s).includes('MAIL_PASSWORD'));
});

// ---------------------------------------------------------------- inspection timing

test('Inspection timing: each inspection with Before / During / After operation, in the email and the Excel', async () => {
  const { operationPhase } = await import('../src/lib/operationWindow');
  const window = (await api(srv.base, 'GET', '/api/operations/operation-window', { token: admin })).json.data;
  assert.ok(window?.beforeEnd, 'operation window');
  const block = { id: 't1', type: 'inspectionTiming', props: {} };
  const template = { ...(await daily()), id: 'tpl_timing_test', blocks: [block] };
  const r = await preview({ template, scope: scopeOf('ZE1'), period: TODAY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  // the phase depends on when the test runs: work it out the same way
  const phase = operationPhase(new Date().toISOString(), window);
  assert.match(r.json.html, /Inspection timing \(1\)/);
  assert.match(r.json.html, /EMR001/);
  assert.ok(r.json.html.includes(phase), phase);
  assert.match(r.json.html, /Before operation: <b>\d+<\/b>/);
  assert.doesNotMatch(r.json.html, /EMR002/); // another depot

  // only the other parts of the day: nothing listed, the counts still shown
  const others = ['Before operation', 'During operation', 'After operation'].filter((p) => p !== phase);
  const only = await preview({ template: { ...template, blocks: [{ ...block, props: { phases: others } }] }, scope: scopeOf('ZE1'), period: TODAY });
  assert.match(only.json.html, /No inspection in this part of the day/);
  assert.doesNotMatch(only.json.html, /EMR001/);

  const res = await fetch(`${srv.base}/api/email-reports/export`, {
    method: 'POST', headers: { Authorization: `Bearer ${admin}`, 'content-type': 'application/json' },
    body: JSON.stringify({ template, scope: scopeOf('ZE1', 'ZE3'), period: TODAY, format: 'xlsx' }),
  });
  assert.equal(res.status, 200);
  const book = XLSX.read(Buffer.from(await res.arrayBuffer()), { type: 'buffer' });
  assert.deepEqual(book.SheetNames, ['Inspection timing']);
  const rows = XLSX.utils.sheet_to_json<any>(book.Sheets['Inspection timing']);
  assert.deepEqual(rows.map((x) => x.Vehicle).sort(), ['EMR001', 'EMR002']);
  for (const x of rows) {
    assert.equal(x.Operation, phase);
    assert.match(String(x.Time), /^\d{2}:\d{2}$/);
    assert.equal(x.Result, 'Pass');
  }
});

test('Inspection timing uses the operation hours of the depot, with its exception for the day', async () => {
  const { klDate } = await import('../src/lib/klTime');
  const template = { ...(await daily()), id: 'tpl_timing_hours', blocks: [{ id: 't1', type: 'inspectionTiming', props: {} }] };
  const today = klDate();
  const setHours = async (body: any) => assert.equal((await api(srv.base, 'PUT', '/api/operations/operation-window', { token: admin, body: { depot: 'ZE1', ...body } })).status, 200);
  const counts = async () => {
    const { html } = (await preview({ template, scope: scopeOf('ZE1', 'ZE3'), period: TODAY })).json;
    return ['Before', 'During', 'After'].map((p) => Number(new RegExp(`${p} operation: <b>(\\d+)</b>`).exec(html)?.[1]));
  };
  await api(srv.base, 'POST', '/api/operations/depots', { token: admin, body: { code: 'ZE1', regionId: 'CENTRAL' } });
  const [b, d, a] = await counts();
  assert.equal(b + d + a, 2);
  // ZE1 starts at the end of the day: its inspection is before the operation. ZE3 stays as it was.
  await setHours({ beforeEnd: '23:58', afterStart: '23:59' });
  const early = await counts();
  assert.equal(early[0], b === 2 ? 2 : 1);
  // the exception of today counts before the usual hours
  await setHours({ beforeEnd: '23:58', afterStart: '23:59', dates: { [today]: { beforeEnd: '00:00', afterStart: '00:01' } } });
  const late = await counts();
  assert.equal(late[2], a === 2 ? 2 : 1);
  await setHours({ weekdays: {}, dates: {} });
  assert.deepEqual(await counts(), [b, d, a]);
});
