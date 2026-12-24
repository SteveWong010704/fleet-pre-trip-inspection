import type { Driver, InspectionCheckItem, InspectionPhoto, InspectionRecord, Vehicle } from '../src/types';
import { knownPosition } from '../src/lib/position';

export type NewInspection = Omit<InspectionRecord, 'id' | 'timestamp' | 'formattedDate'>;

/** Something in the submitted inspection cannot be used; the message is shown to the driver. */
export class SubmissionError extends Error {}

const MAX_ITEMS = 60;
const MAX_PHOTOS = 80;
export const MAX_ODOMETER = 9_999_999;

const text = (v: unknown, max: number): string => (v == null || typeof v === 'object' ? '' : String(v)).trim().slice(0, max);
const optional = (v: unknown, max: number): string | undefined => text(v, max) || undefined;

/** A number in the given range, or null when nothing (or nonsense) was filled in. */
export function numberOrNull(v: unknown, min: number, max: number): number | null {
  if (v == null || typeof v === 'boolean' || (typeof v === 'string' && !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function ticks(v: unknown): Record<string, boolean> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const entries = Object.entries(v).slice(0, 60).map(([key, on]) => [key.slice(0, 100), Boolean(on)] as const);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const isPhotoData = (v: unknown): v is string => typeof v === 'string' && /^data:image\/(jpeg|jpg|png|webp);base64,/i.test(v);

function readItem(raw: any): InspectionCheckItem {
  const status = raw?.status === 'Fail' || raw?.status === 'NA' ? raw.status : 'Pass';
  const item: InspectionCheckItem = {
    id: text(raw?.id, 100),
    code: numberOrNull(raw?.code, 0, 999) ?? 0,
    category: text(raw?.category, 100),
    title: text(raw?.title, 200),
    subtext: text(raw?.subtext, 500),
    status,
  };
  const note = optional(raw?.defectNote, 2000);
  if (note) item.defectNote = note;
  if (Array.isArray(raw?.defectTags)) item.defectTags = raw.defectTags.slice(0, 40).map((t: unknown) => text(t, 200)).filter(Boolean);
  const dashboard = ticks(raw?.dashboardChecks);
  if (dashboard) item.dashboardChecks = dashboard as InspectionCheckItem['dashboardChecks'];
  const checks = ticks(raw?.systemChecks);
  if (checks) item.systemChecks = checks;
  if (isPhotoData(raw?.photoUrl)) item.photoUrl = raw.photoUrl;
  return item;
}

function readPhoto(raw: any): InspectionPhoto {
  const uploadId = optional(raw?.uploadId, 60);
  if (!uploadId && !isPhotoData(raw?.url)) {
    throw new SubmissionError(`The photo of "${text(raw?.itemTitle, 100) || text(raw?.itemId, 100) || 'one check point'}" did not arrive. Please take it again.`);
  }
  const taken = new Date(raw?.timestamp ?? Date.now());
  const photo: InspectionPhoto = {
    url: uploadId ? '' : raw.url,
    timestamp: Number.isNaN(taken.getTime()) ? new Date().toISOString() : taken.toISOString(),
    isDefect: raw?.isDefect === true,
  };
  if (uploadId) photo.uploadId = uploadId;
  for (const [key, max] of [['itemId', 100], ['itemTitle', 200], ['caption', 255], ['slotName', 100]] as const) {
    const value = optional(raw?.[key], max);
    if (value) photo[key] = value;
  }
  const slot = numberOrNull(raw?.slotIndex, 0, 99);
  if (slot !== null) photo.slotIndex = Math.floor(slot);
  const gps = knownPosition(raw?.gps);
  if (gps) photo.gps = gps;
  return photo;
}

/**
 * Turns what a phone sent into the inspection that is stored. Only fields the system knows are
 * taken over, and what the system knows better itself (the account, the truck, whether something
 * failed) is never taken from the phone.
 */
export function readSubmission(
  body: any,
  who: { driverId: string; driverName: string; driver?: Driver },
  vehicle?: Vehicle
): NewInspection {
  const { driver } = who;
  const items = (Array.isArray(body.items) ? body.items : []).slice(0, MAX_ITEMS).map(readItem);
  const failed = items.filter((i: InspectionCheckItem) => i.status === 'Fail');
  const withoutNote = failed.find((i: InspectionCheckItem) => !i.defectNote);
  if (withoutNote) {
    throw new SubmissionError(`Validation Error: Defect remark is mandatory for failed checkpoint #${withoutNote.code || ''} (${withoutNote.title || withoutNote.id}).`);
  }
  if (Array.isArray(body.photos) && body.photos.length > MAX_PHOTOS) {
    throw new SubmissionError(`Too many photos (${body.photos.length}). The most is ${MAX_PHOTOS}.`);
  }
  const branch = vehicle?.branch || optional(body.vehicleBranch, 50) || driver?.depot || 'KL';
  const odometer = numberOrNull(body.odometer, 1, MAX_ODOMETER);
  const fuel = numberOrNull(body.fuelLevel, 0, 100);
  const signature = isPhotoData(body.signature) ? body.signature : undefined;
  const checklistVersion = numberOrNull(body.checklistVersion, 0, 1_000_000);
  const gpsLocation = knownPosition(body.gpsLocation);

  return {
    driverId: who.driverId,
    driverName: who.driverName,
    driverDesignation: driver?.designation || text(body.driverDesignation, 50),
    driverDepot: driver?.depot || text(body.driverDepot, 50),
    vehicleNo: vehicle?.vehicleNo || text(body.vehicleNo, 50).toUpperCase(),
    vehicleBrand: vehicle?.brand || text(body.vehicleBrand, 100),
    vehicleModel: vehicle?.model || text(body.vehicleModel, 100),
    vehicleBranch: branch,
    truckCategory: vehicle?.truckCategory || (body.truckCategory === 'Feeder' ? 'Feeder' : 'Small Truck'),
    route: vehicle?.area || vehicle?.assignedRoute || optional(body.route, 150) || `${branch}01`,
    odometer: odometer === null ? null : Math.round(odometer),
    fuelLevel: fuel === null ? null : Math.round(fuel),
    healthDeclaration: body.healthDeclaration !== false,
    overallResult: failed.length > 0 || body.overallResult === 'Fail' ? 'Fail' : 'Pass',
    defectCount: failed.length,
    defectSummary: failed.length > 0 ? failed.map((i: InspectionCheckItem) => `${i.title || i.id}: ${i.defectNote}`).join('; ') : optional(body.defectSummary, 4000),
    items,
    photos: (Array.isArray(body.photos) ? body.photos : []).map(readPhoto),
    ...(gpsLocation ? { gpsLocation } : {}),
    ...(signature ? { signature } : {}),
    ...(checklistVersion !== null ? { checklistVersion } : {}),
    ...(optional(body.submissionId, 80) ? { submissionId: optional(body.submissionId, 80) } : {}),
  };
}
