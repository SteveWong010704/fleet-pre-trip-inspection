import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDesignation, isBadDepotName, resolveDepotName } from '../src/lib/driverRules';
import { parseDriverCsv } from '../src/lib/csvParser';
import { fixedDateCreated } from '../server/storage';

test('designations: only the allowed ones, with common spellings mapped', () => {
  assert.equal(normalizeDesignation(' salesman '), 'SALESMAN');
  assert.equal(normalizeDesignation('SUPERVISOR'), 'SPV');
  assert.equal(normalizeDesignation('Senior  SPV'), 'SENIOR SPV');
  assert.equal(normalizeDesignation('ATS'), 'ATS');
  for (const bad of ['BL11', '7K27', 'MN09', '', 'BALAKONG']) assert.equal(normalizeDesignation(bad), '', bad);
});

test('depot names: route codes and job titles are never kept', () => {
  for (const bad of ['BL02', '7K27', 'SUPERVISOR', 'SPV', 'ATS', 'SALESMAN', '']) assert.ok(isBadDepotName(bad), bad);
  for (const ok of ['BALAKONG', 'SUNGAI BULOH', 'FEEDER', 'BL', 'AG']) assert.ok(!isBadDepotName(ok), ok);
  const depots = [{ code: 'BL', name: 'BALAKONG' }, { code: 'GB', name: 'GB' }];
  assert.equal(resolveDepotName('BL', 'BL02', depots), 'BALAKONG'); // the depot list's real name wins
  assert.equal(resolveDepotName('GB', 'GOMBAK', depots), 'GOMBAK');  // list only has the code: keep a sensible name
  assert.equal(resolveDepotName('GB', 'ATS', depots), 'GB');         // a job title is replaced by the code
  assert.equal(resolveDepotName('FEEDER', 'SUPERVISOR', depots), 'FEEDER');
});

test('CSV import reads columns by name, so extra or moved columns can not shift values', () => {
  const csv = [
    'No,Depot,Route,Employee ID,Login ID,Password,Name,Designation,Phone,Status',
    "1,BL,BL02,SF8082,8082,111,AHMAD SHA'ARI,Salesman,0123,A",
    '2,MN,SUPERVISOR,SNS6861,6861,,FIRDAUS,Supervisor,,A',
  ].join('\n');
  const { drivers, errors, warnings } = parseDriverCsv(csv);
  assert.deepEqual(errors, []);
  assert.equal(drivers.length, 2);
  assert.equal(drivers[0].name, "AHMAD SHA'ARI"); // an apostrophe is not a quote
  assert.equal(drivers[0].designation, 'SALESMAN');
  assert.equal(drivers[0].depot, 'BL');
  assert.equal(drivers[0].depotName, undefined); // no Depot Name column: the server fills it in
  assert.equal(drivers[1].designation, 'SPV');
  assert.equal(drivers[1].password, undefined); // empty password does not overwrite
  assert.ok(warnings.some((w) => w.includes('ROUTE')));
});

test('CSV import refuses a bad designation, a route code as depot and missing columns', () => {
  const bad = parseDriverCsv('Depot,Employee ID,Name,Designation\nBL,SF1,ALI,BL11\nBL02,SF2,BOB,DRIVER');
  assert.equal(bad.errors.length, 2);
  assert.match(bad.errors[0], /BL11/);
  assert.match(bad.errors[1], /route code/);
  const noCols = parseDriverCsv('Employee ID,Name\nSF1,ALI');
  assert.match(noCols.errors[0], /Designation/);
  assert.equal(noCols.drivers.length, 0);
  // a depot name that is really a route code is dropped with a warning
  const dn = parseDriverCsv('Depot,Depot Name,Employee ID,Name,Designation\nBL,BL05,SF3,CHAN,SALESMAN');
  assert.deepEqual(dn.errors, []);
  assert.equal(dn.drivers[0].depotName, undefined);
  assert.ok(dn.warnings.some((w) => w.includes('BL05')));
});

test('old US-style Date Created values are turned into DD/MM/YYYY', () => {
  assert.equal(fixedDateCreated('11/28/2026'), '28/11/2026');
  assert.equal(fixedDateCreated('10/1/2026'), '01/10/2026');
  assert.equal(fixedDateCreated('12/1/2026'), '01/12/2026');
  assert.equal(fixedDateCreated('27/11/2026'), '');  // already right
  assert.equal(fixedDateCreated('06/11/2026'), '');  // already right
  assert.equal(fixedDateCreated(''), '');
});
