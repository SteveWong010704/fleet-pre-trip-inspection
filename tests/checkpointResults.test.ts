import test from 'node:test';
import assert from 'node:assert/strict';
import { isAboutBrakes, readPoint } from '../src/lib/checkpointResults';
import { BUILT_IN_CHECKLIST } from '../src/lib/checklistDefaults';
import { getAuditCheckpointDefs } from '../src/lib/checklistModel';
import { COMMON_DEFECT_TAGS } from '../src/lib/defectTags';

const POINTS = getAuditCheckpointDefs(BUILT_IN_CHECKLIST);
const item = (id: string, status = 'Pass', more = {}) => ({ id, code: 1, category: '', title: id, subtext: '', status, ...more });
const record = (items: unknown[], more = {}) => ({
  id: 'INSP-1', overallResult: (items as any[]).some((i) => i.status === 'Fail') ? 'Fail' : 'Pass', items, photos: [], defectCount: 0, ...more,
}) as any;
const read = (r: any, key: string) => readPoint(r, POINTS.find((p) => p.key === key)!);
const defective = (r: any) => POINTS.filter((p) => readPoint(r, p).defects.length > 0).map((p) => p.key);
const failedWith = (id: string, ...tags: string[]) => item(id, 'Fail', { defectTags: tags, defectNote: tags.join('; ') });

test('a point that was not on the checklist is never reported as good', () => {
  const weekday = record(['tires_wheels', 'fluids_powertrain', 'radiator_coolant', 'diesel_fuel_cap', 'dashboard_warnings'].map((id) => item(id)));
  const results = Object.fromEntries(POINTS.map((p) => [p.key, readPoint(weekday, p).result]));
  assert.equal(results.tires_wheels, 'Good');
  assert.equal(results.dashboard_warnings, 'Good');
  for (const key of ['brake_system', 'lights_indicators', 'steering_handling', 'emergency_equipment', 'body_passenger_doors']) {
    assert.equal(results[key], 'Not on this checklist', key);
  }
  assert.equal(read(record([]), 'tires_wheels').result, 'Not on this checklist', 'a record without any details');
  assert.equal(read(record([item('tires_wheels', 'NA')]), 'tires_wheels').result, 'N/A', 'the driver chose N/A');
});

test('a flat tyre and a broken brake light are not brake problems', () => {
  assert.deepEqual(defective(record([failedWith('tires_wheels', '[Failed: Front-L] Low Air Pressure / Flat Tyre')], { defectSummary: 'Front Tires: [Failed: Front-L] Low Air Pressure / Flat Tyre' })), ['tires_wheels']);
  assert.deepEqual(defective(record([failedWith('lights_indicators', 'Brake Light Inoperative / Blown')], { defectSummary: 'Lights: Brake Light Inoperative / Blown' })), ['lights_indicators']);
  for (const tag of COMMON_DEFECT_TAGS.brake_system) assert.ok(isAboutBrakes(tag), tag);
  for (const tag of [...COMMON_DEFECT_TAGS.tires_wheels, ...COMMON_DEFECT_TAGS.lights_indicators, ...COMMON_DEFECT_TAGS.fluids_powertrain]) assert.ok(!isAboutBrakes(tag), tag);
});

test('every tag shows where the defect is, once', () => {
  const { result, defects } = read(record([failedWith('tires_wheels', '[Failed: Front-L] Low Air Pressure / Flat Tyre', 'Uneven Tyre Wear / Canvas Exposed')]), 'tires_wheels');
  assert.equal(result, 'Defect');
  assert.deepEqual(defects, [
    { tag: 'Low Air Pressure / Flat Tyre', remark: 'Front-L: Low Air Pressure / Flat Tyre' },
    { tag: 'Uneven Tyre Wear / Canvas Exposed', remark: 'Uneven Tyre Wear / Canvas Exposed' },
  ]);
  assert.deepEqual(read(record([item('tires_wheels', 'Fail')]), 'tires_wheels').defects, [{ tag: 'Defect Flagged', remark: 'Defect reported' }]);
});

test('a brake problem reported under another point is listed under the brakes', () => {
  const mixed = record([failedWith('fluids_powertrain', 'Brake Fluid Below Min / Reservoir Leak', 'Engine Oil Dark / Contaminated')]);
  assert.deepEqual(read(mixed, 'brake_system').defects.map((d) => d.remark), ['Brake Fluid Below Min / Reservoir Leak']);
  assert.deepEqual(read(mixed, 'fluids_powertrain').defects.map((d) => d.remark), ['Engine Oil Dark / Contaminated']);

  const onlyBrakes = record([failedWith('fluids_powertrain', 'Brake Fluid Below Min / Reservoir Leak')]);
  assert.deepEqual([read(onlyBrakes, 'brake_system').result, read(onlyBrakes, 'fluids_powertrain').result], ['Defect', 'Good']);

  const lamp = record([failedWith('dashboard_warnings', 'Brake / ABS Warning Lamp ON', 'Horn Inoperative / Weak')]);
  assert.deepEqual(read(lamp, 'brake_system').defects, [{ tag: 'Brake System Defect', remark: 'Brake / ABS Warning Lamp ON' }]);
  assert.equal(read(lamp, 'dashboard_warnings').defects.length, 2);

  assert.equal(read(record([item('fluids_powertrain', 'Pass', { systemChecks: { brake_fluid: true } })]), 'brake_system').result, 'Good', 'checked with the engine oil');
  assert.equal(read(record([item('fluids_powertrain', 'Pass', { systemChecks: { brake_fluid: false } })]), 'brake_system').result, 'Defect');
  assert.deepEqual(read(record([], { overallResult: 'Fail', defectSummary: 'Brake pedal soft' }), 'brake_system').defects, [{ tag: 'Brake System Defect', remark: 'Brake pedal soft' }]);
});

test('the first records, whose points only have a number, are still read', () => {
  const old = record(Array.from({ length: 10 }, (_, i) => ({ code: i + 1, status: i === 0 ? 'Fail' : 'Pass', defectNote: i === 0 ? 'Bald tyre' : undefined })));
  assert.deepEqual(readPoint(old, { key: 'tires_wheels', code: 1 }), { result: 'Defect', defects: [{ tag: 'Bald tyre', remark: 'Bald tyre' }] });
  assert.equal(readPoint(old, { key: 'lights_indicators', code: 3 }).result, 'Good');
});
