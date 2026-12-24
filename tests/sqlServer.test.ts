import test, { before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import sql from 'mssql';
import { connectMssql, dbDeleteVehicle, dbSaveDriver, dbSaveInspection, dbSaveVehicle } from '../server/mssql';

// There is no SQL Server here. This stand-in checks what can be checked without one: every value a
// statement names was handed over, exactly once, in the right transaction, and within the limits.

interface Statement { text: string; values: Map<string, unknown>; tx: FakeTransaction | null }
let statements: Statement[] = [];
let log: string[] = [];
let failOn: RegExp | null = null;
let failWith: unknown = null;

class FakeTransaction {
  constructor(readonly parent: unknown) {}
  async begin() { log.push('begin'); }
  async commit() { log.push('commit'); }
  async rollback() { log.push('rollback'); }
}
class FakeRequest {
  private values = new Map<string, unknown>();
  constructor(private readonly parent?: unknown) {}
  input(name: string, type: unknown, value: unknown) {
    assert.ok(!this.values.has(name), `@${name} is declared twice`);
    assert.notEqual(type, undefined, `@${name} has no type`);
    assert.notEqual(value, undefined, `@${name} has no value (null is one)`);
    assert.ok(typeof value !== 'number' || Number.isFinite(value), `@${name} is ${value}`);
    this.values.set(name, value);
    return this;
  }
  async query(command: string | TemplateStringsArray, ...inserted: unknown[]) {
    const text = typeof command === 'string' ? command : command.join('?');
    assert.equal(inserted.length, 0, 'nothing is ever put into the text of a statement');
    const named = new Set([...text.matchAll(/(?<!@)@(\w+)/g)].map((m) => m[1]));
    const own = new Set([...text.matchAll(/DECLARE\s+@(\w+)/gi)].map((m) => m[1]));
    for (const name of named) assert.ok(this.values.has(name) || own.has(name), `@${name} is used but not declared in: ${text.slice(0, 120)}`);
    for (const name of this.values.keys()) assert.ok(named.has(name), `@${name} is declared but not used in: ${text.slice(0, 120)}`);
    assert.ok(this.values.size < 2100, `${this.values.size} parameters`);
    const tx = this.parent instanceof FakeTransaction ? this.parent : null;
    statements.push({ text, values: this.values, tx });
    if (failOn?.test(text)) throw failWith;
    return { recordset: /SELECT TOP 1 EmployeeId/.test(text) ? [{ EmployeeId: 'SF1' }] : [], rowsAffected: [1] };
  }
  batch(text: string) { return this.query(text); }
}
class FakePool {
  connected = true;
  async connect() { return this; }
  request() { return new FakeRequest(this); }
  on() { return this; }
}
Object.assign(sql, { ConnectionPool: FakePool, Request: FakeRequest, Transaction: FakeTransaction });

const inserted = (table: string) => statements.filter((s) => s.text.includes(`INSERT INTO dbo.${table} (`));
const record = (photos: number, more = {}) => ({
  id: 'INSP-20261224-0001', timestamp: '2026-12-24T01:00:00.000Z', formattedDate: '24/12/2026, 09:00:00',
  driverId: 'SF1', driverName: 'Test', driverDesignation: 'DRIVER', driverDepot: 'BL', vehicleNo: 'AAA1', vehicleBrand: '', vehicleModel: '', vehicleBranch: 'BL',
  odometer: null, fuelLevel: null, healthDeclaration: true, overallResult: 'Pass', defectCount: 0,
  items: Array.from({ length: 16 }, (_, i) => ({ id: `check_${i}`, code: i, category: '', title: `Check ${i}`, subtext: '', status: 'Pass' })),
  photos: Array.from({ length: photos }, (_, i) => ({ url: `/uploads/${i}.jpg`, itemId: 'tires_wheels', slotIndex: i, timestamp: '2026-12-24T00:30:00.000Z' })),
  ...more,
} as any);

before(async () => { assert.equal(await connectMssql(true), true); });
beforeEach(() => { statements = []; log = []; failOn = null; });

test('an inspection is written in one transaction with a handful of statements', async () => {
  assert.equal(await dbSaveInspection(record(16)), true);
  assert.deepEqual(log, ['begin', 'commit']);
  assert.ok(statements.length <= 8, `${statements.length} statements (it used to be one per check point and photo)`);
  for (const table of ['InspectionItems', 'InspectionPhotos']) {
    const [rows, ...others] = inserted(table);
    assert.equal(others.length, 0);
    assert.ok(rows.tx, `${table} is part of the transaction`);
    assert.equal(rows.text.match(/\(@InspectionId\d+/g)!.length, 16);
  }
  const main = statements.find((s) => s.text.includes('MERGE dbo.Inspections'))!;
  assert.ok(main.tx);
  assert.equal(main.values.get('Odometer'), 0, 'the column cannot be empty');
  assert.equal(JSON.parse(String(main.values.get('RawDataJson'))).odometer, null, 'the exact record says it was not entered');
});

test('more rows than one statement can take are split up', async () => {
  assert.equal(await dbSaveInspection(record(250)), true);
  assert.deepEqual(inserted('InspectionPhotos').map((s) => s.text.match(/\(@InspectionId\d+/g)!.length), [100, 100, 50]);
});

test('when one part fails, nothing of the inspection stays', async (t) => {
  t.mock.method(console, 'error', () => {});
  failOn = /INSERT INTO dbo\.InspectionPhotos/;
  failWith = new Error('disk full');
  assert.equal(await dbSaveInspection(record(6)), false);
  assert.deepEqual(log, ['begin', 'rollback']);
});

test('a truck and a driver are written with every value named once', async () => {
  assert.equal(await dbSaveVehicle({ vehicleNo: 'AAA1', branch: 'BL' } as any), true);
  assert.equal(await dbSaveDriver({ employeeId: 'SF1', loginId: '1', name: 'Test', password: 'x', designation: 'DRIVER', depot: 'BL', depots: 'BL,KL', status: 'A' } as any), true);
});

test('a text in a number column does not keep the rest of the truck out', async () => {
  const odd = { vehicleNo: 'AAA2', branch: 'BL', no: 'x', litre: 'N/A', limitRm: '', capacity: '4009 kg', yearOfMade: 'NKR55', ages: null, brand: 'HINO' };
  assert.equal(await dbSaveVehicle(odd as any), true);
  const { values } = statements.at(-1)!;
  assert.deepEqual(['No', 'Litre', 'LimitRm', 'Capacity', 'YearOfMade', 'Ages', 'Brand'].map((c) => values.get(c)), [null, 0, 0, 4009, null, null, 'HINO']);
});

test('a truck with inspections is marked as removed instead', async (t) => {
  t.mock.method(console, 'error', () => {});
  failOn = /DELETE FROM dbo\.Vehicles/;
  failWith = Object.assign(new Error('conflicted with the REFERENCE constraint'), { number: 547 });
  assert.equal(await dbDeleteVehicle('AAA1'), true);
  assert.match(statements.at(-1)!.text, /CurrentStatus = 'Removed'/);

  failWith = Object.assign(new Error('timeout'), { number: -2 });
  assert.equal(await dbDeleteVehicle('AAA1'), false, 'any other problem is tried again later');
});
