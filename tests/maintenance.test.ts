import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import {
  defaultSetup, slotsFor, bookingEnd, fits, startSteps, finishStep, rolesOfUser, missingApprovals,
  dueFor, addMonths, cleanJobType, stockLevels, averageCost,
} from '../src/lib/maintenanceModel';

// ---------------------------------------------------------------- pure rules

test('outlet slots skip lunch, count bays, and a booking spans the break', () => {
  const o = defaultSetup().outlets[0]; // 08:00-17:00, lunch 13-14, 60 min, 3 bays
  const date = '2026-12-15'; // Tuesday
  const empty = slotsFor(o, date, []);
  assert.equal(empty.length, 8);
  assert.ok(!empty.some((s) => s.start.endsWith('13:00')));
  assert.equal(bookingEnd(o, `${date}T12:00`, 120), `${date}T15:00`); // 12-13 then 14-15
  const busy = [{ start: `${date}T09:00`, end: `${date}T11:00` }, { start: `${date}T09:00`, end: `${date}T10:00` }, { start: `${date}T09:00`, end: `${date}T10:00` }];
  const slots = slotsFor(o, date, busy);
  assert.equal(slots.find((s) => s.start.endsWith('09:00'))!.free, 0);
  assert.equal(slots.find((s) => s.start.endsWith('10:00'))!.free, 2);
  assert.equal(fits(o, `${date}T09:00`, `${date}T10:00`, busy), false);
  assert.equal(fits(o, `${date}T10:00`, `${date}T12:00`, busy), true);
  assert.deepEqual(slotsFor(o, '2026-12-13', []), []); // Sunday closed
  assert.deepEqual(slotsFor(o, date, [], (d) => d === date), []); // public holiday
});

test('a failed step restarts from step 1 or repeats itself', () => {
  const t = defaultSetup().jobTypes.find((x) => x.id === 'puspakom')!;
  let s = startSteps(t.steps);
  s = finishStep(s, undefined, 'tech', 't1'); // pre-check done
  assert.equal(s[1].status, 'active');
  s = finishStep(s, 'Fail', 'tech', 't2'); // SKS fail -> restart
  assert.equal(s[0].status, 'active');
  assert.equal(s[1].status, 'waiting');
  assert.equal(s[1].rounds, 1);
  for (let i = 0; i < 8; i++) s = finishStep(s, s.find((x) => x.status === 'active')!.hasResult ? 'Pass' : undefined, 'tech', 't');
  const pus = s[8];
  assert.equal(pus.status, 'active');
  s = finishStep(s, 'Fail', 'tech', 't3'); // Puspakom fail -> same step again
  assert.equal(s[8].status, 'active');
  s = finishStep(s, 'Pass', 'tech', 't4');
  assert.ok(s.every((x) => x.status === 'done'));
});

test('approvers: members, a dated delegate, and all roles needed', () => {
  const roles = [{ id: 'coo', name: 'COO', members: ['boss'], delegate: { username: 'deputy', from: '2026-12-01', to: '2026-12-10' } }];
  assert.deepEqual(rolesOfUser(roles, 'BOSS', '2026-12-20'), [{ roleId: 'coo', delegate: false }]);
  assert.deepEqual(rolesOfUser(roles, 'deputy', '2026-12-05'), [{ roleId: 'coo', delegate: true }]);
  assert.deepEqual(rolesOfUser(roles, 'deputy', '2026-12-11'), []);
  assert.deepEqual(missingApprovals(['engineer_head', 'coo'], [{ role: 'coo', by: 'b', byName: 'B', at: '', decision: 'approved' }]), ['engineer_head']);
});

test('service due by KM or date, whichever first; Puspakom by date', () => {
  const st = defaultSetup().settings;
  const s = { plate: 'X', nextServiceKm: 50000, nextServiceDate: '2027-06-01', puspakomDue: '2027-01-05' };
  const due = dueFor(s, 49200, '2026-12-14', st);
  assert.deepEqual(due.map((d) => d.kind), ['service', 'puspakom']);
  assert.equal(due[0].kmLeft, 800);
  assert.equal(dueFor({ ...s, puspakomDue: '2027-06-01' }, 40000, '2026-12-14', st).length, 0);
  assert.equal(addMonths('2026-08-31', 6), '2027-02-28');
});

test('job type checks and stock cost averaging', () => {
  assert.throws(() => cleanJobType({ name: 'X', steps: [] }), /at least one step/);
  assert.throws(() => cleanJobType({ name: 'X', steps: [{ name: 'Sign', kind: 'approval' }] }), /choose who signs/);
  const mv = [
    { id: '1', at: '', by: '', partId: 'P', outletId: 'O', qty: 10, kind: 'in' as const, unitCost: 10 },
    { id: '2', at: '', by: '', partId: 'P', outletId: 'O', qty: 10, kind: 'in' as const, unitCost: 20 },
    { id: '3', at: '', by: '', partId: 'P', outletId: 'O', qty: -5, kind: 'issue' as const, unitCost: 15 },
  ];
  assert.equal(stockLevels(mv).get('O|P'), 15);
  assert.equal(averageCost(mv, 'O', 'P', 0), 15);
});

// ---------------------------------------------------------------- the whole flow on the real server

let srv: TestServer;
let admin = '';
const call = (method: string, path: string, body?: unknown, token = admin) => api(srv.base, method, `/api/maintenance${path}`, { token, body });
const ok = async (method: string, path: string, body?: unknown, token = admin) => {
  const r = await call(method, path, body, token);
  assert.equal(r.status, 200, `${method} ${path}: ${JSON.stringify(r.json)}`);
  return r.json.data;
};
const login = async (username: string, password: string) =>
  (await api(srv.base, 'POST', '/api/admin/login', { body: { username, password } })).json.token as string;

async function staff(username: string, role: string, permissions: string[]) {
  const roles = (await api(srv.base, 'GET', '/api/rbac/roles', { token: admin })).json;
  const list = roles.roles || roles.data || roles;
  if (!list.some((r: any) => r.name === role)) {
    const r = await api(srv.base, 'POST', '/api/rbac/roles', { token: admin, body: { name: role, permissions } });
    assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.json));
  }
  const u = await api(srv.base, 'POST', '/api/rbac/users', { token: admin, body: { username, name: `User ${username}`, password: `${username}-pass-1`, role, assignedDepot: 'ALL', email: `${username}@example.com` } });
  assert.equal(u.status, 201, JSON.stringify(u.json));
  return login(username, `${username}-pass-1`);
}

async function lorry(plate: string, depot = 'MT1') {
  const r = await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo: plate, branch: depot, model: 'Hino 300' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}

async function vehicleStatus(plate: string) {
  const r = await api(srv.base, 'GET', `/api/vehicles/${plate}`, { token: admin });
  return r.json.vehicle.currentStatus as string;
}

const nextWorkday = () => {
  let d = new Date(Date.now() + 8 * 3600_000 + 86400_000);
  while (d.getUTCDay() === 0) d = new Date(d.getTime() + 86400_000);
  return d.toISOString().slice(0, 10);
};

let coo = '', engineer = '', tech = '', clerk = '';

before(async () => {
  srv = await startServer();
  admin = await login(ADMIN_USER, ADMIN_PASS);
  coo = await staff('mcoo', 'Maint COO', ['maintenance']);
  engineer = await staff('meng', 'Maint Engineer', ['maintenance']);
  tech = await staff('mtech', 'Maint Technician', ['maintenance_tech']);
  clerk = await staff('mclerk', 'Fleet Viewer', ['fleet']);
  // Approver roles: who signs
  await ok('PUT', '/setup/approverRoles/coo', { name: 'COO', members: ['mcoo'] });
  await ok('PUT', '/setup/approverRoles/engineer_head', { name: 'Engineer Head', members: ['meng'] });
  // Opening stock at Central
  await ok('POST', '/stock-in', { partId: 'P-OIL-ENGINE', outletId: 'CENTRAL', qty: 100, unitCost: 20 });
  await ok('POST', '/stock-in', { partId: 'P-FLT-OIL', outletId: 'CENTRAL', qty: 10, unitCost: 30 });
  await ok('POST', '/stock-in', { partId: 'P-BULB-H4', outletId: 'CENTRAL', qty: 4, unitCost: 12 });
});

after(async () => { await srv?.stop(); });

test('no access without a maintenance permission', async () => {
  const r = await call('GET', '/jobs', undefined, clerk);
  assert.equal(r.status, 403);
  const r2 = await call('POST', '/setup/outlets', { name: 'X' }, tech);
  assert.equal(r2.status, 403); // technicians cannot change setup
});

test('scheduled service: no approval, booking, parts from stock, lorry held, then released', async () => {
  await lorry('MSV1001');
  const job = await ok('POST', '/jobs', { plate: 'MSV1001', jobTypeId: 'scheduled', problem: 'Oil service' });
  assert.equal(job.status, 'approved'); // scheduled maintenance needs no COO
  assert.match(job.no, /^WO-\d{4}-\d{4}$/);
  const day = nextWorkday();
  const slots = await ok('GET', `/outlets/CENTRAL/slots?date=${day}`);
  assert.ok(slots.slots.length > 0);
  const booked = await ok('POST', `/jobs/${job.id}/book`, { start: `${day}T08:00` });
  assert.equal(booked.status, 'booked');
  assert.equal(booked.booking.end, `${day}T10:00`);

  const started = await ok('POST', `/jobs/${job.id}/check-in`, {}, tech);
  assert.equal(started.status, 'in_progress');
  assert.equal(await vehicleStatus('MSV1001'), 'Grounded'); // in the workshop

  const withOil = await ok('POST', `/jobs/${job.id}/parts`, { partId: 'P-OIL-ENGINE', qty: 6.5 }, tech);
  assert.equal(withOil.parts[0].unitCost, 20);
  await ok('POST', `/jobs/${job.id}/parts`, { partId: 'P-FLT-OIL', qty: 1 }, tech);
  const tooMuch = await call('POST', `/jobs/${job.id}/parts`, { partId: 'P-FLT-OIL', qty: 50 }, tech);
  assert.equal(tooMuch.status, 409); // not enough stock
  const inv = await ok('GET', '/inventory?outletId=CENTRAL');
  assert.equal(inv.find((r: any) => r.partId === 'P-OIL-ENGINE').qty, 93.5);

  const step = started.steps[0];
  await ok('POST', `/jobs/${job.id}/steps/${step.id}/complete`, { notes: 'Done' }, tech);
  const noWork = await call('POST', `/jobs/${job.id}/complete`, {}, tech);
  assert.equal(noWork.status, 400); // must write the work performed
  const done = await ok('POST', `/jobs/${job.id}/complete`, { workPerformed: 'Engine oil and filter changed', odometerKm: 50000 }, tech);
  assert.equal(done.status, 'completed');
  assert.equal(done.cost.parts, 6.5 * 20 + 30);
  assert.equal(done.nextServiceKm, 60000);
  assert.ok(done.nextServiceDate);
  assert.equal(await vehicleStatus('MSV1001'), 'Pending Inspection'); // a driver check makes it Ready

  const hist = await ok('GET', '/vehicles/MSV1001/history');
  assert.equal(hist.jobs.length, 1);
  assert.equal(hist.totals.total, 160);
  assert.equal(hist.schedule.nextServiceKm, 60000);
});

test('repair: only the COO can approve; a rejection needs a reason and frees the defect', async () => {
  await lorry('MRP2002');
  const issue = await ok('POST', '/issues', { plate: 'MRP2002', item: 'Head lamp', note: 'Left lamp not working' });
  const job = await ok('POST', '/jobs', { plate: 'MRP2002', jobTypeId: 'repair', issueIds: [issue.id] });
  assert.equal(job.status, 'pending_approval');
  assert.match(job.waitingFor, /COO/);
  assert.equal((await call('POST', `/jobs/${job.id}/check-in`, {}, tech)).status, 400); // not before approval
  assert.equal((await call('POST', `/jobs/${job.id}/sign`, { decision: 'approved' }, engineer)).status, 403);
  assert.equal((await call('POST', `/jobs/${job.id}/sign`, { decision: 'approved' })).status, 403); // Global Admin is not the COO
  const pending = await ok('GET', '/approvals', undefined, coo);
  assert.ok(pending.some((j: any) => j.id === job.id));
  assert.equal((await call('POST', `/jobs/${job.id}/sign`, { decision: 'rejected' }, coo)).status, 400);
  const rejected = await ok('POST', `/jobs/${job.id}/sign`, { decision: 'rejected', note: 'Send to the dealer instead' }, coo);
  assert.equal(rejected.status, 'rejected');
  const issues = await ok('GET', '/issues?plate=MRP2002');
  assert.equal(issues[0].status, 'open'); // back in triage

  // Even a bulb needs the COO: approve, walk in without booking, fix, finish
  const job2 = await ok('POST', '/jobs', { plate: 'MRP2002', jobTypeId: 'repair', issueIds: [issue.id] });
  const approved = await ok('POST', `/jobs/${job2.id}/sign`, { decision: 'approved' }, coo);
  assert.equal(approved.status, 'approved');
  await ok('POST', `/jobs/${job2.id}/check-in`, {}, tech);
  await ok('POST', `/jobs/${job2.id}/parts`, { partId: 'P-BULB-H4', qty: 1 }, tech);
  await ok('POST', `/jobs/${job2.id}/steps/repair/complete`, {}, tech);
  const done = await ok('POST', `/jobs/${job2.id}/complete`, { workPerformed: 'Bulb replaced' }, tech);
  assert.equal(done.issues[0].status, 'resolved');
});

test('Pre-Puspakom: SKS fail restarts, lorry moves, Engineer Head + COO sign, alignment, Puspakom', async () => {
  await lorry('MPK3003');
  const job = await ok('POST', '/jobs', { plate: 'MPK3003', jobTypeId: 'puspakom', problem: 'Puspakom due' });
  assert.equal(job.status, 'approved');
  let j = await ok('POST', `/jobs/${job.id}/check-in`, {}, tech);
  const done = (stepId: string, body: any = {}) => ok('POST', `/jobs/${job.id}/steps/${stepId}/complete`, body, tech);

  j = await done('precheck', { checked: ['Head lamps (high / low)'] });
  assert.equal((await call('POST', `/jobs/${job.id}/steps/sks/complete`, {}, tech)).status, 400); // Pass or Fail?
  assert.equal((await call('POST', `/jobs/${job.id}/steps/sks/complete`, { result: 'Fail' }, tech)).status, 400); // what failed?
  j = await done('sks', { result: 'Fail', notes: 'Brake lamp dim' });
  assert.equal(j.steps[0].status, 'active'); // back to the HQ pre-check
  j = await done('precheck');
  j = await done('sks', { result: 'Pass' });
  j = await done('sks_return');
  j = await done('to_metromax');
  j = await done('metromax_check', { notes: '2 front tyres worn' });
  assert.equal(j.steps[5].kind, 'approval');
  assert.match(j.waitingFor, /Engineer Head \+ COO/);
  assert.equal((await call('POST', `/jobs/${job.id}/steps/signoff/complete`, {}, tech)).status, 400); // signers only
  j = await ok('POST', `/jobs/${job.id}/sign`, { decision: 'approved' }, engineer);
  assert.equal(j.steps[5].status, 'active'); // still waiting for the COO
  j = await ok('POST', `/jobs/${job.id}/sign`, { decision: 'approved', note: 'OK' }, coo);
  assert.equal(j.steps[6].status, 'active');
  assert.deepEqual(j.steps[6].checked, ['Wheel alignment']); // ticked by default
  assert.equal((await call('POST', `/jobs/${job.id}/steps/tyres/complete`, { checked: ['Tyres changed'] }, tech)).status, 400); // unticked alignment needs a reason
  j = await done('tyres', { checked: ['Tyres changed', 'Wheel alignment'] });
  await ok('POST', `/jobs/${job.id}/costs`, { kind: 'vendor', vendorId: 'METROMAX', description: '2 tyres + alignment', amount: 1480 }, tech);
  j = await done('back_hq');
  j = await done('puspakom', { result: 'Pass' });
  const fin = await ok('POST', `/jobs/${job.id}/complete`, {}, tech);
  assert.equal(fin.status, 'completed');
  assert.ok(fin.nextPuspakomDate > fin.completedAt.slice(0, 10));
  const hist = await ok('GET', '/vehicles/MPK3003/history');
  assert.equal(hist.schedule.puspakomDue, fin.nextPuspakomDate);
  assert.ok(hist.moves.length >= 3); // every move step is in the lorry's history
  assert.equal(hist.tyres.length, 1);
  assert.equal(hist.totals.vendor, 1480);
});

test('the last bay cannot be booked twice', async () => {
  const day = nextWorkday();
  const ids: string[] = [];
  for (const p of ['MBK4001', 'MBK4002', 'MBK4003', 'MBK4004']) {
    await lorry(p);
    ids.push((await ok('POST', '/jobs', { plate: p, jobTypeId: 'scheduled', problem: 'Service' })).id);
  }
  for (let i = 0; i < 3; i++) await ok('POST', `/jobs/${ids[i]}/book`, { start: `${day}T14:00` });
  const full = await call('POST', `/jobs/${ids[3]}/book`, { start: `${day}T14:00` });
  assert.equal(full.status, 409);
  const slots = await ok('GET', `/outlets/CENTRAL/slots?date=${day}`);
  assert.equal(slots.slots.find((s: any) => s.start.endsWith('14:00')).free, 0);
});

test('a driver\'s failed inspection becomes a defect for triage; "no repair" needs a reason', async () => {
  await lorry('MDF5005', 'MT1');
  const d = await api(srv.base, 'POST', '/api/drivers/create', { token: admin, body: { loginId: 'MD501', employeeId: 'EMD501', name: 'Driver MD501', password: 'pw-MD501', designation: 'DRIVER', depot: 'MT1' } });
  assert.equal(d.status, 200, JSON.stringify(d.json));
  const dt = (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId: 'MD501', password: 'pw-MD501' } })).json.token;
  const r = await api(srv.base, 'POST', '/api/inspections', { token: dt, body: {
    vehicleNo: 'MDF5005', overallResult: 'Fail', odometer: 1234,
    items: [{ id: 'brake_system', title: 'Brakes', category: 'Safety', status: 'Fail', defectNote: 'Soft pedal', defectTags: ['Soft'] }, { id: 'lights', title: 'Lights', status: 'Pass' }],
  } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const issues = await ok('GET', '/issues?plate=MDF5005');
  assert.equal(issues.length, 1);
  assert.equal(issues[0].item, 'Brakes');
  assert.equal(issues[0].note, 'Soft pedal');
  assert.equal((await call('POST', '/issues/no-repair', { ids: [issues[0].id], reason: '' })).status, 400);
  const closed = await ok('POST', '/issues/no-repair', { ids: [issues[0].id], reason: 'Checked: pedal fine after bleed' });
  assert.deepEqual(closed, [issues[0].id]);
});

test('inventory: transfer between outlets, stock take with a reason, parts import with opening stock', async () => {
  await ok('POST', '/setup/outlets', { id: 'NORTH', name: 'North outlet', regionId: 'NORTHERN', bays: 2, open: '08:00', close: '17:00' });
  await ok('POST', '/transfer', { partId: 'P-OIL-ENGINE', fromOutletId: 'CENTRAL', toOutletId: 'NORTH', qty: 20 });
  const north = await ok('GET', '/inventory?outletId=NORTH');
  assert.equal(north.find((r: any) => r.partId === 'P-OIL-ENGINE').qty, 20);
  assert.equal((await call('POST', '/stock-take', { partId: 'P-OIL-ENGINE', outletId: 'NORTH', counted: 18 })).status, 400);
  const st = await ok('POST', '/stock-take', { partId: 'P-OIL-ENGINE', outletId: 'NORTH', counted: 18, note: 'Spilled' });
  assert.equal(st.diff, -2);
  const imp = await ok('POST', '/parts-import', { outletId: 'NORTH', rows: [
    { Code: 'TYR-1', Name: 'Tyre 7.50R16', Category: 'Tyre', Unit: 'pcs', 'Unit cost': 650, 'Opening qty': 6 },
    { Code: '', Name: 'No code' },
  ] });
  assert.equal(imp.added, 1);
  assert.equal(imp.opening, 1);
  assert.equal(imp.errors.length, 1);
  const moves = await ok('GET', '/movements?outletId=NORTH');
  assert.ok(moves.some((m: any) => m.kind === 'transfer_in') && moves.some((m: any) => m.kind === 'adjust'));
  // A part with stock records cannot be deleted
  assert.equal((await call('DELETE', '/setup/parts/P-OIL-ENGINE')).status, 400);
});

test('setup is editable: a new job type with its own steps and sign-off', async () => {
  const bad = await call('POST', '/setup/jobTypes', { name: 'X', steps: [{ name: 'Sign', kind: 'approval', approverRoles: ['nobody'] }] });
  assert.equal(bad.status, 400);
  const t = await ok('POST', '/setup/jobTypes', { name: 'Body repair', category: 'repair', approvalRoles: ['coo'], defaultMinutes: 480, steps: [
    { name: 'Quote from panel shop', kind: 'vendor', vendorId: 'METROMAX' },
    { name: 'Engineer Head signs', kind: 'approval', approverRoles: ['engineer_head'] },
    { name: 'Repair', kind: 'inhouse' },
  ] });
  assert.equal(t.steps.length, 3);
  await ok('PUT', `/setup/jobTypes/${t.id}`, { ...t, active: false });
  const setup = await ok('GET', '/setup');
  assert.equal(setup.jobTypes.find((x: any) => x.id === t.id).active, false);
  await ok('DELETE', `/setup/jobTypes/${t.id}`);
});

test('spare feeder records lorry moves from the driver app; other drivers cannot', async () => {
  await lorry('MSF6006');
  for (const [id, des] of [['MSF1', 'SPARE FEEDER'], ['MSF2', 'DRIVER']]) {
    const r = await api(srv.base, 'POST', '/api/drivers/create', { token: admin, body: { loginId: id, employeeId: `E${id}`, name: `Driver ${id}`, password: `pw-${id}`, designation: des, depot: 'MT1' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
  }
  const tok = async (id: string) => (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId: id, password: `pw-${id}` } })).json.token;
  const places = (await api(srv.base, 'GET', '/api/driver/custody/places', { token: await tok('MSF1') })).json.data;
  assert.ok(places.some((p: any) => p.id === 'METROMAX'));
  const okMove = await api(srv.base, 'POST', '/api/driver/custody', { token: await tok('MSF1'), body: { plate: 'MSF6006', action: 'pickup', location: 'HQ' } });
  assert.equal(okMove.status, 200, JSON.stringify(okMove.json));
  const drop = await api(srv.base, 'POST', '/api/driver/custody', { token: await tok('MSF1'), body: { plate: 'MSF6006', action: 'dropoff', location: 'METROMAX' } });
  assert.equal(drop.json.data.locationName, 'Metromax');
  const no = await api(srv.base, 'POST', '/api/driver/custody', { token: await tok('MSF2'), body: { plate: 'MSF6006', action: 'pickup', location: 'HQ' } });
  assert.equal(no.status, 403);
  const away = await ok('GET', '/custody');
  assert.ok(away.some((e: any) => e.plate === 'MSF6006' && e.location === 'METROMAX'));
});

test('a cancelled job puts its parts back in stock and releases the lorry', async () => {
  await lorry('MCX7007');
  const job = await ok('POST', '/jobs', { plate: 'MCX7007', jobTypeId: 'scheduled', problem: 'Service' });
  await ok('POST', `/jobs/${job.id}/check-in`, {}, tech);
  const before = (await ok('GET', '/inventory?outletId=CENTRAL')).find((r: any) => r.partId === 'P-OIL-ENGINE').qty;
  await ok('POST', `/jobs/${job.id}/parts`, { partId: 'P-OIL-ENGINE', qty: 5 }, tech);
  assert.equal((await call('POST', `/jobs/${job.id}/cancel`, {}, admin)).status, 400); // reason needed
  await ok('POST', `/jobs/${job.id}/cancel`, { reason: 'Lorry sold' });
  const afterQty = (await ok('GET', '/inventory?outletId=CENTRAL')).find((r: any) => r.partId === 'P-OIL-ENGINE').qty;
  assert.equal(afterQty, before);
  assert.equal(await vehicleStatus('MCX7007'), 'Pending Inspection');
});

test('files: photos and PDFs only, checked by content', async () => {
  await lorry('MFL8008');
  const job = await ok('POST', '/jobs', { plate: 'MFL8008', jobTypeId: 'scheduled', problem: 'Service' });
  const pdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4 test').toString('base64')}`;
  const j = await ok('POST', `/jobs/${job.id}/attachments`, { name: 'quote.pdf', dataBase64: pdf, kind: 'quotation' }, tech);
  assert.match(j.attachments[0].url, /^\/uploads\/maintenance\/WO-\d{4}-\d{4}\/\d+_quote\.pdf$/);
  const fake = `data:application/pdf;base64,${Buffer.from('MZ not a pdf').toString('base64')}`;
  assert.equal((await call('POST', `/jobs/${job.id}/attachments`, { name: 'x.pdf', dataBase64: fake }, tech)).status, 400);
  const exe = `data:application/x-msdownload;base64,${Buffer.from('MZ').toString('base64')}`;
  assert.equal((await call('POST', `/jobs/${job.id}/attachments`, { name: 'x.exe', dataBase64: exe }, tech)).status, 400);
});

test('a pass from before the repair does not count: Pending Inspection until a new check passes', async () => {
  await lorry('MRL9009');
  const mk = async (id: string, des: string) => {
    const r = await api(srv.base, 'POST', '/api/drivers/create', { token: admin, body: { loginId: id, employeeId: `E${id}`, name: `Driver ${id}`, password: `pw-${id}`, designation: des, depot: 'MT1' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId: id, password: `pw-${id}` } })).json.token as string;
  };
  const pass = { vehicleNo: 'MRL9009', overallResult: 'Pass', odometer: 5000, items: [{ id: 'lights', title: 'Lights', status: 'Pass' }] };
  const morning = await api(srv.base, 'POST', '/api/inspections', { token: await mk('MRL1', 'DRIVER'), body: pass });
  assert.equal(morning.status, 200, JSON.stringify(morning.json));
  const statusNow = async () => {
    const r = await api(srv.base, 'GET', '/api/vehicles', { token: admin });
    const list = r.json.vehicles || r.json.data || r.json;
    return list.find((v: any) => v.vehicleNo === 'MRL9009').currentStatus as string;
  };
  assert.equal(await statusNow(), 'Ready');

  const job = await ok('POST', '/jobs', { plate: 'MRL9009', jobTypeId: 'scheduled', problem: 'Service' });
  await ok('POST', `/jobs/${job.id}/check-in`, {}, tech);
  assert.equal(await statusNow(), 'Grounded'); // in the workshop, whatever the morning check said
  await ok('POST', `/jobs/${job.id}/steps/service/complete`, {}, tech);
  await ok('POST', `/jobs/${job.id}/complete`, { workPerformed: 'Oil changed' }, tech);
  assert.equal(await statusNow(), 'Pending Inspection'); // the morning pass was before the work

  await new Promise((r) => setTimeout(r, 20));
  const recheck = await api(srv.base, 'POST', '/api/inspections', { token: await mk('MRL2', 'SPV'), body: pass });
  assert.equal(recheck.status, 200, JSON.stringify(recheck.json)); // a supervisor may check it again today
  assert.equal(await statusNow(), 'Ready');
});
