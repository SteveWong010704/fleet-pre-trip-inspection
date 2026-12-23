import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { InspectionRecord, AuditLog } from '../src/types';
import { logger } from './logger';
import { klDateTimeSeconds } from '../src/lib/klTime';
import { DATA_DIR, UPLOADS_DIR, BACKUPS_FALLBACK_DIR, WRITABLE_ROOT } from './paths';

// Safe dynamic loader for AdmZip so server never crashes if user hasn't run npm install adm-zip yet
export function getAdmZip(): any {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('adm-zip');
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

/**
 * Peak inspection rush (04:00-09:59 & 17:00-19:59, Malaysia time).
 * Automatic (non-manual) backups never start during these hours.
 * The morning rush starts around 04:00 (most inspections are submitted 04:00-08:00).
 */
export function isPeakHours(date: Date = new Date()): boolean {
  const hour =
    Number(
      new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', hour12: false }).format(date)
    ) % 24;
  return (hour >= 4 && hour <= 9) || (hour >= 17 && hour <= 19);
}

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

/**
 * Executes an automated date-organized backup:
 * - Backs up according to date: photos, audit logs, and inspection records.
 * - Extracts all base64 photos into actual .jpg image files.
 * - Saves both JSON and Excel-friendly CSV tables.
 * - Enforces the 5-day retention policy (auto-deleting day 6 and older).
 */
export interface DailyBackupResult {
  success: boolean;
  backupRootDir: string;
  backedUpDates: string[];
  retainedDays: string[];
  purgedDays: string[];
  totalPhotosSaved: number;
  error?: string;
}

let backupInFlight: Promise<DailyBackupResult> | null = null;

/**
 * Runs the daily backup without blocking the event loop (all disk I/O is async and
 * yields between units of work), only one run at a time, and only for dates whose
 * data actually changed since the last backup.
 */
export function performDailyBackup(reason: string = 'scheduled'): Promise<DailyBackupResult> {
  if (backupInFlight) return backupInFlight;
  backupInFlight = runDailyBackup(reason).finally(() => {
    backupInFlight = null;
  });
  return backupInFlight;
}

async function runDailyBackup(reason: string): Promise<DailyBackupResult> {
  const rootDir = getBackupRootDir();
  const storeSource = path.join(DATA_DIR, 'fleet_store.json');

  if (!(await pathExists(storeSource))) {
    return {
      success: false,
      backupRootDir: rootDir,
      backedUpDates: [],
      retainedDays: [],
      purgedDays: [],
      totalPhotosSaved: 0,
      error: 'Source data/fleet_store.json not found yet',
    };
  }

  try {
    const storeRaw = await fsp.readFile(storeSource, 'utf-8');
    const storeData = JSON.parse(storeRaw);
    const inspections: InspectionRecord[] = storeData.inspections || [];
    const auditLogs: AuditLog[] = storeData.auditLogs || [];

    const todayStr = klDateKey(); // YYYY-MM-DD (Malaysia time)

    // Collect all dates that exist in current data, ensuring today is included
    const allDatesSet = new Set<string>();
    allDatesSet.add(todayStr);
    inspections.forEach((i) => {
      const key = i.timestamp ? klDateKey(i.timestamp) : '';
      if (key) {
        allDatesSet.add(key);
      }
    });
    auditLogs.forEach((l) => {
      const key = l.timestamp ? klDateKey(l.timestamp) : '';
      if (key) {
        allDatesSet.add(key);
      }
    });

    const datesToBackup = Array.from(allDatesSet).sort();
    const backedUpDates: string[] = [];
    let totalPhotosSaved = 0;

    const storeHash = crypto.createHash('sha1').update(storeRaw).digest('hex');

    for (const dateStr of datesToBackup) {
      await yieldToEventLoop();

      const dayFolder = path.join(rootDir, `backup_${dateStr}`);

      // Filter inspection records and audit logs for this specific date
      const dateInspections = inspections.filter((i) => klDateKey(i.timestamp) === dateStr);
      const dateAuditLogs = auditLogs.filter((l) => klDateKey(l.timestamp) === dateStr);

      // Incremental backup: skip dates whose data is unchanged since the last backup.
      // Today's fingerprint also covers the full store, so today's disaster-recovery
      // snapshot is refreshed whenever anything (vehicles, drivers, ...) changes.
      const contentHash = crypto
        .createHash('sha1')
        .update(JSON.stringify(dateInspections))
        .update('|')
        .update(JSON.stringify(dateAuditLogs))
        .update(dateStr === todayStr ? `|${storeHash}` : '')
        .digest('hex');
      const manifestFile = path.join(dayFolder, 'manifest.json');
      const zipFile = path.join(rootDir, `backup_${dateStr}.zip`);
      if ((await pathExists(manifestFile)) && (await pathExists(zipFile))) {
        try {
          const prev = JSON.parse(await fsp.readFile(manifestFile, 'utf-8'));
          if (prev.contentHash === contentHash) {
            totalPhotosSaved += Number(prev.photosCount) || 0;
            backedUpDates.push(dateStr);
            continue;
          }
        } catch {}
      }

      if (!(await pathExists(dayFolder))) {
        await fsp.mkdir(dayFolder, { recursive: true });
      }

      // 1. Save Inspection Records for this date (JSON & CSV)
      const inspJsonFile = path.join(dayFolder, `inspections_${dateStr}.json`);
      await fsp.writeFile(inspJsonFile, JSON.stringify(dateInspections, null, 2), 'utf-8');

      const inspCsvFile = path.join(dayFolder, `inspections_${dateStr}.csv`);
      await fsp.writeFile(inspCsvFile, generateInspectionsCsv(dateInspections), 'utf-8');

      // 2. Save Audit Logs for this date (JSON & CSV)
      const auditJsonFile = path.join(dayFolder, `audit_logs_${dateStr}.json`);
      await fsp.writeFile(auditJsonFile, JSON.stringify(dateAuditLogs, null, 2), 'utf-8');

      const auditCsvFile = path.join(dayFolder, `audit_logs_${dateStr}.csv`);
      await fsp.writeFile(auditCsvFile, generateAuditLogsCsv(dateAuditLogs), 'utf-8');

      // 3. Extract & Backup ALL Photos for this date organized cleanly as:
      // upload/[date]/[number_plate]/01_Tires_Wheels.jpg ... 10_Fluids_Powertrain.jpg
      const standardTitles: Record<string, { code: number; title: string }> = {
        tires_wheels: { code: 1, title: 'Tires_Wheels' },
        brake_system: { code: 2, title: 'Brake_System' },
        lights_indicators: { code: 3, title: 'Lights_Indicators' },
        steering_handling: { code: 4, title: 'Steering_Handling' },
        radiator_coolant: { code: 5, title: 'Radiator_Coolant' },
        mirrors_wipers: { code: 5, title: 'Radiator_Coolant' }, // Legacy alias
        dashboard_warnings: { code: 6, title: 'Dashboard_Warnings' },
        emergency_equipment: { code: 7, title: 'Emergency_Equipment' },
        body_passenger_doors: { code: 8, title: 'Cargo_Body' },
        diesel_fuel_cap: { code: 9, title: 'Diesel_Fuel_Cap' },
        hvac_ventilation: { code: 9, title: 'Diesel_Fuel_Cap' }, // Legacy alias
        fluids_powertrain: { code: 10, title: 'Fluids_Powertrain' },
      };

      // Track filenames used per vehicle plate directory so NO photo overwrites another (Fix: saves all 5 tyres, 4 body sides, etc.)
      const plateUsedNames = new Map<string, Set<string>>();

      const getUniqueFileName = (
        cleanPlate: string,
        code: number,
        title?: string,
        photo?: any,
        photoIdx?: number
      ): string => {
        if (!plateUsedNames.has(cleanPlate)) {
          plateUsedNames.set(cleanPlate, new Set<string>());
        }
        const usedSet = plateUsedNames.get(cleanPlate)!;

        const codePrefix = String(code).padStart(2, '0');
        const cleanTitle = (title || `Item_${code}`)
          .replace(/^[0-9]+\.\s*/, '')
          .replace(/[^a-zA-Z0-9]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_|_$/g, '');

        let slotSuffix = '';
        if (photo?.slotName) {
          const cleanSlot = photo.slotName
            .replace(/[^a-zA-Z0-9]/g, '_')
            .replace(/_+/g, '_')
            .replace(/^_|_$/g, '');
          const slotNum = typeof photo.slotIndex === 'number' ? `_Slot${photo.slotIndex + 1}` : '';
          slotSuffix = `${slotNum}_${cleanSlot}`;
        } else if (typeof photo?.slotIndex === 'number') {
          slotSuffix = `_Slot${photo.slotIndex + 1}`;
        } else if (photo?.isDefect) {
          slotSuffix = `_Defect`;
        }

        let baseCandidate = `${codePrefix}_${cleanTitle}${slotSuffix}`;
        let candidate = `${baseCandidate}.jpg`;

        let counter = 2;
        while (usedSet.has(candidate)) {
          candidate = `${baseCandidate}_${counter}.jpg`;
          counter++;
        }

        usedSet.add(candidate);
        return candidate;
      };

      const photosCatalog: Array<{
        fileName: string;
        filePath: string;
        relativePath: string;
        photoUrl: string;
        fileSizeKb: number;
        vehicleNo: string;
        driverName: string;
        driverId: string;
        inspectionId: string;
        itemId: string;
        itemTitle: string;
        caption?: string;
        timestamp?: string;
      }> = [];

      for (const insp of dateInspections) {
        await yieldToEventLoop();
        const cleanPlate = (insp.vehicleNo || 'VEHICLE').trim().toUpperCase().replace(/[^a-zA-Z0-9]/g, '_');

        // Create organized directories: upload/date/number_plate AND photos/number_plate
        const uploadPlateDir = path.join(dayFolder, 'upload', dateStr, cleanPlate);
        const photosPlateDir = path.join(dayFolder, 'photos', cleanPlate);
        await fsp.mkdir(uploadPlateDir, { recursive: true });
        await fsp.mkdir(photosPlateDir, { recursive: true });

        // Helper to extract buffer from either base64 or local uploads path
        const extractBuffer = async (photoUrl: string): Promise<Buffer | null> => {
          if (!photoUrl) return null;
          if (photoUrl.startsWith('data:image/')) {
            try {
              const base64Data = photoUrl.replace(/^data:image\/[a-zA-Z]+;base64,/, '');
              return Buffer.from(base64Data, 'base64');
            } catch {
              return null;
            }
          } else if (photoUrl.startsWith('/uploads/')) {
            const localSrc = path.join(WRITABLE_ROOT, photoUrl.replace(/^\//, ''));
            try {
              return await fsp.readFile(localSrc);
            } catch {
              return null;
            }
          }
          return null;
        };

        // 3.1 Save 10 Checkpoint Inspection Photos (Saves ALL photos: 5 tyres, 4 cargo doors, fluids, etc. uniquely)
        if (Array.isArray(insp.photos)) {
          for (let idx = 0; idx < insp.photos.length; idx++) {
            const photo = insp.photos[idx];
            const itemInfo = photo.itemId ? standardTitles[photo.itemId] : undefined;
            const code = itemInfo?.code || (idx + 1);
            const title = itemInfo?.title || photo.itemTitle || `Checkpoint_${code}`;
            const fileName = getUniqueFileName(cleanPlate, code, title, photo, idx);

            const buffer = await extractBuffer(photo.url);
            if (buffer) {
              const uploadDest = path.join(uploadPlateDir, fileName);
              const photosDest = path.join(photosPlateDir, fileName);

              try {
                await fsp.writeFile(uploadDest, buffer);
                await fsp.writeFile(photosDest, buffer);

                // Parity guarantee: if photo.url was a local /uploads/ path with a different basename,
                // also save a copy under that exact original filename so both old & new URLs resolve perfectly
                if (photo.url && photo.url.startsWith('/uploads/')) {
                  const origBase = path.basename(photo.url);
                  if (origBase && origBase !== fileName) {
                    try {
                      await fsp.writeFile(path.join(uploadPlateDir, origBase), buffer);
                      await fsp.writeFile(path.join(photosPlateDir, origBase), buffer);
                    } catch {}
                  }
                }

                totalPhotosSaved += 1;
                photosCatalog.push({
                  fileName,
                  filePath: `upload/${dateStr}/${cleanPlate}/${fileName}`,
                  relativePath: `upload/${dateStr}/${cleanPlate}/${fileName}`,
                  photoUrl: `/api/backup/photos/${dateStr}/${cleanPlate}/${fileName}`,
                  fileSizeKb: Math.round(buffer.length / 1024),
                  vehicleNo: insp.vehicleNo,
                  driverName: insp.driverName,
                  driverId: insp.driverId,
                  inspectionId: insp.id,
                  itemId: photo.itemId || '',
                  itemTitle: photo.itemTitle || title,
                  caption: photo.caption,
                  timestamp: photo.timestamp || insp.timestamp,
                });
              } catch (photoErr) {
                console.error(`[Backup Photo Error] Failed to write ${fileName}:`, photoErr);
              }
            }
          }
        }

        // 3.2 Save driver signature if present
        if (insp.signature) {
          const sigBuffer = await extractBuffer(insp.signature);
          if (sigBuffer) {
            try {
              await fsp.writeFile(path.join(uploadPlateDir, 'signature.png'), sigBuffer);
              await fsp.writeFile(path.join(photosPlateDir, 'signature.png'), sigBuffer);
            } catch {}
          }
        }
      }

      // Save photos catalog index
      await fsp.writeFile(
        path.join(dayFolder, 'photos_catalog.json'),
        JSON.stringify(photosCatalog, null, 2),
        'utf-8'
      );

      // 4. Save full store snapshot for total disaster recovery
      const storeSnapshotFile = path.join(dayFolder, 'fleet_store_snapshot.json');
      await fsp.writeFile(storeSnapshotFile, storeRaw, 'utf-8');

      // 4b. Checklist Manager: published checklist, draft, versions and uploaded sample photos
      try {
        const checklistFile = path.join(DATA_DIR, 'checklist_config.json');
        if (await pathExists(checklistFile)) {
          await fsp.copyFile(checklistFile, path.join(dayFolder, 'checklist_config.json'));
        }
        // Email report settings, holidays and send log
        const emailFile = path.join(DATA_DIR, 'email_reports.json');
        if (await pathExists(emailFile)) {
          await fsp.copyFile(emailFile, path.join(dayFolder, 'email_reports.json'));
        }
        // Regions / depots / routes, and Maintenance (jobs, stock, outlets, vendors)
        for (const name of ['master_regions.json', 'master_depots.json', 'master_routes.json', 'maintenance.json', 'truck_status.json', 'inspection_limits.json']) {
          const f = path.join(DATA_DIR, name);
          if (await pathExists(f)) await fsp.copyFile(f, path.join(dayFolder, name));
        }
        // Maintenance attachments: quotations, reports, before / after photos
        const maintUploads = path.join(UPLOADS_DIR, 'maintenance');
        if (await pathExists(maintUploads)) {
          await fsp.cp(maintUploads, path.join(dayFolder, 'maintenance_files'), { recursive: true });
        }
        const samplePhotoDir = path.join(process.cwd(), 'public', 'sample-photos', 'cms');
        if (await pathExists(samplePhotoDir)) {
          await fsp.cp(samplePhotoDir, path.join(dayFolder, 'checklist_sample_photos'), { recursive: true });
        }
      } catch (checklistErr) {
        console.error('[Backup] Could not copy the checklist configuration:', checklistErr);
      }

      // 5. Create human-readable summary text file
      const summaryText = [
        '================================================================================',
        `FLEET PRE-TRIP INSPECTION SYSTEM - DAILY DATE BACKUP: ${dateStr}`,
        '================================================================================',
        `Backup Created: ${klDateTimeSeconds(new Date())} (UTC+8)`,
        `Trigger Reason: ${reason}`,
        `Storage Location: ${dayFolder}`,
        '',
        '--- 1. INSPECTION RECORDS ---',
        `Total Inspections Conducted on ${dateStr}: ${dateInspections.length}`,
        `Passed: ${dateInspections.filter((i) => i.overallResult === 'Pass').length}`,
        `Defects / Grounded: ${dateInspections.filter((i) => i.overallResult === 'Fail').length}`,
        `JSON File: inspections_${dateStr}.json`,
        `Excel/CSV File: inspections_${dateStr}.csv`,
        '',
        '--- 2. SECURITY AUDIT LOGS ---',
        `Total Audit Trail Events Logged on ${dateStr}: ${dateAuditLogs.length}`,
        `JSON File: audit_logs_${dateStr}.json`,
        `Excel/CSV File: audit_logs_${dateStr}.csv`,
        '',
        '--- 3. PHOTO EVIDENCE ARCHIVE (HIERARCHICAL BY VEHICLE) ---',
        `Total Checkpoint Photos Backed Up: ${photosCatalog.length} image files`,
        `Directory Hierarchy:`,
        `  upload/${dateStr}/[NUMBER_PLATE]/ (10 Checkpoint Inspection Photos per Truck)`,
        `  photos/[NUMBER_PLATE]/ (10 Checkpoint Inspection Photos per Truck)`,
        `Example:`,
        `  upload/${dateStr}/VFH2715/01_Tires_Wheels.jpg`,
        `  upload/${dateStr}/VFH2715/02_Brake_System.jpg`,
        `  ...`,
        `  upload/${dateStr}/VFH2715/10_Fluids_Powertrain.jpg`,
        `Photo Index Catalog: photos_catalog.json`,
        '',
        '--- 4. FULL SYSTEM RESTORE SNAPSHOT ---',
        `Snapshot File: fleet_store_snapshot.json (contains full fleet & driver registry)`,
        '',
        '--- 5. RETENTION POLICY ---',
        'Automatic rolling retention archives. Backups preserved for 90 days.',
        '================================================================================',
      ].join('\n');

      await fsp.writeFile(path.join(dayFolder, 'SUMMARY.txt'), summaryText, 'utf-8');

      // 6. Write manifest
      const dirSizeBytes = await getDirectorySizeBytes(dayFolder);
      const manifest = {
        backupDate: dateStr,
        contentHash,
        timestamp: new Date().toISOString(),
        inspectionsCount: dateInspections.length,
        auditLogsCount: dateAuditLogs.length,
        photosCount: photosCatalog.length,
        folderSizeKb: Math.round(dirSizeBytes / 1024),
        triggerReason: reason,
        platform: process.platform,
        backupRootDir: rootDir,
      };
      await fsp.writeFile(manifestFile, JSON.stringify(manifest, null, 2), 'utf-8');

      // 7. Create ZIP archive for easy single-click download (if adm-zip is installed)
      const AdmZipClass = getAdmZip();
      if (AdmZipClass) {
        try {
          await yieldToEventLoop();
          const zip = new AdmZipClass();
          zip.addLocalFolder(dayFolder);
          // Write to a temp file then rename so a crash never leaves a half-written zip
          const zipTmp = `${zipFile}.tmp`;
          await zip.writeZipPromise(zipTmp);
          await fsp.rename(zipTmp, zipFile);
        } catch (zipErr) {
          console.warn(`[Backup Zip Warning] Failed to build zip for ${dateStr}:`, zipErr);
        }
      }

      backedUpDates.push(dateStr);
    }

    // 8. Enforce 90-Day Retention Policy:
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
      const folderPath = path.join(rootDir, folderName);
      const manifestPath = path.join(folderPath, 'manifest.json');
      try {
        const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf-8'));
        totalBackupBytes += Math.max(0, Number(manifest.folderSizeKb) || 0) * 1024;
      } catch {}
      const zipPath = path.join(rootDir, `${folderName}.zip`);
      try {
        totalBackupBytes += (await fsp.stat(zipPath)).size;
      } catch {}
    }
    lastBackupSizeKb = Math.round(totalBackupBytes / 1024);
    totalBackupsRun += 1;

    logger.info(
      'BACKUP',
      `Completed date-organized backup to ${rootDir}. Retained ${retainedDays.length} day(s), purged ${purgedDays.length} day(s), total photos saved: ${totalPhotosSaved}.`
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
    return {
      success: false,
      backupRootDir: rootDir,
      backedUpDates: [],
      retainedDays: [],
      purgedDays: [],
      totalPhotosSaved: 0,
      error: err.message,
    };
  }
}

/**
 * Debounced backup triggered after data mutations.
 * Protects 400-driver morning peak hours (04:00 - 10:00) from heavy ZIP CPU spikes.
 */
export function scheduleDebouncedBackup(delayMs: number = 300000) {
  // During peak morning / evening inspection rush, defer CPU-heavy ZIP compression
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
    lastBackupTime,
    lastBackupSizeKb,
    totalBackupsRun,
    status: backupInFlight ? 'running' : 'idle',
  };

  cachedBackupStatus = { status: result, timestamp: Date.now() };
  return result;
}

/**
 * Restores a specific day's data & photos from an uploaded backup ZIP archive
 */
export async function restoreFromBackupZip(zipBuffer: Buffer, originalFilename?: string): Promise<{
  success: boolean;
  backupDate?: string;
  inspectionsRestored: number;
  photosRestored: number;
  message: string;
}> {
  const AdmZipClass = getAdmZip();
  if (!AdmZipClass) {
    throw new Error('The adm-zip library is not available. Please run "npm install adm-zip" on the server to enable ZIP restore.');
  }

  const zip = new AdmZipClass(zipBuffer);
  const zipEntries = zip.getEntries();
  const rootDir = getBackupRootDir();
  const uploadsDir = UPLOADS_DIR;
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }

  // 1. Detect date from filename or entries
  let backupDate = '';
  if (originalFilename) {
    const match = originalFilename.match(/(\d{4}-\d{2}-\d{2})/);
    if (match) backupDate = match[1];
  }

  let inspectionsList: InspectionRecord[] = [];
  let photosRestored = 0;
  interface PhotoEntry {
    entryName: string;
    basename: string;
    data: Buffer;
    dateStr?: string;
    cleanPlate?: string;
    codePrefix?: string;
  }
  const photoEntries: PhotoEntry[] = [];

  // 2. Iterate through entries
  for (const entry of zipEntries) {
    const entryName = entry.entryName.replace(/\\/g, '/');

    // If inspections JSON file
    if (entryName.includes('inspections_') && entryName.endsWith('.json')) {
      try {
        const content = entry.getData().toString('utf-8');
        const parsed = JSON.parse(content);
        if (Array.isArray(parsed)) {
          inspectionsList = parsed;
          if (!backupDate) {
            const dateMatch = entryName.match(/(\d{4}-\d{2}-\d{2})/);
            if (dateMatch) backupDate = dateMatch[1];
          }
        }
      } catch (err) {
        console.warn('[Restore] Error parsing inspections json:', err);
      }
    }

    // If photo file
    if (
      !entry.isDirectory &&
      /\.(jpe?g|png|webp)$/i.test(entryName)
    ) {
      try {
        const basename = path.basename(entryName);
        const dateMatch = entryName.match(/(\d{4}-\d{2}-\d{2})/);
        const dateStr = dateMatch ? dateMatch[1] : backupDate;
        
        let cleanPlate = '';
        const plateMatch = entryName.match(/(?:upload\/\d{4}-\d{2}-\d{2}|photos|uploads\/\d{4}-\d{2}-\d{2}|upload|uploads)\/([^\/]+)\/([^\/]+)$/i);
        if (plateMatch) {
          cleanPlate = plateMatch[1].trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
        }

        const codeMatch = basename.match(/^(\d{2})_/);
        const codePrefix = codeMatch ? codeMatch[1] : undefined;

        const data = entry.getData();
        photoEntries.push({
          entryName,
          basename,
          data,
          dateStr,
          cleanPlate,
          codePrefix,
        });

        // Write to primary uploads location
        const targetDate = dateStr || backupDate || klDateKey();
        const subPath = cleanPlate ? path.join(targetDate, cleanPlate, basename) : path.join(targetDate, basename);
        const targetUploadPath = path.join(uploadsDir, subPath);
        const targetDir = path.dirname(targetUploadPath);
        if (!fs.existsSync(targetDir)) {
          fs.mkdirSync(targetDir, { recursive: true });
        }
        fs.writeFileSync(targetUploadPath, data);
        photosRestored++;
      } catch (photoErr) {
        console.warn('[Restore] Error extracting photo:', photoErr);
      }
    }
  }

  // Fallback: if inspections_*.json not found, check for fleet_store_snapshot.json
  if (inspectionsList.length === 0) {
    const snapshotEntry = zipEntries.find((e: any) => e.entryName.endsWith('fleet_store_snapshot.json'));
    if (snapshotEntry) {
      try {
        const snap = JSON.parse(snapshotEntry.getData().toString('utf-8'));
        if (Array.isArray(snap.inspections)) {
          inspectionsList = snap.inspections;
        }
      } catch {}
    }
  }

  // 2.5 Cross-reference every inspection record's photo URLs to guarantee they exist on disk at the exact expected path
  if (inspectionsList.length > 0 && photoEntries.length > 0) {
    for (const insp of inspectionsList) {
      const inspDate = (insp.timestamp ? klDateKey(insp.timestamp) : backupDate) || backupDate || klDateKey();
      const cleanPlate = (insp.vehicleNo || 'FLEET').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');

      const ensurePhotoOnDisk = (photoUrl?: string, itemCode?: number | string) => {
        if (!photoUrl || !photoUrl.startsWith('/uploads/')) return;
        const subPath = photoUrl.replace(/^\/uploads\//, '');
        const fullExpectedPath = path.join(uploadsDir, ...subPath.split('/'));
        if (fs.existsSync(fullExpectedPath)) return;

        const targetBase = path.basename(subPath);
        const targetCode = String(itemCode || '').padStart(2, '0');

        const isRadiator =
          targetBase.toLowerCase().includes('radiator') ||
          targetBase.toLowerCase().includes('coolant') ||
          targetCode === '05' ||
          targetCode === '03';

        const isDiesel =
          targetBase.toLowerCase().includes('diesel') ||
          targetBase.toLowerCase().includes('fuel') ||
          targetBase.toLowerCase().includes('cap') ||
          targetCode === '09' ||
          targetCode === '07' ||
          targetCode === '04';

        // Find match in extracted photos
        const match =
          photoEntries.find((p) => p.cleanPlate === cleanPlate && p.basename.toLowerCase() === targetBase.toLowerCase()) ||
          photoEntries.find((p) => p.basename.toLowerCase() === targetBase.toLowerCase()) ||
          (isRadiator
            ? photoEntries.find(
                (p) =>
                  (p.cleanPlate === cleanPlate || !p.cleanPlate) &&
                  (p.basename.toLowerCase().includes('radiator') ||
                    p.basename.toLowerCase().includes('coolant') ||
                    p.codePrefix === '05' ||
                    p.codePrefix === '03')
              )
            : null) ||
          (isDiesel
            ? photoEntries.find(
                (p) =>
                  (p.cleanPlate === cleanPlate || !p.cleanPlate) &&
                  (p.basename.toLowerCase().includes('diesel') ||
                    p.basename.toLowerCase().includes('fuel') ||
                    p.basename.toLowerCase().includes('cap') ||
                    p.codePrefix === '09' ||
                    p.codePrefix === '07' ||
                    p.codePrefix === '04')
              )
            : null) ||
          photoEntries.find((p) => p.cleanPlate === cleanPlate && targetCode && p.codePrefix === targetCode) ||
          photoEntries.find((p) => p.cleanPlate === cleanPlate);

        if (match) {
          try {
            fs.mkdirSync(path.dirname(fullExpectedPath), { recursive: true });
            fs.writeFileSync(fullExpectedPath, match.data);
          } catch {}
        }
      };

      if (Array.isArray(insp.photos)) {
        insp.photos.forEach((p, idx) => ensurePhotoOnDisk(p.url, idx + 1));
      }
      if (Array.isArray(insp.items)) {
        insp.items.forEach((it, idx) => ensurePhotoOnDisk(it.photoUrl, it.code || idx + 1));
      }
      if (Array.isArray(insp.checkpoints)) {
        insp.checkpoints.forEach((cp, idx) => ensurePhotoOnDisk(cp.photoUrl, cp.code || idx + 1));
      }
      if (Array.isArray(insp.defects)) {
        insp.defects.forEach((def) => ensurePhotoOnDisk(def.photoUrl));
      }
      if (insp.signature) {
        ensurePhotoOnDisk(insp.signature);
      }
    }
  }

  if (inspectionsList.length === 0 && photosRestored === 0) {
    throw new Error('No valid inspection records or photos were found inside the uploaded backup ZIP archive.');
  }

  // 3. Merge inspections into active database
  const { mergeRestoredInspections } = await import('./storage');
  const mergeResult = mergeRestoredInspections(inspectionsList);

  // 4. Also preserve the restored backup folder in D:\FleetInspection_Backup
  if (backupDate) {
    try {
      const targetFolder = path.join(rootDir, `backup_${backupDate}`);
      if (!fs.existsSync(targetFolder)) {
        fs.mkdirSync(targetFolder, { recursive: true });
      }
      zip.extractAllTo(targetFolder, true);
    } catch (extractErr) {
      console.warn('[Restore] Note: Could not extract full zip to backup dir:', extractErr);
    }
  }

  invalidateBackupStatusCache();

  return {
    success: true,
    backupDate: backupDate || 'Target Date',
    inspectionsRestored: mergeResult.added + mergeResult.updated,
    photosRestored,
    message: `Successfully restored ${mergeResult.added} new records, updated ${mergeResult.updated} records, and recovered ${photosRestored} photo evidence file(s).`,
  };
}

/**
 * Initializes the automated backup service:
 * - Runs backup 3 seconds after boot
 * - Sets hourly interval to perform daily rolling backup, 90-day pruning, and 45-day DB maintenance
 */
export function initBackupService() {
  console.log(`[Backup Engine] Initializing automated backup service. Root: ${getBackupRootDir()}`);

  // Initial backup shortly after startup
  // (skipped during peak inspection hours; the hourly check below catches up later)
  setTimeout(() => {
    if (isPeakHours()) {
      logger.info('BACKUP', 'Boot backup deferred: peak inspection hours.');
      return;
    }
    performDailyBackup('server_boot').catch((err) => logger.error('BACKUP', 'Boot backup failed:', err));
  }, 3000);

  // Hourly recurring backup & retention pruning check
  setInterval(async () => {
    if (isPeakHours()) return; // never compete with drivers logging in / submitting
    performDailyBackup('hourly_auto_check').catch((err) => logger.error('BACKUP', 'Hourly backup failed:', err));
    try {
      const { pruneOldInspections } = await import('./storage');
      pruneOldInspections(45);
    } catch (err) {
      console.warn('[DB Prune Check Warning]', err);
    }
  }, 60 * 60 * 1000);
}
