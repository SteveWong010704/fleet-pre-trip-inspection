import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';

// The phone sends every photo on its own, right after it was taken; the submit only names them.

let srv: TestServer;
let admin = '';

/** The first bytes of a real JPEG, then something to recognise it by */
const picture = (mark: string) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from(`JFIF ${mark}`.padEnd(64, '.'))]);

const upload = async (token: string, body: Buffer, type = 'image/jpeg') => {
  const res = await fetch(`${srv.base}/api/inspection-photos`, {
    method: 'POST',
    headers: { 'content-type': type, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: new Uint8Array(body),
  });
  return { status: res.status, json: await res.json().catch(() => null) as any };
};
const submit = (token: string, body: Record<string, unknown>) =>
  api(srv.base, 'POST', '/api/inspections', { token, body: { items: [{ id: 'brake_system', status: 'Pass' }], ...body } });
const named = (uploadId: string, slotIndex = 0) => ({ url: '', uploadId, itemId: 'tires_wheels', slotIndex, timestamp: new Date().toISOString() });
const stored = async (url: string) => Buffer.from(await (await fetch(srv.base + url)).arrayBuffer());
const inspectionsOf = async (plate: string) =>
  (await api(srv.base, 'GET', `/api/inspections?vehicleNo=${plate}`, { token: admin })).json.inspections as any[];

const addVehicle = async (vehicleNo: string) => {
  assert.equal((await api(srv.base, 'POST', '/api/vehicles/create', { token: admin, body: { vehicleNo, branch: 'BL' } })).status, 200);
};
const addDriver = async (loginId: string, designation = 'DRIVER') => {
  await api(srv.base, 'POST', '/api/drivers/create', {
    token: admin, body: { loginId, employeeId: `E${loginId}`, name: `Test ${loginId}`, password: `pw-${loginId}`, designation, depot: 'BL' },
  });
  return (await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId, password: `pw-${loginId}` } })).json.token as string;
};

before(async () => {
  srv = await startServer();
  admin = (await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
});
after(async () => { await srv?.stop(); });

test('photos sent beforehand end up in the inspection that names them', async () => {
  await addVehicle('PHU1001');
  const driver = await addDriver('P1');
  const first = await upload(driver, picture('front'));
  const second = await upload(driver, picture('rear'));
  assert.equal(first.status, 200);
  assert.notEqual(first.json.id, second.json.id);

  const r = await submit(driver, { vehicleNo: 'PHU1001', photos: [named(first.json.id, 0), named(second.json.id, 1)] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const photos = r.json.inspection.photos;
  assert.equal(photos.length, 2);
  assert.match(photos[0].url, /^\/uploads\/\d{4}-\d\d-\d\d\/PHU1001\/01_Tires_Wheels_slot1\.jpg$/);
  assert.equal(photos[0].uploadId, undefined, 'the waiting id is of no use to anyone afterwards');
  assert.deepEqual(await stored(photos[0].url), picture('front'));
  assert.deepEqual(await stored(photos[1].url), picture('rear'));
});

test('a photo that never arrived: nothing is stored, and the phone hears which one', async () => {
  await addVehicle('PHU1002');
  const driver = await addDriver('P2');
  const there = (await upload(driver, picture('a'))).json.id;
  const gone = `ph_${'0'.repeat(32)}`;
  const r = await submit(driver, { vehicleNo: 'PHU1002', photos: [named(there, 0), named(gone, 1)] });
  assert.equal(r.status, 409);
  assert.equal(r.json.code, 'PHOTOS_MISSING');
  assert.deepEqual(r.json.missingUploads, [gone]);
  assert.equal((await inspectionsOf('PHU1002')).length, 0);

  // The photo that did arrive is still waiting for the next try
  const again = (await upload(driver, picture('b'))).json.id;
  assert.equal((await submit(driver, { vehicleNo: 'PHU1002', photos: [named(there, 0), named(again, 1)] })).status, 200);
});

test('nobody can use the waiting photo of another driver, or reach another file through the id', async () => {
  await addVehicle('PHU1003');
  const owner = await addDriver('P3');
  const other = await addDriver('P4');
  const id = (await upload(owner, picture('mine'))).json.id;
  for (const wrong of [id, '../../fleet_store.json', '..\\..\\fleet_store.json', '']) {
    const r = await submit(other, { vehicleNo: 'PHU1003', photos: [named(wrong)] });
    assert.ok(r.status === 409 || r.status === 400, `${wrong}: ${r.status}`);
  }
  assert.equal((await inspectionsOf('PHU1003')).length, 0);
  assert.equal((await submit(owner, { vehicleNo: 'PHU1003', photos: [named(id)] })).status, 200);
});

test('an answer that got lost: the same submit again gives the same inspection', async () => {
  await addVehicle('PHU1004');
  const driver = await addDriver('P5');
  const id = (await upload(driver, picture('once'))).json.id;
  const body = { vehicleNo: 'PHU1004', submissionId: 'sub-1', photos: [named(id)] };
  const [a, b] = await Promise.all([submit(driver, body), submit(driver, body)]);
  const c = await submit(driver, body);
  assert.deepEqual([a.status, b.status, c.status], [200, 200, 200]);
  assert.equal(a.json.inspection.id, b.json.inspection.id);
  assert.equal(a.json.inspection.id, c.json.inspection.id);
  assert.equal((await inspectionsOf('PHU1004')).length, 1);
  assert.deepEqual(await stored(c.json.inspection.photos[0].url), picture('once'));

  // Another driver with the same number is not given this inspection
  const other = await addDriver('P6');
  assert.equal((await submit(other, { vehicleNo: 'PHU1004', submissionId: 'sub-1' })).status, 409);
});

test('pages opened before the update still send the photos inside the inspection', async () => {
  await addVehicle('PHU1005');
  const driver = await addDriver('P7');
  const url = `data:image/jpeg;base64,${picture('old way').toString('base64')}`;
  const r = await submit(driver, { vehicleNo: 'PHU1005', photos: [{ url, itemId: 'tires_wheels', slotIndex: 0, timestamp: new Date().toISOString() }] });
  assert.equal(r.status, 200);
  assert.deepEqual(await stored(r.json.inspection.photos[0].url), picture('old way'));
});

test('only pictures are taken, and only from someone who is signed in', async () => {
  const driver = await addDriver('P8');
  assert.equal((await upload('', picture('x'))).status, 401);
  assert.equal((await upload(driver, Buffer.from('<html><script>alert(1)</script></html>'))).status, 400);
  assert.equal((await upload(driver, picture('x'), 'text/html')).status, 400);
  assert.equal((await upload(driver, Buffer.concat([picture('big'), Buffer.alloc(6 * 1024 * 1024)]))).status, 413);
});

test('a photo without its data is refused by name instead of being stored empty', async () => {
  await addVehicle('PHU1006');
  const driver = await addDriver('P9');
  const r = await submit(driver, { vehicleNo: 'PHU1006', photos: [{ url: '', itemId: 'tires_wheels', itemTitle: 'Tyres', timestamp: '' }] });
  assert.equal(r.status, 400);
  assert.match(r.json.message, /Tyres/);
  assert.equal((await inspectionsOf('PHU1006')).length, 0);
});

test('nothing typed for kilometres or fuel stays empty, and the truck keeps its last reading', async () => {
  await addVehicle('PHU1007');
  const spv = await addDriver('P10', 'SPV');
  const truck = async () => (await api(srv.base, 'GET', '/api/vehicles', { token: admin })).json.vehicles.find((v: any) => v.vehicleNo === 'PHU1007');
  const read = await submit(spv, { vehicleNo: 'PHU1007', odometer: 81234, fuelLevel: 0 });
  assert.equal(read.json.inspection.odometer, 81234);
  assert.equal(read.json.inspection.fuelLevel, 0);
  assert.equal((await truck()).currentOdometer, 81234);
  const empty = await submit(spv, { vehicleNo: 'PHU1007', odometer: null, fuelLevel: null });
  assert.equal(empty.json.inspection.odometer, null);
  assert.equal(empty.json.inspection.fuelLevel, null);
  assert.equal((await truck()).currentOdometer, 81234);
});

test('the position the app used to fill in is not stored as the place of the inspection', async () => {
  await addVehicle('PHU1008');
  const spv = await addDriver('P11', 'SPV');
  const filledIn = await submit(spv, { vehicleNo: 'PHU1008', gpsLocation: { lat: 3.0319, lng: 101.7482, address: 'Depot' } });
  assert.equal(filledIn.json.inspection.gpsLocation, undefined);
  const real = await submit(spv, { vehicleNo: 'PHU1008', gpsLocation: { lat: 5.4141, lng: 100.3288, accuracy: 9 } });
  assert.deepEqual(real.json.inspection.gpsLocation, { lat: 5.4141, lng: 100.3288, accuracy: 9 });
});
