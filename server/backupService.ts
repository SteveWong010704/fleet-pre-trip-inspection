import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { InspectionRecord, AuditLog } from '../src/types';
import { logger } from './logger';
import { klDateTimeSeconds } from '../src/lib/klTime';
import { DATA_DIR, UPLOADS_DIR, BACKUPS_FALLBACK_DIR, WRITABLE_ROOT } from './paths';
import { writeZip, type ZipSource } from './backup/zipStream';
import { contentHashOf, dayPhotos, mergeAuditLogs, mergeInspections } from './backup/dayContent';

/** The ZIP reader for restoring; the server also runs without it. */
async function loadAdmZip(): Promise<any> {
  try {
    const mod: any = await import('adm-zip');
    return mod.default || mod;
  } catch {
    return null;
  }
}

export interface DayBackupDetail {
  date: string; // YYYY-MM-DD
  folderName: string;
  folderPath: string;
  inspectionsCount: number;
  auditLogsCount: number;
  photosCount: number;
  totalSizeKb: number;
  hasZip: boolean;
  zipPath?: string;
  lastUpdated: string;
}

export interface BackupStatus {
  backupRootDir: string;
  retentionDays: number;
  existingDays: DayBackupDetail[];
  lastBackupTime: string | null;
  lastBackupSizeKb: number;
  totalBackupsRun: number;
  status: 'idle' | 'running' | 'error';
  lastError?: string;
}

let lastBackupTime: string | null = null;
let lastBackupSizeKb: number = 0;
let totalBackupsRun: number = 0;
let debounceTimer: NodeJS.Timeout | null = null;
let cachedBackupStatus: { status: BackupStatus; timestamp: number } | null = null;
const BACKUP_STATUS_CACHE_TTL_MS = 30000; // 30 seconds; status is metadata and should not trigger repeated disk scans

export function invalidateBackupStatusCache() {
  cachedBackupStatus = null;
}

/**
 * Determines backup root directory:
 * Prefers D:\FleetInspection_Backup on Windows, with fallback to ./backups on non-Windows/containers.
 * Can be overridden with process.env.BACKUP_DIR
 */
export function getBackupRootDir(): string {
  if (process.env.BACKUP_DIR) {
    const custom = process.env.BACKUP_DIR.trim();
    if (!fs.existsSync(custom)) {
      try {
        fs.mkdirSync(custom, { recursive: true });
      } catch {}
    }
    return custom;
  }

  // Test if Windows D:\ is available and writable
  if (process.platform === 'win32' || fs.existsSync('D:\\')) {
    try {
      const winDir = 'D:\\FleetInspection_Backup';
      if (!fs.existsSync(winDir)) {
        fs.mkdirSync(winDir, { recursive: true });
      }
      return winDir;
    } catch {
      // Fall through to project directory fallback
    }
  }

  const fallbackDir = BACKUPS_FALLBACK_DIR;
  if (!fs.existsSync(fallbackDir)) {
    fs.mkdirSync(fallbackDir, { recursive: true });
  }
  return fallbackDir;
}

/**
 * Helper to generate CSV string for Inspection Records
 */
function generateInspectionsCsv(inspections: InspectionRecord[]): string {
  const headers = [
    'Inspection ID',
    'Date & Time',
    'Vehicle Plate',
    'Make & Model',
    'Depot',
    'Driver Name',
    'Driver ID',
    'Result',
    'Defects Count',
    'Defect Summary',
    'Odometer (KM)',
    'Fuel / Energy (%)',
    'GPS Lat',
    'GPS Lng',
    'GPS Address',
    'Photos Count',
  ];

  const rows = inspections.map((r) => [
    `"${r.id || ''}"`,
    `"${r.formattedDate || r.timestamp || ''}"`,
    `"${r.vehicleNo || ''}"`,
    `"${r.vehicleBrand || ''} ${r.vehicleModel || ''}"`,
    `"${r.vehicleBranch || r.driverDepot || ''}"`,
    `"${r.driverName || ''}"`,
    `"${r.driverId || ''}"`,
    `"${r.overallResult || ''}"`,
    r.defectCount || 0,
    `"${(r.defectSummary || '').replace(/"/g, '""')}"`,
    r.odometer || 0,
    r.fuelLevel || 0,
    r.gpsLocation?.lat || '',
    r.gpsLocation?.lng || '',
    `"${(r.gpsLocation?.address || '').replace(/"/g, '""')}"`,
    Array.isArray(r.photos) ? r.photos.length : 0,
  ]);

  return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

/**
 * Helper to generate CSV string for Audit Logs
 */
function generateAuditLogsCsv(logs: AuditLog[]): string {
  const headers = ['Log ID', 'Timestamp', 'Event Type', 'Operator', 'IP Address', 'Severity', 'Details'];

  const rows = logs.map((l) => [
    `"${l.id || ''}"`,
    `"${l.timestamp || ''}"`,
    `"${l.eventType || ''}"`,
    `"${l.operator || ''}"`,
    `"${l.ip || ''}"`,
    `"${l.severity || ''}"`,
    `"${(l.details || '').replace(/"/g, '""')}"`,
  ]);

  return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
}

const fsp = fs.promises;

const klDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Business date (YYYY-MM-DD) in Malaysia time. Backups used to bucket by the UTC date, so anything
 * recorded between 00:00 and 08:00 local time landed in the previous day's backup, while the
 * uploads folders and the UI use the Malaysia date.
 */
function klDateKey(input?: string | Date): string {
  const d = input ? new Date(input) : new Date();
  return isNaN(d.getTime()) ? '' : klDateFormatter.format(d);
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Lets pending HTTP requests (e.g. logins) run between chunks of backup work. */
const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

const klHour = (date: Date) =>
  Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', hour12: false }).format(date)) % 24;

/**
 * Peak inspection rush (04:00-09:59 & 17:00-19:59, Malaysia time).
 * Automatic (non-manual) backups never start during these hours.
 * The morning rush starts around 04:00 (most inspections are submitted 04:00-08:00).
 */
export function isPeakHours(date: Date = new Date()): boolean {
  const hour = klHour(date);
  return (hour >= 4 && hour <= 9) || (hour >= 17 && hour <= 19);
}

/** 00:00-03:59 Malaysia time: nobody is inspecting, so ZIP files of finished days are renewed then. */
const isQuietNight = (date: Date = new Date()) => klHour(date) < 4;

/**
 * Helper to calculate total directory size in bytes (non-blocking)
 */
async function getDirectorySizeBytes(dirPath: string): Promise<number> {
  let total = 0;
  try {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await getDirectorySizeBytes(full);
      } else {
        try {
          total += (await fsp.stat(full)).size;
        } catch {}
      }
    }
  } catch {}
  return total;
}

export interface DailyBackupResult {
  success: boolean;
  backupRootDir: string;
  backedUpDates: string[];
  retainedDays: string[];
  purgedDays: string[];
  totalPhotosSaved: number;
  error?: string;
}

/** manifest.json of a day's backup folder */
interface DayManifest {
  backupDate: string;
  /** 2 = one copy of each photo under its own name; missing = a folder made before that */
  format?: number;
  /** Fingerprint of the records in the folder (before format 2: of the live records) */
  contentHash: string;
  /** Fingerprint of the live records at the last run; the same again = nothing to do */
  sourceHash?: string;
  /** The live store file that fleet_store_snapshot.json was copied from */
  storeStamp?: string;
  /** contentHash of the records inside the ZIP file; different = the ZIP is out of date */
  zipHash?: string;
  timestamp: string;
  inspectionsCount: number;
  auditLogsCount: number;
  photosCount: number;
  missingPhotos?: number;
  folderSizeKb: number;
  triggerReason: string;
  platform: string;
  backupRootDir: string;
}

const MANIFEST_FORMAT = 2;
/** Kept in the folder on the server, never in a ZIP or a download (staff accounts) */
const SERVER_ONLY_DIR = 'server_only';

const dayFolderOf = (dateStr: string) => path.join(getBackupRootDir(), `backup_${dateStr}`);
const zipFileOf = (dateStr: string) => path.join(getBackupRootDir(), `backup_${dateStr}.zip`);
const manifestFileOf = (dateStr: string) => path.join(dayFolderOf(dateStr), 'manifest.json');

async function readJson<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf-8')) as T;
  } catch {
    return null;
  }
}

/** Never leaves a half-written file behind: the next run reads these files back. */
async function writeFileSafely(file: string, text: string): Promise<void> {
  const tmp = `${file}.tmp`;
  await fsp.writeFile(tmp, text, 'utf-8');
  await fsp.rename(tmp, file);
}

/** Records already in a day's folder. A damaged file is set aside instead of being overwritten. */
async function readSavedList<T>(file: string): Promise<T[]> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf-8');
  } catch {
    return [];
  }
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list : [];
  } catch (err) {
    logger.error('BACKUP', `Could not read ${path.basename(file)}; it was kept as a .damaged file`, err);
    await fsp.rename(file, `${file}.damaged`).catch(() => {});
    return [];
  }
}

/**
 * Copies a file unless the backup already has it (same size, not older). `twin` is the same file in
 * another day's backup: it is linked instead of stored a second time. Returns the size, or -1 when
 * the file does not exist anywhere.
 */
async function keepCopy(source: string, target: string, twin?: string): Promise<{ bytes: number; copied: boolean }> {
  const from = await fsp.stat(source).catch(() => null);
  const have = await fsp.stat(target).catch(() => null);
  if (!from) return { bytes: have ? have.size : -1, copied: false };
  // Two seconds of tolerance: some file systems store the time that coarsely
  const isSame = (s: fs.Stats | null) => s !== null && s.size === from.size && s.mtimeMs >= from.mtimeMs - 2000;
  if (isSame(have)) return { bytes: from.size, copied: false };
  // Removed first, never written into: the old file may be shared with another day's backup
  if (have) await fsp.rm(target, { force: true });
  await fsp.mkdir(path.dirname(target), { recursive: true });
  if (twin && isSame(await fsp.stat(twin).catch(() => null))) {
    try {
      await fsp.link(twin, target);
      return { bytes: from.size, copied: true };
    } catch {}
  }
  await fsp.copyFile(source, target);
  return { bytes: from.size, copied: true };
}

/** Copies a whole folder with keepCopy(). */
async function keepFolderCopy(source: string, target: string, twin?: string): Promise<void> {
  const entries = await fsp.readdir(source, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    const same = twin ? path.join(twin, entry.name) : undefined;
    if (entry.isDirectory()) await keepFolderCopy(from, to, same);
    else await keepCopy(from, to, same);
  }
}

/** Copies the day's pictures that the backup does not have yet and lists them for the Backup page. */
async function savePhotos(dayFolder: string, dateStr: string, inspections: InspectionRecord[]) {
  const catalog: Record<string, unknown>[] = [];
  const uploadsRoot = path.resolve(UPLOADS_DIR);
  let copied = 0;
  let missing = 0;

  for (const photo of dayPhotos(dateStr, inspections)) {
    const target = path.join(dayFolder, ...photo.target.split('/'));
    let size = -1;
    try {
      if (photo.url.startsWith('data:')) {
        const data = Buffer.from(photo.url.slice(photo.url.indexOf(',') + 1), 'base64');
        const have = await fsp.stat(target).catch(() => null);
        if (have?.size !== data.length) {
          await fsp.mkdir(path.dirname(target), { recursive: true });
          await fsp.writeFile(target, data);
          copied++;
        }
        size = data.length;
      } else {
        const source = path.resolve(WRITABLE_ROOT, photo.url.replace(/^\/+/, ''));
        if (!source.startsWith(uploadsRoot + path.sep)) continue;
        const kept = await keepCopy(source, target);
        size = kept.bytes;
        if (kept.copied) copied++;
      }
    } catch (err) {
      logger.error('BACKUP', `Could not save photo ${photo.target}:`, err);
    }
    if (size < 0) {
      missing++;
      continue;
    }
    if (!photo.listed) continue;
    const { inspection } = photo;
    catalog.push({
      fileName: path.basename(photo.target),
      filePath: photo.target,
      relativePath: photo.target,
      photoUrl: `/api/backup/photos/${dateStr}/${photo.target}`,
      fileSizeKb: Math.round(size / 1024),
      vehicleNo: inspection.vehicleNo,
      driverName: inspection.driverName,
      driverId: inspection.driverId,
      inspectionId: inspection.id,
      itemId: photo.itemId,
      itemTitle: photo.itemTitle,
      caption: photo.caption,
      timestamp: photo.timestamp,
    });
  }
  return { catalog, copied, missing };
}

/** The live data files next to the records: accounts, checklist, email reports, maintenance, ... */
async function saveSystemFiles(dayFolder: string, previousDayFolder: string | null): Promise<void> {
  await fsp.copyFile(path.join(DATA_DIR, 'fleet_store.json'), path.join(dayFolder, 'fleet_store_snapshot.json'));
  const skip = new Set(['fleet_store.json', 'geocode_cache.json', 'rbac_store.json']);
  for (const name of await fsp.readdir(DATA_DIR)) {
    if (name.endsWith('.json') && !skip.has(name)) await fsp.copyFile(path.join(DATA_DIR, name), path.join(dayFolder, name));
  }
  const accounts = path.join(DATA_DIR, 'rbac_store.json');
  if (await pathExists(accounts)) {
    await fsp.mkdir(path.join(dayFolder, SERVER_ONLY_DIR), { recursive: true });
    await fsp.copyFile(accounts, path.join(dayFolder, SERVER_ONLY_DIR, 'rbac_store.json'));
  }
  // Maintenance attachments (quotations, reports, before / after photos) and the checklist's sample photos
  const folders: [string, string][] = [
    [path.join(UPLOADS_DIR, 'maintenance'), 'maintenance_files'],
    [path.join(process.cwd(), 'public', 'sample-photos', 'cms'), 'checklist_sample_photos'],
  ];
  for (const [source, name] of folders) {
    await keepFolderCopy(source, path.join(dayFolder, name), previousDayFolder ? path.join(previousDayFolder, name) : undefined);
  }
}

function summaryOf(dateStr: string, reason: string, dayFolder: string, inspections: InspectionRecord[], auditLogs: AuditLog[], photos: number): string {
  return [
    '================================================================================',
    `FLEET PRE-TRIP INSPECTION SYSTEM - DAILY DATE BACKUP: ${dateStr}`,
    '================================================================================',
    `Backup Created: ${klDateTimeSeconds(new Date())} (UTC+8)`,
    `Trigger Reason: ${reason}`,
    `Storage Location: ${dayFolder}`,
    '',
    '--- 1. INSPECTION RECORDS ---',
    `Total Inspections Conducted on ${dateStr}: ${inspections.length}`,
    `Passed: ${inspections.filter((i) => i.overallResult === 'Pass').length}`,
    `Defects / Grounded: ${inspections.filter((i) => i.overallResult === 'Fail').length}`,
    `JSON File: inspections_${dateStr}.json`,
    `Excel/CSV File: inspections_${dateStr}.csv`,
    '',
    '--- 2. SECURITY AUDIT LOGS ---',
    `Total Audit Trail Events Logged on ${dateStr}: ${auditLogs.length}`,
    `JSON File: audit_logs_${dateStr}.json`,
    `Excel/CSV File: audit_logs_${dateStr}.csv`,
    '',
    '--- 3. PHOTO EVIDENCE ARCHIVE (BY VEHICLE) ---',
    `Total Checkpoint Photos Backed Up: ${photos} image files`,
    `  upload/${dateStr}/[NUMBER_PLATE]/ (every photo once, under the name it has in the system)`,
    `Photo Index Catalog: photos_catalog.json`,
    '',
    '--- 4. FULL SYSTEM RESTORE SNAPSHOT ---',
    `Snapshot File: fleet_store_snapshot.json (contains full fleet & driver registry)`,
    'The other .json files hold the settings, checklist, routes, email reports and maintenance data.',
    '',
    '--- 5. RETENTION POLICY ---',
    'Automatic rolling retention archives. Backups preserved for 90 days.',
    '================================================================================',
  ].join('\n');
}

interface DayData {
  inspections: InspectionRecord[];
  auditLogs: AuditLog[];
}

/** Live records by Malaysia date, in one pass. */
async function groupByDay(inspections: InspectionRecord[], auditLogs: AuditLog[]): Promise<Map<string, DayData>> {
  const days = new Map<string, DayData>();
  const dayOf = (timestamp?: string) => {
    const key = timestamp ? klDateKey(timestamp) : '';
    if (!key) return null;
    if (!days.has(key)) days.set(key, { inspections: [], auditLogs: [] });
    return days.get(key)!;
  };
  for (let i = 0; i < inspections.length; i++) {
    if (i % 1000 === 999) await yieldToEventLoop();
    dayOf(inspections[i].timestamp)?.inspections.push(inspections[i]);
  }
  await yieldToEventLoop();
  for (const log of auditLogs) dayOf(log.timestamp)?.auditLogs.push(log);
  return days;
}

/** Brings one day's folder up to date. Only new or changed records and photos are written. */
async function saveDay(
  dateStr: string,
  live: DayData,
  ctx: { today: string; storeStamp: string; reason: string; previousDayFolder: string | null }
): Promise<{ photos: number; copied: number }> {
  const dayFolder = dayFolderOf(dateStr);
  const manifestFile = manifestFileOf(dateStr);
  const manifest = await readJson<DayManifest>(manifestFile);
  const isToday = dateStr === ctx.today;

  const sourceHash = crypto
    .createHash('sha1')
    .update(JSON.stringify(live.inspections))
    .update('|')
    .update(JSON.stringify(live.auditLogs))
    .digest('hex');
  // Folders made before format 2 keep this same fingerprint in contentHash
  const recordsUnchanged = manifest !== null && (manifest.sourceHash || manifest.contentHash) === sourceHash;
  if (recordsUnchanged && (!isToday || manifest.storeStamp === ctx.storeStamp)) {
    return { photos: Number(manifest.photosCount) || 0, copied: 0 };
  }

  await fsp.mkdir(dayFolder, { recursive: true });
  const inspectionsFile = path.join(dayFolder, `inspections_${dateStr}.json`);
  const auditFile = path.join(dayFolder, `audit_logs_${dateStr}.json`);
  const next: DayManifest = {
    ...(manifest || { contentHash: '', inspectionsCount: 0, auditLogsCount: 0, photosCount: 0, folderSizeKb: 0 }),
    backupDate: dateStr,
    sourceHash,
    timestamp: new Date().toISOString(),
    triggerReason: ctx.reason,
    platform: process.platform,
    backupRootDir: getBackupRootDir(),
  };
  let copied = 0;

  if (!recordsUnchanged) {
    const savedInspections = await readSavedList<InspectionRecord>(inspectionsFile);
    await yieldToEventLoop();
    const savedLogs = await readSavedList<AuditLog>(auditFile);
    const inspections = mergeInspections(savedInspections, live.inspections);
    const auditLogs = mergeAuditLogs(savedLogs, live.auditLogs);
    const contentHash = await contentHashOf(inspections, auditLogs);
    const savedHash = manifest?.format === MANIFEST_FORMAT ? manifest.contentHash : manifest ? await contentHashOf(savedInspections, savedLogs) : '';

    // The same records in another order, or fewer because the live system let go of old ones: nothing to write
    if (contentHash !== savedHash || manifest?.missingPhotos) {
      await writeFileSafely(inspectionsFile, JSON.stringify(inspections, null, 2));
      await yieldToEventLoop();
      await writeFileSafely(path.join(dayFolder, `inspections_${dateStr}.csv`), generateInspectionsCsv(inspections));
      await writeFileSafely(auditFile, JSON.stringify(auditLogs, null, 2));
      await writeFileSafely(path.join(dayFolder, `audit_logs_${dateStr}.csv`), generateAuditLogsCsv(auditLogs));

      const photos = await savePhotos(dayFolder, dateStr, inspections);
      copied = photos.copied;
      await writeFileSafely(path.join(dayFolder, 'photos_catalog.json'), JSON.stringify(photos.catalog, null, 2));
      await writeFileSafely(path.join(dayFolder, 'SUMMARY.txt'), summaryOf(dateStr, ctx.reason, dayFolder, inspections, auditLogs, photos.catalog.length));

      next.format = MANIFEST_FORMAT;
      next.contentHash = contentHash;
      next.inspectionsCount = inspections.length;
      next.auditLogsCount = auditLogs.length;
      next.photosCount = photos.catalog.length;
      next.missingPhotos = photos.missing || undefined;
      next.folderSizeKb = Math.round((await getDirectorySizeBytes(dayFolder)) / 1024);
      // A photo that is still being written: look again next time (only worth it for a recent day)
      if (photos.missing > 0 && Date.now() - new Date(`${dateStr}T00:00:00+08:00`).getTime() < 2 * 86_400_000) next.sourceHash = '';
      if (photos.missing > 0) logger.warn('BACKUP', `${photos.missing} photo(s) of ${dateStr} are not on the server`);
    } else if (manifest && manifest.format !== MANIFEST_FORMAT) {
      // Checked and complete, so its ZIP is up to date as well
      next.format = MANIFEST_FORMAT;
      next.contentHash = contentHash;
      next.zipHash = contentHash;
    }
  }

  if (isToday || !(await pathExists(path.join(dayFolder, 'fleet_store_snapshot.json')))) {
    try {
      await saveSystemFiles(dayFolder, ctx.previousDayFolder);
      next.storeStamp = ctx.storeStamp;
    } catch (err) {
      logger.error('BACKUP', 'Could not copy the system files:', err);
    }
  }

  await writeFileSafely(manifestFile, JSON.stringify(next, null, 2));
  return { photos: next.photosCount, copied };
}

/** Files of a day's folder that belong in its ZIP: each photo once, and no staff accounts. */
export async function dayZipSources(dateStr: string): Promise<ZipSource[]> {
  const dayFolder = dayFolderOf(dateStr);
  const files: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    const entries = await fsp.readdir(path.join(dayFolder, rel), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const name = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(name);
      else if (!entry.name.endsWith('.tmp')) files.push(name);
    }
  };
  await walk('');

  const present = new Set(files);
  const hasUploadFolder = files.some((f) => f.startsWith('upload/'));
  // Folders made before format 2 hold each photo under two names, twice. The name its record
  // points to is the one a restore needs.
  const wanted = new Set(dayPhotos(dateStr, await readSavedList<InspectionRecord>(path.join(dayFolder, `inspections_${dateStr}.json`))).map((p) => p.target));
  const folderOf = (f: string) => f.slice(0, f.lastIndexOf('/'));
  const incomplete = new Set([...wanted].filter((t) => !present.has(t)).map(folderOf));
  const wantedFolders = new Set([...wanted].map(folderOf));
  const isSpareName = (f: string) => f.startsWith('upload/') && wantedFolders.has(folderOf(f)) && !incomplete.has(folderOf(f)) && !wanted.has(f);

  return files
    .filter((f) => !f.startsWith(`${SERVER_ONLY_DIR}/`))
    .filter((f) => !(hasUploadFolder && f.startsWith('photos/')))
    .filter((f) => !isSpareName(f))
    .sort((a, b) => Number(a.includes('/')) - Number(b.includes('/')) || (a < b ? -1 : 1))
    .map((name) => ({ name, file: path.join(dayFolder, ...name.split('/')) }));
}

/** The ZIP file of a day when it exists and holds the latest records, otherwise null. */
export async function currentZipOf(dateStr: string): Promise<string | null> {
  const zipFile = zipFileOf(dateStr);
  if (!(await pathExists(zipFile))) return null;
  const manifest = await readJson<DayManifest>(manifestFileOf(dateStr));
  return manifest?.format === MANIFEST_FORMAT && manifest.zipHash !== manifest.contentHash ? null : zipFile;
}

/**
 * A day's ZIP is made once, after the day is over: a missing one at the next quiet moment, one that
 * is out of date (an old inspection was reviewed) at night. Until then a download is put together
 * from the folder on the spot, so it is never out of date.
 */
async function buildFinishedZips(today: string): Promise<void> {
  for (const name of await fsp.readdir(getBackupRootDir())) {
    const dateStr = /^backup_(\d{4}-\d{2}-\d{2})$/.exec(name)?.[1];
    if (!dateStr || dateStr >= today) continue;
    if (isPeakHours()) return;
    const manifest = await readJson<DayManifest>(manifestFileOf(dateStr));
    if (!manifest) continue;
    if ((await pathExists(zipFileOf(dateStr))) && ((await currentZipOf(dateStr)) || !isQuietNight())) continue;
    try {
      const { contentHash } = manifest;
      await writeZip(await dayZipSources(dateStr), zipFileOf(dateStr));
      await writeFileSafely(manifestFileOf(dateStr), JSON.stringify({ ...manifest, zipHash: contentHash }, null, 2));
    } catch (err) {
      logger.warn('BACKUP', `Could not build the ZIP of ${dateStr}:`, err);
    }
  }
}

let backupInFlight: Promise<DailyBackupResult> | null = null;

/**
 * Brings the backup up to date without holding up the server: every read and write is
 * asynchronous, one file at a time, only for the days that changed, and only one run at a time.
 */
export function performDailyBackup(reason: string = 'scheduled'): Promise<DailyBackupResult> {
  if (backupInFlight) return backupInFlight;
  backupInFlight = runDailyBackup(reason).finally(() => {
    backupInFlight = null;
  });
  return backupInFlight;
}

const MANUAL_REASON = 'manual_admin_trigger';

async function runDailyBackup(reason: string): Promise<DailyBackupResult> {
  const startedAt = Date.now();
  const rootDir = getBackupRootDir();
  const failed = (error: string): DailyBackupResult => ({
    success: false, backupRootDir: rootDir, backedUpDates: [], retainedDays: [], purgedDays: [], totalPhotosSaved: 0, error,
  });

  const store = await fsp.stat(path.join(DATA_DIR, 'fleet_store.json')).catch(() => null);
  if (!store) return failed('Source data/fleet_store.json not found yet');

  try {
    const { getBackupSource } = await import('./storage');
    const source = getBackupSource();
    const todayStr = klDateKey();
    const days = await groupByDay(source.inspections, source.auditLogs);
    if (!days.has(todayStr)) days.set(todayStr, { inspections: [], auditLogs: [] });

    const backedUpDates: string[] = [];
    let totalPhotosSaved = 0;
    let photosCopied = 0;

    for (const dateStr of Array.from(days.keys()).sort()) {
      await yieldToEventLoop();
      if (reason !== MANUAL_REASON && isPeakHours()) break; // the drivers come first; the rest follows later
      const earlier = (await fsp.readdir(rootDir)).filter((n) => /^backup_\d{4}-\d{2}-\d{2}$/.test(n) && n < `backup_${dateStr}`).sort();
      const result = await saveDay(dateStr, days.get(dateStr)!, {
        today: todayStr,
        storeStamp: `${Math.round(store.mtimeMs)}:${store.size}`,
        reason,
        previousDayFolder: earlier.length > 0 ? path.join(rootDir, earlier[earlier.length - 1]) : null,
      });
      totalPhotosSaved += result.photos;
      photosCopied += result.copied;
      backedUpDates.push(dateStr);
    }

    if (reason !== MANUAL_REASON) await buildFinishedZips(todayStr);

    // Enforce 90-Day Retention Policy:
    // Scan all backup_YYYY-MM-DD folders, sort chronologically, and purge any older than the 90 latest days (Day 91 auto-purged)
    const allEntries = await fsp.readdir(rootDir);
    const dayFolders = allEntries
      .filter((name) => name.startsWith('backup_') && /^\d{4}-\d{2}-\d{2}$/.test(name.replace('backup_', '')))
      .sort(); // Lexicographical sort on YYYY-MM-DD is chronological

    const MAX_RETENTION_DAYS = 90;
    const purgedDays: string[] = [];

    if (dayFolders.length > MAX_RETENTION_DAYS) {
      const foldersToDelete = dayFolders.slice(0, dayFolders.length - MAX_RETENTION_DAYS);
      for (const oldFolder of foldersToDelete) {
        const fullFolderPath = path.join(rootDir, oldFolder);
        const fullZipPath = path.join(rootDir, `${oldFolder}.zip`);

        try {
          await yieldToEventLoop();
          await fsp.rm(fullFolderPath, { recursive: true, force: true });
          await fsp.rm(fullZipPath, { force: true });
          purgedDays.push(oldFolder);
          logger.info(
            'BACKUP',
            `[Backup Retention] Purged expired backup: ${oldFolder} (strictly retaining latest ${MAX_RETENTION_DAYS} days).`
          );
        } catch (delErr) {
          logger.error('BACKUP', `[Backup Retention Error] Failed to delete ${oldFolder}:`, delErr);
        }
      }
    }

    const retainedDays = dayFolders.filter((f) => !purgedDays.includes(f));
    lastBackupTime = new Date().toISOString();
    // Avoid recursively scanning the entire backup tree after every run. Each daily
    // manifest already stores its folder size; add top-level ZIP sizes with one stat
    // per archive instead of walking every photo and snapshot again.
    let totalBackupBytes = 0;
    for (const folderName of retainedDays) {
      const manifest = await readJson<DayManifest>(path.join(rootDir, folderName, 'manifest.json'));
      totalBackupBytes += Math.max(0, Number(manifest?.folderSizeKb) || 0) * 1024;
      try {
        totalBackupBytes += (await fsp.stat(path.join(rootDir, `${folderName}.zip`))).size;
      } catch {}
    }
    lastBackupSizeKb = Math.round(totalBackupBytes / 1024);
    totalBackupsRun += 1;

    logger.info(
      'BACKUP',
      `Completed date-organized backup to ${rootDir} in ${((Date.now() - startedAt) / 1000).toFixed(1)} s. ${photosCopied} new photo(s) copied. Retained ${retainedDays.length} day(s), purged ${purgedDays.length} day(s), total photos saved: ${totalPhotosSaved}.`
    );

    invalidateBackupStatusCache();

    return {
      success: true,
      backupRootDir: rootDir,
      backedUpDates,
      retainedDays,
      purgedDays,
      totalPhotosSaved,
    };
  } catch (err: any) {
    logger.error('BACKUP', 'Failed to execute daily backup:', err);
    return failed(err.message);
  }
}

/**
 * Debounced backup triggered after data mutations (not during the morning and evening rush).
 */
export function scheduleDebouncedBackup(delayMs: number = 300000) {
  if (isPeakHours()) {
    return;
  }

  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }
  debounceTimer = setTimeout(() => {
    // The delay may land inside peak hours; the hourly check will pick it up later.
    if (isPeakHours()) return;
    performDailyBackup('data_change_auto').catch((err) => logger.error('BACKUP', 'Debounced backup failed:', err));
  }, delayMs);
  debounceTimer.unref();
}

/**
 * Returns current backup status with full day-by-day inspection, photo, and audit log telemetry
 */
let statusInFlight: Promise<BackupStatus> | null = null;

export function getBackupStatus(): Promise<BackupStatus> {
  const now = Date.now();
  if (cachedBackupStatus && now - cachedBackupStatus.timestamp < BACKUP_STATUS_CACHE_TTL_MS) {
    return Promise.resolve(cachedBackupStatus.status);
  }
  // Concurrent callers share one directory scan
  if (!statusInFlight) {
    statusInFlight = buildBackupStatus().finally(() => {
      statusInFlight = null;
    });
  }
  return statusInFlight;
}

async function buildBackupStatus(): Promise<BackupStatus> {
  const rootDir = getBackupRootDir();
  const existingDays: DayBackupDetail[] = [];

  try {
    if (await pathExists(rootDir)) {
      const entries = (await fsp.readdir(rootDir))
        .filter((name) => name.startsWith('backup_') && /^\d{4}-\d{2}-\d{2}$/.test(name.replace('backup_', '')))
        .sort()
        .reverse(); // Newest first

      for (const folderName of entries) {
        const dateStr = folderName.replace('backup_', '');
        const folderPath = path.join(rootDir, folderName);
        const zipPath = path.join(rootDir, `${folderName}.zip`);
        const hasZip = await pathExists(zipPath);

        let inspectionsCount = 0;
        let auditLogsCount = 0;
        let photosCount = 0;
        let lastUpdated = '';
        let manifest: any = null;

        const manifestPath = path.join(folderPath, 'manifest.json');
        try {
          manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf-8'));
        } catch {}

        if (manifest) {
          inspectionsCount = manifest.inspectionsCount || 0;
          auditLogsCount = manifest.auditLogsCount || 0;
          photosCount = manifest.photosCount || 0;
          lastUpdated = manifest.timestamp || '';
        } else {
          // Count files directly
          try {
            inspectionsCount = JSON.parse(
              await fsp.readFile(path.join(folderPath, `inspections_${dateStr}.json`), 'utf-8')
            ).length;
          } catch {}
          try {
            photosCount = (await fsp.readdir(path.join(folderPath, 'photos'))).length;
          } catch {}
        }

        // Prefer the size recorded when the backup was created. Only legacy folders
        // without a usable manifest use the slower directory walk.
        let folderSizeKb = 0;
        if (manifest && Number.isFinite(Number(manifest.folderSizeKb)) && Number(manifest.folderSizeKb) >= 0) {
          folderSizeKb = Number(manifest.folderSizeKb);
        } else {
          folderSizeKb = Math.round((await getDirectorySizeBytes(folderPath)) / 1024);
        }

        existingDays.push({
          date: dateStr,
          folderName,
          folderPath,
          inspectionsCount,
          auditLogsCount,
          photosCount,
          totalSizeKb: folderSizeKb,
          hasZip,
          zipPath: hasZip ? zipPath : undefined,
          lastUpdated: lastUpdated || new Date().toISOString(),
        });
      }
    }
  } catch (err) {
    console.error('[Get Backup Status Error]', err);
  }

  const result: BackupStatus = {
    backupRootDir: rootDir,
    retentionDays: 90,
    existingDays,
    // After a restart: the newest backup on disk
    lastBackupTime: lastBackupTime || existingDays.map((d) => d.lastUpdated).sort().pop() || null,
    lastBackupSizeKb,
    totalBackupsRun,
    status: backupInFlight ? 'running' : 'idle',
  };

  cachedBackupStatus = { status: result, timestamp: Date.now() };
  return result;
}

const IMAGE_FILE = /\.(jpe?g|png|webp)$/i;

/** "01_Front_Left_Tyre_slot1.jpg" and the older "01_Tires_Wheels_Slot1_Front_Left_Tyre.jpg" → "01#1" */
function photoSlotKey(fileName: string): string | null {
  const code = /^(\d{2})_/.exec(fileName)?.[1];
  const slot = /_slot(\d+)(?=[_.])/i.exec(fileName)?.[1];
  return code ? `${code}#${slot || ''}` : null;
}

/**
 * Restores a specific day's data & photos from an uploaded backup ZIP archive.
 * Nothing that exists is replaced: records the system still has keep their latest review, and only
 * photos that are gone are put back. Works file by file, so the system stays usable meanwhile.
 */
export async function restoreFromBackupZip(zipBuffer: Buffer, originalFilename?: string): Promise<{
  success: boolean;
  backupDate?: string;
  inspectionsRestored: number;
  photosRestored: number;
  message: string;
}> {
  const AdmZipClass = await loadAdmZip();
  if (!AdmZipClass) {
    throw new Error('The adm-zip library is not available. Please run "npm install adm-zip" on the server to enable ZIP restore.');
  }

  let entries: { name: string; read: () => Buffer }[];
  try {
    entries = new AdmZipClass(zipBuffer)
      .getEntries()
      .filter((e: any) => !e.isDirectory)
      .map((e: any) => ({ name: String(e.entryName).replace(/\\/g, '/'), read: () => e.getData() as Buffer }))
      // Never write outside the folders below, whatever the archive says
      .filter((e: { name: string }) => !e.name.startsWith('/') && !e.name.includes(':') && !e.name.split('/').includes('..'));
  } catch {
    throw new Error('This file is not a valid ZIP archive.');
  }

  // 1. The day and its records
  const recordsEntry = entries.find((e) => /(^|\/)inspections_\d{4}-\d{2}-\d{2}\.json$/.test(e.name));
  const backupDate =
    /(\d{4}-\d{2}-\d{2})/.exec(recordsEntry?.name || '')?.[1] || /(\d{4}-\d{2}-\d{2})/.exec(originalFilename || '')?.[1] || '';
  let inspectionsList: InspectionRecord[] = [];
  const readList = (entry: { read: () => Buffer } | undefined, pick: (json: any) => unknown): any[] => {
    if (!entry) return [];
    try {
      const list = pick(JSON.parse(entry.read().toString('utf-8')));
      return Array.isArray(list) ? list : [];
    } catch (err) {
      console.warn('[Restore] Could not read a file of the archive:', err);
      return [];
    }
  };
  inspectionsList = readList(recordsEntry, (json) => json);
  // Fallback: if inspections_*.json not found, check for fleet_store_snapshot.json
  if (inspectionsList.length === 0) {
    inspectionsList = readList(entries.find((e) => e.name.endsWith('fleet_store_snapshot.json')), (json) => json?.inspections);
  }

  const { getInspectionsById, mergeRestoredInspections } = await import('./storage');
  let photosRestored = 0;
  const putBack = async (target: string, read: () => Buffer): Promise<boolean> => {
    if (await pathExists(target)) return false;
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, read());
    return true;
  };

  // 2. Photos, under the date and plate folder they came from
  const hasUploadFolder = entries.some((e) => /(^|\/)uploads?\/\d{4}-\d{2}-\d{2}\//.test(e.name));
  const byPlate = new Map<string, { name: string; read: () => Buffer }[]>();
  for (const entry of entries) {
    if (!IMAGE_FILE.test(entry.name)) continue;
    const base = path.posix.basename(entry.name);
    let target: string | null = null;
    const dated = /(?:^|\/)uploads?\/(\d{4}-\d{2}-\d{2})\/([^/]+)\/[^/]+$/.exec(entry.name);
    const plain = /(?:^|\/)(?:photos|uploads?)\/([^/]+)\/[^/]+$/.exec(entry.name);
    const attachment = /(?:^|\/)maintenance_files\/(.+)$/.exec(entry.name);
    if (attachment) {
      target = path.join(UPLOADS_DIR, 'maintenance', ...attachment[1].split('/'));
    } else if (dated || (plain && !hasUploadFolder)) {
      const date = dated ? dated[1] : backupDate || klDateKey();
      const plate = (dated ? dated[2] : plain![1]).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
      target = path.join(UPLOADS_DIR, date, plate, base);
      if (!byPlate.has(plate)) byPlate.set(plate, []);
      byPlate.get(plate)!.push({ name: base, read: entry.read });
    }
    if (!target) continue; // a second copy of the same photos, or the checklist's sample pictures
    try {
      if (await putBack(target, entry.read)) photosRestored++;
    } catch (photoErr) {
      console.warn('[Restore] Error extracting photo:', photoErr);
    }
  }

  // 2.5 Old archives can hold a photo under another name than its record uses. It is put back only
  // when the checkpoint number and the slot leave no doubt; a missing photo is better than a wrong one.
  for (const insp of inspectionsList) {
    const plate = (insp.vehicleNo || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
    const files = byPlate.get(plate) || byPlate.get(plate.replace(/-/g, '_')) || [];
    for (const { url } of dayPhotos(backupDate || klDateKey(insp.timestamp), [insp])) {
      if (!url.startsWith('/uploads/')) continue;
      const target = path.join(UPLOADS_DIR, ...url.slice('/uploads/'.length).split('/'));
      if (await pathExists(target)) continue;
      const wanted = path.posix.basename(url);
      const key = photoSlotKey(wanted);
      const candidates = files.filter((f) => f.name.toLowerCase() === wanted.toLowerCase());
      const match = candidates[0] || (key && files.filter((f) => photoSlotKey(f.name) === key).length === 1 ? files.find((f) => photoSlotKey(f.name) === key) : undefined);
      try {
        if (match && (await putBack(target, match.read))) photosRestored++;
      } catch {}
    }
  }

  const known = getInspectionsById(inspectionsList.map((r) => r?.id));
  if (inspectionsList.length === 0 && photosRestored === 0) {
    throw new Error('No valid inspection records or photos were found inside the uploaded backup ZIP archive.');
  }

  // 3. Merge inspections into active database
  const mergeResult = mergeRestoredInspections(inspectionsList);

  // 4. Also keep the archive's files in the day's backup folder (never over what is already there)
  if (backupDate) {
    try {
      const targetFolder = path.resolve(dayFolderOf(backupDate));
      for (const entry of entries) {
        const target = path.resolve(targetFolder, ...entry.name.split('/'));
        if (target.startsWith(targetFolder + path.sep)) await putBack(target, entry.read);
      }
    } catch (extractErr) {
      console.warn('[Restore] Note: Could not keep the archive in the backup folder:', extractErr);
    }
  }

  invalidateBackupStatusCache();

  return {
    success: true,
    backupDate: backupDate || 'Target Date',
    inspectionsRestored: mergeResult.added + mergeResult.updated,
    photosRestored,
    message: `Restored ${mergeResult.added} missing record(s) and ${photosRestored} missing photo(s). ${known.size} record(s) were already in the system${mergeResult.updated > 0 ? `, ${mergeResult.updated} of them completed` : ''}.`,
  };
}

/**
 * Initializes the automated backup service:
 * - Runs the first backup a minute after start, once the data has been loaded from SQL Server
 * - Then every hour: daily rolling backup, 90-day pruning, and 45-day DB maintenance
 */
export function initBackupService() {
  console.log(`[Backup Engine] Initializing automated backup service. Root: ${getBackupRootDir()}`);

  const firstRun = async (attempt: number) => {
    // Skipped during peak inspection hours; the hourly check below catches up later
    if (isPeakHours()) {
      logger.info('BACKUP', 'Boot backup deferred: peak inspection hours.');
      return;
    }
    const { isStartupSyncFinished } = await import('./storage');
    if (!isStartupSyncFinished() && attempt < 10) {
      setTimeout(() => void firstRun(attempt + 1), 60_000);
      return;
    }
    await performDailyBackup('server_boot');
  };
  setTimeout(() => void firstRun(1).catch((err) => logger.error('BACKUP', 'Boot backup failed:', err)), 60_000);

  // Hourly recurring backup & retention pruning check
  setInterval(async () => {
    if (isPeakHours()) return; // never compete with drivers logging in / submitting
    // Old inspections leave the active data only after they are safely in the backup
    const result = await performDailyBackup('hourly_auto_check');
    if (!result.success) return;
    try {
      const { pruneOldInspections } = await import('./storage');
      pruneOldInspections(45);
    } catch (err) {
      console.warn('[DB Prune Check Warning]', err);
    }
  }, 60 * 60 * 1000);
}
