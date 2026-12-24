import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, api, type TestServer, ADMIN_USER, ADMIN_PASS } from './helpers/server';
import { exportVehiclesToCsv, parseDriverCsv, parseVehicleCsv } from '../src/lib/csvParser';
import { csvCell, csvRow } from '../src/lib/csvCell';
import { datesInParts, withLoaded } from '../src/lib/inspectionParts';
import type { Vehicle } from '../src/types';

let srv: TestServer;
let admin = '';

before(async () => {
  srv = await startServer();
  admin = (await api(srv.base, 'POST', '/api/admin/login', { body: { username: ADMIN_USER, password: ADMIN_PASS } })).json.token;
});
after(async () => { await srv?.stop(); });

const call = (method: string, url: string, body?: unknown) => api(srv.base, method, url, { token: admin, body });
const truck = async (plate: string): Promise<Vehicle | undefined> =>
  ((await call('GET', '/api/vehicles')).json.vehicles as Vehicle[]).find((v) => v.vehicleNo === plate);
const driver = async (loginId: string) =>
  ((await call('GET', '/api/drivers')).json.drivers as any[]).find((d) => d.loginId === loginId);
const importTrucks = (csv: string) => call('POST', '/api/vehicles/bulk', { vehicles: parseVehicleCsv(csv).vehicles });
const importDrivers = (csv: string) => call('POST', '/api/drivers/bulk', { drivers: parseDriverCsv(csv).drivers });

// ---------------- reading the files ----------------

test('truck list: the template fills the fields its headers name, and no others', async () => {
  const csv = await (await fetch(`${srv.base}/api/templates/vehicles.csv`)).text();
  const { vehicles, errors, warnings } = parseVehicleCsv(csv);
  assert.deepEqual([errors, warnings], [[], []]);
  assert.equal(vehicles.length, csv.trim().split('\n').length - 1);
  const v = vehicles[0];
  assert.equal(v.tyreSize, '205/85R x 16');
  assert.equal(v.batteryType, 'NS70L = 2');
  assert.equal(v.yearOfMade, 2020);
  assert.equal(v.permit, 'JPJ');
  assert.equal(v.assignedRoute, v.area);
  for (const field of ['engineNo', 'chassisNo', 'registrationDate', 'advertisement', 'currentStatus', 'currentOdometer', 'qrToken']) {
    assert.ok(!(field in v), field);
  }
});

test('truck list: the longer list of the office is read by its headers too', () => {
  const { vehicles, errors, warnings } = parseVehicleCsv([
    'NO.,CARD NO.,VEHICLE NO.,PIN NO.,LITRE (L),LIMIT (RM),AREA,BRANCH,COST CENTER,BRAND,LOGO DATE,ADVERTISEMENT,YEAR OF MADE,MODEL,ENGINE NO.,CHASIS NO.,REGISTRATION DATE,AGES,TONNAGE,CAPACITY,PERMIT,TYRE SIZE,BATTERY TYPE',
    '1,CARD-1, xim 1001 ,0123,24,"1,107",xi01,xi,K1,HINO,01/2026,YES,2019,XZU,ENG-1,CHA-1,02/03/2019,7,1.5,2750,JPJ,700 x 16,N70Z',
  ].join('\r\n'));
  assert.deepEqual([errors, warnings], [[], []]);
  assert.deepEqual(vehicles, [{
    cardNo: 'CARD-1', vehicleNo: 'XIM1001', pinNo: '0123', litre: 24, limitRm: 1107, area: 'XI01', assignedRoute: 'XI01', branch: 'XI',
    costCenter: 'K1', brand: 'HINO', logoDate: '01/2026', advertisement: 'YES', yearOfMade: 2019, model: 'XZU', engineNo: 'ENG-1',
    chassisNo: 'CHA-1', registrationDate: '02/03/2019', tonnage: 1.5, capacity: 2750, permit: 'JPJ', tyreSize: '700 x 16', batteryType: 'N70Z',
  }]);
});

test('truck list: empty cells and hidden values are left out; problems are named', () => {
  const good = parseVehicleCsv('\uFEFFVehicle No,PIN No,QR Token,Litre,Branch,Colour\nXIM1002,****,****,,BL,Blue\nXIM1003,,,many,BL,\nXIM1002,,,,KL,');
  assert.deepEqual(good.vehicles, [
    { vehicleNo: 'XIM1002', branch: 'BL' }, { vehicleNo: 'XIM1003', branch: 'BL' }, { vehicleNo: 'XIM1002', branch: 'KL' },
  ]);
  assert.deepEqual(good.errors, []);
  assert.equal(good.warnings.length, 3);
  assert.match(good.warnings[0], /COLOUR/);
  assert.match(good.warnings[1], /Row 3 \(XIM1003\): "many"/);
  assert.match(good.warnings[2], /Row 4 \(XIM1002\).*more than once/);

  assert.match(parseVehicleCsv('Card No,Branch\nC1,BL').errors[0], /Vehicle No/);
  assert.match(parseVehicleCsv('Vehicle No,Branch\n,BL').errors[0], /Row 2/);
  assert.equal(parseVehicleCsv('Vehicle No,Branch').errors.length, 1);
});

test('the exported truck list can be imported again', () => {
  const v = { vehicleNo: 'XIM1004', cardNo: 'C-4', pinNo: '0042', litre: 24, limitRm: 107, area: 'XI04', branch: 'XI', brand: 'A "B", C', model: '=1+1', tonnage: 1, qrToken: 'QR4', currentStatus: 'Ready' };
  const { vehicles, errors, warnings } = parseVehicleCsv(exportVehiclesToCsv([v as unknown as Vehicle]));
  assert.deepEqual([errors, warnings], [[], []]);
  const { currentStatus, ...rest } = v;
  assert.deepEqual(vehicles, [{ ...rest, assignedRoute: 'XI04' }]);
});

test('driver list: what a row does not say is not made up', () => {
  const csv = 'Employee ID,Name,Designation,Depot,Phone,Status\nEI1,One,SALESMAN,BL,,\nEI2,Two,SALESMAN,BL,0123,Inactive';
  const [one, two] = parseDriverCsv(csv).drivers;
  for (const field of ['phone', 'licenseType', 'status', 'password', 'dateCreated']) assert.ok(!(field in one), field);
  assert.deepEqual([two.phone, two.status], ['0123', 'I']);
});

test('CSV cells: numbers stay numbers, texts can not run as a formula', () => {
  assert.equal(csvRow([1, 2.5, null, undefined, NaN, 'a "b"']), '1,2.5,"","",,"a ""b"""');
  for (const text of ['=1+1', '+cmd', '-x', '@sum', '\tx']) assert.equal(csvCell(text), `"'${text}"`, text);
  for (const text of ['-', '+60 10-000 0001', '-5', "DA'UD", '1=1']) assert.equal(csvCell(text), `"${text}"`, text);
});

test('the inspection list is asked for in weeks that together are exactly the filter', () => {
  const today = '2026-12-24';
  assert.deepEqual(datesInParts('2026-12-20', '', today), [{ dateFrom: '2026-12-20', dateTo: '' }]);
  assert.deepEqual(datesInParts('2026-12-10', '2026-12-24', today), [
    { dateFrom: '2026-12-18', dateTo: '2026-12-24' }, { dateFrom: '2026-12-11', dateTo: '2026-12-17' }, { dateFrom: '2026-12-10', dateTo: '2026-12-10' },
  ]);
  const all = datesInParts('', '', today);
  assert.deepEqual([all[0], all.at(-1)!.dateFrom], [{ dateFrom: '2026-12-18', dateTo: '' }, '']);
  for (let i = 1; i < all.length; i++) assert.ok(all[i].dateTo < all[i - 1].dateFrom, 'no day twice');
  assert.ok(all.length <= 7);
  // Far away dates do not make hundreds of requests
  for (const [from, to] of [['2001-01-01', ''], ['', '2001-01-01'], ['2030-01-01', '2031-01-01'], ['2026-12-24', '2026-12-20']]) {
    const parts = datesInParts(from, to, today);
    assert.ok(parts.length <= 8, `${from} - ${to}`);
    assert.deepEqual([parts.at(-1)!.dateFrom, parts[0].dateTo], [from, to]);
  }
});

test('records loaded later replace the same ones and keep the others', () => {
  const shown = [{ id: 'a', v: 1 }, { id: 'b', v: 1 }];
  assert.deepEqual(withLoaded(shown, [{ id: 'b', v: 2 }, { id: 'c', v: 1 }]), [{ id: 'a', v: 1 }, { id: 'b', v: 2 }, { id: 'c', v: 1 }]);
  assert.deepEqual(shown[1], { id: 'b', v: 1 });
});

// ---------------- saving them ----------------

test('importing a truck that is in the list changes only what the file says', async () => {
  assert.equal((await call('POST', '/api/vehicles/create', { vehicleNo: 'XIM2001', branch: 'XI', area: 'XI21', cardNo: 'OLD', pinNo: '0001', brand: 'ISUZU', yearOfMade: 2015 })).status, 200);
  assert.equal((await call('POST', '/api/vehicles/update', { vehicleNo: 'XIM2001', updates: { currentOdometer: 61234 } })).status, 200);
  const old = (await truck('XIM2001'))!;

  const r = await importTrucks('Vehicle No,Card No,PIN No,Brand\nXIM 2001,NEW,,');
  assert.deepEqual([r.status, r.json.added, r.json.updated], [200, 0, 1]);
  assert.deepEqual(await truck('XIM2001'), { ...old, cardNo: 'NEW' });

  // A page opened before the update still sends made-up values for these
  await call('POST', '/api/vehicles/bulk', { vehicles: [{ vehicleNo: 'XIM2001', currentOdometer: 50000, currentStatus: 'Pending Inspection', pinNo: '****', extra: 1 }] });
  assert.deepEqual(await truck('XIM2001'), { ...old, cardNo: 'NEW' });
});

test('importing new trucks: a depot is needed, nothing is made up, and the QR codes work', async () => {
  const refused = await importTrucks('Vehicle No,Branch\nXIM2002,XI\nXIM2003,');
  assert.equal(refused.status, 400);
  assert.match(refused.json.message, /XIM2003/);
  assert.equal(await truck('XIM2002'), undefined);

  const r = await importTrucks('Vehicle No,Branch,Route\nXIM2002,XI,XI22\nXIM2003,XI,XI23\nXIM2003,XI,XI24');
  assert.deepEqual([r.status, r.json.added, r.json.updated], [200, 2, 0]);
  assert.deepEqual(r.json.vehicles.map((v: Vehicle) => v.vehicleNo), ['XIM2002', 'XIM2003']);
  for (const v of r.json.vehicles as Vehicle[]) {
    assert.equal((await api(srv.base, 'GET', `/api/vehicles/verify-qr?plate=${v.vehicleNo}&token=${v.qrToken}`)).status, 200);
  }
  const v = (await truck('XIM2003'))!;
  assert.deepEqual([v.assignedRoute, v.currentOdometer, v.currentStatus], ['XI24', 0, 'Pending Inspection']);
  for (const field of ['yearOfMade', 'registrationDate', 'tyreSize', 'batteryType', 'engineNo', 'cardNo', 'pinNo'] as const) assert.equal(v[field], '', field);
});

test('adding a truck that is in the list already is refused, and a plate can not be changed into another', async () => {
  for (const vehicleNo of ['XIM3001', 'XIM3002']) await call('POST', '/api/vehicles/create', { vehicleNo, branch: 'XI', area: `XI${vehicleNo.slice(-2)}`, brand: vehicleNo });
  const again = await call('POST', '/api/vehicles/create', { vehicleNo: 'xim 3001', branch: 'KL', brand: 'OTHER' });
  assert.equal(again.status, 400);
  assert.match(again.json.message, /already in the list/);

  const renamed = await call('POST', '/api/vehicles/update', { vehicleNo: 'XIM3002', updates: { vehicleNo: 'XIM3001', brand: 'OTHER' } });
  assert.equal(renamed.status, 400);
  assert.match(renamed.json.message, /cannot be changed/);
  for (const plate of ['XIM3001', 'XIM3002']) assert.equal((await truck(plate))!.brand, plate);
  // The same plate written with a space is no change
  assert.equal((await call('POST', '/api/vehicles/update', { vehicleNo: 'XIM3002', updates: { vehicleNo: 'XIM 3002', brand: 'NEW' } })).status, 200);
  assert.deepEqual([(await truck('XIM3002'))!.brand, await truck('XIM 3002')], ['NEW', undefined]);
});

test('adding a driver whose ID is taken is refused and changes nothing', async () => {
  const body = { loginId: 'I401', employeeId: 'EI401', name: 'First', password: 'pw-first-1', designation: 'SALESMAN', depot: 'BL' };
  assert.equal((await call('POST', '/api/drivers/create', body)).status, 200);
  for (const other of [{ loginId: 'I401', employeeId: 'EI499' }, { loginId: 'I499', employeeId: 'ei401' }]) {
    const r = await call('POST', '/api/drivers/create', { ...body, ...other, name: 'Second', password: 'pw-second-1' });
    assert.equal(r.status, 400);
    assert.match(r.json.message, /EI401/);
  }
  assert.equal((await call('POST', '/api/drivers/create', { ...body, loginId: 'I402', employeeId: 'EI402', password: '' })).status, 400);
  assert.equal((await driver('I401')).name, 'First');
  assert.equal((await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId: 'I401', password: 'pw-first-1' } })).status, 200);
});

test('importing drivers keeps what the file does not say, and new ones need a password', async () => {
  await call('POST', '/api/drivers/create', { loginId: 'I501', employeeId: 'EI501', name: 'Kept', password: 'pw-kept-1', designation: 'SALESMAN', depot: 'BL', phone: '+60 10-000 0501', licenseType: 'E' });
  await call('POST', '/api/drivers/update', { identifier: 'EI501', updates: { status: 'I' } });
  const head = 'Employee ID,Login ID,Password,Name,Designation,Depot,Phone,Status\n';
  assert.equal((await importDrivers(`${head}EI501,I501,,Kept Two,SPV,KL,,`)).status, 200);
  const kept = await driver('I501');
  assert.deepEqual([kept.name, kept.designation, kept.depot, kept.phone, kept.licenseType, kept.status], ['KEPT TWO', 'SPV', 'KL', '+60 10-000 0501', 'E', 'I']);

  const refused = await importDrivers(`${head}EI501,I501,,Kept Three,SPV,KL,,\nEI502,I502,,New,SALESMAN,BL,,`);
  assert.equal(refused.status, 400);
  assert.match(refused.json.message, /Row 2 \(EI502\).*Password/);
  assert.equal((await driver('I501')).name, 'KEPT TWO');
  assert.equal(await driver('I502'), undefined);

  assert.equal((await importDrivers(`${head}EI502,I502,pw-new-1,New,SALESMAN,BL,,`)).status, 200);
  const added = await driver('I502');
  assert.deepEqual([added.phone, added.licenseType, added.status], ['', '', 'A']);
  assert.equal((await api(srv.base, 'POST', '/api/drivers/login', { body: { loginId: 'I502', password: 'pw-new-1' } })).status, 200);
});
