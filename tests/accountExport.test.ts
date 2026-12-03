import test from 'node:test';
import assert from 'node:assert/strict';
import { driverRows, staffRows } from '../src/lib/accountExport';

test('driver export has every field, one row per driver, and no password', () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  const rows = driverRows([
    { no: 1, employeeId: 'SF7620', loginId: '7620', password: 'secret', name: 'ALI', designation: 'DRIVER', depot: 'BL', depotName: 'BALAKONG',
      licenseType: 'GDL', phone: '0123456789', dateCreated: '01/12/2026', status: 'A', failedAttempts: 5, lockedUntil: '2026-12-03T10:00:00Z' } as any,
    { no: 2, employeeId: 'SF1', loginId: '1', name: 'BOB', designation: 'SENIOR SPV', depot: 'BL', depots: 'BL,KL', licenseType: '', phone: '', dateCreated: '', status: 'I' } as any,
  ], now);
  assert.equal(rows.length, 2);
  assert.equal(rows[0]['Employee ID'], 'SF7620');
  assert.equal(rows[0]['Phone'], '0123456789'); // leading zero kept (text)
  assert.equal(rows[0]['Status'], 'Active');
  assert.equal(rows[0]['Locked Now'], 'Yes');
  assert.equal(rows[0]['Locked Until (UTC+8)'], '03/12/2026 18:00:00');
  assert.equal(rows[1]['Status'], 'Inactive');
  assert.equal(rows[1]['Locked Now'], 'No');
  assert.equal(rows[1]['All Depots (Senior/Executive SPV)'], 'BL,KL');
  assert.ok(!JSON.stringify(rows).includes('secret'));
});

test('staff export shows times in Malaysia time and has no password', () => {
  const rows = staffRows([
    { username: 'steve', name: 'Steve', role: 'Global Admin', assignedDepot: 'ALL', active: true, email: 'a@b.com', receiveReports: true,
      createdAt: '2026-11-30T16:30:00Z', lastLogin: '2026-12-03T01:02:03Z' },
    { username: 'x', name: 'X', role: 'Viewer', assignedDepot: 'BL', active: false, createdAt: '', password: 'p' } as any,
  ]);
  assert.equal(rows[0]['Last Login (UTC+8)'], '03/12/2026 09:02:03');
  assert.equal(rows[0]['Created (UTC+8)'], '01/12/2026 00:30:00');
  assert.equal(rows[1]['Last Login (UTC+8)'], 'Never');
  assert.equal(rows[1]['Status'], 'Disabled');
  assert.ok(!Object.keys(rows[0]).some((k) => /password/i.test(k)));
});
