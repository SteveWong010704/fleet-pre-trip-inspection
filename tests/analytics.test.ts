import test from 'node:test';
import assert from 'node:assert/strict';
import { getInspectionDateKey, formatLocalDateKey, calculateExecutiveAnalytics } from '../server/analyticsService';

const reference = (d: Date) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
  const p = (t: string) => parts.find((x) => x.type === t)?.value || '';
  return `${p('year')}-${p('month')}-${p('day')}`;
};

test('analytics date keys are unchanged (shared formatter)', () => {
  for (const s of ['2026-11-25T15:59:59Z', '2026-11-25T16:00:00Z', '2026-02-28T20:00:00Z']) {
    assert.equal(formatLocalDateKey(new Date(s)), reference(new Date(s)), s);
    assert.equal(getInspectionDateKey({ timestamp: s }), reference(new Date(s)), s);
  }
  assert.equal(getInspectionDateKey({ formattedDate: '26/11/2026, 08:30:00' }), '2026-11-26');
  assert.equal(getInspectionDateKey({ id: 'INSP-20261105-0001' }), '2026-11-05');
});

test('route detail: one flat row per date x route code, done and not done', () => {
  const vehicles: any[] = [
    { vehicleNo: 'AAA1', branch: 'BL', assignedRoute: 'BL01', truckCategory: 'Small Truck' },
    { vehicleNo: 'BBB2', branch: 'BL', assignedRoute: 'BL02', truckCategory: 'Small Truck' },
  ];
  const inspections: any[] = [
    { id: 'INSP-20261124-0001', timestamp: '2026-11-24T01:00:00Z', vehicleNo: 'AAA1', vehicleBranch: 'BL', route: 'BL01', driverName: 'Ahmad', overallResult: 'Pass', items: [] },
  ];
  const r = calculateExecutiveAnalytics(inspections, vehicles, [], [], { dateFrom: '2026-11-24', dateTo: '2026-11-24', branch: 'BL' });
  const rows = r.routeDailyMetrics.filter((x) => x.date === '2026-11-24');
  assert.deepEqual(rows.map((x) => x.route), ['BL01', 'BL02']);
  assert.equal(rows[0].status, 'Inspected');
  assert.deepEqual(rows[0].drivers, ['Ahmad']);
  assert.equal(rows[1].status, 'Not inspected');
  assert.deepEqual(rows[1].assignedVehicles, ['BBB2']);
});
