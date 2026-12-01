/**
 * Checklist CMS: the data model shared by the server, the driver app and the admin portal.
 *
 * A config has a catalog of checkpoints (texts, photo slots, sample photos, sub-checks, defect
 * tags) and one template per truck category (Small Truck / Feeder). A template says, per
 * checkpoint, whether it is done every day ("daily"), only on the weekly day ("weekly") or not
 * at all ("off"), the same for every photo slot, and the order of the cards.
 *
 * resolveChecklist() turns a config + vehicle + day into the exact cards a driver sees.
 */
import { isFeederVehicle, type InspectionCheckItem } from '../types';
import { CHECKPOINT_EXAMPLES, type ExamplePhotoGuide } from './checkpointExamples';
import type { CheckpointSlot } from './checkpointConfig';

export type ChecklistFrequency = 'daily' | 'weekly' | 'off';
export const CHECKLIST_TEMPLATE_IDS = ['Small Truck', 'Feeder'] as const;
export type ChecklistTemplateId = (typeof CHECKLIST_TEMPLATE_IDS)[number];
export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export interface ChecklistSubCheck {
  key: string;
  label: string;
  subtext?: string;
}

export interface ChecklistSlotSample {
  title?: string;
  hint?: string;
  fileName?: string;
  imageUrl?: string;
}

export interface ChecklistPhotoSlot {
  /** Stable number stored on every photo taken for this slot: never re-used for another slot */
  index: number;
  name: string;
  shortLabel: string;
  description: string;
  sample?: ChecklistSlotSample;
}

export interface ChecklistSampleGuide {
  enabled: boolean;
  title: string;
  description: string;
  instructions: string[];
  fileName?: string;
  /** Uploaded or built-in photo under /sample-photos/ */
  imageUrl?: string;
  /** Built-in drawing shown when the photo is missing (key of a built-in checkpoint) */
  fallbackSvg?: string;
}

export interface ChecklistBanner {
  /** 'key' = engine-start style (meter), 'flash' = flashlight reminder */
  icon: 'flash' | 'key';
  title: string;
  subtitle: string;
}

export interface ChecklistCameraConfirm {
  title: string;
  subtitle: string;
  steps: { title: string; text: string }[];
  confirmLabel: string;
}

export interface ChecklistCheckpoint {
  /** Stable id stored in every inspection record: cannot change once published */
  id: string;
  /** Stable number used by the Inspection Audit columns and exports */
  code: number;
  /** Short name used by the Inspection Audit and exports */
  auditName: string;
  active: boolean;
  category: string;
  title: string;
  subtext: string;
  slots: ChecklistPhotoSlot[];
  sample: ChecklistSampleGuide;
  subChecks: ChecklistSubCheck[];
  defectTags: string[];
  banner: ChecklistBanner;
  /** Pop-up the driver must confirm before the camera opens (e.g. "start the engine first") */
  cameraConfirm: ChecklistCameraConfirm | null;
}

/** How often a checkpoint and each of its photo slots are done */
export interface ChecklistBranchSetting {
  frequency: ChecklistFrequency;
  /** By slot index. Missing = daily */
  slotFrequency: Record<string, ChecklistFrequency>;
}

export interface ChecklistTemplateEntry {
  checkpointId: string;
  frequency: ChecklistFrequency;
  /** By slot index. Missing = daily */
  slotFrequency: Record<string, ChecklistFrequency>;
  /**
   * Different setting for trucks of these branches (key = depot code, e.g. "KL").
   * A branch listed here uses its own frequency and photo slots instead of the default.
   */
  branchOverrides?: Record<string, ChecklistBranchSetting>;
  /** Template-specific sub-checks; undefined = the checkpoint's own list */
  subChecks?: ChecklistSubCheck[];
  /** Different wording on normal (non-weekly) days */
  normalDayTitle?: string;
  normalDaySubtext?: string;
}

export interface ChecklistTemplate {
  id: ChecklistTemplateId;
  /** Banner on the cards. {points} and {photos} are replaced with the real counts */
  normalDayLabel: string;
  weeklyDayLabel: string;
  /** Card order on the weekly day */
  entries: ChecklistTemplateEntry[];
  /** Card order on normal days (checkpoint ids) */
  normalDayOrder: string[];
}

export interface ChecklistTexts {
  declarationTitle: string;
  declarationSubtitle: string;
  declarationHeading: string;
  declarationStatement: string;
  declarationLinkLabel: string;
  rulesTitle: string;
  rulesSubtitle: string;
  rulesIntro: string;
  rules: { title: string; text: string }[];
  passBannerTitle: string;
  passBannerText: string;
}

export interface ChecklistConfig {
  schemaVersion: 1;
  /** 0 = Sunday ... 6 = Saturday (Malaysia time) */
  weeklyDay: number;
  checkpoints: ChecklistCheckpoint[];
  templates: ChecklistTemplate[];
  texts: ChecklistTexts;
}

export interface ResolvedChecklistItem {
  id: string;
  code: number;
  category: string;
  title: string;
  subtext: string;
  slots: CheckpointSlot[];
  requiredPhotos: number;
  sample?: ExamplePhotoGuide;
  subChecks: ChecklistSubCheck[];
  defectTags: string[];
  banner: ChecklistBanner;
  cameraConfirm: ChecklistCameraConfirm | null;
}

export interface ResolvedChecklist {
  templateId: ChecklistTemplateId;
  isWeeklyDay: boolean;
  /** Published version the cards came from (0 = built-in) */
  version: number;
  label: string;
  items: ResolvedChecklistItem[];
  texts: ChecklistTexts;
}

export function templateIdForVehicle(vehicle?: { truckCategory?: string; model?: string } | null): ChecklistTemplateId {
  return isFeederVehicle(vehicle) ? 'Feeder' : 'Small Truck';
}

export function builtInSampleSvg(key?: string): string {
  return (key && CHECKPOINT_EXAMPLES[key]?.exampleImageSvg) || '';
}

export const BUILT_IN_SAMPLE_SVG_KEYS = Object.keys(CHECKPOINT_EXAMPLES);

const includes = (freq: ChecklistFrequency | undefined, isWeeklyDay: boolean) =>
  (freq || 'daily') === 'daily' || (freq === 'weekly' && isWeeklyDay);

function getTemplate(config: ChecklistConfig, templateId: ChecklistTemplateId): ChecklistTemplate | undefined {
  return config.templates.find((t) => t.id === templateId);
}

export const normalizeBranchCode = (branch?: string | null) => String(branch || '').trim().toUpperCase();

/** The frequency and photo slots that apply to one branch (its own setting, or the default) */
export function getBranchSetting(entry: ChecklistTemplateEntry, branch?: string | null): ChecklistBranchSetting & { custom: boolean } {
  const own = entry.branchOverrides?.[normalizeBranchCode(branch)];
  if (own) return { ...own, custom: true };
  return { frequency: entry.frequency, slotFrequency: entry.slotFrequency, custom: false };
}

/** Every branch that has its own setting somewhere in the config */
export function getCustomisedBranches(config: ChecklistConfig): string[] {
  const set = new Set<string>();
  for (const t of config.templates) for (const e of t.entries) Object.keys(e.branchOverrides || {}).forEach((b) => set.add(b));
  return [...set].sort();
}

export function resolveSubChecks(config: ChecklistConfig, templateId: ChecklistTemplateId, checkpointId: string): ChecklistSubCheck[] {
  const entry = getTemplate(config, templateId)?.entries.find((e) => e.checkpointId === checkpointId);
  if (entry?.subChecks) return entry.subChecks;
  return config.checkpoints.find((c) => c.id === checkpointId)?.subChecks || [];
}

function resolveSample(cp: ChecklistCheckpoint): ExamplePhotoGuide | undefined {
  if (!cp.sample?.enabled) return undefined;
  const slots: NonNullable<ExamplePhotoGuide['slots']> = {};
  for (const slot of cp.slots) {
    const s = slot.sample;
    if (s && (s.title || s.hint || s.fileName || s.imageUrl)) {
      slots[slot.index] = { title: s.title || '', hint: s.hint || '', fileName: s.fileName || '', realPhotoPath: s.imageUrl || undefined };
    }
  }
  return {
    id: cp.id,
    title: cp.sample.title,
    description: cp.sample.description,
    exampleImageSvg: builtInSampleSvg(cp.sample.fallbackSvg),
    realPhotoPath: cp.sample.imageUrl || undefined,
    fileName: cp.sample.fileName || undefined,
    instructions: cp.sample.instructions,
    ...(Object.keys(slots).length > 0 ? { slots } : {}),
  };
}

export function resolveChecklist(
  config: ChecklistConfig,
  opts: {
    vehicle?: { truckCategory?: string; model?: string; branch?: string } | null;
    templateId?: ChecklistTemplateId;
    /** Branch (depot) of the truck; default = the vehicle's branch */
    branch?: string | null;
    isWeeklyDay: boolean;
    version?: number;
  }
): ResolvedChecklist {
  const templateId = opts.templateId || templateIdForVehicle(opts.vehicle);
  const branch = normalizeBranchCode(opts.branch ?? opts.vehicle?.branch);
  const template = getTemplate(config, templateId);
  const byId = new Map<string, ChecklistCheckpoint>(config.checkpoints.map((c) => [c.id, c]));
  const isWeeklyDay = opts.isWeeklyDay;

  let entries = (template?.entries || []).filter((e) => {
    const cp = byId.get(e.checkpointId);
    return cp && cp.active && includes(getBranchSetting(e, branch).frequency, isWeeklyDay);
  });
  if (!isWeeklyDay && template) {
    const order = new Map(template.normalDayOrder.map((id, i) => [id, i]));
    entries = entries
      .map((e, i) => ({ e, i }))
      .sort((a, b) => (order.get(a.e.checkpointId) ?? 10_000 + a.i) - (order.get(b.e.checkpointId) ?? 10_000 + b.i))
      .map((x) => x.e);
  }

  const items: ResolvedChecklistItem[] = entries.map((entry, idx) => {
    const cp = byId.get(entry.checkpointId)!;
    const setting = getBranchSetting(entry, branch);
    const slots: CheckpointSlot[] = cp.slots
      .filter((s) => includes(setting.slotFrequency?.[String(s.index)], isWeeklyDay))
      .map((s) => ({ index: s.index, name: s.name, shortLabel: s.shortLabel, description: s.description }));
    return {
      id: cp.id,
      code: idx + 1,
      category: cp.category,
      title: (!isWeeklyDay && entry.normalDayTitle) || cp.title,
      subtext: (!isWeeklyDay && entry.normalDaySubtext) || cp.subtext,
      slots,
      requiredPhotos: slots.length,
      sample: resolveSample(cp),
      subChecks: entry.subChecks || cp.subChecks,
      defectTags: cp.defectTags,
      banner: cp.banner,
      cameraConfirm: cp.cameraConfirm,
    };
  });

  const photos = items.reduce((n, it) => n + it.requiredPhotos, 0);
  const rawLabel = (isWeeklyDay ? template?.weeklyDayLabel : template?.normalDayLabel) || '';
  return {
    templateId,
    isWeeklyDay,
    version: opts.version ?? 0,
    label: rawLabel.replace(/\{points\}/g, String(items.length)).replace(/\{photos\}/g, String(photos)),
    items,
    texts: config.texts,
  };
}

/** A fresh set of cards for a driver: every checkpoint "Pass", every sub-check ticked */
export function createInspectionItems(resolved: ResolvedChecklist): InspectionCheckItem[] {
  return resolved.items.map((item) => ({
    id: item.id,
    code: item.code,
    category: item.category,
    title: item.title,
    subtext: item.subtext,
    status: 'Pass' as const,
    dashboardChecks:
      item.id === 'dashboard_warnings'
        ? { engineLightOff: true, doubleSignalOk: true, batteryLightOff: true, oilLightOff: true }
        : undefined,
    systemChecks: Object.fromEntries(item.subChecks.map((c) => [c.key, true])),
  }));
}

/** Audit / export columns: every checkpoint ever defined (also inactive ones, for old records) */
export function getAuditCheckpointDefs(config: ChecklistConfig): { key: string; code: number; name: string }[] {
  return [...config.checkpoints]
    .sort((a, b) => a.code - b.code)
    .map((c) => ({ key: c.id, code: c.code, name: c.auditName || c.title }));
}

// ----------------------------------------------------------------------------------------
// Cleaning and validating a config that came from outside (API body, file on disk)
// ----------------------------------------------------------------------------------------

const LIMITS = { checkpoints: 60, slots: 12, subChecks: 30, defectTags: 40, instructions: 12, rules: 20, steps: 6, branches: 100 };
const BRANCH_RE = /^[A-Z0-9_-]{1,20}$/;
const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v : v == null ? '' : String(v)).trim().slice(0, max);
const optStr = (v: unknown, max = 300): string | undefined => {
  const s = str(v, max);
  return s ? s : undefined;
};
const arr = <T>(v: unknown, max: number, map: (x: any) => T): T[] => (Array.isArray(v) ? v.slice(0, max).map(map) : []);
const freq = (v: unknown): ChecklistFrequency => (v === 'weekly' || v === 'off' ? v : 'daily');
const subCheck = (x: any): ChecklistSubCheck => ({ key: str(x?.key, 60), label: str(x?.label, 200), ...(optStr(x?.subtext, 300) ? { subtext: optStr(x?.subtext, 300) } : {}) });

/** Copies only known fields, with types and lengths enforced. Never throws. */
export function normalizeChecklistConfig(input: any): ChecklistConfig {
  const checkpoints: ChecklistCheckpoint[] = arr(input?.checkpoints, LIMITS.checkpoints, (c: any) => ({
    id: str(c?.id, 60),
    code: Number.isFinite(Number(c?.code)) ? Math.trunc(Number(c.code)) : 0,
    auditName: str(c?.auditName, 120),
    active: c?.active !== false,
    category: str(c?.category, 120),
    title: str(c?.title, 200),
    subtext: str(c?.subtext, 1000),
    slots: arr(c?.slots, LIMITS.slots, (s: any) => {
      const sample: ChecklistSlotSample = {};
      if (optStr(s?.sample?.title, 200)) sample.title = optStr(s.sample.title, 200);
      if (optStr(s?.sample?.hint, 300)) sample.hint = optStr(s.sample.hint, 300);
      if (optStr(s?.sample?.fileName, 120)) sample.fileName = optStr(s.sample.fileName, 120);
      if (optStr(s?.sample?.imageUrl, 300)) sample.imageUrl = optStr(s.sample.imageUrl, 300);
      return {
        index: Number.isFinite(Number(s?.index)) ? Math.trunc(Number(s.index)) : -1,
        name: str(s?.name, 120),
        shortLabel: str(s?.shortLabel, 60),
        description: str(s?.description, 300),
        ...(Object.keys(sample).length > 0 ? { sample } : {}),
      };
    }),
    sample: {
      enabled: Boolean(c?.sample?.enabled),
      title: str(c?.sample?.title, 200),
      description: str(c?.sample?.description, 500),
      instructions: arr(c?.sample?.instructions, LIMITS.instructions, (x) => str(x, 200)).filter(Boolean),
      ...(optStr(c?.sample?.fileName, 120) ? { fileName: optStr(c.sample.fileName, 120) } : {}),
      ...(optStr(c?.sample?.imageUrl, 300) ? { imageUrl: optStr(c.sample.imageUrl, 300) } : {}),
      ...(optStr(c?.sample?.fallbackSvg, 60) ? { fallbackSvg: optStr(c.sample.fallbackSvg, 60) } : {}),
    },
    subChecks: arr(c?.subChecks, LIMITS.subChecks, subCheck),
    defectTags: arr(c?.defectTags, LIMITS.defectTags, (x) => str(x, 200)).filter(Boolean),
    banner: {
      icon: c?.banner?.icon === 'key' ? 'key' : 'flash',
      title: str(c?.banner?.title, 200),
      subtitle: str(c?.banner?.subtitle, 300),
    },
    cameraConfirm: c?.cameraConfirm
      ? {
          title: str(c.cameraConfirm.title, 200),
          subtitle: str(c.cameraConfirm.subtitle, 300),
          steps: arr(c.cameraConfirm.steps, LIMITS.steps, (x: any) => ({ title: str(x?.title, 120), text: str(x?.text, 300) })),
          confirmLabel: str(c.cameraConfirm.confirmLabel, 120),
        }
      : null,
  }));

  const ids = new Set(checkpoints.map((c) => c.id));
  const templates: ChecklistTemplate[] = CHECKLIST_TEMPLATE_IDS.map((tid) => {
    const raw = Array.isArray(input?.templates) ? input.templates.find((t: any) => t?.id === tid) : undefined;
    const seen = new Set<string>();
    const entries: ChecklistTemplateEntry[] = [];
    for (const e of Array.isArray(raw?.entries) ? raw.entries : []) {
      const id = str(e?.checkpointId, 60);
      if (!ids.has(id) || seen.has(id)) continue;
      seen.add(id);
      const cp = checkpoints.find((c) => c.id === id)!;
      const slotFreq = (raw: any): Record<string, ChecklistFrequency> => {
        const out: Record<string, ChecklistFrequency> = {};
        for (const s of cp.slots) {
          const f = raw?.[String(s.index)];
          if (f === 'weekly' || f === 'off') out[String(s.index)] = f;
        }
        return out;
      };
      const branchOverrides: Record<string, ChecklistBranchSetting> = {};
      if (e?.branchOverrides && typeof e.branchOverrides === 'object') {
        for (const [rawCode, setting] of Object.entries(e.branchOverrides).slice(0, LIMITS.branches)) {
          const code = normalizeBranchCode(rawCode);
          if (!BRANCH_RE.test(code)) continue;
          branchOverrides[code] = { frequency: freq((setting as any)?.frequency), slotFrequency: slotFreq((setting as any)?.slotFrequency) };
        }
      }
      entries.push({
        checkpointId: id,
        frequency: freq(e?.frequency),
        slotFrequency: slotFreq(e?.slotFrequency),
        ...(Object.keys(branchOverrides).length > 0 ? { branchOverrides } : {}),
        ...(Array.isArray(e?.subChecks) ? { subChecks: arr(e.subChecks, LIMITS.subChecks, subCheck) } : {}),
        ...(optStr(e?.normalDayTitle, 200) ? { normalDayTitle: optStr(e.normalDayTitle, 200) } : {}),
        ...(optStr(e?.normalDaySubtext, 1000) ? { normalDaySubtext: optStr(e.normalDaySubtext, 1000) } : {}),
      });
    }
    // Every checkpoint has an entry in every template (a new one starts as "off")
    for (const cp of checkpoints) {
      if (!seen.has(cp.id)) entries.push({ checkpointId: cp.id, frequency: 'off', slotFrequency: {} });
    }
    const order: string[] = [];
    for (const id of Array.isArray(raw?.normalDayOrder) ? raw.normalDayOrder : []) {
      const clean = str(id, 60);
      if (ids.has(clean) && !order.includes(clean)) order.push(clean);
    }
    for (const e of entries) if (!order.includes(e.checkpointId)) order.push(e.checkpointId);
    return {
      id: tid,
      normalDayLabel: str(raw?.normalDayLabel, 200),
      weeklyDayLabel: str(raw?.weeklyDayLabel, 200),
      entries,
      normalDayOrder: order,
    };
  });

  const t = input?.texts || {};
  const texts: ChecklistTexts = {
    declarationTitle: str(t.declarationTitle, 200),
    declarationSubtitle: str(t.declarationSubtitle, 300),
    declarationHeading: str(t.declarationHeading, 200),
    declarationStatement: str(t.declarationStatement, 2000),
    declarationLinkLabel: str(t.declarationLinkLabel, 200),
    rulesTitle: str(t.rulesTitle, 200),
    rulesSubtitle: str(t.rulesSubtitle, 300),
    rulesIntro: str(t.rulesIntro, 1000),
    rules: arr(t.rules, LIMITS.rules, (r: any) => ({ title: str(r?.title, 200), text: str(r?.text, 1000) })),
    passBannerTitle: str(t.passBannerTitle, 200),
    passBannerText: str(t.passBannerText, 500),
  };

  const weeklyDay = Math.trunc(Number(input?.weeklyDay));
  return {
    schemaVersion: 1,
    weeklyDay: Number.isFinite(weeklyDay) ? weeklyDay : 6,
    checkpoints,
    templates,
    texts,
  };
}

const ID_RE = /^[a-z0-9_]{2,60}$/;
const KEY_RE = /^[a-z0-9_]{1,60}$/;
const IMAGE_RE = /^\/sample-photos\/[A-Za-z0-9_\-/]+\.(jpe?g|png|webp|svg)$/i;

/**
 * Problems that must be fixed before a config can be saved. `lockedIds` are checkpoints that
 * were already used (built-in or published): they may be switched off but never removed.
 */
export function validateChecklistConfig(config: ChecklistConfig, lockedIds: Iterable<string> = []): string[] {
  const errors: string[] = [];
  if (!Number.isInteger(config.weeklyDay) || config.weeklyDay < 0 || config.weeklyDay > 6) {
    errors.push('The weekly day must be a day of the week.');
  }
  if (config.checkpoints.length === 0) errors.push('There must be at least one checkpoint.');

  const ids = new Set<string>();
  const codes = new Map<number, string>();
  for (const cp of config.checkpoints) {
    const label = cp.title || cp.id || '(untitled)';
    if (!ID_RE.test(cp.id)) errors.push(`"${label}": the ID must be 2-60 lowercase letters, digits or _.`);
    if (ids.has(cp.id)) errors.push(`Two checkpoints use the ID "${cp.id}".`);
    ids.add(cp.id);
    if (!Number.isInteger(cp.code) || cp.code < 1 || cp.code > 999) errors.push(`"${label}": the audit number must be 1-999.`);
    else if (codes.has(cp.code)) errors.push(`"${label}" and "${codes.get(cp.code)}" use the same audit number ${cp.code}.`);
    else codes.set(cp.code, label);
    if (!cp.title) errors.push(`Checkpoint "${cp.id}": the title is empty.`);
    if (!cp.auditName) errors.push(`"${label}": the audit name is empty.`);
    const slotIdx = new Set<number>();
    for (const s of cp.slots) {
      if (!Number.isInteger(s.index) || s.index < 0 || s.index > 99) errors.push(`"${label}": a photo slot has an invalid number.`);
      if (slotIdx.has(s.index)) errors.push(`"${label}": two photo slots use number ${s.index}.`);
      slotIdx.add(s.index);
      if (!s.name) errors.push(`"${label}": a photo slot has no name.`);
      if (s.sample?.imageUrl && (!IMAGE_RE.test(s.sample.imageUrl) || s.sample.imageUrl.includes('..'))) {
        errors.push(`"${label}" / ${s.name}: the sample photo address is not allowed.`);
      }
    }
    if (cp.sample.imageUrl && (!IMAGE_RE.test(cp.sample.imageUrl) || cp.sample.imageUrl.includes('..'))) {
      errors.push(`"${label}": the sample photo address is not allowed.`);
    }
    if (cp.sample.fallbackSvg && !BUILT_IN_SAMPLE_SVG_KEYS.includes(cp.sample.fallbackSvg)) {
      errors.push(`"${label}": unknown built-in drawing "${cp.sample.fallbackSvg}".`);
    }
    if (cp.sample.enabled && !cp.sample.title) errors.push(`"${label}": the sample photo title is empty.`);
    const checkKeys = (list: ChecklistSubCheck[], where: string) => {
      const keys = new Set<string>();
      for (const sc of list) {
        if (!KEY_RE.test(sc.key)) errors.push(`${where}: sub-check key "${sc.key}" must be lowercase letters, digits or _.`);
        if (keys.has(sc.key)) errors.push(`${where}: two sub-checks use the key "${sc.key}".`);
        keys.add(sc.key);
        if (!sc.label) errors.push(`${where}: a sub-check has no text.`);
      }
    };
    checkKeys(cp.subChecks, `"${label}"`);
    if (!cp.banner.title) errors.push(`"${label}": the banner title is empty.`);
    if (cp.cameraConfirm && (!cp.cameraConfirm.title || !cp.cameraConfirm.confirmLabel)) {
      errors.push(`"${label}": the pop-up before the camera needs a title and a button text.`);
    }
    for (const t of config.templates) {
      const e = t.entries.find((x) => x.checkpointId === cp.id);
      if (e?.subChecks) checkKeys(e.subChecks, `"${label}" (${t.id})`);
    }
  }

  for (const id of lockedIds) {
    if (!ids.has(id)) errors.push(`Checkpoint "${id}" is used by past inspections: switch it off instead of deleting it.`);
  }

  for (const t of config.templates) {
    const branches = new Set<string>();
    t.entries.forEach((e) => Object.keys(e.branchOverrides || {}).forEach((b) => branches.add(b)));
    for (const branch of ['', ...branches]) {
      for (const weekly of [false, true]) {
        const r = resolveChecklist(config, { templateId: t.id, branch, isWeeklyDay: weekly });
        if (r.items.length === 0) {
          errors.push(`${t.id}${branch ? ` (branch ${branch})` : ''}: no checkpoint is active on ${weekly ? 'the weekly day' : 'normal days'}.`);
        }
      }
    }
  }
  return errors;
}

export function cloneChecklistConfig(config: ChecklistConfig): ChecklistConfig {
  return JSON.parse(JSON.stringify(config));
}
