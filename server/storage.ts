import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  Vehicle,
  Driver,
  InspectionRecord,
  AuditLog,
  FleetStats,
  VehicleStatus,
  PhotoQuality,
  AssessmentAccuracy,
  PhotoQaAudit,
  DriverQaReportResult,
  DriverQaPatternSummary,
  DepotQaPatternGroup,
  DriverMistakeItem,
  InspectionPhoto,
  DriverAuditedInspectionRef,
  getDriverDepots,
  isMultiDepotRole,
  isSupervisor,
  parseAssignedDepots,
} from '../src/types';
import { INITIAL_VEHICLES, INITIAL_DRIVERS } from './seedData';
import { initChecklistStore, getPublishedChecklist } from './checklistService';
import { scheduleDebouncedBackup } from './backupService';
import { verifyPassword, hashPassword, passwordForStorage, isHashingEnabled } from './passwordHash';
import { logger } from './logger';
import { klDayMonthYear, klDate } from '../src/lib/klTime';
import { normalizeDesignation, resolveDepotName, DRIVER_DESIGNATIONS, type DepotLike } from '../src/lib/driverRules';
import { requestContext } from './requestContext';
import { generateHistoricalInspections, calculateExecutiveAnalytics, ExecutiveAnalyticsResult, getInspectionDateKey } from './analyticsService';
import { buildReportScope, countsOn, isOffDay, isReportedDepot } from '../src/lib/reportScope';
import {
  initOperationsStore,
  getRegions as opGetRegions,
  createRegion as opCreateRegion,
  updateRegion as opUpdateRegion,
  deleteRegion as opDeleteRegion,
  getDepots as opGetDepots,
  createDepot as opCreateDepot,
  updateDepot as opUpdateDepot,
  deleteDepot as opDeleteDepot,
  getRoutes as opGetRoutes,
  createRoute as opCreateRoute,
  updateRoute as opUpdateRoute,
  deleteRoute as opDeleteRoute,
  syncRoutesFromVehicles,
  linkVehicleToOperations,
  linkAllVehiclesToOperations,
} from './operationsService';
import {
  initRbacStore,
  verifyRbacLogin,
  getRbacRoles,
  createRbacRole,
  updateRbacRole,
  deleteRbacRole,
  getRbacUsers,
  createRbacUser,
  updateRbacUser,
  deleteRbacUser,
} from './rbacService';
import { DATA_DIR, UPLOADS_DIR } from './paths';
import { getDailyLimitFor } from './dailyLimitStore';
import { getOffRoadLookup } from './truckStatusStore';
import {
  connectMssql,
  isMssqlConnected,
  getMssqlConfig,
  dbLoadVehicles,
  dbSaveVehicle,
  dbDeleteVehicle,
  dbBulkSaveVehicles,
  dbLoadDrivers,
  dbSaveDriver,
  dbDeleteDriver,
  dbBulkSaveDrivers,
  dbLoadInspections,
  dbSaveInspection,
  dbDeleteInspection,
  dbLoadAuditLogs,
  dbSaveAuditLog,
  dbClearDrivers,
  dbClearVehicles,
  dbClearInspections,
} from './mssql';


const STORE_FILE = path.join(DATA_DIR, 'fleet_store.json');
const STORE_BACKUP_FILE = path.join(DATA_DIR, 'fleet_store.json.bak');
const STORE_TMP_FILE = path.join(DATA_DIR, 'fleet_store.json.tmp');

// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

interface StoreState {
  vehicles: Vehicle[];
  drivers: Driver[];
  inspections: InspectionRecord[];
  auditLogs: AuditLog[];
  settings?: {
    publicBaseUrl?: string;
  };
}

let memoryStore: StoreState = {
  vehicles: [],
  drivers: [],
  inspections: [],
  auditLogs: [],
  settings: {
    publicBaseUrl: '',
  },
};

// In-memory Fleet Statistics cache for high-concurrency / low server load
const statsCache = new Map<string, { stats: any; timestamp: number }>();
const STATS_CACHE_TTL_MS = 3000; // 3 seconds TTL

export function invalidateFleetStatsCache() {
  statsCache.clear();
}

function isLocalOrPrivateHost(url: string): boolean {
  if (!url) return true;
  return (
    url.includes('localhost') ||
    url.includes('127.0.0.1') ||
    url.includes('192.168.') ||
    url.includes('10.') ||
    url.includes('172.16.')
  );
}

// Generates a 12-character high-entropy static secret QR token (e.g., 'E9B71C40A83F')
// Impossible to enumerate or guess, providing anti-spoofing security for windshield decals.
export function generateVehicleQrToken(): string {
  return crypto.randomBytes(6).toString('hex').toUpperCase();
}

// Initialize Store - clean slate with no preset data
export function initStore() {
  const envPublicUrl = (process.env.PUBLIC_URL || process.env.PUBLIC_BASE_URL || process.env.NGROK_URL || '').trim();
  const forceReset = process.env.RESET_DB === 'true' || process.env.EMPTY_FLEET === 'true';

  try {
    if (forceReset) {
      console.log('[Storage] RESET_DB signal detected. Purging all preset vehicles, drivers, and inspection logs.');
      memoryStore.vehicles = [];
      memoryStore.drivers = [];
      memoryStore.inspections = [];
      memoryStore.auditLogs = [];
      memoryStore.settings = { publicBaseUrl: envPublicUrl };
      saveStore(true);
      return;
    }

    let loadedSuccessfully = false;

    if (fs.existsSync(STORE_FILE)) {
      try {
        const data = fs.readFileSync(STORE_FILE, 'utf-8');
        memoryStore = JSON.parse(data);
        loadedSuccessfully = true;
      } catch (parseErr) {
        console.error('[Storage Error] Corrupted primary fleet_store.json, attempting recovery from .bak:', parseErr);
        if (fs.existsSync(STORE_BACKUP_FILE)) {
          try {
            const bakData = fs.readFileSync(STORE_BACKUP_FILE, 'utf-8');
            memoryStore = JSON.parse(bakData);
            loadedSuccessfully = true;
            console.log('[Storage Disaster Recovery] Successfully recovered store from fleet_store.json.bak!');
          } catch (bakErr) {
            console.error('[Storage Disaster Recovery] Backup recovery also failed:', bakErr);
          }
        }
      }
    }

    if (loadedSuccessfully) {
      if (!memoryStore.settings) {
        memoryStore.settings = { publicBaseUrl: '' };
      }

      // If env has a public URL (e.g. ngrok), and current setting is empty or a LAN IP, prioritize ngrok!
      if (envPublicUrl && (!memoryStore.settings.publicBaseUrl || isLocalOrPrivateHost(memoryStore.settings.publicBaseUrl))) {
        memoryStore.settings.publicBaseUrl = envPublicUrl;
        saveStore(true);
      }

      if (memoryStore.settings.publicBaseUrl) {
        console.log(`[Storage] Configured Public QR Base URL: ${memoryStore.settings.publicBaseUrl}`);
      }

      // The system in real use never gets demo records, however empty it is
      const isLive = Boolean((memoryStore.settings as any).productionDbActive);
      if (!isLive && memoryStore.vehicles.length === 0 && memoryStore.drivers.length === 0) {
        memoryStore.vehicles = [...INITIAL_VEHICLES];
        memoryStore.drivers = [...INITIAL_DRIVERS];
        memoryStore.vehicles.forEach((v) => {
          if (!v.qrToken) v.qrToken = generateVehicleQrToken();
        });
        seedHistoricalInspections(20);
        seedSampleDriverQaAudits();
        saveStoreSync();
        console.log(`[Storage] Re-seeded with ${memoryStore.vehicles.length} vehicles, ${memoryStore.drivers.length} drivers, and sample audits.`);
      }

      // Ensure all vehicles (including legacy/existing) have a unified static QR security token
      let legacyMigrated = false;
      memoryStore.vehicles.forEach((v) => {
        if (!v.qrToken || typeof v.qrToken !== 'string' || !v.qrToken.trim()) {
          v.qrToken = generateVehicleQrToken();
          legacyMigrated = true;
        }
      });
      if (legacyMigrated) {
        console.log(`[Storage] Automatically assigned unique static QR security tokens to ${memoryStore.vehicles.length} existing vehicles.`);
        saveStore(true);
      }

      // Automatically prune any inspection records older than 45 days on startup
      pruneOldInspections(45);

      // Seed initial sample inspections and QA audits if store is empty
      if (!isLive && memoryStore.inspections.length === 0) {
        seedHistoricalInspections(20);
        seedSampleDriverQaAudits();
        console.log(`[Storage] Auto-seeded initial inspections with driver QA audits.`);
      }
    } else {
      // Clean start with starter vehicles, drivers, and pre-trip inspection audits
      memoryStore.vehicles = [...INITIAL_VEHICLES];
      memoryStore.drivers = [...INITIAL_DRIVERS];
      memoryStore.vehicles.forEach((v) => {
        if (!v.qrToken) v.qrToken = generateVehicleQrToken();
      });
      memoryStore.inspections = [];
      memoryStore.auditLogs = [];
      memoryStore.settings = { publicBaseUrl: envPublicUrl };
      seedHistoricalInspections(20);
      seedSampleDriverQaAudits();
      saveStoreSync();
      console.log(`[Storage] Initialized store with starter vehicles, drivers, and inspection audits.`);
    }

    if (renameDriverDesignations().length > 0) saveStore();

    // Initialize Master Operations Hierarchy (Regions, Depots, Routes)
    initOperationsStore(memoryStore.vehicles);
    linkAllVehiclesToOperations(memoryStore.vehicles);

    // Initialize Role-Based Access Control & Staff Accounts
    initRbacStore();
    // Checklist Manager (published checklist, drafts and versions)
    initChecklistStore();

    // Connect to Microsoft SQL Server (SSMS) and synchronize data
    if (process.env.DB_TYPE !== 'json') {
      connectMssql().then(async (connected) => {
        if (connected) {
          try {
            const [dbV, dbD, dbI, dbA] = await Promise.all([
              dbLoadVehicles(),
              dbLoadDrivers(),
              dbLoadInspections(),
              dbLoadAuditLogs(),
            ]);
            // When connected to production SQL Server:
            // 1. Never push mock/seed data to the production database!
            // 2. Mark demoPurged = true so local demo seed data is permanently disabled.
            if (!memoryStore.settings) memoryStore.settings = {};
            (memoryStore.settings as any).demoPurged = true;
            (memoryStore.settings as any).productionDbActive = true;

            if (dbV.length > 0) {
              memoryStore.vehicles = dbV;
              let mssqlTokenMigrated = 0;
              for (const v of memoryStore.vehicles) {
                if (!v.qrToken || typeof v.qrToken !== 'string' || !v.qrToken.trim()) {
                  v.qrToken = generateVehicleQrToken();
                  dbSaveVehicle(v).catch((e) => console.error(`[MSSQL] Failed to save generated token for ${v.vehicleNo}:`, e));
                  mssqlTokenMigrated++;
                }
              }
              if (mssqlTokenMigrated > 0) {
                console.log(`[Storage] Auto-generated static QR security tokens for ${mssqlTokenMigrated} vehicles in SQL Server.`);
              }
            } else {
              // Production DB connected but Vehicles table is empty: do not auto-push demo data!
              console.log(`[MSSQL Production Safe Sync] SQL Server Vehicles table is empty. Keeping clean 0 vehicles in production; discarded local mock vehicles.`);
              memoryStore.vehicles = [];
            }

            if (dbD.length > 0) {
              memoryStore.drivers = dbD;
            } else {
              console.log(`[MSSQL Production Safe Sync] SQL Server Drivers table is empty. Discarded local mock drivers.`);
              memoryStore.drivers = [];
            }

            if (dbI.length > 0) {
              // Intelligent Merge: Retain QA audits, photo mistake audits, and non-overwritten fields
              const localMap = new Map<string, InspectionRecord>();
              for (const loc of memoryStore.inspections) {
                if (loc && loc.id) localMap.set(loc.id, loc);
              }

              const mergedList: InspectionRecord[] = [];
              const seenIds = new Set<string>();

              for (const dbRec of dbI) {
                seenIds.add(dbRec.id);
                const localRec = localMap.get(dbRec.id);
                if (localRec) {
                  // If local record has QA audit decisions, preserve them!
                  const hasLocalQa = localRec.qaAudits && Object.keys(localRec.qaAudits).length > 0;
                  const hasDbQa = dbRec.qaAudits && Object.keys(dbRec.qaAudits).length > 0;

                  const mergedQaAudits = hasDbQa ? { ...localRec.qaAudits, ...dbRec.qaAudits } : (localRec.qaAudits || dbRec.qaAudits);
                  const mergedQaAuditedAt = dbRec.qaAuditedAt || localRec.qaAuditedAt;
                  const mergedQaAuditedBy = dbRec.qaAuditedBy || localRec.qaAuditedBy;

                  // Merge photos: keep local photos if DB photos array is empty
                  let mergedPhotos = (dbRec.photos && dbRec.photos.length > 0) ? dbRec.photos : (localRec.photos || []);
                  if (localRec.photos && localRec.photos.length > 0 && mergedPhotos.length > 0) {
                    mergedPhotos = mergedPhotos.map(p => {
                      const lp = localRec.photos.find(x => x.url === p.url);
                      return {
                        ...p,
                        qaAudit: p.qaAudit || lp?.qaAudit,
                      };
                    });
                  }

                  mergedList.push({
                    ...dbRec,
                    qaAudits: mergedQaAudits,
                    qaAuditedAt: mergedQaAuditedAt,
                    qaAuditedBy: mergedQaAuditedBy,
                    photos: mergedPhotos,
                    items: (dbRec.items && dbRec.items.length > 0) ? dbRec.items : (localRec.items || []),
                  });
                } else {
                  mergedList.push(dbRec);
                }
              }

              // Preserve any locally created inspections not yet in DB
              for (const [id, localRec] of localMap.entries()) {
                if (!seenIds.has(id)) {
                  mergedList.push(localRec);
                }
              }

              memoryStore.inspections = mergedList;
            } else {
              // If SQL Server Inspections table is empty, do NOT discard local inspections with audits!
              if (memoryStore.inspections.length > 0) {
                console.log(`[MSSQL Safe Sync] SQL Server Inspections table has 0 rows. Preserving ${memoryStore.inspections.length} local inspection records with QA audits.`);
              }
            }

            if (dbA.length > 0) {
              memoryStore.auditLogs = dbA;
            } else {
              memoryStore.auditLogs = [];
            }

            const renamed = renameDriverDesignations();
            if (renamed.length > 0) {
              await dbBulkSaveDrivers(renamed).catch((e) => console.error('[MSSQL Error] rename DRIVER to FEEDER:', e));
            }

            console.log(`[MSSQL Sync] Successfully synchronized with SQL Server: ${memoryStore.vehicles.length} Vehicles, ${memoryStore.drivers.length} Drivers, ${memoryStore.inspections.length} Inspections.`);
            pruneOldInspections(45);
            saveStore(true);
            invalidateFleetStatsCache();
          } catch (syncErr) {
            console.error('[MSSQL Sync Error] Failed to populate cache from SQL Server:', syncErr);
          }
        }
      }).catch(err => {
        console.warn('[MSSQL Connection Warning] Startup connection failed, running on local cache:', err);
      }).finally(() => {
        startupSyncFinished = true;
      });
    }
  } catch (err) {
    console.error('[Storage Error]', err);
  }
}

/**
 * The position DRIVER is called FEEDER now. Accounts that still have the old name are renamed when
 * the data is loaded; inspections already done keep the position they were done with.
 */
function renameDriverDesignations(): Driver[] {
  const changed = memoryStore.drivers.filter(d => String(d.designation || '').trim().toUpperCase() === 'DRIVER');
  if (changed.length === 0) return changed;
  changed.forEach(d => { d.designation = 'FEEDER'; });
  addAuditLog({
    eventType: 'DRIVER_DESIGNATION_RENAMED',
    operator: 'System',
    ip: '',
    details: `${changed.length} driver account(s) changed from position DRIVER to FEEDER.`,
    severity: 'info',
  });
  return changed;
}

// False while the start-up sync with SQL Server is still running. Scheduled emails wait for it,
// so a report is never built from half-loaded data.
let startupSyncFinished = process.env.DB_TYPE === 'json';
export function isStartupSyncFinished(): boolean {
  return startupSyncFinished;
}

let saveDebounceTimer: NodeJS.Timeout | null = null;
let saveCounter = 0;
let isSaving = false;
let pendingSave = false;
let lastSaveStartedAt = 0;
const SAVE_DEBOUNCE_MS = 250;
const MIN_SAVE_INTERVAL_MS = 2000;
// SQL Server already has every inspection the moment it is submitted; the file is its copy
const MIN_SAVE_INTERVAL_WITH_SQL_MS = 5000;
const SAVE_SLICE_RECORDS = 50;

/**
 * The store as JSON, a few records at a time. Turning all of it into text in one go kept every
 * driver waiting for as long as that took (longer with every day of history).
 */
async function* storeAsJson(): AsyncGenerator<string> {
  // Copies of the lists: records may be added or removed while this runs
  const sections = Object.entries(memoryStore).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value] as const);
  let separator = '{';
  for (const [key, value] of sections) {
    if (value === undefined) continue;
    yield `${separator}${JSON.stringify(key)}:`;
    separator = ',';
    if (!Array.isArray(value)) {
      yield JSON.stringify(value) ?? 'null';
      continue;
    }
    yield '[';
    for (let i = 0; i < value.length; i += SAVE_SLICE_RECORDS) {
      const slice = JSON.stringify(value.slice(i, i + SAVE_SLICE_RECORDS));
      yield (i > 0 ? ',' : '') + slice.slice(1, -1);
    }
    yield ']';
  }
  yield separator === '{' ? '{}' : '}';
}

/** On Windows a file that something else is reading (backup, virus scanner) cannot be replaced for a moment. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.promises.rename(from, to);
    } catch (err) {
      if (attempt >= 10) throw err;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}

async function performAtomicSaveAsync() {
  if (isSaving) {
    pendingSave = true;
    return;
  }
  isSaving = true;
  pendingSave = false;
  lastSaveStartedAt = Date.now();

  try {
    // 1. Non-blocking atomic write: write to a temp file (other requests run between the
    //    slices), then rename
    const file = await fs.promises.open(STORE_TMP_FILE, 'w');
    try {
      for await (const piece of storeAsJson()) await file.write(piece);
    } finally {
      await file.close();
    }
    await renameWithRetry(STORE_TMP_FILE, STORE_FILE);

    // 2. Refresh backup copy every 3 saves or on clean startup
    saveCounter++;
    if (saveCounter % 3 === 0) {
      try {
        await fs.promises.copyFile(STORE_FILE, STORE_BACKUP_FILE);
      } catch {}
    }

    // Invalidate cached stats
    invalidateFleetStatsCache();

    // Trigger automated rolling backup asynchronously
    scheduleDebouncedBackup();
  } catch (err) {
    logger.error('STORAGE', 'Failed to asynchronously save fleet store (it is still in memory; next try in 30 s):', err);
    setTimeout(() => saveStore(), 30_000).unref();
  } finally {
    isSaving = false;
    if (pendingSave) saveStore();
  }
}

export function saveStore(immediate: boolean = false) {
  if (immediate) {
    if (saveDebounceTimer) {
      clearTimeout(saveDebounceTimer);
      saveDebounceTimer = null;
    }
    performAtomicSaveAsync();
    return;
  }

  if (saveDebounceTimer) return;
  // The whole store is rewritten on every save, so under load saves are spaced apart. Shutdown
  // still flushes via saveStoreSync(), and explicit saveStore(true) calls are unaffected.
  // Never negative: when the computer's clock is set back, saving must not wait until it caught up
  const sinceLast = Math.max(0, Date.now() - lastSaveStartedAt);
  const interval = isMssqlConnected() ? MIN_SAVE_INTERVAL_WITH_SQL_MS : MIN_SAVE_INTERVAL_MS;
  const delay = Math.max(SAVE_DEBOUNCE_MS, interval - sinceLast);
  saveDebounceTimer = setTimeout(() => {
    saveDebounceTimer = null;
    performAtomicSaveAsync();
  }, delay);
}

export function saveStoreSync() {
  if (saveDebounceTimer) {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = null;
  }
  try {
    const serialized = JSON.stringify(memoryStore);
    // Its own temp file: an asynchronous save may be writing the other one right now
    const tmp = `${STORE_FILE}.sync.tmp`;
    fs.writeFileSync(tmp, serialized, 'utf-8');
    for (let attempt = 1; ; attempt++) {
      try {
        fs.renameSync(tmp, STORE_FILE);
        break;
      } catch (err) {
        if (attempt >= 10) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); // see renameWithRetry
      }
    }
    try {
      fs.copyFileSync(STORE_FILE, STORE_BACKUP_FILE);
    } catch {}
    invalidateFleetStatsCache();
  } catch (err) {
    logger.error('STORAGE', 'Failed to synchronously save fleet store:', err);
  }
}

// Vehicle APIs
// Pure string normalisers, remembered per input: the "already inspected today?" checks run
// them over every stored inspection on each login / scan / submit. Same input, same output,
// so caching cannot change any result. Bounded so the caches cannot grow without limit.
const NORMALIZE_CACHE_MAX = 50_000;
function cachedNormalize(cache: Map<string, string>, value: string, fn: (v: string) => string): string {
  const hit = cache.get(value);
  if (hit !== undefined) return hit;
  const out = fn(value);
  if (cache.size >= NORMALIZE_CACHE_MAX) cache.clear();
  cache.set(value, out);
  return out;
}
const plateCache = new Map<string, string>();
const idCache = new Map<string, string>();
/** 'wxt 3948 ' -> 'WXT3948' (all whitespace removed, upper case) */
const normalizePlate = (plate: string) =>
  cachedNormalize(plateCache, plate || '', (v) => v.replace(/\s+/g, '').toUpperCase());
/** ' el0001 ' -> 'EL0001' */
const normalizeId = (id: string) => cachedNormalize(idCache, id || '', (v) => v.trim().toUpperCase());

/**
 * Plate -> first inspection on the target date, in list order (the same record the
 * per-vehicle `find` below would return). Built fresh for each call and never cached,
 * so it can never be out of date.
 */
function indexInspectionsForDay(targetDate: Date | string): Map<string, InspectionRecord> {
  const index = new Map<string, InspectionRecord>();
  for (const i of memoryStore.inspections) {
    if (!isSameDay(i.timestamp, targetDate)) continue;
    const plate = normalizePlate(i.vehicleNo);
    if (!index.has(plate)) index.set(plate, i);
  }
  return index;
}

/**
 * Maintenance can hold a lorry (checked in at an outlet, or out at a vendor): it then shows as
 * Grounded whatever today's inspection says, until the job is completed. Registered by
 * server/maintenance so storage does not import it.
 */
export interface MaintenanceHoldProvider {
  /** Checked in at an outlet or out at a vendor */
  held: (plate: string) => boolean;
  /** When the lorry last came back from maintenance (ISO time), if ever */
  releasedAt: (plate: string) => string | undefined;
}
let maintenanceHold: MaintenanceHoldProvider | null = null;
export const isInMaintenance = (plate: string): boolean => Boolean(maintenanceHold?.held(normalizePlate(plate)));
export function setMaintenanceHoldProvider(provider: MaintenanceHoldProvider | null) {
  maintenanceHold = provider;
  invalidateFleetStatsCache();
}

export function getVehicleEffectiveStatus(
  v: Vehicle,
  targetDate: Date | string = new Date(),
  dayIndex?: Map<string, InspectionRecord>
): VehicleStatus {
  // 0. A lorry in maintenance is not available, whatever else is true
  if (maintenanceHold?.held(normalizePlate(v.vehicleNo))) return 'Grounded';

  // 1. Check if the vehicle has completed an inspection on the target calendar date
  const cleanPlate = normalizePlate(v.vehicleNo);
  const insp = dayIndex
    ? dayIndex.get(cleanPlate)
    : memoryStore.inspections.find(i =>
        normalizePlate(i.vehicleNo) === cleanPlate &&
        isSameDay(i.timestamp, targetDate)
      );

  if (insp) {
    // An inspection done before the lorry came back from maintenance that day does not count:
    // it needs a new check after the work
    const released = maintenanceHold?.releasedAt(cleanPlate);
    if (released && isSameDay(released, targetDate) && insp.timestamp < released) return 'Pending Inspection';
    return insp.overallResult === 'Pass' ? 'Ready' : 'Grounded';
  }

  // 2. If no inspection on target date:
  // If the vehicle was grounded for maintenance or safety, it remains Grounded
  if (v.currentStatus === 'Grounded') {
    return 'Grounded';
  }

  // 3. New calendar day with no inspection performed yet: strictly Pending Inspection!
  return 'Pending Inspection';
}

export function getVehicles(filters?: { branch?: string; status?: string; search?: string }): Vehicle[] {
  const today = new Date();
  // One pass over the inspections instead of one pass per vehicle
  const todayIndex = indexInspectionsForDay(today);
  let list = memoryStore.vehicles.map(v => ({
    ...v,
    currentStatus: getVehicleEffectiveStatus(v, today, todayIndex),
  }));

  if (filters?.branch && filters.branch !== 'ALL') {
    list = list.filter(v => (v.branch || '').toUpperCase() === filters.branch!.toUpperCase());
  }

  if (filters?.status && filters.status !== 'ALL') {
    list = list.filter(v => v.currentStatus === filters.status);
  }

  if (filters?.search) {
    const q = filters.search.toLowerCase().trim();
    list = list.filter(v => 
      v.vehicleNo.toLowerCase().includes(q) ||
      (v.brand && v.brand.toLowerCase().includes(q)) ||
      (v.model && v.model.toLowerCase().includes(q)) ||
      (v.cardNo && v.cardNo.toLowerCase().includes(q)) ||
      (v.area && v.area.toLowerCase().includes(q))
    );
  }

  return list;
}

/** True when the fleet registry has at least one vehicle (no status computation). */
export function hasVehicles(): boolean {
  return memoryStore.vehicles.length > 0;
}

export function getVehicleByPlate(plate: string): Vehicle | undefined {
  const clean = plate.replace(/\s+/g, '').toUpperCase();
  const v = memoryStore.vehicles.find(item => item.vehicleNo.replace(/\s+/g, '').toUpperCase() === clean);
  if (!v) return undefined;
  return {
    ...v,
    currentStatus: getVehicleEffectiveStatus(v, new Date()),
  };
}

export function updateVehicle(vehicleNo: string, updates: Partial<Vehicle>, isInspectionSystem: boolean = false): Vehicle | null {
  const cleanPlate = vehicleNo.replace(/\s+/g, '').toUpperCase();
  const index = memoryStore.vehicles.findIndex(v => v.vehicleNo.replace(/\s+/g, '').toUpperCase() === cleanPlate);
  if (index === -1) return null;

  const currentStatus = memoryStore.vehicles[index].currentStatus;
  const newStatus = updates.currentStatus;

  if (!isInspectionSystem && newStatus && newStatus !== currentStatus) {
    // Admin Rule 1: Admin CANNOT manually set a vehicle to 'Ready'
    // Ready can ONLY be achieved when a driver completes and passes a verified pre-trip inspection
    if (newStatus === 'Ready') {
      throw new Error(`Data Integrity Rule: Direct manual change to 'Ready' is prohibited. A vehicle can only achieve 'Ready' certification when a driver conducts and passes today's pre-trip inspection.`);
    }

    // Admin Rule 2: Admin CANNOT manually change a 'Ready' vehicle to 'Pending Inspection'
    // If a Ready vehicle has an issue, Admin must ground it instead
    if (currentStatus === 'Ready' && newStatus === 'Pending Inspection') {
      throw new Error(`Data Integrity Rule: Admin cannot change 'Ready' to 'Pending Inspection'. If maintenance or repair is required, change it to 'Grounded'.`);
    }

    // Admin Rule 3: Allowed transitions for Admin:
    // - 'Grounded' -> 'Pending Inspection' (Released from maintenance, waiting for driver inspection)
    // - 'Ready' -> 'Grounded' (Immediate grounding for fault/defect)
    // - 'Pending Inspection' -> 'Grounded' (Hold for maintenance)
  }

  memoryStore.vehicles[index] = {
    ...memoryStore.vehicles[index],
    ...updates,
    vehicleNo: updates.vehicleNo ? updates.vehicleNo.replace(/\s+/g, '').toUpperCase() : memoryStore.vehicles[index].vehicleNo,
  };
  linkVehicleToOperations(memoryStore.vehicles[index]);
  invalidateFleetStatsCache();
  saveStore();
  dbSaveVehicle(memoryStore.vehicles[index]).catch(e => console.error('[MSSQL Error] saveVehicle:', e));
  return memoryStore.vehicles[index];
}

export function createVehicle(vehicleData: Partial<Vehicle>): Vehicle {
  const cleanPlate = (vehicleData.vehicleNo || `W${Math.floor(1000 + Math.random() * 9000)}X`).replace(/\s+/g, '').toUpperCase();
  
  // If already exists, update
  const existing = memoryStore.vehicles.find(v => v.vehicleNo.replace(/\s+/g, '').toUpperCase() === cleanPlate);
  if (existing) {
    return updateVehicle(cleanPlate, vehicleData)!;
  }

  const newVehicle: Vehicle = {
    no: memoryStore.vehicles.length + 1,
    vehicleNo: cleanPlate,
    qrToken: vehicleData.qrToken || generateVehicleQrToken(),
    cardNo: vehicleData.cardNo || `7002841-500092-${Math.floor(100000 + Math.random() * 900000)}`,
    pinNo: vehicleData.pinNo || String(Math.floor(1000 + Math.random() * 9000)),
    litre: vehicleData.litre || 24,
    limitRm: vehicleData.limitRm || 107,
    area: vehicleData.area || vehicleData.assignedRoute || `${vehicleData.branch || 'BL'}01`,
    branch: vehicleData.branch || 'BL',
    costCenter: vehicleData.costCenter || 'K11200',
    brand: vehicleData.brand || 'HINO',
    model: vehicleData.model || 'Commercial Truck',
    yearOfMade: vehicleData.yearOfMade || 2024,
    engineNo: vehicleData.engineNo || `ENG-${Math.floor(100000 + Math.random() * 900000)}`,
    chassisNo: vehicleData.chassisNo || `CHS-${Math.floor(100000 + Math.random() * 900000)}`,
    registrationDate: vehicleData.registrationDate || klDayMonthYear(new Date()),
    truckCategory: vehicleData.truckCategory || (String(vehicleData.model || '').toLowerCase().includes('feeder') ? 'Feeder' : 'Small Truck'),
    tonnage: vehicleData.tonnage || 1,
    capacity: vehicleData.capacity || 2750,
    permit: vehicleData.permit || 'JPJ',
    tyreSize: vehicleData.tyreSize || '195/75R15',
    batteryType: vehicleData.batteryType || '95D31L',
    currentStatus: vehicleData.currentStatus || 'Pending Inspection',
    currentOdometer: vehicleData.currentOdometer || 50000,
    assignedRoute: vehicleData.assignedRoute || vehicleData.area || `${vehicleData.branch || 'BL'}01`,
  };

  linkVehicleToOperations(newVehicle);
  memoryStore.vehicles.push(newVehicle);
  addAuditLog({
    eventType: 'VEHICLE_CREATED',
    operator: 'Admin',
    ip: '127.0.0.1',
    details: `Vehicle ${newVehicle.vehicleNo} (${newVehicle.brand} ${newVehicle.model}) added to fleet.`,
    severity: 'info',
  });

  saveStore();
  dbSaveVehicle(newVehicle).catch(e => console.error('[MSSQL Error] createVehicle:', e));
  return newVehicle;
}

export function deleteVehicle(vehicleNo: string): boolean {
  const cleanPlate = vehicleNo.replace(/\s+/g, '').toUpperCase();
  const prevLen = memoryStore.vehicles.length;
  memoryStore.vehicles = memoryStore.vehicles.filter(v => v.vehicleNo.replace(/\s+/g, '').toUpperCase() !== cleanPlate);
  if (memoryStore.vehicles.length < prevLen) {
    addAuditLog({
      eventType: 'VEHICLE_DELETED',
      operator: 'Admin',
      ip: '127.0.0.1',
      details: `Vehicle ${cleanPlate} was removed from fleet roster.`,
      severity: 'warning',
    });
    saveStore();
    dbDeleteVehicle(cleanPlate).catch(e => console.error('[MSSQL Error] deleteVehicle:', e));
    return true;
  }
  return false;
}

export async function bulkImportVehicles(vehiclesList: Partial<Vehicle>[]): Promise<{ added: number; updated: number; dbSaved?: number }> {
  let added = 0;
  let updated = 0;

  vehiclesList.forEach(item => {
    if (!item.vehicleNo) return;
    const cleanPlate = item.vehicleNo.replace(/\s+/g, '').toUpperCase();
    const existingIndex = memoryStore.vehicles.findIndex(v => v.vehicleNo.replace(/\s+/g, '').toUpperCase() === cleanPlate);

    if (existingIndex >= 0) {
      const existingVehicle = memoryStore.vehicles[existingIndex];
      memoryStore.vehicles[existingIndex] = {
        ...existingVehicle,
        ...item,
        vehicleNo: cleanPlate,
        qrToken: item.qrToken || existingVehicle.qrToken || generateVehicleQrToken(),
      };
      updated++;
    } else {
      const newVehicle: Vehicle = {
        no: memoryStore.vehicles.length + 1,
        vehicleNo: cleanPlate,
        qrToken: item.qrToken || generateVehicleQrToken(),
        cardNo: item.cardNo || `7002841-500092-${Math.floor(100000 + Math.random() * 900000)}`,
        pinNo: item.pinNo || String(Math.floor(1000 + Math.random() * 9000)),
        litre: item.litre || 24,
        limitRm: item.limitRm || 107,
        area: item.area || item.assignedRoute || `${item.branch || 'BL'}01`,
        branch: item.branch || 'BL',
        costCenter: item.costCenter || 'K11200',
        brand: item.brand || 'HINO',
        model: item.model || 'Commercial Truck',
        yearOfMade: item.yearOfMade || 2024,
        engineNo: item.engineNo || `ENG-${Math.floor(100000 + Math.random() * 900000)}`,
        chassisNo: item.chassisNo || `CHS-${Math.floor(100000 + Math.random() * 900000)}`,
        registrationDate: item.registrationDate || klDayMonthYear(new Date()),
        truckCategory: item.truckCategory || (String(item.model || '').toLowerCase().includes('feeder') ? 'Feeder' : 'Small Truck'),
        tonnage: item.tonnage || 1,
        capacity: item.capacity || 2750,
        permit: item.permit || 'JPJ',
        tyreSize: item.tyreSize || '195/75R15',
        batteryType: item.batteryType || '95D31L',
        currentStatus: item.currentStatus || 'Pending Inspection',
        currentOdometer: item.currentOdometer || 50000,
        assignedRoute: item.assignedRoute || item.area || `${item.branch || 'BL'}01`,
      };
      memoryStore.vehicles.push(newVehicle);
      added++;
    }
  });

  addAuditLog({
    eventType: 'BULK_VEHICLE_UPDATE',
    operator: 'Admin Dispatcher',
    ip: '127.0.0.1',
    details: `Bulk vehicle update completed: ${added} added, ${updated} updated. Total fleet: ${memoryStore.vehicles.length}.`,
    severity: 'info',
  });

  saveStore();

  const vehiclesToSave: Vehicle[] = [];
  vehiclesList.forEach(v => {
    if (v.vehicleNo) {
      const fullV = getVehicleByPlate(v.vehicleNo);
      if (fullV && !vehiclesToSave.some(x => x.vehicleNo === fullV.vehicleNo)) {
        vehiclesToSave.push(fullV);
      }
    }
  });

  let dbSaved = 0;
  if (vehiclesToSave.length > 0) {
    const res = await dbBulkSaveVehicles(vehiclesToSave);
    dbSaved = res.saved;
  }

  return { added, updated, dbSaved };
}

export function regenerateVehicleQrToken(vehicleNo: string): Vehicle | null {
  const cleanPlate = vehicleNo.replace(/\s+/g, '').toUpperCase();
  const index = memoryStore.vehicles.findIndex(v => v.vehicleNo.replace(/\s+/g, '').toUpperCase() === cleanPlate);
  if (index === -1) return null;

  const newToken = generateVehicleQrToken();
  memoryStore.vehicles[index] = {
    ...memoryStore.vehicles[index],
    qrToken: newToken,
  };

  addAuditLog({
    eventType: 'VEHICLE_UPDATED',
    operator: 'Admin',
    ip: '127.0.0.1',
    details: `Regenerated static QR security token for vehicle ${cleanPlate}.`,
    severity: 'warning',
  });

  saveStore();
  dbSaveVehicle(memoryStore.vehicles[index]).catch(e => console.error('[MSSQL Error] regenerateVehicleQrToken:', e));
  return memoryStore.vehicles[index];
}

// Driver APIs
export function getDrivers(filters?: { depot?: string; status?: string; search?: string }): Driver[] {
  let list = [...memoryStore.drivers];

  if (filters?.depot && filters.depot !== 'ALL') {
    const wanted = filters.depot.toUpperCase();
    list = list.filter(d => getDriverDepots(d).includes(wanted));
  }

  if (filters?.status && filters.status !== 'ALL') {
    list = list.filter(d => d.status === filters.status);
  }

  if (filters?.search) {
    const q = filters.search.toLowerCase().trim();
    list = list.filter(d =>
      d.name.toLowerCase().includes(q) ||
      d.loginId.toLowerCase().includes(q) ||
      d.employeeId.toLowerCase().includes(q) ||
      d.designation.toLowerCase().includes(q)
    );
  }

  return list;
}

export function getDriverByLogin(loginId: string): Driver | undefined {
  const clean = String(loginId || '').trim().toUpperCase();
  if (!clean) return undefined;
  return memoryStore.drivers.find(d => {
    const dLogin = String(d.loginId || '').trim().toUpperCase();
    const dEmp = String(d.employeeId || '').trim().toUpperCase();
    return dLogin === clean || dEmp === clean;
  });
}

export async function verifyDriverLogin(loginId: string, passwordAttempt: string): Promise<{ success: boolean; driver?: Driver; locked?: boolean; remainingAttempts?: number; message?: string }> {
  const driver = getDriverByLogin(loginId);
  if (!driver) {
    return { success: false, message: 'Driver ID not recognized in fleet directory.' };
  }

  // Check lockout
  if (driver.lockedUntil) {
    const lockTime = new Date(driver.lockedUntil).getTime();
    if (Date.now() < lockTime) {
      const minsLeft = Math.ceil((lockTime - Date.now()) / 60000);
      return { success: false, locked: true, message: `Account locked due to consecutive security failures. Try again in ${minsLeft} minute(s).` };
    } else {
      // Lock expired, reset
      driver.lockedUntil = null;
      driver.failedAttempts = 0;
    }
  }

  // Password match: strictly compare against driver's password (or initial default 'password')
  // (stored value may be a scrypt hash or, for not-yet-migrated accounts, plaintext)
  const cleanPass = passwordAttempt.trim();
  let isValid: boolean;
  let legacyPlaintext = false;
  if (driver.password) {
    const check = await verifyPassword(driver.password, cleanPass);
    isValid = check.ok;
    legacyPlaintext = check.legacy;
  } else {
    isValid = cleanPass === 'password';
  }

  if (isValid) {
    driver.failedAttempts = 0;
    driver.lockedUntil = null;
    // Upgrade legacy plaintext to a hash on successful login (only when HASH_PASSWORDS=true)
    if (legacyPlaintext && isHashingEnabled()) {
      try {
        driver.password = await hashPassword(cleanPass);
        dbSaveDriver(driver).catch(e => console.error('[MSSQL Error] saveDriverPasswordHash:', e));
      } catch (e) {
        logger.error('AUTH', 'Failed to upgrade driver password hash:', e);
      }
    }
    saveStore();

    addAuditLog({
      eventType: 'DRIVER_LOGIN',
      operator: `${driver.employeeId} (${driver.name})`,
      ip: '192.168.1.100',
      details: `Successful driver authentication from Depot ${driver.depot}.`,
      severity: 'info',
    });

    return { success: true, driver };
  } else {
    driver.failedAttempts = (driver.failedAttempts || 0) + 1;
    const remaining = Math.max(0, 30 - driver.failedAttempts);

    if (driver.failedAttempts >= 30) {
      // Lock account after 30 failed attempts until admin unlocks or 24 hours pass
      driver.lockedUntil = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      addAuditLog({
        eventType: 'LOCKOUT_TRIGGERED',
        operator: `${driver.employeeId} (${driver.name})`,
        ip: '192.168.1.100',
        details: 'Security lockout initiated: 30 consecutive invalid password entries.',
        severity: 'danger',
      });
      saveStore();
      dbSaveDriver(driver).catch(e => console.error('[MSSQL Error] saveDriverLockout:', e));
      return { success: false, locked: true, message: 'Account locked: 30 consecutive invalid password attempts reached. Please contact dispatch administrator to unlock your account.' };
    }

    saveStore();
    return { success: false, remainingAttempts: remaining, message: `Invalid password. ${remaining} attempt(s) remaining before security lockout.` };
  }
}

export async function bulkImportDrivers(driversList: Partial<Driver>[]): Promise<{ added: number; updated: number; dbSaved?: number }> {
  let added = 0;
  let updated = 0;

  // Every row must have a real designation; one bad row stops the whole import before anything is saved
  const problems: string[] = [];
  driversList = driversList.map((item, i) => {
    if (item.designation === undefined) return item;
    const clean = normalizeDesignation(item.designation);
    if (!clean) problems.push(`Row ${i + 1} (${item.employeeId || item.loginId || '?'}): Designation "${item.designation}" is not allowed`);
    return { ...item, designation: clean || item.designation };
  });
  if (problems.length) {
    throw new Error(`Nothing was imported. ${problems.slice(0, 10).join('; ')}${problems.length > 10 ? `; and ${problems.length - 10} more` : ''}. Allowed: ${DRIVER_DESIGNATIONS.join(', ')}.`);
  }
  const depots = depotList();

  // Hash imported passwords off the event loop (no-op unless HASH_PASSWORDS=true)
  if (isHashingEnabled()) {
    driversList = await Promise.all(
      driversList.map(async (item) =>
        item.password ? { ...item, password: await passwordForStorage(String(item.password)) } : item
      )
    );
  }

  driversList.forEach(item => {
    if (!item.loginId && !item.employeeId) return;
    const loginKey = (item.loginId || item.employeeId || '').toUpperCase().trim();
    const existingIndex = memoryStore.drivers.findIndex(d =>
      d.loginId.toUpperCase() === loginKey || 
      d.employeeId.toUpperCase() === loginKey
    );

    if (existingIndex >= 0) {
      // The creation date of an existing driver never changes on import
      const { password: importedPassword, dateCreated: _keepCreated, ...itemWithoutPassword } = item;
      memoryStore.drivers[existingIndex] = {
        ...memoryStore.drivers[existingIndex],
        ...itemWithoutPassword,
        // An empty password column in the CSV must not wipe the existing password
        ...(importedPassword ? { password: importedPassword } : {}),
      };
      // A row that names a depot replaces the whole coverage ('BL/KL' arrives as `depots`)
      applyDriverDepots(memoryStore.drivers[existingIndex], {
        ...item,
        ...(item.depot ? { depots: item.depots || item.depot } : {}),
      });
      const d = memoryStore.drivers[existingIndex];
      d.depotName = resolveDepotName(d.depot, item.depotName ?? d.depotName, depots);
      updated++;
    } else {
      const newDriver: Driver = {
        no: memoryStore.drivers.length + 1,
        employeeId: item.employeeId || `SF${Math.floor(7000 + Math.random() * 1000)}`,
        loginId: item.loginId || item.employeeId || String(Math.floor(7000 + Math.random() * 1000)),
        password: item.password || 'password',
        name: item.name || 'NEW DRIVER',
        designation: item.designation || 'SALESMAN',
        depot: item.depot || 'BL',
        depotName: item.depotName || '',
        licenseType: item.licenseType || 'GDL Heavy / Class E',
        phone: item.phone || '+60 12-000 0000',
        dateCreated: item.dateCreated || klDayMonthYear(new Date()),
        status: (item.status as 'A' | 'I') || 'A',
        failedAttempts: 0,
        lockedUntil: null,
      };
      applyDriverDepots(newDriver, item);
      newDriver.depotName = resolveDepotName(newDriver.depot, newDriver.depotName, depots);
      memoryStore.drivers.push(newDriver);
      added++;
    }
  });

  addAuditLog({
    eventType: 'BULK_DRIVER_UPDATE',
    operator: 'Admin Dispatcher',
    ip: '127.0.0.1',
    details: `Bulk driver update processed: ${added} added, ${updated} updated. Total active roster: ${memoryStore.drivers.length}.`,
    severity: 'info',
  });

  saveStore();

  const driversToSave: Driver[] = [];
  driversList.forEach(item => {
    const key = (item.loginId || item.employeeId || '').toUpperCase().trim();
    if (key) {
      const fullD = getDriverByLogin(key);
      if (fullD && !driversToSave.some(x => x.employeeId === fullD.employeeId)) {
        driversToSave.push(fullD);
      }
    }
  });

  let dbSaved = 0;
  if (driversToSave.length > 0) {
    const res = await dbBulkSaveDrivers(driversToSave);
    dbSaved = res.saved;
  }

  return { added, updated, dbSaved };
}

/** The depot list, without the per-depot vehicle counts (cheap) */
const depotList = (): DepotLike[] => opGetDepots([]);

/**
 * A designation that is being saved must be one of the allowed ones ('SUPERVISOR' becomes 'SPV').
 * Returns the cleaned value, or throws with a message the admin can act on.
 */
function checkedDesignation(raw: unknown, who: string): string {
  const clean = normalizeDesignation(raw);
  if (!clean) {
    throw new Error(`${who}: Designation "${String(raw ?? '').trim() || '(empty)'}" is not allowed. Use one of: ${DRIVER_DESIGNATIONS.join(', ')}.`);
  }
  return clean;
}

/**
 * Keeps `depot` (primary) and `depots` consistent after a change. Only Senior / Executive SPV
 * may cover several depots: a new list wins, a different single `depot` replaces the coverage,
 * and anything else keeps what the driver already had.
 */
function applyDriverDepots(driver: Driver, changes: Partial<Driver>, previousDepot?: string): void {
  if (!isMultiDepotRole(driver.designation)) {
    delete driver.depots;
    return;
  }
  const depotReplaced = previousDepot !== undefined && changes.depot !== undefined
    && String(changes.depot).trim().toUpperCase() !== String(previousDepot).trim().toUpperCase();
  let codes = parseAssignedDepots(
    changes.depots !== undefined ? changes.depots : depotReplaced ? changes.depot : driver.depots
  );
  if (codes.length === 0) codes = parseAssignedDepots(driver.depot);
  if (codes.length === 0) {
    delete driver.depots;
    return;
  }
  if (codes[0] !== String(driver.depot || '').trim().toUpperCase()) {
    // The depot name belongs to the primary depot; drop a stale one unless the caller sent it
    if (changes.depotName === undefined) driver.depotName = codes[0];
    driver.depot = codes[0];
  }
  driver.depots = codes.join(',');
}

export function updateDriver(
  identifier: string,
  updates: Partial<Driver>,
  options?: {
    originalEmployeeId?: string;
    originalLoginId?: string;
    fallbackIdentifier?: string;
  }
): Driver | null {
  const cleanKey = String(identifier || '').trim().toUpperCase();
  const cleanOrigEmp = String(options?.originalEmployeeId || '').trim().toUpperCase();
  const cleanOrigLogin = String(options?.originalLoginId || '').trim().toUpperCase();
  const cleanFallback = String(options?.fallbackIdentifier || '').trim().toUpperCase();
  const cleanNewEmp = String(updates.employeeId || '').trim().toUpperCase();
  const cleanNewLogin = String(updates.loginId || '').trim().toUpperCase();

  const loginOf = (d: Driver) => String(d.loginId || '').trim().toUpperCase();
  const employeeOf = (d: Driver) => String(d.employeeId || '').trim().toUpperCase();
  // The surest match in the whole list wins; the next rule only counts when nobody fits the one
  // before. The row number is no identity: two drivers can have the same one.
  const rules: [string, (d: Driver, key: string) => boolean][] = [
    [cleanOrigEmp, (d, key) => employeeOf(d) === key],
    [cleanOrigLogin, (d, key) => loginOf(d) === key],
    [cleanKey, (d, key) => employeeOf(d) === key || loginOf(d) === key],
    [cleanFallback, (d, key) => employeeOf(d) === key || loginOf(d) === key],
    [cleanNewEmp, (d, key) => employeeOf(d) === key],
    [cleanNewLogin, (d, key) => loginOf(d) === key],
  ];
  let index = -1;
  for (const [key, matches] of rules) {
    if (index === -1 && key) index = memoryStore.drivers.findIndex((d) => matches(d, key));
  }
  if (index === -1) return null;

  const taken = memoryStore.drivers.find((d, i) => i !== index
    && ((cleanNewEmp && employeeOf(d) === cleanNewEmp) || (cleanNewLogin && loginOf(d) === cleanNewLogin)));
  if (taken) throw new Error(`Employee ID / Login ID already belongs to another driver (${taken.employeeId}). Nothing was changed.`);

  const originalDriver = { ...memoryStore.drivers[index] };

  // A designation that is being changed must be a real one (checked before anything is changed)
  if (updates.designation !== undefined) {
    updates = { ...updates, designation: checkedDesignation(updates.designation, originalDriver.employeeId || cleanKey) };
  }

  // An empty/undefined password in an edit form must never wipe the stored password
  const { password: newPassword, ...updatesWithoutPassword } = updates;

  memoryStore.drivers[index] = {
    ...memoryStore.drivers[index],
    ...updatesWithoutPassword,
    ...(newPassword ? { password: newPassword } : {}),
    loginId: updates.loginId !== undefined ? String(updates.loginId).trim() : memoryStore.drivers[index].loginId,
    employeeId: updates.employeeId !== undefined ? String(updates.employeeId).trim().toUpperCase() : memoryStore.drivers[index].employeeId,
    // Reset lockout if requested or updated
    failedAttempts: updates.failedAttempts !== undefined ? updates.failedAttempts : memoryStore.drivers[index].failedAttempts,
    lockedUntil: updates.lockedUntil !== undefined ? updates.lockedUntil : memoryStore.drivers[index].lockedUntil,
  };
  applyDriverDepots(memoryStore.drivers[index], updates, originalDriver.depot);
  // The depot name always follows the depot code (never a route code or a job title)
  memoryStore.drivers[index].depotName = resolveDepotName(memoryStore.drivers[index].depot, memoryStore.drivers[index].depotName, depotList());

  addAuditLog({
    eventType: 'DRIVER_UPDATED',
    operator: 'Admin',
    ip: '127.0.0.1',
    details: `Driver profile ${memoryStore.drivers[index].employeeId} (${memoryStore.drivers[index].name}) updated.`,
    severity: 'info',
  });

  saveStore();
  dbSaveDriver(memoryStore.drivers[index], {
    origEmployeeId: originalDriver.employeeId,
    origLoginId: originalDriver.loginId,
  }).catch(e => console.error('[MSSQL Error] updateDriver:', e));

  return memoryStore.drivers[index];
}

export function unlockDriver(identifier: string): { success: boolean; message: string; driver?: Driver } {
  const cleanKey = String(identifier || '').trim().toUpperCase();
  const index = memoryStore.drivers.findIndex(d => {
    const dLogin = String(d.loginId || '').trim().toUpperCase();
    const dEmp = String(d.employeeId || '').trim().toUpperCase();
    return dLogin === cleanKey || dEmp === cleanKey;
  });
  if (index === -1) {
    return { success: false, message: `Driver with ID ${identifier} not found.` };
  }

  memoryStore.drivers[index].failedAttempts = 0;
  memoryStore.drivers[index].lockedUntil = null;

  addAuditLog({
    eventType: 'DRIVER_UNLOCKED',
    operator: 'Admin Dispatcher',
    ip: '127.0.0.1',
    details: `Driver account ${memoryStore.drivers[index].employeeId} (${memoryStore.drivers[index].name}) unlocked by admin. Security counters reset.`,
    severity: 'info',
  });

  saveStore();
  dbSaveDriver(memoryStore.drivers[index]).catch(e => console.error('[MSSQL Error] unlockDriver:', e));
  return {
    success: true,
    message: `Driver ${memoryStore.drivers[index].name} (${memoryStore.drivers[index].employeeId}) unlocked successfully. Attempts reset to 0.`,
    driver: memoryStore.drivers[index],
  };
}

export function createDriver(driverData: Partial<Driver>): Driver {
  const loginKey = (driverData.loginId || driverData.employeeId || '').toUpperCase().trim();
  if (loginKey) {
    const existing = memoryStore.drivers.find(d => 
      d.loginId.toUpperCase() === loginKey || 
      d.employeeId.toUpperCase() === loginKey
    );
    if (existing) {
      return updateDriver(loginKey, driverData)!;
    }
  }

  const empId = driverData.employeeId || `SF${Math.floor(7000 + Math.random() * 1000)}`;
  const logId = driverData.loginId || empId.replace(/^SF/i, '') || String(Math.floor(7000 + Math.random() * 1000));
  const designation = driverData.designation ? checkedDesignation(driverData.designation, empId) : 'SALESMAN';

  const newDriver: Driver = {
    no: memoryStore.drivers.length + 1,
    employeeId: empId,
    loginId: logId,
    password: driverData.password || `${logId}01`,
    name: driverData.name || 'NEW DRIVER',
    designation,
    depot: driverData.depot || 'BL',
    depotName: driverData.depotName || '',
    licenseType: driverData.licenseType ?? 'GDL Heavy / Class E',
    phone: driverData.phone ?? '+60 12-000 0000',
    dateCreated: driverData.dateCreated || klDayMonthYear(new Date()),
    status: (driverData.status as 'A' | 'I') || 'A',
    failedAttempts: 0,
    lockedUntil: null,
  };
  applyDriverDepots(newDriver, driverData);
  newDriver.depotName = resolveDepotName(newDriver.depot, newDriver.depotName, depotList());

  memoryStore.drivers.push(newDriver);
  addAuditLog({
    eventType: 'DRIVER_CREATED',
    operator: 'Admin',
    ip: '127.0.0.1',
    details: `New driver ${newDriver.employeeId} (${newDriver.name}) added to Depot ${newDriver.depot}.`,
    severity: 'info',
  });

  saveStore();
  dbSaveDriver(newDriver).catch(e => console.error('[MSSQL Error] createDriver:', e));
  return newDriver;
}

// ---------- One-off repair of driver data written by older imports ----------

export interface DriverRepairChange {
  employeeId: string;
  name: string;
  field: 'designation' | 'depotName' | 'dateCreated';
  from: string;
  to: string;
}

export interface DriverRepairPlan {
  changes: DriverRepairChange[];
  /** Drivers whose designation is not a designation (e.g. a route code) and no replacement was chosen */
  needsDesignation: { employeeId: string; name: string; depot: string; designation: string }[];
}

/**
 * Old imports stored dates the US way without zero padding ('11/28/2026', '10/1/2026' = 1 Oct).
 * New ones are always DD/MM/YYYY with padding ('27/11/2026'). Returns '' when nothing needs changing
 * or the value can not be told apart (e.g. '11/12/2026').
 */
export function fixedDateCreated(raw: string): string {
  const m = String(raw || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return '';
  const [, a, b, y] = m;
  const padded = a.length === 2 && b.length === 2;
  const isUs = !padded || Number(b) > 12;
  if (!isUs) return '';
  const month = Number(a), day = Number(b);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${y}`;
}

/** What the repair would change. `designationForInvalid` is used for designations that are not designations. */
export function planDriverRepair(designationForInvalid?: string): DriverRepairPlan {
  const replacement = designationForInvalid ? normalizeDesignation(designationForInvalid) : '';
  const depots = depotList();
  const changes: DriverRepairChange[] = [];
  const needsDesignation: DriverRepairPlan['needsDesignation'] = [];

  for (const d of memoryStore.drivers) {
    const who = { employeeId: d.employeeId, name: d.name };
    const current = String(d.designation || '');
    const clean = normalizeDesignation(current);
    if (clean && clean !== current) changes.push({ ...who, field: 'designation', from: current, to: clean });
    if (!clean) {
      if (replacement) changes.push({ ...who, field: 'designation', from: current, to: replacement });
      else needsDesignation.push({ ...who, depot: d.depot, designation: current });
    }

    const name = resolveDepotName(d.depot, d.depotName, depots);
    if (name !== String(d.depotName || '')) changes.push({ ...who, field: 'depotName', from: String(d.depotName || ''), to: name });

    const date = fixedDateCreated(d.dateCreated);
    if (date) changes.push({ ...who, field: 'dateCreated', from: d.dateCreated, to: date });
  }
  return { changes, needsDesignation };
}

/** Applies planDriverRepair() and saves (also to SQL Server). */
export async function applyDriverRepair(designationForInvalid: string | undefined, operator: string): Promise<DriverRepairPlan & { driversChanged: number }> {
  const plan = planDriverRepair(designationForInvalid);
  const touched = new Set<string>();
  for (const c of plan.changes) {
    const d = memoryStore.drivers.find(x => x.employeeId === c.employeeId);
    if (!d) continue;
    (d as any)[c.field] = c.to;
    touched.add(d.employeeId);
  }
  if (touched.size > 0) {
    addAuditLog({
      eventType: 'DRIVER_DATA_REPAIR',
      operator,
      ip: '127.0.0.1',
      details: `Driver data repaired: ${plan.changes.length} field(s) on ${touched.size} driver(s)`
        + ` (designation ${plan.changes.filter(c => c.field === 'designation').length},`
        + ` depot name ${plan.changes.filter(c => c.field === 'depotName').length},`
        + ` date created ${plan.changes.filter(c => c.field === 'dateCreated').length}).`
        + (plan.needsDesignation.length ? ` ${plan.needsDesignation.length} designation(s) left for the admin.` : ''),
      severity: 'info',
    });
    saveStore();
    const list = memoryStore.drivers.filter(d => touched.has(d.employeeId));
    await dbBulkSaveDrivers(list).catch(e => console.error('[MSSQL Error] applyDriverRepair:', e));
  }
  return { ...plan, driversChanged: touched.size };
}

export function deleteDriver(identifier: string): boolean {
  const cleanKey = String(identifier || '').trim().toUpperCase();
  if (!cleanKey) return false;
  const prevLen = memoryStore.drivers.length;
  memoryStore.drivers = memoryStore.drivers.filter(d => {
    const dLogin = String(d.loginId || '').trim().toUpperCase();
    const dEmp = String(d.employeeId || '').trim().toUpperCase();
    return dLogin !== cleanKey && dEmp !== cleanKey;
  });
  if (memoryStore.drivers.length < prevLen) {
    addAuditLog({
      eventType: 'DRIVER_DELETED',
      operator: 'Admin',
      ip: '127.0.0.1',
      details: `Driver ${cleanKey} removed from directory.`,
      severity: 'warning',
    });
    saveStore();
    dbDeleteDriver(cleanKey).catch(e => console.error('[MSSQL Error] deleteDriver:', e));
    return true;
  }
  return false;
}

// Admin & RBAC Authentication APIs
export async function verifyAdminLogin(
  usernameAttempt: string,
  passwordAttempt: string
): Promise<{
  success: boolean;
  admin?: {
    username: string;
    name: string;
    role: string;
    assignedDepot?: string;
    permissions?: string[];
  };
  message?: string;
}> {
  const result = await verifyRbacLogin(usernameAttempt, passwordAttempt);
  if (result.success && result.admin) {
    addAuditLog({
      eventType: 'ADMIN_LOGIN',
      operator: `${result.admin.username} (${result.admin.name} - ${result.admin.role})`,
      ip: '127.0.0.1',
      details: `Staff logged into admin portal. Role: [${result.admin.role}], Assigned Depot: [${result.admin.assignedDepot || 'ALL'}]`,
      severity: 'info',
    });
    return result;
  }
  return { success: false, message: result.message || 'Invalid admin username or password.' };
}

export {
  getRbacRoles,
  createRbacRole,
  updateRbacRole,
  deleteRbacRole,
  getRbacUsers,
  createRbacUser,
  updateRbacUser,
  deleteRbacUser,
};

// Creating an Intl.DateTimeFormat is expensive (~0.2ms each); it was being built for every
// record on every scan. One shared instance gives identical output.
const KL_DATE_FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

// Timestamp string -> KL calendar date. The conversion is pure (same input, same output),
// so remembering it is always safe. Bounded so it cannot grow without limit.
const timestampDayCache = new Map<string, string>();
const TIMESTAMP_DAY_CACHE_MAX = 100_000;

// Helper to extract calendar date string (YYYY-MM-DD) in local / Asia/Kuala_Lumpur (UTC+8) timezone
export function getCalendarDateString(val: Date | string | InspectionRecord | any = new Date()): string {
  if (!val) return '';

  // 1. If an inspection object is passed, follow Inspection Audit (formattedDate first)
  if (typeof val === 'object' && !(val instanceof Date)) {
    const formatted = String(val.formattedDate || val.FormattedDate || '').trim();
    if (formatted) {
      const dmy = formatted.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
      if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
      const ymd = formatted.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
      if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
    }
    const raw = val.timestamp ?? val.Timestamp;
    if (raw) return getCalendarDateString(raw);
    const idMatch = String(val.id || val.InspectionId || '').match(/INSP-(\d{4})(\d{2})(\d{2})/i);
    if (idMatch) return `${idMatch[1]}-${idMatch[2]}-${idMatch[3]}`;
    return '';
  }

  // 2. If a string is passed
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return '';
    // Check DD/MM/YYYY format
    const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    // Check YYYY-MM-DD local format without Z or timezone offset
    const ymd = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (ymd && !s.includes('Z') && !/[+\-]\d{2}:?\d{2}$/.test(s)) {
      return `${ymd[1]}-${ymd[2]}-${ymd[3]}`;
    }
    const cached = timestampDayCache.get(s);
    if (cached !== undefined) return cached;
    try {
      const d = new Date(s);
      if (!isNaN(d.getTime())) {
        const day = KL_DATE_FORMATTER.format(d);
        if (timestampDayCache.size >= TIMESTAMP_DAY_CACHE_MAX) timestampDayCache.clear();
        timestampDayCache.set(s, day);
        return day;
      }
    } catch {}
    return ymd ? `${ymd[1]}-${ymd[2]}-${ymd[3]}` : '';
  }

  // 3. Date instance
  try {
    if (isNaN(val.getTime())) return '';
    return KL_DATE_FORMATTER.format(val);
  } catch {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const day = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }
}

// Helper to check if two dates/timestamps/records are on the exact same calendar day in UTC+8
export function isSameDay(val1: any, val2: any = new Date()): boolean {
  if (!val1) return false;
  try {
    const date1 = getCalendarDateString(val1);
    const date2 = getCalendarDateString(val2);
    return Boolean(date1 && date2 && date1 === date2);
  } catch {
    return false;
  }
}

// Get all inspections completed by driver today
export function getDriverDailyInspections(driverIdentifier: string): InspectionRecord[] {
  if (!driverIdentifier) return [];
  const clean = driverIdentifier.trim().toUpperCase();
  const driver = getDriverByLogin(driverIdentifier);
  const employeeId = (driver?.employeeId || '').trim().toUpperCase();
  const loginId = (driver?.loginId || '').trim().toUpperCase();
  const now = new Date();

  return memoryStore.inspections.filter(i => {
    const inspDriverId = normalizeId(i.driverId || '');
    const isSameDriver =
      inspDriverId === clean ||
      (employeeId && inspDriverId === employeeId) ||
      (loginId && inspDriverId === loginId);
    return isSameDriver && isSameDay(i, now);
  });
}

// Check Driver Daily Inspection (returns latest today inspection record if exists)
export function getDriverDailyInspection(driverId: string): InspectionRecord | null {
  const list = getDriverDailyInspections(driverId);
  return list[0] || null;
}

// Check Driver Inspection Status against the limit of the driver's position (Inspection Limits setup)
export function getDriverInspectionStatus(driverId: string): {
  isSupervisor: boolean;
  canRecheck: boolean;
  designation: string;
  maxAllowed: number;
  currentCount: number;
  hasReachedLimit: boolean;
  latestInspection: InspectionRecord | null;
  inspections: InspectionRecord[];
} {
  const driver = getDriverByLogin(driverId);
  const designation = driver?.designation || '';
  const { perDay: maxAllowed, recheck: canRecheck } = getDailyLimitFor(designation, `${driver?.depot || ''},${driver?.depots || ''}`);
  const todayInspections = getDriverDailyInspections(driverId);
  const currentCount = todayInspections.length;
  const hasReachedLimit = currentCount >= maxAllowed;

  return {
    isSupervisor: isSupervisor(designation),
    canRecheck,
    designation,
    maxAllowed,
    currentCount,
    hasReachedLimit,
    latestInspection: todayInspections[0] || null,
    inspections: todayInspections,
  };
}

// Check Vehicle Daily Inspection (returns latest today inspection record if exists)
export function getVehicleDailyInspection(vehicleNo: string): InspectionRecord | null {
  if (!vehicleNo) return null;
  const cleanPlate = vehicleNo.trim().toUpperCase().replace(/\s+/g, '');
  const now = new Date();
  const existing = memoryStore.inspections.find(i => {
    const isSameVehicle = normalizePlate(i.vehicleNo || '') === cleanPlate;
    return isSameVehicle && isSameDay(i, now);
  });
  return existing || null;
}

export function dailyLimitMessage(name: string, designation: string, done: number, max: number): string {
  return `Daily Inspection Limit Reached: ${name}${designation ? ` (${designation})` : ''} has already done ${done} of ${max} inspection${max === 1 ? '' : 's'} allowed today.`;
}

// Inspection APIs
export function addInspection(inspectionData: Omit<InspectionRecord, 'id' | 'timestamp' | 'formattedDate'>): InspectionRecord {
  const todayStr = getCalendarDateString(new Date());

  const driver = getDriverByLogin(inspectionData.driverId);
  // The account's own designation decides, never what the phone sent
  const designation = driver?.designation || inspectionData.driverDesignation || '';
  const { perDay: maxAllowed, recheck } = getDailyLimitFor(designation, `${driver?.depot || ''},${driver?.depots || ''}`);
  const todayDriverInspections = getDriverDailyInspections(inspectionData.driverId);

  // 1. Enforce the daily limit of the driver's position (Drivers & Accounts → Inspection Limits)
  if (todayDriverInspections.length >= maxAllowed) {
    throw new Error(dailyLimitMessage(inspectionData.driverName || inspectionData.driverId, designation, todayDriverInspections.length, maxAllowed));
  }

  // 2. Enforce vehicle check:
  // A truck already inspected today can only be inspected again by a position that may re-inspect (SPV by default)
  const existingVehicleToday = getVehicleDailyInspection(inspectionData.vehicleNo);
  if (existingVehicleToday && !recheck) {
    throw new Error(`Vehicle Already Inspected Today: Truck ${inspectionData.vehicleNo} has already completed daily inspection for date ${todayStr} (Cert #${existingVehicleToday.id}) by driver ${existingVehicleToday.driverName || existingVehicleToday.driverId}. Each truck is limited to 1 inspection per calendar day.`);
  }

  const dateObj = new Date();
  const timestamp = dateObj.toISOString(); // Store absolute timestamp in UTC; convert for business dates/display.
  const dateStr = getCalendarDateString(dateObj);
  const yyyymmdd = dateStr.replace(/-/g, '');
  // Sequence is based on the record count, but must never collide with an existing id
  // (counts shift after pruning, restoring or syncing from SQL Server)
  const existingIds = new Set(memoryStore.inspections.map((i) => i.id));
  let seqNum = memoryStore.inspections.length + 1;
  while (existingIds.has(`INSP-${yyyymmdd}-${String(seqNum).padStart(4, '0')}`)) seqNum++;
  const seq = String(seqNum).padStart(4, '0');
  const id = `INSP-${yyyymmdd}-${seq}`;
  const formattedDate = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(dateObj);

  // Standard 10 inspection checkpoints mapping
  const standardCheckpoints: Record<string, { code: number; title: string }> = {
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
    puspakum_roadtax: { code: 11, title: 'Puspakom_RoadTax' }, // Saturday only
  };
  // Checkpoints added in the Checklist Manager: named after their audit number and audit name
  for (const cp of getPublishedChecklist().config.checkpoints) {
    if (!standardCheckpoints[cp.id]) standardCheckpoints[cp.id] = { code: cp.code, title: cp.auditName || cp.title };
  }

  const getCheckpointFilename = (code: number, title?: string, fallbackId?: string, slotIndex?: number, slotName?: string) => {
    const cleanTitle = (slotName || title || fallbackId || `Item_${code}`)
      .replace(/^[0-9]+\.\s*/, '')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
    const slotSuffix = slotIndex !== undefined ? `_slot${slotIndex + 1}` : '';
    return `${String(code).padStart(2, '0')}_${cleanTitle || `Item_${code}`}${slotSuffix}.jpg`;
  };

  // 1. Offload photos from Base64 into structured hierarchy: /uploads/YYYY-MM-DD/CAR_PLATE/01_Tires_Wheels.jpg
  // Photos are written in the background (see queuePhotoWrite) after the daily-limit checks
  // above have passed, so a rejected submission never writes anything.
  const photoWrites: Promise<void>[] = [];
  const failedPhotoWrites = new Map<string, string>();
  // The second inspection of a truck on one day gets its own file names (..._r2.jpg), so it does
  // not replace the photos of the first one
  const nth = memoryStore.inspections.filter((i) => normalizePlate(i.vehicleNo) === normalizePlate(inspectionData.vehicleNo) && isSameDay(i, dateObj)).length + 1;
  const ownName = (name?: string) => (nth > 1 && name ? name.replace(/(\.\w+)$/, `_r${nth}$1`) : name);
  const savePhoto = (data: string, meta: SavePhotoMetadata) =>
    queuePhotoWrite(data, { ...meta, fileName: ownName(meta.fileName) }, photoWrites, failedPhotoWrites);

  let cleanPhotos = inspectionData.photos;
  if (Array.isArray(cleanPhotos)) {
    cleanPhotos = cleanPhotos.map((ph, idx) => {
      if (ph.url && ph.url.startsWith('data:')) {
        const itemInfo = ph.itemId ? standardCheckpoints[ph.itemId] : undefined;
        const code = itemInfo?.code || (idx + 1);
        const title = itemInfo?.title || ph.itemTitle || `Checkpoint_${code}`;
        const fileName = getCheckpointFilename(code, title, ph.itemId, (ph as any).slotIndex, (ph as any).slotName);

        const diskPath = savePhoto(ph.url, {
          vehicleNo: inspectionData.vehicleNo,
          driverName: inspectionData.driverName,
          dateStr,
          fileName,
          itemCode: code,
          itemTitle: title,
          itemId: ph.itemId,
        });
        return { ...ph, url: diskPath };
      }
      return ph;
    });
  }

  // 2. Offload checklist item photos
  let cleanItems = inspectionData.items;
  if (Array.isArray(cleanItems)) {
    cleanItems = cleanItems.map((it, idx) => {
      if (it.photoUrl && it.photoUrl.startsWith('data:')) {
        const itemInfo = it.id ? standardCheckpoints[it.id] : undefined;
        const code = it.code || itemInfo?.code || (idx + 1);
        const title = itemInfo?.title || it.title || `Item_${code}`;
        const fileName = getCheckpointFilename(code, title, it.id);

        const diskPath = savePhoto(it.photoUrl, {
          vehicleNo: inspectionData.vehicleNo,
          driverName: inspectionData.driverName,
          dateStr,
          fileName,
          itemCode: code,
          itemTitle: title,
          itemId: it.id,
        });
        return { ...it, photoUrl: diskPath };
      } else if (!it.photoUrl && cleanPhotos) {
        const matched = cleanPhotos.find(p => p.itemId === it.id);
        if (matched && matched.url) {
          return { ...it, photoUrl: matched.url };
        }
      }
      return it;
    });
  }

  // 3. Offload checkpoints array
  let cleanCheckpoints = inspectionData.checkpoints;
  if (Array.isArray(cleanCheckpoints)) {
    cleanCheckpoints = cleanCheckpoints.map((cp, idx) => {
      if (cp.photoUrl && cp.photoUrl.startsWith('data:')) {
        const itemInfo = cp.id ? standardCheckpoints[cp.id] : undefined;
        const code = cp.code || itemInfo?.code || (idx + 1);
        const title = itemInfo?.title || cp.title || `CP_${code}`;
        const fileName = getCheckpointFilename(code, title, cp.id);

        const diskPath = savePhoto(cp.photoUrl, {
          vehicleNo: inspectionData.vehicleNo,
          driverName: inspectionData.driverName,
          dateStr,
          fileName,
          itemCode: code,
          itemTitle: title,
          itemId: cp.id,
        });
        return { ...cp, photoUrl: diskPath };
      }
      return cp;
    });
  }

  // 4. Offload defect photos
  let cleanDefects = inspectionData.defects;
  if (Array.isArray(cleanDefects)) {
    cleanDefects = cleanDefects.map((def, idx) => {
      if (def.photoUrl && def.photoUrl.startsWith('data:')) {
        const fileName = `defect_${idx + 1}.jpg`;
        const diskPath = savePhoto(def.photoUrl, {
          vehicleNo: inspectionData.vehicleNo,
          driverName: inspectionData.driverName,
          dateStr,
          isDefect: true,
          defectIndex: idx + 1,
          fileName,
        });
        return { ...def, photoUrl: diskPath };
      }
      return def;
    });
  }

  // 5. Offload driver signature
  let cleanSignature = inspectionData.signature;
  if (cleanSignature && cleanSignature.startsWith('data:')) {
    cleanSignature = savePhoto(cleanSignature, {
      vehicleNo: inspectionData.vehicleNo,
      driverName: inspectionData.driverName,
      dateStr,
      isSignature: true,
      fileName: 'signature.png',
    });
  }

  const vehicleObj = getVehicleByPlate(inspectionData.vehicleNo);
  const primaryPhotoUrl = cleanPhotos?.[0]?.url || cleanItems?.find(i => i.photoUrl)?.photoUrl || '';
  const photoCount = cleanPhotos?.length || 0;

  const record: InspectionRecord = {
    ...inspectionData,
    vehicleBranch: inspectionData.vehicleBranch || vehicleObj?.branch || 'KL',
    route: inspectionData.route || vehicleObj?.assignedRoute || (vehicleObj as any)?.route || 'Default Route',
    items: cleanItems || [],
    photos: cleanPhotos || [],
    primaryPhotoUrl,
    photoCount,
    checkpoints: cleanCheckpoints,
    defects: cleanDefects,
    signature: cleanSignature,
    id,
    timestamp,
    formattedDate,
  };

  memoryStore.inspections.unshift(record);

  // Update vehicle status
  const targetStatus: VehicleStatus = record.overallResult === 'Pass' ? 'Ready' : 'Grounded';
  updateVehicle(record.vehicleNo, {
    currentStatus: targetStatus,
    lastInspectionDate: formattedDate,
    lastInspectionCode: id,
    lastDriverName: record.driverName,
    currentOdometer: record.odometer,
  }, true);

  // Add audit log
  const locNote = record.gpsLocation?.address ? ` [Location: ${record.gpsLocation.address}]` : '';
  addAuditLog({
    eventType: record.overallResult === 'Pass' ? 'INSPECTION_SUBMITTED' : 'VEHICLE_GROUNDED',
    operator: `${record.driverId} (${record.driverName})`,
    ip: '192.168.1.88',
    details: record.overallResult === 'Pass' 
      ? `Vehicle ${record.vehicleNo} PASSED 10-point inspection. Issued pass ${id}.${locNote}`
      : `Vehicle ${record.vehicleNo} GROUNDED: ${record.defectCount} defect(s) reported (${record.defectSummary || 'Safety faults'}).${locNote}`,
    severity: record.overallResult === 'Pass' ? 'success' : 'danger',
  });

  saveStore();
  invalidateFleetStatsCache();
  dbSaveInspection(record).catch(e => console.error('[MSSQL Error] saveInspection:', e));

  if (photoWrites.length > 0) {
    pendingInspectionPhotos.set(
      record,
      Promise.all(photoWrites).then(() => {
        if (failedPhotoWrites.size === 0) return;
        // Same fallback as the synchronous writer: keep the photo data in the record itself
        const fix = (url?: string) => (url && failedPhotoWrites.has(url) ? failedPhotoWrites.get(url)! : url);
        record.photos = (record.photos || []).map((ph) => ({ ...ph, url: fix(ph.url)! }));
        record.items = (record.items || []).map((it) => ({ ...it, photoUrl: fix(it.photoUrl) }));
        if (record.checkpoints) record.checkpoints = record.checkpoints.map((cp: any) => ({ ...cp, photoUrl: fix(cp.photoUrl) }));
        if (record.defects) record.defects = record.defects.map((d: any) => ({ ...d, photoUrl: fix(d.photoUrl) }));
        record.signature = fix(record.signature);
        record.primaryPhotoUrl = fix(record.primaryPhotoUrl) || '';
        saveStore();
      })
    );
  }
  return record;
}

export function getInspections(filters?: {
  vehicleNo?: string;
  driverId?: string;
  result?: string;
  branch?: string;
  route?: string;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
}): InspectionRecord[] {
  // Ensure vehicle branch and route (area, e.g. BL01) are populated from vehicle catalog.
  // Plate lookup map built once (first vehicle wins, same as getVehicleByPlate) instead of
  // a full vehicle + today's-status lookup for every record.
  const vehicleByPlate = new Map<string, Vehicle>();
  for (const veh of memoryStore.vehicles) {
    const key = normalizePlate(veh.vehicleNo);
    if (!vehicleByPlate.has(key)) vehicleByPlate.set(key, veh);
  }
  let list = memoryStore.inspections.map(r => {
    const v = vehicleByPlate.get(normalizePlate(r.vehicleNo));
    const resolvedBranch = (r.vehicleBranch || v?.branch || 'BL').trim().toUpperCase();
    const resolvedRoute = (r.route && r.route !== 'General Route' && !r.route.startsWith('Route-'))
      ? r.route.trim().toUpperCase()
      : (v?.area || v?.assignedRoute || `${resolvedBranch}01`).trim().toUpperCase();

    return {
      ...r,
      vehicleBranch: resolvedBranch,
      route: resolvedRoute,
    };
  });

  if (filters?.vehicleNo) {
    const q = filters.vehicleNo.toLowerCase().trim();
    list = list.filter(r => (r.vehicleNo || '').toLowerCase().includes(q));
  }

  // Branch filter: Strictly match vehicle's branch
  if (filters?.branch && filters.branch !== 'ALL') {
    const selectedBranches = filters.branch
      .split(',')
      .map(b => b.trim().toLowerCase())
      .filter(Boolean);
    if (selectedBranches.length > 0 && !selectedBranches.includes('all')) {
      list = list.filter(r => {
        const vBranch = (r.vehicleBranch || '').toLowerCase().trim();
        return selectedBranches.includes(vBranch);
      });
    }
  }

  // Route / Area filter: (e.g. BL01, KL01)
  if (filters?.route && filters.route !== 'ALL') {
    const selectedRoutes = filters.route
      .split(',')
      .map(rt => rt.trim().toLowerCase())
      .filter(Boolean);
    if (selectedRoutes.length > 0 && !selectedRoutes.includes('all')) {
      list = list.filter(r => {
        const rRoute = (r.route || '').toLowerCase().trim();
        return selectedRoutes.some(rt => rRoute.includes(rt));
      });
    }
  }

  if (filters?.driverId) {
    const q = filters.driverId.toLowerCase().trim();
    list = list.filter(r => (r.driverId || '').toLowerCase().includes(q) || (r.driverName || '').toLowerCase().includes(q));
  }

  if (filters?.result && filters.result !== 'ALL') {
    const selectedResults = filters.result
      .split(',')
      .map(res => res.trim().toLowerCase())
      .filter(Boolean);
    if (selectedResults.length > 0 && !selectedResults.includes('all')) {
      list = list.filter(r => selectedResults.includes(r.overallResult.toLowerCase()));
    }
  }

  if (filters?.date) {
    const d = filters.date.trim();
    list = list.filter(r => getCalendarDateString(r) === d);
  }

  if (filters?.dateFrom || filters?.dateTo) {
    const fromKey = filters?.dateFrom?.trim() || '';
    const toKey = filters?.dateTo?.trim() || '9999-12-31';
    list = list.filter(r => {
      const localDateKey = getCalendarDateString(r);
      return Boolean(localDateKey) && localDateKey >= fromKey && localDateKey <= toKey;
    });
  }

  return list;
}

// ----------------- PHOTO QA & DRIVER PATTERN AUDIT FUNCTIONS -----------------

export function updateInspectionPhotoQa(
  inspectionId: string,
  photoUrlOrSlot: string,
  qaAudit: PhotoQaAudit
): InspectionRecord | null {
  const index = memoryStore.inspections.findIndex(r => r.id === inspectionId);
  if (index === -1) return null;

  const record = memoryStore.inspections[index];
  if (!record.photos) record.photos = [];

  const isResetClean = qaAudit.photoQuality === 'correct' && qaAudit.accuracyType === 'accurate' && !qaAudit.adminNote?.trim();

  let matched = false;
  for (const photo of record.photos) {
    if (
      photo.url === photoUrlOrSlot ||
      photo.slotName === photoUrlOrSlot ||
      photo.itemId === photoUrlOrSlot ||
      (photo.url && photoUrlOrSlot && photo.url.includes(photoUrlOrSlot))
    ) {
      if (isResetClean) {
        photo.qaAudit = undefined;
      } else {
        photo.qaAudit = {
          photoQuality: qaAudit.photoQuality,
          accuracyType: qaAudit.accuracyType,
          adminNote: qaAudit.adminNote?.trim() || '',
          auditedBy: qaAudit.auditedBy || 'Admin',
          auditedAt: qaAudit.auditedAt || new Date().toISOString(),
        };
      }
      matched = true;
      break;
    }
  }

  // If not matched directly on existing photo object and a mistake was flagged, push it
  if (!matched && !isResetClean) {
    record.photos.push({
      url: photoUrlOrSlot.startsWith('http') || photoUrlOrSlot.startsWith('/') || photoUrlOrSlot.startsWith('data:') ? photoUrlOrSlot : '/sample-photos/front_left_tyre.jpg',
      slotName: photoUrlOrSlot,
      itemId: photoUrlOrSlot,
      itemTitle: photoUrlOrSlot,
      timestamp: record.timestamp,
      qaAudit: {
        photoQuality: qaAudit.photoQuality,
        accuracyType: qaAudit.accuracyType,
        adminNote: qaAudit.adminNote?.trim() || '',
        auditedBy: qaAudit.auditedBy || 'Admin',
        auditedAt: qaAudit.auditedAt || new Date().toISOString(),
      },
    });
  }

  if (!record.qaAudits) record.qaAudits = {};
  if (isResetClean) {
    delete record.qaAudits[photoUrlOrSlot];
  } else {
    record.qaAudits[photoUrlOrSlot] = {
      photoQuality: qaAudit.photoQuality,
      accuracyType: qaAudit.accuracyType,
      adminNote: qaAudit.adminNote?.trim() || '',
      auditedBy: qaAudit.auditedBy || 'Admin',
      auditedAt: qaAudit.auditedAt || new Date().toISOString(),
    };
  }
  record.qaAuditedAt = new Date().toISOString();
  record.qaAuditedBy = qaAudit.auditedBy || 'Admin';

  // Background save: a synchronous save rewrites the whole store on the main thread and froze
  // every other request (drivers submitting) for 1-3 seconds on each QA click.
  saveStore();
  scheduleDebouncedBackup();
  dbSaveInspection(record).catch(e => console.error('[MSSQL Error] Saving QA audit to SQL Server:', e));

  addAuditLog({
    eventType: 'PHOTO_QA_AUDIT',
    operator: qaAudit.auditedBy || 'Admin',
    ip: '127.0.0.1',
    details: `QA Audit for ${record.vehicleNo} (${inspectionId}): PhotoQuality=${qaAudit.photoQuality}, Accuracy=${qaAudit.accuracyType}. Note: ${qaAudit.adminNote || 'None'}`,
    severity: qaAudit.accuracyType === 'false_negative' ? 'danger' : qaAudit.photoQuality !== 'correct' ? 'warning' : 'info',
  });

  return record;
}

export function getDriverQaPatternReport(filters?: {
  dateFrom?: string;
  dateTo?: string;
  depot?: string;
  driverId?: string;
}): DriverQaReportResult {
  const inspections = getInspections({
    dateFrom: filters?.dateFrom?.trim() || undefined,
    dateTo: filters?.dateTo?.trim() || undefined,
    branch: filters?.depot,
    driverId: filters?.driverId,
  });

  // Group by depot then driver
  const depotMap = new Map<string, Map<string, { driver: Driver | null; inspections: InspectionRecord[] }>>();

  for (const insp of inspections) {
    const drvId = (insp.driverId || 'UNKNOWN').trim().toUpperCase();
    const drvObj = memoryStore.drivers.find(d => 
      (d.employeeId && d.employeeId.trim().toUpperCase() === drvId) ||
      (d.loginId && d.loginId.trim().toUpperCase() === drvId) ||
      (d.name && d.name.trim().toLowerCase() === (insp.driverName || '').trim().toLowerCase())
    ) || null;

    const depotCode = (drvObj?.depot || insp.driverDepot || insp.vehicleBranch || 'BL').trim().toUpperCase();
    if (!depotMap.has(depotCode)) {
      depotMap.set(depotCode, new Map());
    }
    const driverMap = depotMap.get(depotCode)!;
    if (!driverMap.has(drvId)) {
      driverMap.set(drvId, { driver: drvObj, inspections: [] });
    }
    driverMap.get(drvId)!.inspections.push(insp);
  }

  const depotGroups: DepotQaPatternGroup[] = [];
  let totalAuditedPhotos = 0;
  let correctPhotosCount = 0;
  let wrongPartCount = 0;
  let wrongPositionCount = 0;
  let falsePositivesCount = 0;
  let falseNegativesCount = 0;
  let totalDriversAudited = 0;

  for (const [depotCode, driverMap] of depotMap.entries()) {
    const driverSummaries: DriverQaPatternSummary[] = [];
    let depotAuditedPhotos = 0;
    let depotWrongPart = 0;
    let depotWrongPos = 0;
    let depotFalsePos = 0;
    let depotFalseNeg = 0;

    for (const [drvId, entry] of driverMap.entries()) {
      const drvInspections = entry.inspections;
      const drvName = entry.driver?.name || drvInspections[0]?.driverName || drvId;
      const mistakes: DriverMistakeItem[] = [];
      const drvRecentInspections: DriverAuditedInspectionRef[] = [];

      let drvTotalAudited = 0;
      let drvCorrectPhotos = 0;
      let drvWrongPart = 0;
      let drvWrongPos = 0;
      let drvAccurate = 0;
      let drvFalsePos = 0;
      let drvFalseNeg = 0;

      for (const insp of drvInspections) {
        // Collect audited items from both insp.photos AND insp.qaAudits
        const photoList: Array<{ photo: InspectionPhoto; qa: PhotoQaAudit }> = [];

        if (insp.photos && Array.isArray(insp.photos)) {
          for (const photo of insp.photos) {
            const qa = photo.qaAudit || (insp.qaAudits ? (
              insp.qaAudits[photo.url] ||
              (photo.slotName && insp.qaAudits[photo.slotName]) ||
              (photo.itemId && insp.qaAudits[photo.itemId]) ||
              Object.entries(insp.qaAudits).find(([k]) => photo.url && (photo.url.includes(k) || k.includes(photo.url)))?.[1]
            ) : undefined);
            if (qa) {
              photoList.push({ photo, qa });
            }
          }
        }

        if (insp.qaAudits) {
          for (const [key, qa] of Object.entries(insp.qaAudits)) {
            const already = photoList.some(item => item.photo.url === key || item.photo.slotName === key || item.photo.itemId === key);
            if (!already && qa) {
              const matchedItem = insp.items?.find(i => i.id === key);
              photoList.push({
                photo: {
                  url: key.startsWith('http') || key.startsWith('/') ? key : '/sample-photos/front_left_tyre.jpg',
                  slotName: key,
                  itemId: key,
                  itemTitle: matchedItem?.title || key,
                  timestamp: insp.timestamp,
                },
                qa,
              });
            }
          }
        }

        let inspMistakesCount = 0;
        for (const { photo, qa } of photoList) {
          drvTotalAudited++;

          if (qa.photoQuality === 'wrong_part') {
            drvWrongPart++;
          } else if (qa.photoQuality === 'wrong_position') {
            drvWrongPos++;
          } else {
            drvCorrectPhotos++;
          }

          if (qa.accuracyType === 'false_positive') {
            drvFalsePos++;
          } else if (qa.accuracyType === 'false_negative') {
            drvFalseNeg++;
          } else {
            drvAccurate++;
          }

          // Mistake detected
          if (qa.photoQuality === 'wrong_part' || qa.photoQuality === 'wrong_position' || qa.accuracyType === 'false_positive' || qa.accuracyType === 'false_negative') {
            inspMistakesCount++;
            const checkItem = insp.items?.find(i => i.id === photo.itemId);
            mistakes.push({
              id: `${insp.id}-${photo.slotName || photo.itemId || Math.random().toString(36).slice(2, 6)}`,
              inspectionId: insp.id,
              formattedDate: insp.formattedDate || insp.timestamp,
              timestamp: insp.timestamp,
              vehicleNo: insp.vehicleNo,
              vehicleBranch: insp.vehicleBranch || depotCode,
              driverId: drvId,
              driverName: drvName,
              driverDepot: depotCode,
              itemId: photo.itemId || 'general',
              itemTitle: photo.itemTitle || photo.slotName || 'Vehicle Component',
              photoUrl: photo.url,
              driverClaimStatus: (checkItem?.status === 'Fail' || photo.isDefect) ? 'Fail' : 'Pass',
              photoQuality: qa.photoQuality,
              accuracyType: qa.accuracyType,
              adminNote: qa.adminNote,
              auditedBy: qa.auditedBy,
              auditedAt: qa.auditedAt,
            });
          }
        }

        if (photoList.length > 0 || insp.overallResult === 'Fail') {
          drvRecentInspections.push({
            id: insp.id,
            formattedDate: insp.formattedDate || insp.timestamp,
            timestamp: insp.timestamp,
            vehicleNo: insp.vehicleNo,
            vehicleBranch: insp.vehicleBranch || depotCode,
            overallResult: insp.overallResult,
            auditedPhotosCount: photoList.length,
            mistakesCount: inspMistakesCount,
          });
        }
      }

      if (drvTotalAudited > 0) {
        totalDriversAudited++;
      }

      // Pattern identification heuristics
      const identifiedPatterns: string[] = [];
      if (drvWrongPart >= 2) {
        identifiedPatterns.push(`Habitual wrong spare part photographed (${drvWrongPart}x)`);
      } else if (drvWrongPart === 1) {
        identifiedPatterns.push(`1x wrong spare part photo captured`);
      }

      if (drvWrongPos >= 2) {
        identifiedPatterns.push(`Camera angle/lighting/distance issues (${drvWrongPos}x)`);
      } else if (drvWrongPos === 1) {
        identifiedPatterns.push(`1x improper camera angle`);
      }

      if (drvFalsePos >= 2) {
        identifiedPatterns.push(`High false alarm rate: reports good parts as defective (${drvFalsePos}x)`);
      } else if (drvFalsePos === 1) {
        identifiedPatterns.push(`1x false positive (spare part had no issue)`);
      }

      if (drvFalseNeg >= 1) {
        identifiedPatterns.push(`🚨 CRITICAL SAFETY RISK: Missed defect on vehicle inspection (${drvFalseNeg}x)`);
      }

      if (identifiedPatterns.length === 0 && drvTotalAudited > 0) {
        identifiedPatterns.push('High inspection precision: 100% compliant with standard operating procedure');
      }

      const photoValidityRate = drvTotalAudited > 0 ? Math.round((drvCorrectPhotos / drvTotalAudited) * 100) : 100;
      const assessmentAccuracyRate = drvTotalAudited > 0 ? Math.round((drvAccurate / drvTotalAudited) * 100) : 100;
      const overallQualityScore = drvTotalAudited > 0
        ? Math.round(((drvCorrectPhotos + drvAccurate) / (drvTotalAudited * 2)) * 100)
        : 100;

      depotAuditedPhotos += drvTotalAudited;
      depotWrongPart += drvWrongPart;
      depotWrongPos += drvWrongPos;
      depotFalsePos += drvFalsePos;
      depotFalseNeg += drvFalseNeg;

      totalAuditedPhotos += drvTotalAudited;
      correctPhotosCount += drvCorrectPhotos;
      wrongPartCount += drvWrongPart;
      wrongPositionCount += drvWrongPos;
      falsePositivesCount += drvFalsePos;
      falseNegativesCount += drvFalseNeg;

      driverSummaries.push({
        driverId: drvId,
        driverName: drvName,
        driverDepot: depotCode,
        totalInspections: drvInspections.length,
        totalPhotosAudited: drvTotalAudited,
        correctPhotosCount: drvCorrectPhotos,
        wrongPartCount: drvWrongPart,
        wrongPositionCount: drvWrongPos,
        accurateAssessmentsCount: drvAccurate,
        falsePositivesCount: drvFalsePos,
        falseNegativesCount: drvFalseNeg,
        photoValidityRate,
        assessmentAccuracyRate,
        overallQualityScore,
        identifiedPatterns,
        mistakes,
        inspections: drvRecentInspections,
      });
    }

    // Sort drivers: lowest quality score first
    driverSummaries.sort((a, b) => a.overallQualityScore - b.overallQualityScore);

    const depotAccuracyRate = depotAuditedPhotos > 0
      ? Math.round((((depotAuditedPhotos - depotWrongPart - depotWrongPos) + (depotAuditedPhotos - depotFalsePos - depotFalseNeg)) / (depotAuditedPhotos * 2)) * 100)
      : 100;

    depotGroups.push({
      depotCode,
      depotName: depotCode,
      totalDrivers: driverSummaries.length,
      totalInspections: driverSummaries.reduce((acc, d) => acc + d.totalInspections, 0),
      totalPhotosAudited: depotAuditedPhotos,
      wrongPartCount: depotWrongPart,
      wrongPositionCount: depotWrongPos,
      falsePositivesCount: depotFalsePos,
      falseNegativesCount: depotFalseNeg,
      depotAccuracyRate,
      drivers: driverSummaries,
    });
  }

  // Sort depots by compliance ascending (worst first)
  depotGroups.sort((a, b) => a.depotAccuracyRate - b.depotAccuracyRate);

  const overallAccuracyRate = totalAuditedPhotos > 0
    ? Math.round((((totalAuditedPhotos - wrongPartCount - wrongPositionCount) + (totalAuditedPhotos - falsePositivesCount - falseNegativesCount)) / (totalAuditedPhotos * 2)) * 100)
    : 100;
  const photoValidityRate = totalAuditedPhotos > 0
    ? Math.round((correctPhotosCount / totalAuditedPhotos) * 100)
    : 100;

  return {
    summary: {
      totalInspections: inspections.length,
      totalAuditedPhotos,
      totalDriversAudited,
      correctPhotosCount,
      wrongPartCount,
      wrongPositionCount,
      falsePositivesCount,
      falseNegativesCount,
      overallAccuracyRate,
      photoValidityRate,
    },
    depotGroups,
    dateRange: {
      dateFrom: filters?.dateFrom || '',
      dateTo: filters?.dateTo || '',
    },
  };
}

export function seedSampleDriverQaAudits(): { seededInspections: number; auditedPhotosCount: number } {
  // If memoryStore has no inspections, seed historical inspections first
  if (memoryStore.inspections.length === 0) {
    seedHistoricalInspections(14);
  }

  const samplePhotoUrls = [
    { url: '/sample-photos/front_left_tyre.jpg', itemId: 'tires_wheels', itemTitle: 'Tires & Wheels', slotName: 'Front-Left Tyre', slotIndex: 0 },
    { url: '/sample-photos/front_right_tyre.jpg', itemId: 'tires_wheels', itemTitle: 'Tires & Wheels', slotName: 'Front-Right Tyre', slotIndex: 1 },
    { url: '/sample-photos/radiator_coolant.jpg', itemId: 'radiator_coolant', itemTitle: 'Radiator Core & Coolant Reservoir', slotName: 'Radiator Core', slotIndex: 0 },
    { url: '/sample-photos/engine_oil_dipstick.jpg', itemId: 'fluids_powertrain', itemTitle: 'Engine Oil Dipstick & Fluid Levels', slotName: 'Engine Oil Dipstick', slotIndex: 0 },
    { url: '/sample-photos/diesel_fuel_cap.jpg', itemId: 'diesel_fuel_cap', itemTitle: 'Diesel Fuel Tank Cap & Seal', slotName: 'Fuel Tank Cap', slotIndex: 0 },
    { url: '/sample-photos/dashboard_cluster_odometer.jpg', itemId: 'dashboard_warnings', itemTitle: 'Meter Cluster & Warning Lights', slotName: 'Dashboard Meter Cluster', slotIndex: 0 },
  ];

  let auditedPhotosCount = 0;
  let seededInspections = 0;

  // Ensure recent inspections have photos
  const targetInspections = memoryStore.inspections.slice(0, 15);

  targetInspections.forEach((insp, inspIndex) => {
    seededInspections++;
    if (!insp.photos || insp.photos.length === 0) {
      insp.photos = samplePhotoUrls.map((sp) => ({
        url: sp.url,
        itemId: sp.itemId,
        itemTitle: sp.itemTitle,
        slotName: sp.slotName,
        slotIndex: sp.slotIndex,
        isDefect: false,
        timestamp: insp.timestamp,
        caption: `Watermark GPS Verified - ${insp.vehicleNo}`,
        gps: insp.gpsLocation || { lat: 3.0334, lng: 101.7511, accuracy: 5, address: 'Balakong Inspection Bay' },
      }));
    }

    // Assign realistic QA audits based on driver to show clear mistake patterns
    const drvName = (insp.driverName || '').toUpperCase();
    const isAzimul = drvName.includes('AZIMUL');
    const isNizai = drvName.includes('NIZAI');
    const isKhairil = drvName.includes('KHAIRIL');

    insp.photos.forEach((photo, pIdx) => {
      auditedPhotosCount++;
      if (isAzimul) {
        // High quality: 5 correct, 1 wrong position
        if (pIdx === 2) {
          photo.qaAudit = {
            photoQuality: 'wrong_position',
            accuracyType: 'accurate',
            adminNote: 'Radiator photo taken too far; cannot see reservoir level clearly. Please retake closer.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 3600000 * (pIdx + 1)).toISOString(),
          };
        } else {
          photo.qaAudit = {
            photoQuality: 'correct',
            accuracyType: 'accurate',
            adminNote: 'Clear component angle, tread depth and markings legible.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 3600000 * (pIdx + 1)).toISOString(),
          };
        }
      } else if (isNizai) {
        // Driver Nizai: False alarms (False Positives) and 1 wrong part
        if (pIdx === 0) {
          photo.qaAudit = {
            photoQuality: 'wrong_part',
            accuracyType: 'accurate',
            adminNote: 'Wrong spare part photographed: driver snapped mudguard instead of brake rotor / tyre tread.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 7200000).toISOString(),
          };
        } else if (pIdx === 1) {
          photo.qaAudit = {
            photoQuality: 'correct',
            accuracyType: 'false_positive',
            adminNote: 'Driver reported low tyre tread defect, but photo and workshop gauge verify 3.2mm tread depth. Spare part has NO issue.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 7200000).toISOString(),
          };
        } else if (pIdx === 4) {
          photo.qaAudit = {
            photoQuality: 'correct',
            accuracyType: 'false_positive',
            adminNote: 'Driver claimed diesel fuel cap gasket missing; photo clearly shows gasket intact and tight.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 7200000).toISOString(),
          };
        } else {
          photo.qaAudit = {
            photoQuality: 'correct',
            accuracyType: 'accurate',
            adminNote: 'Verified compliant.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 7200000).toISOString(),
          };
        }
      } else if (isKhairil) {
        // Driver Khairil: 1 False Negative (CRITICAL MISSED DEFECT) and 1 wrong angle
        if (pIdx === 0) {
          photo.qaAudit = {
            photoQuality: 'correct',
            accuracyType: 'false_negative',
            adminNote: 'CRITICAL: Driver marked PASS, but photo clearly shows severe sidewall cut and low inflation! Vehicle must be checked immediately.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 10800000).toISOString(),
          };
        } else if (pIdx === 3) {
          photo.qaAudit = {
            photoQuality: 'wrong_position',
            accuracyType: 'accurate',
            adminNote: 'Engine dipstick photo severely blurred with camera glare; level unreadable.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 10800000).toISOString(),
          };
        } else {
          photo.qaAudit = {
            photoQuality: 'correct',
            accuracyType: 'accurate',
            adminNote: 'Checked and compliant.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 10800000).toISOString(),
          };
        }
      } else {
        // Default pattern for other drivers
        if (pIdx === 0 && inspIndex % 3 === 0) {
          photo.qaAudit = {
            photoQuality: 'wrong_part',
            accuracyType: 'accurate',
            adminNote: 'Wrong part captured; photographed wheel rim surface instead of tire tread depth.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 14400000).toISOString(),
          };
        } else if (pIdx === 1 && inspIndex % 4 === 0) {
          photo.qaAudit = {
            photoQuality: 'correct',
            accuracyType: 'false_positive',
            adminNote: 'False alarm: driver reported fluid leak, but confirmed to be water dripping from A/C condenser drain pipe.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 14400000).toISOString(),
          };
        } else {
          photo.qaAudit = {
            photoQuality: 'correct',
            accuracyType: 'accurate',
            adminNote: 'Verified compliant photo and part condition.',
            auditedBy: 'Steve Wong (Admin)',
            auditedAt: new Date(Date.now() - 14400000).toISOString(),
          };
        }
      }
    });

    insp.qaAuditedAt = new Date().toISOString();
    insp.qaAuditedBy = 'Steve Wong (Admin)';
  });

  saveStore(true);
  scheduleDebouncedBackup();

  addAuditLog({
    eventType: 'QA_DEMO_SEED',
    operator: 'Admin Executive Portal',
    ip: '127.0.0.1',
    details: `Seeded ${auditedPhotosCount} sample QA audits across ${seededInspections} inspections illustrating mistake patterns, false alarms, and wrong photo positions.`,
    severity: 'info',
  });

  return { seededInspections, auditedPhotosCount };
}

// ----------------- UNINSPECTED DRIVERS AUDIT COMPLIANCE REPORT -----------------

export interface UninspectedDriverItem {
  employeeId: string;
  loginId: string;
  name: string;
  depot: string;
  depotName: string;
  designation: string;
  phone: string;
  status: 'A' | 'I';
  avatarUrl?: string;
  totalDays: number;
  missedCount: number;
  inspectedCount: number;
  missedDates: string[];
  inspectedDates: string[];
  complianceRate: number;
  complianceStatus: 'Non-Compliant' | 'Partially Compliant' | 'Fully Compliant';
  latestInspectionDate?: string;
  assignedRoute?: string;
  assignedVehicle?: string;
}

export interface UninspectedDriversReportResult {
  summary: {
    totalActiveDrivers: number;
    uninspectedDriversCount: number;
    fullyCompliantCount: number;
    overallComplianceRate: number;
    dateFrom: string;
    dateTo: string;
    depot: string;
    totalDays: number;
  };
  drivers: UninspectedDriverItem[];
  dailyRoster: {
    date: string;
    formattedDate: string;
    dayOfWeek: string;
    totalDrivers: number;
    uninspectedCount: number;
    compliantCount: number;
    missingDrivers: {
      employeeId: string;
      loginId: string;
      name: string;
      depot: string;
      designation: string;
      phone: string;
    }[];
  }[];
}

/**
 * The one rule for matching an inspection to a driver: employee ID, login ID or name, ignoring
 * case, spaces and punctuation (the same rule as the Uninspected Drivers audit).
 */
export function normalizeIdentityKey(value: unknown): string {
  return String(value ?? '').normalize('NFKC').trim().toUpperCase().replace(/\.0+$/, '').replace(/[^A-Z0-9]/g, '');
}

/** Read-only access to the live data for reports. Callers must not change what they get. */
export function getReportingSnapshot(): { drivers: Driver[]; vehicles: Vehicle[]; inspections: InspectionRecord[] } {
  return { drivers: memoryStore.drivers, vehicles: memoryStore.vehicles, inspections: memoryStore.inspections };
}

export function getUninspectedDriversReport(filters?: {
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  depot?: string;
  search?: string;
  designation?: string;
  sortBy?: 'missedCount' | 'name' | 'depot' | 'employeeId';
  sortOrder?: 'asc' | 'desc';
}): UninspectedDriversReportResult {
  const todayStr = getCalendarDateString(new Date());

  let fromStr = (filters?.dateFrom || filters?.date || todayStr).trim();
  let toStr = (filters?.dateTo || filters?.date || fromStr).trim();

  // Validate format
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromStr)) fromStr = todayStr;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(toStr)) toStr = fromStr;

  if (fromStr > toStr) {
    const temp = fromStr;
    fromStr = toStr;
    toStr = temp;
  }

  // Cap at 60 days to prevent excessive loops
  const dateList: string[] = [];
  const cur = new Date(fromStr + 'T00:00:00Z');
  const end = new Date(toStr + 'T00:00:00Z');

  let loopLimit = 60;
  while (cur <= end && loopLimit > 0) {
    const y = cur.getUTCFullYear();
    const m = String(cur.getUTCMonth() + 1).padStart(2, '0');
    const d = String(cur.getUTCDate()).padStart(2, '0');
    dateList.push(`${y}-${m}-${d}`);
    cur.setUTCDate(cur.getUTCDate() + 1);
    loopLimit--;
  }

  if (dateList.length === 0) {
    dateList.push(todayStr);
  }

  // Normalize identity values so legacy records with different casing, spaces,
  // or punctuation still match the current driver.
  // Keep the calendar date as a separate key so an inspection on another day
  // can never satisfy the selected date.
  const normalizeInspectionIdentity = normalizeIdentityKey;

  const inspectionMap = new Map<string, Set<string>>();

  for (const insp of memoryStore.inspections) {
    // Use the same Malaysia-local calendar-date resolver as the Inspection Audit.
    const dStr = getCalendarDateString(insp);
    if (!dStr) continue;

    const identities = new Set<string>([
      normalizeInspectionIdentity(insp.driverId),
      normalizeInspectionIdentity(insp.driverName),
    ].filter(Boolean));

    for (const identity of identities) {
      if (!inspectionMap.has(identity)) inspectionMap.set(identity, new Set<string>());
      inspectionMap.get(identity)!.add(dStr);
    }
  }

  const driverVehicleMap = new Map<string, string>();
  for (const v of memoryStore.vehicles) {
    if (v.lastDriverName && v.vehicleNo) {
      driverVehicleMap.set(normalizeInspectionIdentity(v.lastDriverName), v.vehicleNo);
    }
  }

  // One depot ('BL') or several ('BL,KL' for Senior / Executive SPV staff); 'ALL' / empty means every depot
  const filterDepots = new Set(
    (filters?.depot && filters.depot !== 'ALL' ? filters.depot : '')
      .split(',')
      .map(code => code.trim().toUpperCase())
      .filter(Boolean)
  );
  const searchFilter = (filters?.search || '').trim().toLowerCase();
  const desigFilter = (filters?.designation && filters.designation !== 'ALL') ? filters.designation.trim().toUpperCase() : null;

  let activeDrivers = memoryStore.drivers.filter(d => (d.status || 'A') === 'A');

  if (filterDepots.size > 0) {
    // A driver covering several depots matches any of them, and is still counted once
    activeDrivers = activeDrivers.filter(d => getDriverDepots(d).some(code => filterDepots.has(code)));
  }

  if (desigFilter) {
    // SPV means every kind of supervisor; any other position is exact (FEEDER is not SPARE FEEDER)
    activeDrivers = activeDrivers.filter(d => {
      const own = (d.designation || '').trim().toUpperCase();
      return desigFilter === 'SPV' ? own.includes('SPV') : own === desigFilter;
    });
  }

  if (searchFilter) {
    activeDrivers = activeDrivers.filter(d =>
      (d.name || '').toLowerCase().includes(searchFilter) ||
      (d.employeeId || '').toLowerCase().includes(searchFilter) ||
      (d.loginId || '').toLowerCase().includes(searchFilter) ||
      (d.phone || '').toLowerCase().includes(searchFilter) ||
      getDriverDepots(d).join(', ').toLowerCase().includes(searchFilter)
    );
  }

  const driverResults: UninspectedDriverItem[] = [];
  let totalDriverDays = 0;
  let totalInspectedDays = 0;

  for (const drv of activeDrivers) {
    const missedDates: string[] = [];
    const inspectedDates: string[] = [];
    let latestInspDate: string | undefined = undefined;

    const nameKey = normalizeInspectionIdentity(drv.name);
    const driverIdentities = new Set<string>([
      normalizeInspectionIdentity(drv.employeeId),
      normalizeInspectionIdentity(drv.loginId),
      nameKey,
    ].filter(Boolean));

    for (const d of dateList) {
      const hasInsp = Array.from(driverIdentities).some(identity =>
        inspectionMap.get(identity)?.has(d) === true
      );

      if (hasInsp) {
        inspectedDates.push(d);
        if (!latestInspDate || d > latestInspDate) {
          latestInspDate = d;
        }
      } else {
        missedDates.push(d);
      }
    }

    totalDriverDays += dateList.length;
    totalInspectedDays += inspectedDates.length;

    const missedCount = missedDates.length;
    const inspectedCount = inspectedDates.length;
    const complianceRate = Math.round((inspectedCount / dateList.length) * 100);

    const complianceStatus: 'Non-Compliant' | 'Partially Compliant' | 'Fully Compliant' =
      missedCount === 0
        ? 'Fully Compliant'
        : inspectedCount === 0
        ? 'Non-Compliant'
        : 'Partially Compliant';

    driverResults.push({
      employeeId: drv.employeeId || drv.loginId,
      loginId: drv.loginId,
      name: drv.name,
      depot: getDriverDepots(drv).join(', '),
      depotName: drv.depotName || drv.depot,
      designation: drv.designation || 'FEEDER',
      phone: drv.phone || '',
      status: drv.status || 'A',
      totalDays: dateList.length,
      missedCount,
      inspectedCount,
      missedDates,
      inspectedDates,
      complianceRate,
      complianceStatus,
      latestInspectionDate: latestInspDate,
      assignedVehicle: driverVehicleMap.get(nameKey) || undefined,
    });
  }

  // Sorting
  const sortBy = filters?.sortBy || 'missedCount';
  const sortOrder = filters?.sortOrder || 'desc';

  driverResults.sort((a, b) => {
    let cmp = 0;
    if (sortBy === 'missedCount') {
      cmp = a.missedCount - b.missedCount;
      if (cmp === 0) cmp = a.name.localeCompare(b.name);
    } else if (sortBy === 'name') {
      cmp = a.name.localeCompare(b.name);
    } else if (sortBy === 'depot') {
      cmp = a.depot.localeCompare(b.depot);
    } else if (sortBy === 'employeeId') {
      cmp = a.employeeId.localeCompare(b.employeeId);
    }
    return sortOrder === 'desc' ? -cmp : cmp;
  });

  // Daily roster
  const dailyRoster = dateList.map(dateStr => {
    const missingForDay = driverResults.filter(d => d.missedDates.includes(dateStr)).map(d => ({
      employeeId: d.employeeId,
      loginId: d.loginId,
      name: d.name,
      depot: d.depot,
      designation: d.designation,
      phone: d.phone,
    }));

    const dateObj = new Date(dateStr + 'T00:00:00Z');
    const dayOfWeek = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dateObj.getUTCDay()];
    const parts = dateStr.split('-');
    const formattedDate = `${parts[2]}/${parts[1]}/${parts[0]}`;

    return {
      date: dateStr,
      formattedDate,
      dayOfWeek,
      totalDrivers: activeDrivers.length,
      uninspectedCount: missingForDay.length,
      compliantCount: activeDrivers.length - missingForDay.length,
      missingDrivers: missingForDay,
    };
  });

  const uninspectedOnly = driverResults.filter(d => d.missedCount > 0);
  const fullyCompliant = driverResults.filter(d => d.missedCount === 0);
  const overallComplianceRate = totalDriverDays > 0
    ? Math.round((totalInspectedDays / totalDriverDays) * 100)
    : 100;

  return {
    summary: {
      totalActiveDrivers: activeDrivers.length,
      uninspectedDriversCount: uninspectedOnly.length,
      fullyCompliantCount: fullyCompliant.length,
      overallComplianceRate,
      dateFrom: fromStr,
      dateTo: toStr,
      depot: filterDepots.size > 0 ? Array.from(filterDepots).join(',') : 'ALL',
      totalDays: dateList.length,
    },
    drivers: driverResults,
    dailyRoster,
  };
}

export function clearAllInspections(): void {
  memoryStore.inspections = [];
  memoryStore.auditLogs = [];
  memoryStore.vehicles = memoryStore.vehicles.map(v => ({
    ...v,
    currentStatus: 'Pending Inspection' as VehicleStatus,
    lastInspectionDate: undefined,
    lastDriverName: undefined,
    lastInspectionCode: undefined,
  }));
  saveStore();
  dbClearInspections().catch(e => console.error('[MSSQL Error] clearInspections:', e));
}

// Full fleet database wipe - resets to 100% clean state
export function clearAllFleetData(): { success: boolean; message: string } {
  memoryStore.vehicles = [];
  memoryStore.drivers = [];
  memoryStore.inspections = [];
  memoryStore.auditLogs = [];
  if (!memoryStore.settings) {
    memoryStore.settings = {};
  }
  (memoryStore.settings as any).demoPurged = true;
  saveStoreSync();
  dbClearVehicles().catch(e => console.error('[MSSQL Error] clearVehicles:', e));
  dbClearDrivers().catch(e => console.error('[MSSQL Error] clearDrivers:', e));
  dbClearInspections().catch(e => console.error('[MSSQL Error] clearInspections:', e));
  return { success: true, message: 'All fleet vehicles, drivers, and inspection logs successfully cleared. Ready for your own data upload.' };
}

export function clearAllVehicles(): { success: boolean; message: string } {
  memoryStore.vehicles = [];
  memoryStore.inspections = [];
  if (!memoryStore.settings) {
    memoryStore.settings = {};
  }
  (memoryStore.settings as any).demoPurged = true;
  saveStoreSync();
  dbClearVehicles().catch(e => console.error('[MSSQL Error] clearVehicles:', e));
  dbClearInspections().catch(e => console.error('[MSSQL Error] clearInspections:', e));
  return { success: true, message: 'All vehicles successfully cleared from database.' };
}

export function clearAllDrivers(): { success: boolean; message: string } {
  memoryStore.drivers = [];
  saveStore(true);
  dbClearDrivers().catch(e => console.error('[MSSQL Error] clearDrivers:', e));
  return { success: true, message: 'All drivers successfully cleared from database.' };
}

// Audit Logs
// Generic placeholder operators used by callers that do not know who is acting
const GENERIC_OPERATORS = new Set(['Admin', 'Admin Dispatcher']);

export function addAuditLog(log: Omit<AuditLog, 'id' | 'timestamp'>): AuditLog {
  // Replace the hard-coded placeholder IPs / generic operator names with the real request context
  const ctx = requestContext.getStore();
  const record: AuditLog = {
    id: `LOG-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`,
    timestamp: new Date().toISOString(),
    ...log,
    ip: ctx?.ip || log.ip,
    operator:
      ctx?.user && GENERIC_OPERATORS.has(log.operator)
        ? `${ctx.user.username} (${ctx.user.name})`
        : log.operator,
  };
  memoryStore.auditLogs.unshift(record);
  if (memoryStore.auditLogs.length > 500) {
    memoryStore.auditLogs.pop();
  }
  saveStore();
  dbSaveAuditLog(record).catch(e => console.error('[MSSQL Error] saveAuditLog:', e));
  return record;
}

export function getAuditLogs(): AuditLog[] {
  return memoryStore.auditLogs;
}

// Photo Storage on disk: organized hierarchically as uploads/[date]/[number_plate]/[01_item...jpg]
export interface SavePhotoMetadata {
  vehicleNo?: string;
  driverName?: string;
  gps?: any;
  dateStr?: string; // YYYY-MM-DD
  fileName?: string; // e.g. "01_Tires_Wheels.jpg"
  itemCode?: number; // 1 to 10
  itemTitle?: string; // e.g. "Tires & Wheels"
  itemId?: string; // e.g. "tires_wheels"
  isDefect?: boolean;
  defectIndex?: number;
  isSignature?: boolean;
}

/**
 * Works out the decoded bytes and destination of a photo (same folder/file naming and
 * path-traversal checks as always) and makes sure the folder exists. Throws on bad input.
 */
function resolvePhotoTarget(
  base64Data: string,
  metadata: SavePhotoMetadata
): { buffer: Buffer; filePath: string; publicUrl: string } {
  const matches = base64Data.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
  const buffer = matches ? Buffer.from(matches[2], 'base64') : Buffer.from(base64Data, 'base64');
  
  // 1. Date folder: YYYY-MM-DD (Strict regex validation to prevent path traversal)
  const rawDateStr = metadata.dateStr || '';
  const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(rawDateStr.trim())
    ? rawDateStr.trim()
    : klDate();

  // 2. Clean Plate: Strip internal tags and sanitize characters
  const rawPlate = (metadata.vehicleNo || 'FLEET').split(/_(?:PH|ITM|DEF|SIG)/i)[0] || 'FLEET';
  const cleanPlate = rawPlate.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_') || 'FLEET';

  // 3. Ensure upload directory uploads/[dateStr]/[cleanPlate] exists
  const targetDir = path.join(UPLOADS_DIR, dateStr, cleanPlate);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }

  // 4. Determine clean file name with path traversal defense
  let filename = '';
  if (metadata.fileName) {
    // Strip any path segments to avoid ../ attacks
    filename = path.basename(metadata.fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  if (!filename) {
    if (metadata.isSignature) {
      filename = 'signature.png';
    } else if (metadata.isDefect) {
      filename = `defect_${Number(metadata.defectIndex) || 1}.jpg`;
    } else if (metadata.itemCode && metadata.itemTitle) {
      const cleanTitle = metadata.itemTitle
        .replace(/^[0-9]+\.\s*/, '')
        .replace(/[^a-zA-Z0-9]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
      filename = `${String(metadata.itemCode).padStart(2, '0')}_${cleanTitle}.jpg`;
    } else if (metadata.itemTitle) {
      const cleanTitle = metadata.itemTitle
        .replace(/^[0-9]+\.\s*/, '')
        .replace(/[^a-zA-Z0-9]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_|_$/g, '');
      filename = `photo_${cleanTitle}.jpg`;
    } else {
      filename = `photo_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}.jpg`;
    }
  }

  // Security check: Verify resolved file path stays strictly inside UPLOADS_DIR
  const resolvedUploadsDir = path.resolve(UPLOADS_DIR);
  const filePath = path.resolve(targetDir, filename);
  if (!filePath.startsWith(resolvedUploadsDir)) {
    throw new Error('Security Error: Illegal path traversal attempt in photo upload');
  }

  return { buffer, filePath, publicUrl: `/uploads/${dateStr}/${cleanPlate}/${filename}` };
}

export function savePhotoToDisk(base64Data: string, metadata: SavePhotoMetadata = {}): string {
  try {
    const { buffer, filePath, publicUrl } = resolvePhotoTarget(base64Data, metadata);
    fs.writeFileSync(filePath, buffer);
    return publicUrl;
  } catch (err) {
    logger.error('STORAGE', 'Save photo error:', err);
    return base64Data; // fallback
  }
}

/**
 * Same as savePhotoToDisk, but the file write runs in the background (libuv thread pool) so
 * the server keeps answering other drivers. Returns the photo URL right away and adds the
 * pending write to `writes`. If a write fails, `failed` maps that URL back to the original
 * data so the caller can fall back exactly like savePhotoToDisk does.
 */
function queuePhotoWrite(
  base64Data: string,
  metadata: SavePhotoMetadata,
  writes: Promise<void>[],
  failed: Map<string, string>
): string {
  try {
    const { buffer, filePath, publicUrl } = resolvePhotoTarget(base64Data, metadata);
    writes.push(
      fs.promises.writeFile(filePath, buffer).catch((err) => {
        logger.error('STORAGE', 'Save photo error:', err);
        failed.set(publicUrl, base64Data);
      })
    );
    return publicUrl;
  } catch (err) {
    logger.error('STORAGE', 'Save photo error:', err);
    return base64Data; // fallback
  }
}

// Photo writes still in flight for a just-created inspection (see waitForInspectionPhotos)
const pendingInspectionPhotos = new WeakMap<InspectionRecord, Promise<void>>();

/**
 * Resolves once every photo of a newly added inspection is on disk. The submit endpoint
 * awaits this before replying, so a driver only sees "submitted" once the photos are saved.
 */
export async function waitForInspectionPhotos(record: InspectionRecord): Promise<void> {
  const pending = pendingInspectionPhotos.get(record);
  if (pending) {
    await pending;
    pendingInspectionPhotos.delete(record);
  }
}

/** What the daily backup saves: the records as they are at this moment. */
export function getBackupSource(): { inspections: InspectionRecord[]; auditLogs: AuditLog[] } {
  return { inspections: [...memoryStore.inspections], auditLogs: [...memoryStore.auditLogs] };
}

/** The inspections with these ids that are in the system. */
export function getInspectionsById(ids: (string | undefined)[]): Map<string, InspectionRecord> {
  const wanted = new Set(ids.filter(Boolean));
  return new Map(memoryStore.inspections.filter((i) => wanted.has(i.id)).map((i) => [i.id, i]));
}

// 45-Day Active DB Auto-Retention Pruning
export function pruneOldInspections(maxDays: number = 45): { prunedCount: number; remainingCount: number } {
  // Whole days: a day that lost half of its inspections would show wrong numbers in every report
  const firstDay = getCalendarDateString(new Date(Date.now() - maxDays * 86_400_000));

  const initialCount = memoryStore.inspections.length;
  memoryStore.inspections = memoryStore.inspections.filter(item => {
    return getCalendarDateString(item.timestamp) >= firstDay;
  });

  const prunedCount = initialCount - memoryStore.inspections.length;
  if (prunedCount > 0) {
    console.log(`[Storage Retention] Auto-pruned ${prunedCount} inspection records older than ${maxDays} days from active DB. Remaining: ${memoryStore.inspections.length}`);
    addAuditLog({
      eventType: 'SYSTEM_MAINTENANCE',
      operator: 'Automated 45-Day Retention Engine',
      ip: '127.0.0.1',
      details: `Active DB maintenance: pruned ${prunedCount} inspection records older than 45 days. Complete records remain preserved in 90-day C:\\ drive backups.`,
      severity: 'info',
    });
    saveStore();
  }

  return { prunedCount, remainingCount: memoryStore.inspections.length };
}

/**
 * Merge restored inspections from an uploaded day backup ZIP. A record that is still in the system
 * is the newer copy (later photo reviews), so the archive only fills in what it has lost.
 */
export function mergeRestoredInspections(restoredList: InspectionRecord[]): { added: number; updated: number; total: number } {
  if (!Array.isArray(restoredList) || restoredList.length === 0) {
    return { added: 0, updated: 0, total: memoryStore.inspections.length };
  }

  let added = 0;
  const changed: InspectionRecord[] = [];
  const known = getInspectionsById(restoredList.map((r) => r?.id));

  for (const record of restoredList) {
    if (!record?.id) continue;
    const existing = known.get(record.id);
    if (!existing) {
      memoryStore.inspections.push(record);
      known.set(record.id, record);
      changed.push(record);
      added++;
      continue;
    }
    const lost = (['photos', 'items', 'checkpoints', 'defects'] as const).filter((key) => !existing[key]?.length && record[key]?.length);
    if (lost.length === 0) continue;
    for (const key of lost) (existing as any)[key] = record[key];
    changed.push(existing);
  }
  const updated = changed.length - added;

  // Sort descending by timestamp
  memoryStore.inspections.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  addAuditLog({
    eventType: 'BACKUP_RESTORED',
    operator: 'Admin Portal',
    ip: '127.0.0.1',
    details: `Restored ${added} new and updated ${updated} inspection records from uploaded backup archive.`,
    severity: 'success',
  });

  saveStore();
  invalidateFleetStatsCache();
  saveInspectionsToDb(changed);
  return { added, updated, total: memoryStore.inspections.length };
}

/** Writes many inspections to SQL Server in the background, one after the other. */
function saveInspectionsToDb(records: InspectionRecord[]): void {
  void (async () => {
    for (const record of records) {
      if (!isMssqlConnected()) return;
      await dbSaveInspection(record).catch((e) => console.error('[MSSQL Error] saveInspection:', e));
    }
  })();
}

/** Vercel preview only: put made-up inspections in place (past dates, no daily-limit checks, no audit log) */
export function insertDemoInspections(records: InspectionRecord[]): void {
  const have = new Set(memoryStore.inspections.map((i) => i.id));
  for (const r of records) if (!have.has(r.id)) memoryStore.inspections.push(r);
  memoryStore.inspections.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  saveStore();
}

// Fleet Statistics
export function getFleetStats(filters?: { branch?: string; date?: string; route?: string; truckCategory?: string; category?: string; tonnage?: string | number }) {
  const selectedBranch = filters?.branch && filters.branch !== 'ALL' ? filters.branch.toUpperCase() : null;
  const todayStr = getCalendarDateString(new Date());
  const selectedDate = (filters?.date || todayStr).trim();
  const selectedRoute = filters?.route && filters.route !== 'ALL' ? filters.route.toLowerCase() : null;
  const selectedCategory = (filters?.truckCategory || filters?.category) && filters?.truckCategory !== 'ALL' && filters?.category !== 'ALL'
    ? (filters.truckCategory || filters.category)
    : null;
  const selectedTonnage = filters?.tonnage && filters.tonnage !== 'ALL' ? Number(filters.tonnage) : null;

  const cacheKey = `${selectedBranch || 'ALL'}:${selectedDate}:${selectedRoute || 'ALL'}:${selectedCategory || 'ALL'}:${selectedTonnage || 'ALL'}`;
  const now = Date.now();
  const cached = statsCache.get(cacheKey);
  if (cached && now - cached.timestamp < STATS_CACHE_TTL_MS) {
    return cached.stats;
  }

  // Filter vehicles
  const filteredVehicles = memoryStore.vehicles.filter(v => {
    if (selectedBranch && (v.branch || '').toUpperCase() !== selectedBranch) return false;
    if (selectedRoute && !(v.area && v.area.toLowerCase().includes(selectedRoute))) return false;
    if (selectedCategory && (v.truckCategory || (v.tonnage && Number(v.tonnage) > 3 ? 'Feeder' : 'Small Truck')) !== selectedCategory) return false;
    if (selectedTonnage && v.tonnage !== selectedTonnage) return false;
    return true;
  });

  const totalFilteredVehicles = filteredVehicles.length;

  // Filter inspections on the selected date (strictly matching local calendar day YYYY-MM-DD)
  const dateInspections = memoryStore.inspections.filter(i => {
    return isSameDay(i, selectedDate);
  });

  // Map of inspected vehicle plates on this date
  const inspectedPlatesMap = new Map<string, InspectionRecord>();
  dateInspections.forEach(insp => {
    const plate = insp.vehicleNo.replace(/\s+/g, '').toUpperCase();
    inspectedPlatesMap.set(plate, insp);
  });

  let readyVehicles = 0;
  let pendingVehicles = 0;
  let groundedVehicles = 0;
  let inspectedCount = 0;
  let puspakomVehicles = 0;
  let workshopVehicles = 0;
  let parkedVehicles = 0;
  let offDayVehicles = 0;
  const offRoad = getOffRoadLookup();
  // Weekly off days of the truck's route / depot (Manage Route, Depo, Region)
  const offDayScope = buildReportScope(opGetDepots([]), opGetRoutes([]));
  let passedInspections = 0;
  let failedInspections = 0;

  const pendingVehicleList: Vehicle[] = [];

  // Group by depot
  const depotStatsMap: Record<string, { total: number; inspected: number; pending: number; passed: number; defects: number; offRoad: number }> = {};

  filteredVehicles.forEach(v => {
    const br = v.branch || 'OTHER';
    if (!depotStatsMap[br]) {
      depotStatsMap[br] = { total: 0, inspected: 0, pending: 0, passed: 0, defects: 0, offRoad: 0 };
    }
    depotStatsMap[br].total++;

    const plateKey = v.vehicleNo.replace(/\s+/g, '').toUpperCase();
    const insp = inspectedPlatesMap.get(plateKey);

    // Case 1: Inspection completed on selectedDate
    if (insp) {
      inspectedCount++;
      depotStatsMap[br].inspected++;
      if (insp.overallResult === 'Pass') {
        readyVehicles++;
        passedInspections++;
        depotStatsMap[br].passed++;
      } else {
        groundedVehicles++;
        failedInspections++;
        depotStatsMap[br].defects++;
      }
    } else if (offRoad(plateKey, selectedDate)) {
      // At Puspakom, in the workshop or parked in HQ that day (Truck Status): can not be inspected, so it is not pending
      const status = offRoad(plateKey, selectedDate);
      if (status === 'PUSPAKOM') puspakomVehicles++;
      else if (status === 'WORKSHOP') workshopVehicles++;
      else parkedVehicles++;
      depotStatsMap[br].offRoad++;
    } else if (isOffDay(offDayScope, v.assignedRoute || v.area, v.branch, selectedDate)) {
      // Its route's / depot's off day: nothing expected, so it is neither pending nor counted
      offDayVehicles++;
      depotStatsMap[br].offRoad++;
    } else {
      // Case 2: No inspection completed on selectedDate
      // If the vehicle was previously grounded for unresolved defects, count as Grounded
      if (v.currentStatus === 'Grounded') {
        groundedVehicles++;
        failedInspections++;
        depotStatsMap[br].defects++;
      } else {
        // A brand new day with no inspection yet: strictly Pending Inspection!
        pendingVehicles++;
        depotStatsMap[br].pending++;
        pendingVehicleList.push({
          ...v,
          currentStatus: 'Pending Inspection',
        });
      }
    }
  });

  // Trucks at Puspakom / in the workshop / parked in HQ are not part of the calculation
  const expectedVehicles = totalFilteredVehicles - puspakomVehicles - workshopVehicles - parkedVehicles - offDayVehicles;
  const completionRate = expectedVehicles > 0
    ? Math.round((inspectedCount / expectedVehicles) * 1000) / 10
    : 0;

  const depotBreakdown = Object.entries(depotStatsMap).map(([branch, data]) => ({
    branch,
    total: data.total,
    inspected: data.inspected,
    pending: data.pending,
    passed: data.passed,
    defects: data.defects,
    completionRate: data.total - data.offRoad > 0 ? Math.round((data.inspected / (data.total - data.offRoad)) * 1000) / 10 : 0,
  })).sort((a, b) => b.total - a.total);

  const statsResult = {
    totalVehicles: memoryStore.vehicles.length,
    totalFilteredVehicles,
    readyVehicles,
    pendingVehicles,
    groundedVehicles,
    totalDrivers: memoryStore.drivers.length,
    todayInspections: inspectedCount,
    inspectedCount,
    expectedVehicles,
    puspakomVehicles,
    workshopVehicles,
    parkedVehicles,
    offDayVehicles,
    totalFleet: totalFilteredVehicles,
    todayPassCount: passedInspections,
    todayDefectCount: failedInspections,
    completionRate,
    selectedDate,
    selectedBranch: filters?.branch || 'ALL',
    depotBreakdown,
    pendingVehicleList: pendingVehicleList.slice(0, 50),
  };

  statsCache.set(cacheKey, { stats: statsResult, timestamp: now });
  return statsResult;
}

// Bulk import inspections from CSV or Google Form responses
export function bulkImportInspections(inspectionsList: Partial<InspectionRecord>[]): {
  added: number;
  updated: number;
  passed: number;
  defects: number;
  total: number;
} {
  let added = 0;
  let updated = 0;
  let passed = 0;
  let defects = 0;

  const default10Items = [
    { id: 'tires_wheels', code: 1, category: 'Chassis & Rolling Gear', title: 'Tires & Wheels', subtext: 'Tire condition & air pressure' },
    { id: 'brake_system', code: 2, category: 'Control & Stopping', title: 'Brake System', subtext: 'Foot brake, handbrake, and brake fluid level' },
    { id: 'lights_indicators', code: 3, category: 'Visibility & Signals', title: 'Lights & Indicators', subtext: 'Headlights, turn signals and hazard lights' },
    { id: 'steering_handling', code: 4, category: 'Control & Stopping', title: 'Steering & Handling', subtext: 'Steering play and suspension integrity' },
    { id: 'mirrors_wipers', code: 5, category: 'Visibility & Signals', title: 'Mirrors & Wipers', subtext: 'Mirrors clarity and wiper blade function' },
    { id: 'dashboard_warnings', code: 6, category: 'Instruments & Electronics', title: 'Dashboard & Warnings', subtext: 'Instrument cluster alerts and horn' },
    { id: 'emergency_equipment', code: 7, category: 'Safety & Emergency', title: 'Emergency Equipment', subtext: 'Fire extinguisher, triangle and safety vest' },
    { id: 'body_passenger_doors', code: 8, category: 'Body & Access', title: 'Body & Cargo Doors', subtext: 'Cargo box doors, latches and locks' },
    { id: 'hvac_ventilation', code: 9, category: 'Cabin Environment', title: 'HVAC & Ventilation', subtext: 'Air conditioning blower and defroster' },
    { id: 'fluids_powertrain', code: 10, category: 'Engine & Fluids', title: 'Fluids & Powertrain', subtext: 'Engine oil, transmission, and battery terminals' },
  ];

  inspectionsList.forEach(raw => {
    if (!raw.vehicleNo) return;
    const cleanPlate = raw.vehicleNo.replace(/\s+/g, '').toUpperCase();
    const vehicle = getVehicleByPlate(cleanPlate);

    const driverLogin = (raw.driverId || '').trim();
    const driver = driverLogin ? getDriverByLogin(driverLogin) : undefined;

    const dateObj = raw.timestamp ? new Date(raw.timestamp) : new Date();
    const validDate = isNaN(dateObj.getTime()) ? new Date() : dateObj;
    const yyyymmdd = klDate(validDate).replace(/-/g, '');
    const seq = String(memoryStore.inspections.length + added + 1).padStart(4, '0');
    const id = raw.id || `INSP-${yyyymmdd}-${seq}`;
    const formattedDate = raw.formattedDate || new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(validDate);

    // Build or sanitize checklist items
    const items = (raw.items && raw.items.length > 0)
      ? raw.items
      : default10Items.map(def => ({
          ...def,
          status: 'Pass' as const,
        }));

    const failItems = items.filter(it => it.status === 'Fail');
    const defectCount = failItems.length;
    const overallResult: 'Pass' | 'Fail' = raw.overallResult || (defectCount > 0 ? 'Fail' : 'Pass');

    if (overallResult === 'Pass') {
      passed++;
    } else {
      defects++;
    }

    const defectSummary = raw.defectSummary || (defectCount > 0 ? failItems.map(f => f.title).join(', ') : undefined);

    const record: InspectionRecord = {
      id,
      timestamp: validDate.toISOString(),
      formattedDate,
      driverId: raw.driverId || (driver ? driver.employeeId : 'EXTERNAL_DRIVER'),
      driverName: raw.driverName || (driver ? driver.name : 'External Inspector'),
      driverDesignation: raw.driverDesignation || (driver ? driver.designation : 'DRIVER'),
      driverDepot: raw.driverDepot || (driver ? driver.depot : (vehicle ? vehicle.branch : 'BL')),
      vehicleNo: cleanPlate,
      vehicleBrand: raw.vehicleBrand || (vehicle ? vehicle.brand : 'Commercial Truck'),
      vehicleModel: raw.vehicleModel || (vehicle ? vehicle.model : 'Standard'),
      vehicleBranch: raw.vehicleBranch || (vehicle ? vehicle.branch : 'BL'),
      route: (raw.route && raw.route !== 'General Route' && !raw.route.startsWith('Route-'))
        ? raw.route
        : (vehicle ? (vehicle.area || vehicle.assignedRoute || `${vehicle.branch || 'BL'}01`) : `${raw.vehicleBranch || 'BL'}01`),
      odometer: typeof raw.odometer === 'number' && raw.odometer > 0 ? raw.odometer : (vehicle?.currentOdometer || 50000),
      fuelLevel: typeof raw.fuelLevel === 'number' ? raw.fuelLevel : 100,
      healthDeclaration: raw.healthDeclaration !== undefined ? raw.healthDeclaration : true,
      overallResult,
      items,
      defectCount,
      defectSummary,
      photos: raw.photos || [],
      gpsLocation: raw.gpsLocation,
    };

    // Check if inspection already exists by ID
    const existingIndex = memoryStore.inspections.findIndex(i => i.id === id);
    if (existingIndex >= 0) {
      memoryStore.inspections[existingIndex] = record;
      updated++;
    } else {
      memoryStore.inspections.unshift(record);
      added++;
    }

    // Update vehicle status & latest inspection record
    const targetStatus: VehicleStatus = overallResult === 'Pass' ? 'Ready' : 'Grounded';
    updateVehicle(cleanPlate, {
      currentStatus: targetStatus,
      lastInspectionDate: formattedDate,
      lastInspectionCode: id,
      lastDriverName: record.driverName,
      currentOdometer: record.odometer,
    }, true);
  });

  addAuditLog({
    eventType: 'BULK_INSPECTION_IMPORT',
    operator: 'Admin Dispatcher',
    ip: '127.0.0.1',
    details: `Imported ${added} new and updated ${updated} inspection records (${passed} Passed, ${defects} Defective/Grounded).`,
    severity: defects > 0 ? 'warning' : 'success',
  });

  saveStore();
  return {
    added,
    updated,
    passed,
    defects,
    total: memoryStore.inspections.length,
  };
}

// Template Generation (CSV)
export function getVehicleCsvTemplate(): string {
  return `No,Card No,Vehicle No,PIN No,Litre,Limit RM,Area,Branch,Cost Center,Brand,Model,Year,Tonnage,Capacity,Tyre Size,Battery Type,Permit
1,7002841-710588-019972,VFH2715,3052,24,107,LOG-B,KL,K11200,HINO,XZU600R-HKMLJ3,2020,1,4009,205/85R x 16,NS70L = 2,JPJ
2,7002841-500092-001818,JMJ7026,4459,24,107,LOG-B,KL,K11200,Daihatsu,DELTA V58R-HS,2010,1,2765,700 x 16,N100,JPJ
3,7002841-710588-016721,WXT3948,2042,23,103,BL01,BL,BL1200,Isuzu,NKR55UEEH,2012,1,2771,700 x 16,N70Z,JPJ`;
}

export function getDriverCsvTemplate(): string {
  return `No,Depot,Depot Name,Employee ID,Login ID,Password,Name,Designation,License Type,Phone,Status
1,BL,BALAKONG,SF7620,7620,762001,AZIMUL AMRI BIN CHE SHA'ARI,SALESMAN,GDL / Class E Heavy,+60 12-384 7620,A
2,BL,BALAKONG,SF7662,7662,766202,MOHAD NIZAI BIN MOHAD ZAINI,SALESMAN,GDL / Class D & E,+60 13-912 7662,A
3,BL,BALAKONG,SNS5519,5519A,551905,ABDUL AZIM BIN ABDUL WAHID,SPV,Lead Supervisor / Class E,+60 19-382 5519,A`;
}

export function getInspectionCsvTemplate(): string {
  return `Timestamp,Vehicle No,Driver ID,Driver Name,Branch,Route,Odometer (KM),Fuel Level (%),Overall Result,1. Tires (5 Photos),2. Brakes,3. Lights,4. Steering,5. Radiator & Coolant,6. Dashboard,7. Emergency,8. Cargo & Body (4 Sides),9. Diesel Fuel Cap,10. Fluids,Defect Notes
2026-08-20 08:30:00,VFH2715,SF7620,AZIMUL AMRI,KL,LOG-B,125840,100,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,
2026-08-20 08:45:12,JMJ7026,SF7662,MOHAD NIZAI,KL,LOG-B,88210,75,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,
2026-08-20 09:10:05,WXT3948,SNS5519,ABDUL AZIM,BL,BL01,154200,50,Fail,Pass,Fail,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Brake air pressure building slow`;
}

export function getGoogleFormCsvTemplate(): string {
  return `Timestamp,Vehicle Plate No,Driver Name,Driver Employee ID,Depot Branch,Tires & Pressure,Brake System,Lights & Signals,Engine Oil & Coolant,Steering & Suspension,Mirrors & Glass,Cargo Doors & Seals,Safety Equipment,Dashboard Warnings,Battery & Wiring,Defect Notes,Current Odometer,Fuel Gauge Level,Driver Declaration
2026-08-20 08:30:00,VFH2715,AZIMUL AMRI,SF7620,HQ (Central),Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,,125840,Full (100%),Confirmed
2026-08-20 08:45:00,WXT3948,ABDUL AZIM,SNS5519,Depot South (Johor),Pass,Fail,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Pass,Left brake pad worn,154200,3/4 (75%),Confirmed`;
}

// Public Base URL & System Settings
export function getSettings() {
  const envPublicUrl = (process.env.PUBLIC_URL || process.env.PUBLIC_BASE_URL || process.env.NGROK_URL || '').trim();
  let publicBaseUrl = memoryStore.settings?.publicBaseUrl || '';

  if (envPublicUrl && (!publicBaseUrl || isLocalOrPrivateHost(publicBaseUrl))) {
    publicBaseUrl = envPublicUrl;
    if (memoryStore.settings) {
      memoryStore.settings.publicBaseUrl = envPublicUrl;
    }
  }

  return { publicBaseUrl };
}

export function updateSettings(newSettings: { publicBaseUrl?: string }) {
  if (!memoryStore.settings) {
    memoryStore.settings = {};
  }
  if (typeof newSettings.publicBaseUrl === 'string') {
    memoryStore.settings.publicBaseUrl = newSettings.publicBaseUrl.trim();
  }
  saveStore();
  return memoryStore.settings;
}

export function getDatabaseStatus() {
  const cfg = getMssqlConfig();
  return {
    mode: process.env.DB_TYPE === 'json' ? 'JSON' : 'MSSQL',
    isMssqlConnected: isMssqlConnected(),
    server: cfg.server,
    database: cfg.database,
    user: cfg.user,
    demoPurged: Boolean((memoryStore.settings as any)?.demoPurged),
    productionDbActive: Boolean((memoryStore.settings as any)?.productionDbActive),
  };
}

export function getExecutiveAnalytics(filters?: {
  timeframe?: string;
  branch?: string;
  truckCategory?: string;
  dateFrom?: string;
  dateTo?: string;
}): ExecutiveAnalyticsResult {
  // Depots switched off for reports (testing / not started) are left out entirely, and days
  // before a depot's "count from" date are not counted.
  const scope = buildReportScope(opGetDepots([]), opGetRoutes([]));
  const vehicles = memoryStore.vehicles.filter(v => isReportedDepot(scope, v.branch));
  const branchByPlate = new Map<string, string>();
  memoryStore.vehicles.forEach(v => branchByPlate.set(normalizePlate(v.vehicleNo), String(v.branch || '')));
  const inspections = memoryStore.inspections.filter(insp => {
    const branch = insp.vehicleBranch || branchByPlate.get(normalizePlate(insp.vehicleNo)) || 'BL';
    return countsOn(scope, branch, getInspectionDateKey(insp));
  });
  const routes = opGetRoutes(memoryStore.vehicles).filter(r => isReportedDepot(scope, r.depotId));
  return calculateExecutiveAnalytics(
    inspections,
    vehicles,
    memoryStore.drivers,
    routes,
    filters,
    getOffRoadLookup(),
    (route, depot, day) => isOffDay(scope, route, depot, day)
  );
}

export function seedHistoricalInspections(daysBack: number = 30): { seededCount: number; totalInspections: number } {
  if (memoryStore.vehicles.length === 0) {
    memoryStore.vehicles = [...INITIAL_VEHICLES];
    memoryStore.vehicles.forEach((v) => {
      if (!v.qrToken) v.qrToken = generateVehicleQrToken();
    });
  }
  if (memoryStore.drivers.length === 0) {
    memoryStore.drivers = [...INITIAL_DRIVERS];
  }
  if (memoryStore.settings) {
    delete (memoryStore.settings as any).demoPurged;
  }
  linkAllVehiclesToOperations(memoryStore.vehicles);

  const generated = generateHistoricalInspections(memoryStore.vehicles, memoryStore.drivers, daysBack);
  memoryStore.inspections = generated;
  saveStore(true);
  invalidateFleetStatsCache();
  addAuditLog({
    eventType: 'DATA_MANAGEMENT',
    operator: 'Admin Executive Portal',
    ip: '127.0.0.1',
    details: `Seeded ${generated.length} demo historical pre-trip inspection records for 30-day analytics across ${memoryStore.vehicles.length} vehicles.`,
    severity: 'info',
  });
  return { seededCount: generated.length, totalInspections: memoryStore.inspections.length };
}

// ----------------- OPERATIONS HIERARCHY CRUD EXPORTS -----------------
export function getRegions() { return opGetRegions(memoryStore.vehicles); }
export function createRegion(item: any) { return opCreateRegion(item); }
export function updateRegion(id: string, updates: any) { return opUpdateRegion(id, updates); }
export function deleteRegion(id: string) { return opDeleteRegion(id); }

export function getDepots() { return opGetDepots(memoryStore.vehicles); }
export function createDepot(item: any) { return opCreateDepot(item); }
/**
 * What still points at a depot code. Changing a depot's code only moves its routes, so a code
 * change is refused while trucks, drivers, staff accounts or inspections still use the old code
 * (they would be left on a depot that no longer exists).
 */
export function depotCodeUsage(code: string) {
  const c = String(code || '').trim().toUpperCase();
  const trucks = memoryStore.vehicles.filter((v) => (v.branch || '').trim().toUpperCase() === c).length;
  const drivers = memoryStore.drivers.filter((d) => getDriverDepots(d).includes(c)).length;
  const staff = getRbacUsers().filter((u) =>
    String(u.assignedDepot || '').split(',').some((x) => x.trim().toUpperCase() === c),
  ).length;
  const inspections = memoryStore.inspections.filter((r) => (r.vehicleBranch || '').trim().toUpperCase() === c).length;
  return { trucks, drivers, staff, inspections };
}

export function updateDepot(id: string, updates: any) {
  const current = opGetDepots([]).find((d) => d.id === id || d.code === id);
  const newCode = typeof updates?.code === 'string' ? updates.code.trim().toUpperCase() : '';
  if (current && newCode && newCode !== current.code) {
    if (opGetDepots([]).some((d) => d.code === newCode)) {
      throw new Error(`Depot ${newCode} already exists.`);
    }
    const used = depotCodeUsage(current.code);
    const parts = [
      used.trucks && `${used.trucks} truck(s)`,
      used.drivers && `${used.drivers} driver(s)`,
      used.staff && `${used.staff} staff account(s)`,
      used.inspections && `${used.inspections} inspection record(s)`,
    ].filter(Boolean);
    if (parts.length) {
      throw new Error(
        `Depot code ${current.code} cannot be changed: ${parts.join(', ')} still use it, and only routes move with a code change. ` +
          `To start a new depot, use Add Depot instead.`,
      );
    }
  }
  return opUpdateDepot(id, updates);
}
export function deleteDepot(id: string) { return opDeleteDepot(id); }

export function getRoutes() { return opGetRoutes(memoryStore.vehicles); }

function syncVehicleWithRoute(route: any) {
  if (!route || !route.assignedVehiclePlate) return;
  const cleanPlate = route.assignedVehiclePlate.replace(/\s+/g, '').toUpperCase();
  const v = memoryStore.vehicles.find(veh => veh.vehicleNo.replace(/\s+/g, '').toUpperCase() === cleanPlate);
  if (v) {
    v.assignedRoute = route.code;
    v.area = route.code;
    if (route.depotId) {
      v.branch = route.depotId;
      const depots = opGetDepots(memoryStore.vehicles);
      const matchDepot = depots.find(d => d.code === route.depotId);
      if (matchDepot) {
        v.region = matchDepot.regionId;
      }
    }
    saveStore();
  }
}

export function createRoute(item: any) {
  const r = opCreateRoute(item);
  syncVehicleWithRoute(r);
  return r;
}

export function updateRoute(id: string, updates: any) {
  const r = opUpdateRoute(id, updates);
  syncVehicleWithRoute(r);
  return r;
}

export function deleteRoute(id: string) { return opDeleteRoute(id); }
export function syncRoutes() { return syncRoutesFromVehicles(memoryStore.vehicles); }

export function getDemoStatus(): {
  isDemoActive: boolean;
  demoPurged: boolean;
  totalVehicles: number;
  totalDrivers: number;
  totalInspections: number;
} {
  const isPurged = Boolean((memoryStore.settings as any)?.demoPurged);
  const isDemo = !isPurged && (memoryStore.inspections.length > 500 || memoryStore.vehicles.length === 26);
  return {
    isDemoActive: isDemo,
    demoPurged: isPurged,
    totalVehicles: memoryStore.vehicles.length,
    totalDrivers: memoryStore.drivers.length,
    totalInspections: memoryStore.inspections.length,
  };
}

export function purgeAllDemoData(): { success: boolean; message: string } {
  memoryStore.vehicles = [];
  memoryStore.drivers = [];
  memoryStore.inspections = [];
  memoryStore.auditLogs = [];
  if (!memoryStore.settings) {
    memoryStore.settings = {};
  }
  (memoryStore.settings as any).demoPurged = true;
  invalidateFleetStatsCache();
  saveStoreSync();
  logger.info('STORAGE', 'Purged all demo seed vehicles, drivers and inspections from store.');
  return { success: true, message: 'All demo seed vehicles, drivers, and inspection records successfully purged. Ready for real database.' };
}



