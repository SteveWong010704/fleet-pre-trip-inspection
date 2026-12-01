import test from 'node:test';
import assert from 'node:assert/strict';
import { getActiveInspectionItems } from '../src/types';
import { getCheckpointSlots, getCheckpointRequiredPhotoCount } from '../src/lib/checkpointConfig';
import { CHECKPOINT_EXAMPLES } from '../src/lib/checkpointExamples';
import { getCheckpointSystemChecks } from '../src/lib/quickChecklistConfig';
import { COMMON_DEFECT_TAGS } from '../src/lib/defectTags';
import {
  resolveChecklist,
  normalizeChecklistConfig,
  validateChecklistConfig,
  getAuditCheckpointDefs,
  cloneChecklistConfig,
} from '../src/lib/checklistModel';
import { BUILT_IN_CHECKLIST } from '../src/lib/checklistDefaults';

const SMALL = { truckCategory: 'Small Truck' };
const FEEDER = { truckCategory: 'Feeder' };
const CASES = [
  { name: 'Small Truck, weekday', vehicle: SMALL, saturday: false, label: '🚐 Sales Truck Routine (5 Points • 6 Photos • Meter Last)' },
  { name: 'Small Truck, Saturday', vehicle: SMALL, saturday: true, label: '⚡ Saturday Deep Audit (Full Set • 16 Photos)' },
  { name: 'Feeder, weekday', vehicle: FEEDER, saturday: false, label: '🚚 Feeder Daily Audit (Full Set • 15 Photos)' },
  { name: 'Feeder, Saturday', vehicle: FEEDER, saturday: true, label: '⚡ Saturday Deep Audit (Full Set • 16 Photos)' },
];
const NO_EXAMPLE = new Set(['lights_indicators', 'emergency_equipment']);

for (const c of CASES) {
  test(`built-in checklist = previous hard-coded behaviour: ${c.name}`, () => {
    const legacy = getActiveInspectionItems(c.vehicle, c.saturday);
    const resolved = resolveChecklist(BUILT_IN_CHECKLIST, { vehicle: c.vehicle, isWeeklyDay: c.saturday });
    const isFeeder = c.vehicle === FEEDER;
    const full = isFeeder || c.saturday;

    assert.equal(resolved.label, c.label);
    assert.deepEqual(
      resolved.items.map((i) => ({ id: i.id, code: i.code, category: i.category, title: i.title, subtext: i.subtext })),
      legacy.map((i) => ({ id: i.id, code: i.code, category: i.category, title: i.title, subtext: i.subtext }))
    );
    for (const item of resolved.items) {
      const where = `${c.name} / ${item.id}`;
      assert.deepEqual(item.slots, getCheckpointSlots(item.id, full) || [], `${where} slots`);
      assert.equal(item.requiredPhotos, getCheckpointRequiredPhotoCount(item.id, full), `${where} photo count`);
      assert.deepEqual(
        item.subChecks.map((s) => ({ key: s.key, label: s.label, subtext: s.subtext })),
        getCheckpointSystemChecks(item.id, isFeeder).map((s) => ({ key: s.key, label: s.label, subtext: s.subtext })),
        `${where} sub-checks`
      );
      assert.deepEqual(item.defectTags, COMMON_DEFECT_TAGS[item.id] || [], `${where} defect tags`);
      const legacyExample = NO_EXAMPLE.has(item.id) ? undefined : CHECKPOINT_EXAMPLES[item.id];
      assert.deepEqual(item.sample, legacyExample, `${where} example photo`);
      assert.equal(item.banner.icon, item.id === 'dashboard_warnings' ? 'key' : 'flash', `${where} banner`);
      assert.equal(Boolean(item.cameraConfirm), item.id === 'dashboard_warnings', `${where} engine pop-up`);
    }
  });
}

test('audit columns are the same 11 as before, in the same order', () => {
  assert.deepEqual(getAuditCheckpointDefs(BUILT_IN_CHECKLIST), [
    { key: 'tires_wheels', code: 1, name: 'Tires & Wheels' },
    { key: 'brake_system', code: 2, name: 'Brake System & Fluid' },
    { key: 'lights_indicators', code: 3, name: 'Lights & Indicators' },
    { key: 'steering_handling', code: 4, name: 'Steering & Handling' },
    { key: 'radiator_coolant', code: 5, name: 'Radiator & Coolant' },
    { key: 'fluids_powertrain', code: 6, name: 'Engine Oil & Powertrain' },
    { key: 'diesel_fuel_cap', code: 7, name: 'Diesel Fuel Cap & Tank' },
    { key: 'emergency_equipment', code: 8, name: 'Emergency Equipment (APAD)' },
    { key: 'body_passenger_doors', code: 9, name: 'Cargo & Body' },
    { key: 'dashboard_warnings', code: 10, name: 'Dashboard & Meter' },
    { key: 'puspakum_roadtax', code: 11, name: 'PUSPAKOM & Road Tax' },
  ]);
});

test('the built-in checklist is valid and survives cleaning unchanged', () => {
  assert.deepEqual(validateChecklistConfig(BUILT_IN_CHECKLIST), []);
  assert.deepEqual(normalizeChecklistConfig(JSON.parse(JSON.stringify(BUILT_IN_CHECKLIST))), BUILT_IN_CHECKLIST);
});

test('frequency: daily / weekly / off for checkpoints and photo slots', () => {
  const cfg = cloneChecklistConfig(BUILT_IN_CHECKLIST);
  const small = cfg.templates.find((t) => t.id === 'Small Truck')!;
  // Engine oil only on the weekly day; brake every day; tyre spare off
  small.entries.find((e) => e.checkpointId === 'fluids_powertrain')!.frequency = 'weekly';
  small.entries.find((e) => e.checkpointId === 'brake_system')!.frequency = 'daily';
  small.entries.find((e) => e.checkpointId === 'tires_wheels')!.slotFrequency['4'] = 'off';
  const weekday = resolveChecklist(cfg, { vehicle: SMALL, isWeeklyDay: false });
  const ids = weekday.items.map((i) => i.id);
  assert.ok(!ids.includes('fluids_powertrain'));
  assert.ok(ids.includes('brake_system'));
  // brake comes after the weekday routine in the normal-day order
  assert.deepEqual(ids, ['tires_wheels', 'radiator_coolant', 'diesel_fuel_cap', 'dashboard_warnings', 'brake_system']);
  assert.deepEqual(weekday.items.map((i) => i.code), [1, 2, 3, 4, 5]);
  const saturday = resolveChecklist(cfg, { vehicle: SMALL, isWeeklyDay: true });
  assert.equal(saturday.items.find((i) => i.id === 'tires_wheels')!.requiredPhotos, 4);
  // an inactive checkpoint never shows
  cfg.checkpoints.find((c) => c.id === 'puspakum_roadtax')!.active = false;
  assert.ok(!resolveChecklist(cfg, { vehicle: FEEDER, isWeeklyDay: true }).items.some((i) => i.id === 'puspakum_roadtax'));
});

test('label placeholders are replaced with the real counts', () => {
  const cfg = cloneChecklistConfig(BUILT_IN_CHECKLIST);
  cfg.templates.find((t) => t.id === 'Feeder')!.normalDayLabel = 'Feeder ({points} points, {photos} photos)';
  assert.equal(resolveChecklist(cfg, { vehicle: FEEDER, isWeeklyDay: false }).label, 'Feeder (11 points, 16 photos)');
});

test('validation catches the mistakes that would break drivers or old records', () => {
  const base = () => cloneChecklistConfig(BUILT_IN_CHECKLIST);
  const errs = (cfg: any, locked: string[] = []) => validateChecklistConfig(normalizeChecklistConfig(cfg), locked);

  const dupId = base();
  dupId.checkpoints[1].id = dupId.checkpoints[0].id;
  assert.ok(errs(dupId).some((e) => e.includes('Two checkpoints use the ID')));

  const dupCode = base();
  dupCode.checkpoints[1].code = dupCode.checkpoints[0].code;
  assert.ok(errs(dupCode).some((e) => e.includes('same audit number')));

  const removed = base();
  removed.checkpoints = removed.checkpoints.filter((c) => c.id !== 'brake_system');
  assert.ok(errs(removed, ['brake_system']).some((e) => e.includes('switch it off instead')));

  const allOff = base();
  allOff.templates.find((t) => t.id === 'Feeder')!.entries.forEach((e) => (e.frequency = 'off'));
  assert.ok(errs(allOff).some((e) => e.startsWith('Feeder: no checkpoint')));

  const badImage = base();
  badImage.checkpoints[0].sample.imageUrl = 'https://evil.example/x.jpg';
  assert.ok(errs(badImage).some((e) => e.includes('sample photo address')));

  const traversal = base();
  traversal.checkpoints[0].sample.imageUrl = '/sample-photos/../data/x.jpg';
  assert.ok(errs(traversal).some((e) => e.includes('sample photo address')));

  const badDay = base();
  badDay.weeklyDay = 9;
  assert.ok(errs(badDay).some((e) => e.includes('weekly day')));
});

test('cleaning drops unknown fields and references to missing checkpoints', () => {
  const raw: any = cloneChecklistConfig(BUILT_IN_CHECKLIST);
  raw.evil = 'x';
  raw.checkpoints[0].__proto_hack = 1;
  raw.templates[0].entries.push({ checkpointId: 'does_not_exist', frequency: 'daily', slotFrequency: {} });
  const clean: any = normalizeChecklistConfig(raw);
  assert.equal(clean.evil, undefined);
  assert.equal(clean.checkpoints[0].__proto_hack, undefined);
  assert.ok(!clean.templates[0].entries.some((e: any) => e.checkpointId === 'does_not_exist'));
});

test('offline fallback uses the Malaysia day (UTC+8), not the phone time zone', async () => {
  const { malaysiaDayOfWeek } = await import('../src/lib/checklistClient');
  assert.equal(malaysiaDayOfWeek(new Date('2026-12-04T15:59:59Z')), 5); // Fri 23:59:59 in Malaysia
  assert.equal(malaysiaDayOfWeek(new Date('2026-12-04T16:00:00Z')), 6); // Sat 00:00:00
  assert.equal(malaysiaDayOfWeek(new Date('2026-12-05T15:59:59Z')), 6); // Sat 23:59:59
  assert.equal(malaysiaDayOfWeek(new Date('2026-12-05T16:00:00Z')), 0); // Sun 00:00:00
});

// ---------------- Branch rules (by the truck's branch) ----------------

/** The case asked for: branch XX has no radiator on weekdays but a coolant spare tank every day,
 *  and on Saturday the radiator water level + radiator cap (2 photos) plus the spare tank. */
function branchRuleConfig() {
  const cfg = cloneChecklistConfig(BUILT_IN_CHECKLIST);
  const radiator = cfg.checkpoints.find((c) => c.id === 'radiator_coolant')!;
  radiator.slots.push(
    { index: 1, name: 'Radiator Water Level', shortLabel: 'Water Level', description: 'Coolant level in the radiator' },
    { index: 2, name: 'Radiator Cap', shortLabel: 'Cap', description: 'Radiator cap closed and sealed' }
  );
  cfg.checkpoints.push({
    id: 'coolant_spare_tank', code: 12, auditName: 'Coolant Spare Tank', active: true, category: 'Engine & Cooling',
    title: 'Coolant Spare Tank', subtext: 'Water level between MIN and MAX',
    slots: [{ index: 0, name: 'Coolant Spare Tank', shortLabel: 'Spare Tank', description: 'Spare tank level' }],
    sample: { enabled: false, title: '', description: '', instructions: [] }, subChecks: [], defectTags: [],
    banner: { icon: 'flash', title: 'Flash on', subtitle: '' }, cameraConfirm: null,
  });
  // New slots on a used checkpoint start Off in every truck type (what the admin screen does)
  for (const t of cfg.templates) {
    const e = t.entries.find((x) => x.checkpointId === 'radiator_coolant')!;
    e.slotFrequency = { ...e.slotFrequency, '1': 'off', '2': 'off' };
  }
  const small = cfg.templates.find((t) => t.id === 'Small Truck')!;
  const rad = small.entries.find((e) => e.checkpointId === 'radiator_coolant')!;
  rad.branchOverrides = { XX: { frequency: 'weekly', slotFrequency: { '0': 'off' } } };
  small.entries.push({
    checkpointId: 'coolant_spare_tank', frequency: 'off', slotFrequency: {},
    branchOverrides: { XX: { frequency: 'daily', slotFrequency: {} } },
  });
  return normalizeChecklistConfig(cfg);
}

test('branch rules: branch XX weekday swaps radiator for the coolant spare tank', () => {
  const cfg = branchRuleConfig();
  assert.deepEqual(validateChecklistConfig(cfg), []);
  const xx = resolveChecklist(cfg, { vehicle: { truckCategory: 'Small Truck', branch: 'xx' }, isWeeklyDay: false });
  assert.deepEqual(xx.items.map((i) => i.id), ['tires_wheels', 'fluids_powertrain', 'diesel_fuel_cap', 'dashboard_warnings', 'coolant_spare_tank']);
  assert.equal(xx.items.reduce((n, i) => n + i.requiredPhotos, 0), 6);
});

test('branch rules: branch XX Saturday = radiator water level + cap, plus the spare tank', () => {
  const xx = resolveChecklist(branchRuleConfig(), { vehicle: { truckCategory: 'Small Truck', branch: 'XX' }, isWeeklyDay: true });
  const rad = xx.items.find((i) => i.id === 'radiator_coolant')!;
  assert.deepEqual(rad.slots.map((s) => s.name), ['Radiator Water Level', 'Radiator Cap']);
  assert.ok(xx.items.some((i) => i.id === 'coolant_spare_tank'));
  assert.equal(xx.items.length, 12);
});

test('branch rules: every other branch (and Feeder) is exactly as before', () => {
  const cfg = branchRuleConfig();
  for (const c of CASES) {
    for (const branch of ['BL', 'KL', '', undefined]) {
      const before = resolveChecklist(BUILT_IN_CHECKLIST, { vehicle: c.vehicle, isWeeklyDay: c.saturday });
      const after = resolveChecklist(cfg, { vehicle: { ...c.vehicle, branch }, isWeeklyDay: c.saturday });
      assert.deepEqual(after.items, before.items, `${c.name} / branch ${branch}`);
    }
  }
});

test('branch rules: a branch left with no cards is refused; bad branch codes are dropped', () => {
  const cfg = cloneChecklistConfig(BUILT_IN_CHECKLIST);
  const small = cfg.templates.find((t) => t.id === 'Small Truck')!;
  small.entries.forEach((e) => (e.branchOverrides = { ZZ: { frequency: 'off', slotFrequency: {} } }));
  assert.ok(validateChecklistConfig(normalizeChecklistConfig(cfg)).some((e) => e.includes('branch ZZ')));
  (small.entries[0] as any).branchOverrides = { '<script>': { frequency: 'daily', slotFrequency: {} }, kl: { frequency: 'weekly', slotFrequency: { '99': 'off' } } };
  const clean = normalizeChecklistConfig(cfg).templates.find((t) => t.id === 'Small Truck')!.entries[0];
  assert.deepEqual(clean.branchOverrides, { KL: { frequency: 'weekly', slotFrequency: {} } });
});
