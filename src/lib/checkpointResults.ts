import type { InspectionCheckItem, InspectionRecord } from '../types';

export interface DefectEntry {
  tag: string;
  remark: string;
}

export const NOT_ON_LIST = 'Not on this checklist';

const BRAKES = 'brake_system';
const ENGINE_OIL = 'fluids_powertrain';
const BRAKE_FLUID = 'Brake Fluid Below Min / Reservoir Leak';

/** Brake fluid, pedal, handbrake, air pressure... but not a brake light or the air in a tyre. */
export function isAboutBrakes(text?: string): boolean {
  const words = String(text || '').toLowerCase().replace(/brake lights?/g, '');
  return /brake|brek|spongy pedal/.test(words) || (words.includes('air pressure') && !/tyre|tire|flat/.test(words));
}

const partsOf = (note?: string): string[] => String(note || '').split(/[;\n]/).map((s) => s.trim()).filter(Boolean);

/** "[Failed: Front-L] Flat Tyre" → the defect, and where it is */
function readTag(text: string): DefectEntry {
  const slot = text.match(/^\[Failed:\s*([^\]]+)\]\s*(.*)$/i);
  if (!slot) return { tag: text, remark: text };
  const tag = slot[2].trim() || 'Defect';
  return { tag, remark: `${slot[1].trim()}: ${tag}` };
}

function defectsOf(item: InspectionCheckItem): DefectEntry[] {
  const tags = (item.defectTags || []).map((t) => String(t || '').trim()).filter(Boolean);
  const list = (tags.length > 0 ? tags : partsOf(item.defectNote)).map(readTag);
  const mentions = (...words: string[]) => list.some((d) => words.some((w) => d.tag.toLowerCase().includes(w.toLowerCase())));

  for (const [key, ok] of Object.entries(item.systemChecks || {})) {
    if (ok !== false) continue;
    const label = key.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
    if (!mentions(label)) list.push({ tag: `${label} Fault`, remark: `${label} failed physical check` });
  }
  if (item.id === 'dashboard_warnings' && item.dashboardChecks) {
    const lamps = item.dashboardChecks;
    if (lamps.engineLightOff === false && !mentions('Engine')) list.push({ tag: 'Check Engine Warning Lamp ON', remark: 'Check Engine indicator active' });
    if (lamps.doubleSignalOk === false && !mentions('Signal', 'Hazard')) list.push({ tag: 'Hazard / Double Signal Faulty', remark: 'Hazard blinkers faulty' });
    if (lamps.batteryLightOff === false && !mentions('Battery')) list.push({ tag: 'Alternator / Battery Lamp ON', remark: 'Battery / charging warning lamp ON' });
    if (lamps.oilLightOff === false && !mentions('Oil')) list.push({ tag: 'Engine Oil Pressure Lamp ON', remark: 'Low engine oil pressure indicator ON' });
  }
  if (list.length === 0) list.push({ tag: 'Defect Flagged', remark: item.defectNote?.trim() || 'Defect reported' });
  return list;
}

/** Brake problems the driver reported under another point */
function brakeDefectsElsewhere(record: InspectionRecord, items: InspectionCheckItem[], known: DefectEntry[]): DefectEntry[] {
  const found: DefectEntry[] = [];
  const failed = items.filter((i) => i.status === 'Fail');
  const oil = items.find((i) => i.id === ENGINE_OIL);
  // Older checklists have the brake fluid in the engine oil point
  if (oil?.status === 'Fail') {
    for (const part of partsOf(oil.defectNote).filter(isAboutBrakes)) found.push({ tag: BRAKE_FLUID, remark: readTag(part).remark });
  }
  if (oil?.systemChecks?.brake_fluid === false && ![...known, ...found].some((d) => d.tag.includes('Brake Fluid'))) {
    found.push({ tag: BRAKE_FLUID, remark: 'Brake fluid reservoir below MIN line' });
  }
  if (known.length > 0 || found.length > 0) return found;

  for (const item of failed.filter((i) => i.id !== ENGINE_OIL)) {
    for (const part of partsOf(item.defectNote).filter(isAboutBrakes)) found.push({ tag: 'Brake System Defect', remark: readTag(part).remark });
  }
  // A record without details: only its summary can tell
  if (failed.length === 0 && record.overallResult === 'Fail' && isAboutBrakes(record.defectSummary)) {
    found.push({ tag: 'Brake System Defect', remark: record.defectSummary! });
  }
  return found;
}

/**
 * What an inspection says about one check point. The checklist is not the same for every truck and
 * day: a point that was not on it was not checked, so it is never reported as good.
 */
export function readPoint(
  record: InspectionRecord,
  point: { key: string; code: number }
): { result: 'Good' | 'Defect' | 'N/A' | typeof NOT_ON_LIST; defects: DefectEntry[] } {
  const items = Array.isArray(record.items) ? record.items : [];
  const hasIds = items.some((i) => Boolean(i.id));
  const item = items.find((i) => i.id === point.key)
    // The first records had the 10 points without a name, only numbered
    || (!hasIds && items.length >= 10 ? items.find((i) => i.code === point.code) : undefined);

  let defects = item?.status === 'Fail' ? defectsOf(item) : [];
  if (point.key === ENGINE_OIL) defects = defects.filter((d) => !isAboutBrakes(d.tag) && !isAboutBrakes(d.remark));
  if (point.key === BRAKES) defects.push(...brakeDefectsElsewhere(record, items, defects));
  if (defects.length > 0) return { result: 'Defect', defects };

  const brakeFluidOk = point.key === BRAKES && items.find((i) => i.id === ENGINE_OIL)?.systemChecks?.brake_fluid === true;
  if (!item && !brakeFluidOk) return { result: NOT_ON_LIST, defects };
  return { result: item?.status === 'NA' ? 'N/A' : 'Good', defects };
}
