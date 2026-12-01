/**
 * The built-in checklist: exactly what the app did before the Checklist Manager existed.
 * It is generated from the original hard-coded lists (so the wording cannot drift), and it is
 * used whenever nothing has been published yet or the published checklist cannot be loaded.
 */
import { WEEKDAY_6_POINT_ITEMS, SATURDAY_FULL_ITEMS } from '../types';
import { getCheckpointSlots } from './checkpointConfig';
import { CHECKPOINT_EXAMPLES } from './checkpointExamples';
import { getCheckpointSystemChecks } from './quickChecklistConfig';
import { COMMON_DEFECT_TAGS } from './defectTags';
import type {
  ChecklistConfig,
  ChecklistCheckpoint,
  ChecklistFrequency,
  ChecklistSubCheck,
  ChecklistTemplateEntry,
  ChecklistTexts,
} from './checklistModel';

const AUDIT_NAMES: Record<string, string> = {
  tires_wheels: 'Tires & Wheels',
  brake_system: 'Brake System & Fluid',
  lights_indicators: 'Lights & Indicators',
  steering_handling: 'Steering & Handling',
  radiator_coolant: 'Radiator & Coolant',
  fluids_powertrain: 'Engine Oil & Powertrain',
  diesel_fuel_cap: 'Diesel Fuel Cap & Tank',
  emergency_equipment: 'Emergency Equipment (APAD)',
  body_passenger_doors: 'Cargo & Body',
  dashboard_warnings: 'Dashboard & Meter',
  puspakum_roadtax: 'PUSPAKOM & Road Tax',
};

// These two cards never showed an example photo
const NO_SAMPLE = new Set(['lights_indicators', 'emergency_equipment']);

const FLASH_BANNER = {
  icon: 'flash' as const,
  title: '⚡ MANDATORY: FLASHLIGHT ON (⚡)',
  subtitle: 'Turn on camera flash before capturing',
};
const METER_BANNER = {
  icon: 'key' as const,
  title: 'START ENGINE FIRST (Truck running)',
  subtitle: 'Keep cluster lit + Flashlight ON (⚡)',
};
const METER_CAMERA_CONFIRM = {
  title: 'START VEHICLE ENGINE FIRST!',
  subtitle: 'Truck engine must be running',
  steps: [
    { title: 'Start engine:', text: 'Dashboard & odometer must be lit.' },
    { title: 'Flash ON (⚡):', text: 'Camera flash required for clear digits.' },
  ],
  confirmLabel: '🚗 YES, ENGINE STARTED — OPEN CAMERA',
};

export const BUILT_IN_CHECKLIST_TEXTS: ChecklistTexts = {
  declarationTitle: 'Driver Fitness & Safety Declaration',
  declarationSubtitle: 'Statutory fitness to drive and physical verification confirmation',
  declarationHeading: 'Official Road Safety Declaration:',
  declarationStatement:
    'I hereby declare that I am physically and mentally fit to operate this commercial vehicle. I am free from fatigue, alcoholic influence, and medication side-effects, and have conducted a bona fide physical pre-trip inspection as recorded.',
  declarationLinkLabel: 'View Full Statutory Declaration Checklist & Safety Rules',
  rulesTitle: 'Driver Statutory Declaration Checklist',
  rulesSubtitle: 'APAD & Commercial Road Safety Standards',
  rulesIntro:
    'Prior to trip dispatch, commercial drivers must acknowledge and adhere to each of the following statutory safety requirements:',
  rules: [
    { title: '1. Physical & Mental Fitness', text: 'Driver has received adequate rest (minimum 8 hours undisturbed), is alert, and free from fatigue, dizziness, or medical impairment.' },
    { title: '2. Substance-Free Policy (Zero Tolerance)', text: '0.00% Blood Alcohol Concentration (BAC). Zero consumption of alcohol, illegal narcotics, or drowsy pharmaceuticals within 12 hours.' },
    { title: '3. Statutory Licences & PPE Uniform', text: 'Valid Goods Driving Licence (GDL / Class E / D) in possession, wearing high-visibility reflective vest and steel-toe safety footwear.' },
    { title: '4. Honest Physical Walkaround Verification', text: 'Physical inspection executed on-site with live watermarked photo proof of tyres, brakes, fluids, lighting, and cargo body.' },
    { title: '5. Cargo Security & BDM Weight Limits', text: 'Cargo is properly lashed, balanced, and secured. Total vehicle weight is strictly within registered Berat Dengan Muatan (BDM).' },
    { title: '6. Regulated Driving Hours & Rest Breaks', text: 'Maximum continuous driving of 4 hours followed by mandatory 30-minute rest stop. Maximum 8 driving hours per duty shift.' },
  ],
  passBannerTitle: 'ALL 10 POINTS VERIFIED PASSED',
  passBannerText: "Vehicle will be issued a Digital Road Permit Certificate valid for today's scheduled routes.",
};

const toSubChecks = (list: { key: string; label: string; subtext?: string }[]): ChecklistSubCheck[] =>
  list.map((q) => ({ key: q.key, label: q.label, ...(q.subtext ? { subtext: q.subtext } : {}) }));

const sameChecks = (a: ChecklistSubCheck[], b: ChecklistSubCheck[]) => JSON.stringify(a) === JSON.stringify(b);

function buildCheckpoint(item: (typeof SATURDAY_FULL_ITEMS)[number]): ChecklistCheckpoint {
  const example = NO_SAMPLE.has(item.id) ? undefined : CHECKPOINT_EXAMPLES[item.id];
  const slots = (getCheckpointSlots(item.id, true) || []).map((s) => {
    const slotExample = example?.slots?.[s.index];
    return {
      index: s.index,
      name: s.name,
      shortLabel: s.shortLabel,
      description: s.description,
      ...(slotExample
        ? {
            sample: {
              title: slotExample.title,
              hint: slotExample.hint,
              fileName: slotExample.fileName,
              ...(slotExample.realPhotoPath ? { imageUrl: slotExample.realPhotoPath } : {}),
            },
          }
        : {}),
    };
  });
  const isMeter = item.id === 'dashboard_warnings';
  return {
    id: item.id,
    code: item.code,
    auditName: AUDIT_NAMES[item.id] || item.title,
    active: true,
    category: item.category,
    title: item.title,
    subtext: item.subtext,
    slots,
    sample: example
      ? {
          enabled: true,
          title: example.title,
          description: example.description,
          instructions: [...example.instructions],
          ...(example.fileName ? { fileName: example.fileName } : {}),
          ...(example.realPhotoPath ? { imageUrl: example.realPhotoPath } : {}),
          fallbackSvg: item.id,
        }
      : { enabled: false, title: '', description: '', instructions: [] },
    subChecks: toSubChecks(getCheckpointSystemChecks(item.id, false)),
    defectTags: [...(COMMON_DEFECT_TAGS[item.id] || [])],
    banner: isMeter ? METER_BANNER : FLASH_BANNER,
    cameraConfirm: isMeter ? METER_CAMERA_CONFIRM : null,
  };
}

export function buildBuiltInChecklist(): ChecklistConfig {
  const checkpoints = SATURDAY_FULL_ITEMS.map(buildCheckpoint);
  const weekdayById = new Map(WEEKDAY_6_POINT_ITEMS.map((i) => [i.id, i]));

  // Small Truck: the weekday routine runs every day, everything else only on the weekly day.
  const smallEntries: ChecklistTemplateEntry[] = SATURDAY_FULL_ITEMS.map((item) => {
    const weekday = weekdayById.get(item.id);
    const weekdaySlots = new Set((getCheckpointSlots(item.id, false) || []).map((s) => s.index));
    const slotFrequency: Record<string, ChecklistFrequency> = {};
    for (const s of getCheckpointSlots(item.id, true) || []) {
      if (!weekdaySlots.has(s.index)) slotFrequency[String(s.index)] = 'weekly';
    }
    return {
      checkpointId: item.id,
      frequency: weekday ? 'daily' : 'weekly',
      slotFrequency,
      ...(weekday && weekday.title !== item.title ? { normalDayTitle: weekday.title } : {}),
      ...(weekday && weekday.subtext !== item.subtext ? { normalDaySubtext: weekday.subtext } : {}),
    };
  });

  // Feeder: the full set every day, with the Feeder-only safety equipment and cabin checks.
  const feederEntries: ChecklistTemplateEntry[] = checkpoints.map((cp) => {
    const feederChecks = toSubChecks(getCheckpointSystemChecks(cp.id, true));
    return {
      checkpointId: cp.id,
      frequency: 'daily',
      slotFrequency: {},
      ...(sameChecks(feederChecks, cp.subChecks) ? {} : { subChecks: feederChecks }),
    };
  });

  return {
    schemaVersion: 1,
    weeklyDay: 6,
    checkpoints,
    templates: [
      {
        id: 'Small Truck',
        normalDayLabel: '🚐 Sales Truck Routine (5 Points • 6 Photos • Meter Last)',
        weeklyDayLabel: '⚡ Saturday Deep Audit (Full Set • 16 Photos)',
        entries: smallEntries,
        normalDayOrder: WEEKDAY_6_POINT_ITEMS.map((i) => i.id).concat(
          SATURDAY_FULL_ITEMS.map((i) => i.id).filter((id) => !weekdayById.has(id))
        ),
      },
      {
        id: 'Feeder',
        normalDayLabel: '🚚 Feeder Daily Audit (Full Set • 15 Photos)',
        weeklyDayLabel: '⚡ Saturday Deep Audit (Full Set • 16 Photos)',
        entries: feederEntries,
        normalDayOrder: SATURDAY_FULL_ITEMS.map((i) => i.id),
      },
    ],
    texts: BUILT_IN_CHECKLIST_TEXTS,
  };
}

export const BUILT_IN_CHECKLIST: ChecklistConfig = buildBuiltInChecklist();
