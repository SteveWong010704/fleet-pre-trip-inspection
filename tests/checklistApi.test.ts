import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';

let srv: TestServer;
let admin = '';

const login = async (username: string, password: string) => {
  const r = await api(srv.base, 'POST', '/api/admin/login', { body: { username, password } });
  assert.equal(r.status, 200, `login ${username}`);
  return r.json.token as string;
};

/** Creates a role with these permissions and a user in it; returns the user's token */
async function staffWith(username: string, permissions: string[]) {
  const role = await api(srv.base, 'POST', '/api/rbac/roles', { token: admin, body: { name: `Role ${username}`, permissions } });
  assert.equal(role.status, 201);
  const user = await api(srv.base, 'POST', '/api/rbac/users', {
    token: admin,
    body: { username, name: username.toUpperCase(), password: `${username}-pass-1`, role: `Role ${username}`, assignedDepot: 'ALL' },
  });
  assert.equal(user.status, 201);
  return login(username, `${username}-pass-1`);
}

async function driverToken(loginId: string) {
  await api(srv.base, 'POST', '/api/drivers/create', {
    token: admin,
    body: { loginId, employeeId: `E${loginId}`, name: `Driver ${loginId}`, password: 'pw-' + loginId, designation: 'DRIVER', depot: 'BL' },
  });
  return (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId, password: 'pw-' + loginId } })).json.token as string;
}

const adminState = async (token = admin) => (await api(srv.base, 'GET', '/api/checklist/admin', { token })).json;

before(async () => {
  srv = await startServer();
  admin = await login(ADMIN_USER, ADMIN_PASS);
});
after(async () => {
  await srv?.stop();
});

// ---------------- Staff permissions (the hole that let any staff become Global Admin) ----------------

test('staff without the User Management permission cannot read or change accounts', async () => {
  const low = await staffWith('lowuser', ['analytics']);
  assert.equal((await api(srv.base, 'GET', '/api/rbac/users', { token: low })).status, 403);
  assert.equal((await api(srv.base, 'GET', '/api/rbac/roles', { token: low })).status, 403);
  const create = await api(srv.base, 'POST', '/api/rbac/users', {
    token: low,
    body: { username: 'sneaky', name: 'Sneaky', password: 'sneaky-pass-1', role: 'Global Admin', assignedDepot: 'ALL' },
  });
  assert.equal(create.status, 403);
  assert.equal((await api(srv.base, 'PUT', '/api/rbac/users/lowuser', { token: low, body: { role: 'Global Admin' } })).status, 403);
  assert.equal((await api(srv.base, 'PUT', '/api/rbac/users/steve', { token: low, body: { password: 'taken-over-1' } })).status, 403);
  assert.equal((await api(srv.base, 'POST', '/api/rbac/roles', { token: low, body: { name: 'All', permissions: ['users'] } })).status, 403);
  // the feature list stays readable for any staff member (it is not sensitive)
  assert.equal((await api(srv.base, 'GET', '/api/rbac/features', { token: low })).status, 200);
});

test('a user manager can manage normal staff but not Global Admins', async () => {
  const mgr = await staffWith('usermgr', ['users']);
  const normal = await api(srv.base, 'POST', '/api/rbac/users', {
    token: mgr,
    body: { username: 'clerk1', name: 'Clerk', password: 'clerk-pass-1', role: 'Logistic Admin', assignedDepot: 'BL' },
  });
  assert.equal(normal.status, 201);
  const ga = await api(srv.base, 'POST', '/api/rbac/users', {
    token: mgr,
    body: { username: 'ga2', name: 'GA', password: 'ga2-pass-123', role: 'Global Admin', assignedDepot: 'ALL' },
  });
  assert.equal(ga.status, 403);
  assert.equal((await api(srv.base, 'PUT', '/api/rbac/users/usermgr', { token: mgr, body: { role: 'Global Admin' } })).status, 403);
  assert.equal((await api(srv.base, 'PUT', '/api/rbac/users/steve', { token: mgr, body: { password: 'taken-over-1' } })).status, 403);
  assert.equal((await api(srv.base, 'DELETE', '/api/rbac/users/steve', { token: mgr })).status, 400);
  // the real Global Admin still can
  const byAdmin = await api(srv.base, 'POST', '/api/rbac/users', {
    token: admin,
    body: { username: 'ga3', name: 'GA3', password: 'ga3-pass-123', role: 'Global Admin', assignedDepot: 'ALL' },
  });
  assert.equal(byAdmin.status, 201);
  // and steve's password was never changed
  await login(ADMIN_USER, ADMIN_PASS);
});

test('a deactivated account loses access at once, even with a token issued before', async () => {
  const tok = await staffWith('leaver', ['users']);
  assert.equal((await api(srv.base, 'GET', '/api/rbac/users', { token: tok })).status, 200);
  assert.equal((await api(srv.base, 'PUT', '/api/rbac/users/leaver', { token: admin, body: { active: false } })).status, 200);
  assert.equal((await api(srv.base, 'GET', '/api/rbac/users', { token: tok })).status, 403);
});

// ---------------- Checklist Manager ----------------

test('drivers and staff read the published checklist; nobody else', async () => {
  assert.equal((await api(srv.base, 'GET', '/api/checklist/active')).status, 401);
  const dt = await driverToken('C100');
  const r = await api(srv.base, 'GET', '/api/checklist/active', { token: dt });
  assert.equal(r.status, 200);
  assert.equal(r.json.version, 0);
  assert.equal(r.json.config.weeklyDay, 6);
  assert.equal(r.json.config.checkpoints.length, 11);
  assert.equal(typeof r.json.today.isWeeklyDay, 'boolean');
  assert.equal(r.json.today.isWeeklyDay, r.json.today.dayOfWeek === 6);
  // a driver cannot open the manager
  assert.equal((await api(srv.base, 'GET', '/api/checklist/admin', { token: dt })).status, 403);
});

test('view / edit / publish permissions are enforced by the server', async () => {
  const viewer = await staffWith('cview', ['checklist']);
  const editor = await staffWith('cedit', ['checklist', 'checklist_edit']);
  const outsider = await staffWith('cnone', ['analytics']);

  assert.equal((await api(srv.base, 'GET', '/api/checklist/admin', { token: outsider })).status, 403);
  const st = await adminState(viewer);
  assert.equal(st.success, true);
  const body = { config: st.draft, expectedRevision: st.draftRevision };
  assert.equal((await api(srv.base, 'PUT', '/api/checklist/draft', { token: viewer, body })).status, 403);
  assert.equal((await api(srv.base, 'PUT', '/api/checklist/draft', { token: editor, body })).status, 200);
  const after = await adminState(editor);
  assert.equal((await api(srv.base, 'POST', '/api/checklist/publish', { token: editor, body: { expectedRevision: after.draftRevision } })).status, 403);
});

test('save draft -> drivers unchanged -> publish -> drivers get the new version', async () => {
  const st = await adminState();
  const draft = st.draft;
  const small = draft.templates.find((t: any) => t.id === 'Small Truck');
  small.entries.find((e: any) => e.checkpointId === 'brake_system').frequency = 'daily';
  draft.checkpoints.find((c: any) => c.id === 'brake_system').title = 'Brake Check (CMS)';
  draft.weeklyDay = 5;
  const saved = await api(srv.base, 'PUT', '/api/checklist/draft', { token: admin, body: { config: draft, expectedRevision: st.draftRevision } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.hasUnpublishedChanges, true);

  const dt = await driverToken('C101');
  assert.equal((await api(srv.base, 'GET', '/api/checklist/active', { token: dt })).json.version, 0);

  const pub = await api(srv.base, 'POST', '/api/checklist/publish', {
    token: admin,
    body: { expectedRevision: saved.json.draftRevision, note: 'brake daily' },
  });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  assert.equal(pub.json.published.version, 1);
  assert.equal(pub.json.hasUnpublishedChanges, false);

  const active = (await api(srv.base, 'GET', '/api/checklist/active', { token: dt })).json;
  assert.equal(active.version, 1);
  assert.equal(active.config.weeklyDay, 5);
  assert.equal(active.config.checkpoints.find((c: any) => c.id === 'brake_system').title, 'Brake Check (CMS)');
  assert.equal(active.today.isWeeklyDay, active.today.dayOfWeek === 5);

  // nothing new to publish
  const again = await api(srv.base, 'POST', '/api/checklist/publish', { token: admin, body: { expectedRevision: pub.json.draftRevision } });
  assert.equal(again.status, 400);

  // the audit log records who published
  const logs = await api(srv.base, 'GET', '/api/audit-logs', { token: admin });
  const list = logs.json.logs || logs.json.auditLogs || logs.json;
  assert.ok(JSON.stringify(list).includes('CHECKLIST_PUBLISHED'));
});

test('two admins editing at once: the second save is refused instead of overwriting', async () => {
  const st = await adminState();
  const first = await api(srv.base, 'PUT', '/api/checklist/draft', { token: admin, body: { config: st.draft, expectedRevision: st.draftRevision } });
  assert.equal(first.status, 200);
  const stale = await api(srv.base, 'PUT', '/api/checklist/draft', { token: admin, body: { config: st.draft, expectedRevision: st.draftRevision } });
  assert.equal(stale.status, 409);
});

test('invalid drafts are refused with the reasons; used checkpoints cannot be deleted', async () => {
  const st = await adminState();
  const draft = st.draft;
  draft.checkpoints = draft.checkpoints.filter((c: any) => c.id !== 'lights_indicators');
  const r = await api(srv.base, 'PUT', '/api/checklist/draft', { token: admin, body: { config: draft, expectedRevision: st.draftRevision } });
  assert.equal(r.status, 400);
  assert.ok(r.json.details.some((d: string) => d.includes('lights_indicators')));
  // switching it off is fine
  const st2 = await adminState();
  st2.draft.checkpoints.find((c: any) => c.id === 'lights_indicators').active = false;
  assert.equal((await api(srv.base, 'PUT', '/api/checklist/draft', { token: admin, body: { config: st2.draft, expectedRevision: st2.draftRevision } })).status, 200);
});

test('a new checkpoint can be added, published and is then locked', async () => {
  const st = await adminState();
  const draft = st.draft;
  draft.checkpoints.push({
    id: 'wheel_chocks', code: 12, auditName: 'Wheel Chocks', active: true, category: 'Safety', title: 'Wheel Chocks',
    subtext: 'Two chocks on board', slots: [{ index: 0, name: 'Chocks', shortLabel: 'Chocks', description: 'Both chocks' }],
    sample: { enabled: false, title: '', description: '', instructions: [] }, subChecks: [], defectTags: ['Missing'],
    banner: { icon: 'flash', title: 'Flash on', subtitle: '' }, cameraConfirm: null,
  });
  const feeder = draft.templates.find((t: any) => t.id === 'Feeder');
  feeder.entries.push({ checkpointId: 'wheel_chocks', frequency: 'daily', slotFrequency: {} });
  const saved = await api(srv.base, 'PUT', '/api/checklist/draft', { token: admin, body: { config: draft, expectedRevision: st.draftRevision } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  // Small Truck got an "off" entry automatically
  const smallEntry = saved.json.draft.templates.find((t: any) => t.id === 'Small Truck').entries.find((e: any) => e.checkpointId === 'wheel_chocks');
  assert.equal(smallEntry.frequency, 'off');
  const pub = await api(srv.base, 'POST', '/api/checklist/publish', { token: admin, body: { expectedRevision: saved.json.draftRevision } });
  assert.equal(pub.status, 200);
  assert.ok(pub.json.lockedIds.includes('wheel_chocks'));

  // photo of the new checkpoint is filed under its audit number
  await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo: 'CMS1001', truckCategory: 'Feeder' } });
  const dt = await driverToken('C102');
  const photo = 'data:image/jpeg;base64,' + Buffer.from('chock').toString('base64');
  const sub = await api(srv.base, 'POST', '/api/inspections', {
    token: dt,
    body: { vehicleNo: 'CMS1001', items: [{ id: 'wheel_chocks', status: 'Pass' }], photos: [{ itemId: 'wheel_chocks', slotIndex: 0, slotName: 'Chocks', url: photo }] },
  });
  assert.equal(sub.status, 200);
  assert.match(sub.json.inspection.photos[0].url, /\/12_Chocks_slot1\.jpg$/);
});

test('history: an old version can be restored into the draft', async () => {
  const st = await adminState();
  assert.ok(st.history.length >= 2);
  const r = await api(srv.base, 'POST', '/api/checklist/draft/restore', { token: admin, body: { version: 0, expectedRevision: st.draftRevision } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.draft.checkpoints.find((c: any) => c.id === 'brake_system').title, 'Brake System (Brake Fluid Level Photo Required)');
  // checkpoints added later are kept, switched off
  assert.equal(r.json.draft.checkpoints.find((c: any) => c.id === 'wheel_chocks').active, false);
  // drivers still on the last published version until it is published
  const active = await api(srv.base, 'GET', '/api/checklist/active', { token: admin });
  assert.equal(active.json.version, 2);
  const discard = await api(srv.base, 'POST', '/api/checklist/draft/discard', { token: admin, body: { expectedRevision: r.json.draftRevision } });
  assert.equal(discard.status, 200);
  assert.equal(discard.json.hasUnpublishedChanges, false);
});

test('sample photo upload: real images only, saved and served', async () => {
  const editor = await staffWith('cphoto', ['checklist', 'checklist_edit']);
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const ok = await api(srv.base, 'POST', '/api/checklist/sample-photo', { token: editor, body: { dataUrl: `data:image/png;base64,${png.toString('base64')}` } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.match(ok.json.url, /^\/sample-photos\/cms\/[\w-]+\.png$/);
  const served = await fetch(srv.base + ok.json.url);
  assert.equal(served.status, 200);
  assert.ok(Buffer.from(await served.arrayBuffer()).equals(png));

  const fake = await api(srv.base, 'POST', '/api/checklist/sample-photo', { token: editor, body: { dataUrl: `data:image/png;base64,${Buffer.from('<script>').toString('base64')}` } });
  assert.equal(fake.status, 400);
  const svg = await api(srv.base, 'POST', '/api/checklist/sample-photo', { token: editor, body: { dataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}` } });
  assert.equal(svg.status, 400);
  const viewer = await staffWith('cphoto2', ['checklist']);
  assert.equal((await api(srv.base, 'POST', '/api/checklist/sample-photo', { token: viewer, body: { dataUrl: `data:image/png;base64,${png.toString('base64')}` } })).status, 403);
});
