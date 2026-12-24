import { Vehicle, Driver, InspectionRecord, AuditLog, FleetStats, ExecutiveAnalyticsData, RegionItem, DepotItem, RouteItem, RbacRole, RbacUser, RbacFeature, PhotoQaAudit, DriverQaReportResult, UninspectedDriversReportResult, UninspectedDriverItem } from '../types';
import { PhotoRefused, SignInEnded } from './photoUploads';
import { cleanOperationHours, type HoursSetting, type OperationHours } from './operationWindow';
import { PhotosMissing } from './sendInspection';

// Admin and driver sessions keep SEPARATE tokens. Previously both used one key, so logging in as a
// driver in the same browser replaced the admin token and every admin call then failed with 403.
export type AuthRole = 'admin' | 'driver';

const LEGACY_AUTH_TOKEN_KEY = 'FLEET_SESSION_JWT';
const TOKEN_KEYS: Record<AuthRole, string> = {
  admin: 'FLEET_ADMIN_JWT',
  driver: 'FLEET_DRIVER_JWT',
};

// Which session the UI is currently showing (set by App when the view changes)
let activeAuthRole: AuthRole = 'admin';

export function setActiveAuthRole(role: AuthRole) {
  activeAuthRole = role;
}

function roleOfToken(token: string): AuthRole | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.role === 'admin' || payload.role === 'driver' ? payload.role : null;
  } catch {
    return null;
  }
}

export function setAuthToken(token: string | null, role: AuthRole = activeAuthRole) {
  if (typeof window === 'undefined') return;
  const key = TOKEN_KEYS[role];
  try {
    if (token) {
      sessionStorage.setItem(key, token);
      localStorage.setItem(key, token);
    } else {
      sessionStorage.removeItem(key);
      localStorage.removeItem(key);
    }
  } catch {}
}

export function getAuthToken(role: AuthRole = activeAuthRole): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const key = TOKEN_KEYS[role];
    const own = sessionStorage.getItem(key) || localStorage.getItem(key);
    if (own) return own;
    // Sessions created before this change used a single shared key: honour it only if it belongs to this role
    const legacy = sessionStorage.getItem(LEGACY_AUTH_TOKEN_KEY) || localStorage.getItem(LEGACY_AUTH_TOKEN_KEY);
    return legacy && roleOfToken(legacy) === role ? legacy : null;
  } catch {
    return null;
  }
}

/** Clears one role's token, or both when no role is given. */
export function clearAuthToken(role?: AuthRole) {
  const roles: AuthRole[] = role ? [role] : ['admin', 'driver'];
  roles.forEach((r) => setAuthToken(null, r));
  try {
    sessionStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
    localStorage.removeItem(LEGACY_AUTH_TOKEN_KEY);
  } catch {}
}

/** Sent to the window when a staff session is not valid any more, so the sign-in screen comes up */
export const STAFF_SIGNED_OUT = 'foms:staff-signed-out';

export async function authFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const role = activeAuthRole;
  const token = getAuthToken(role);
  const headers = new Headers(init?.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const res = await fetch(input, { ...init, headers });
  if (res.status === 401 && token && role === 'admin' && !String(input).includes('/login')) window.dispatchEvent(new Event(STAFF_SIGNED_OUT));
  return res;
}

const answerOf = (res: Response): Promise<any> => res.json().catch(() => ({}));
const SIGN_IN_AGAIN = 'Your sign-in has ended. Please sign in again.';

export async function fetchStats(filters?: { branch?: string; date?: string; route?: string; truckCategory?: string; category?: string; tonnage?: string | number }): Promise<FleetStats> {
  const params = new URLSearchParams();
  if (filters?.branch && filters.branch !== 'ALL') params.append('branch', filters.branch);
  if (filters?.date) params.append('date', filters.date);
  if (filters?.route && filters.route !== 'ALL') params.append('route', filters.route);
  if (filters?.truckCategory && filters.truckCategory !== 'ALL') params.append('truckCategory', filters.truckCategory);
  if (filters?.category && filters.category !== 'ALL') params.append('category', filters.category);
  if (filters?.tonnage && filters.tonnage !== 'ALL') params.append('tonnage', String(filters.tonnage));

  const res = await authFetch(`/api/stats?${params.toString()}`);
  const data = await res.json();
  return data.stats;
}

export async function fetchVehicles(filters?: { branch?: string; status?: string; search?: string; truckCategory?: string; category?: string }): Promise<Vehicle[]> {
  const params = new URLSearchParams();
  if (filters?.branch && filters.branch !== 'ALL') params.append('branch', filters.branch);
  if (filters?.status && filters.status !== 'ALL') params.append('status', filters.status);
  if (filters?.truckCategory && filters.truckCategory !== 'ALL') params.append('truckCategory', filters.truckCategory);
  if (filters?.category && filters.category !== 'ALL') params.append('category', filters.category);
  if (filters?.search) params.append('search', filters.search);

  const res = await authFetch(`/api/vehicles?${params.toString()}`);
  const data = await res.json();
  return data.vehicles || [];
}

export async function fetchVehicleByPlate(plate: string, token?: string): Promise<(Vehicle & { qrVerified?: boolean }) | null> {
  const params = new URLSearchParams();
  if (token) params.append('token', token);
  const queryStr = params.toString() ? `?${params.toString()}` : '';
  const res = await authFetch(`/api/vehicles/${encodeURIComponent(plate)}${queryStr}`);
  if (!res.ok) return null;
  const data = await res.json();
  if (!data.vehicle) return null;
  return {
    ...data.vehicle,
    qrVerified: data.qrVerified ?? false,
  };
}

export async function verifyVehicleQr(plate: string, token: string): Promise<{ valid: boolean; vehicle?: Vehicle; message?: string }> {
  const params = new URLSearchParams({ plate, token });
  const res = await authFetch(`/api/vehicles/verify-qr?${params.toString()}`);
  const data = await res.json();
  return { valid: data.valid ?? false, vehicle: data.vehicle, message: data.message };
}

export async function regenerateVehicleQrToken(plate: string, securityPassword?: string): Promise<Vehicle> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (securityPassword) {
    headers['X-Security-Password'] = securityPassword;
  }
  const res = await authFetch(`/api/vehicles/${encodeURIComponent(plate)}/regenerate-qr-token`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ securityPassword }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to regenerate vehicle QR token');
  return data.vehicle;
}

export async function createVehicle(vehicleData: Partial<Vehicle>): Promise<Vehicle> {
  const res = await authFetch('/api/vehicles/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(vehicleData),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to create vehicle');
  return data.vehicle;
}

export async function updateVehicle(vehicleNo: string, updates: Partial<Vehicle>, securityPassword?: string): Promise<Vehicle> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (securityPassword) {
    headers['X-Security-Password'] = securityPassword;
  }
  const res = await authFetch('/api/vehicles/update', {
    method: 'POST',
    headers,
    body: JSON.stringify({ vehicleNo, updates, securityPassword }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to update vehicle');
  return data.vehicle;
}

export async function deleteVehicle(plate: string): Promise<boolean> {
  const res = await authFetch(`/api/vehicles/${encodeURIComponent(plate)}`, {
    method: 'DELETE',
  });
  return res.ok;
}

export async function updateVehicleStatus(vehicleNo: string, updates: Partial<Vehicle>): Promise<Vehicle> {
  return updateVehicle(vehicleNo, updates);
}

export async function createDriver(driverData: Partial<Driver>): Promise<Driver> {
  const res = await authFetch('/api/drivers/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(driverData),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to create driver');
  return data.driver;
}

export async function updateDriver(
  identifier: string, 
  updates: Partial<Driver>,
  options?: {
    originalIdentifier?: string;
    originalEmployeeId?: string;
    originalLoginId?: string;
  }
): Promise<Driver> {
  const res = await authFetch('/api/drivers/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier,
      updates,
      originalIdentifier: options?.originalIdentifier,
      originalEmployeeId: options?.originalEmployeeId,
      originalLoginId: options?.originalLoginId,
    }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to update driver');
  return data.driver;
}

export async function deleteDriver(identifier: string): Promise<boolean> {
  const res = await authFetch(`/api/drivers/${encodeURIComponent(identifier)}`, {
    method: 'DELETE',
  });
  return res.ok;
}

export async function fetchDrivers(filters?: { depot?: string; status?: string; search?: string }): Promise<Driver[]> {
  const params = new URLSearchParams();
  if (filters?.depot && filters.depot !== 'ALL') params.append('depot', filters.depot);
  if (filters?.status && filters.status !== 'ALL') params.append('status', filters.status);
  if (filters?.search) params.append('search', filters.search);

  const res = await authFetch(`/api/drivers?${params.toString()}`);
  const data = await res.json();
  return data.drivers || [];
}

export async function loginAdmin(username: string, passwordAttempt: string) {
  const res = await authFetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: passwordAttempt }),
  });
  const data = await res.json();
  if (data.success && data.token) {
    setAuthToken(data.token, 'admin');
  }
  return data;
}

export interface DriverDailyCheckResponse {
  hasInspectedToday: boolean;
  hasReachedLimit?: boolean;
  inspectionCount?: number;
  maxAllowed?: number;
  isSupervisor?: boolean;
  /** May inspect a truck that was already inspected today */
  canRecheck?: boolean;
  designation?: string;
  inspection?: InspectionRecord;
}

export interface TruckDailyCheckResponse {
  hasInspectedToday: boolean;
  /** False: `inspection` only says who did it and when, not enough to show the pass */
  full?: boolean;
  inspection?: InspectionRecord;
}

export async function checkDriverDailyInspection(driverId: string): Promise<DriverDailyCheckResponse> {
  const res = await authFetch(`/api/drivers/daily-check/${encodeURIComponent(driverId)}`);
  if (res.status === 401) throw new SignInEnded(SIGN_IN_AGAIN);
  return res.json();
}

/** `stickerToken`: the code in the truck's own QR link; with it the whole inspection is sent */
export async function checkVehicleDailyInspection(vehicleNo: string, stickerToken = ''): Promise<TruckDailyCheckResponse> {
  const query = stickerToken ? `?token=${encodeURIComponent(stickerToken)}` : '';
  const res = await authFetch(`/api/vehicles/daily-check/${encodeURIComponent(vehicleNo)}${query}`);
  return res.json();
}

/** With `plate` the answer also says whether that truck was inspected today. */
export async function loginDriver(loginId: string, passwordAttempt: string, plate?: string): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  driver?: Driver;
  token?: string;
  daily?: DriverDailyCheckResponse;
  truck?: TruckDailyCheckResponse;
}> {
  const res = await authFetch('/api/drivers/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginId, password: passwordAttempt, plate }),
  });
  const data = await res.json();
  if (data.success && data.token) {
    setAuthToken(data.token, 'driver');
  }
  return data;
}

function blobOf(dataUrl: string): Blob {
  const [head, data] = dataUrl.split(',', 2);
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: /^data:([^;]+)/.exec(head)?.[1] || 'image/jpeg' });
}

/** Sends one photo ahead of the inspection. The id in the answer stands for it at the submit. */
export async function uploadPhoto(dataUrl: string, signal: AbortSignal): Promise<string> {
  const body = blobOf(dataUrl);
  const res = await authFetch('/api/inspection-photos', { method: 'POST', headers: { 'Content-Type': body.type }, body, signal });
  const data = await answerOf(res);
  if (data.success && data.id) return data.id;
  if (res.status === 401) throw new SignInEnded(SIGN_IN_AGAIN);
  const reason = data.message || data.error || `The photo could not be sent (${res.status})`;
  throw [400, 404, 413, 415].includes(res.status) ? new PhotoRefused(reason) : new Error(reason);
}

export async function submitInspection(record: Omit<InspectionRecord, 'id' | 'timestamp' | 'formattedDate'>): Promise<InspectionRecord> {
  const stop = new AbortController();
  // Small when the photos were sent beforehand; with photos inside it can take a while
  const tooLong = setTimeout(() => stop.abort(), record.photos.some((p) => p.url) ? 300_000 : 60_000);
  try {
    const res = await authFetch('/api/inspections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(record),
      signal: stop.signal,
    });
    const data = await answerOf(res);
    if (data.success) return data.inspection;
    if (res.status === 401) throw new SignInEnded(SIGN_IN_AGAIN);
    if (data.code === 'PHOTOS_MISSING') throw new PhotosMissing(data.message, data.missingUploads || []);
    throw new Error(data.message || data.error || `The inspection could not be saved (${res.status}). Please submit again.`);
  } finally {
    clearTimeout(tooLong);
  }
}

export async function fetchInspections(filters?: {
  vehicleNo?: string;
  driverId?: string;
  result?: string;
  branch?: string;
  route?: string;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<InspectionRecord[]> {
  const params = new URLSearchParams();
  if (filters?.vehicleNo) params.append('vehicleNo', filters.vehicleNo);
  if (filters?.driverId) params.append('driverId', filters.driverId);
  if (filters?.result && filters.result !== 'ALL') params.append('result', filters.result);
  if (filters?.branch && filters.branch !== 'ALL') params.append('branch', filters.branch);
  if (filters?.route && filters.route !== 'ALL') params.append('route', filters.route);
  if (filters?.date) params.append('date', filters.date);
  if (filters?.dateFrom) params.append('dateFrom', filters.dateFrom);
  if (filters?.dateTo) params.append('dateTo', filters.dateTo);

  const res = await authFetch(`/api/inspections?${params.toString()}`);
  const data = await answerOf(res);
  if (!res.ok) throw new Error(data.message || data.error || `error ${res.status}`);
  return data.inspections || [];
}

export async function fetchAuditLogs(): Promise<AuditLog[]> {
  const res = await authFetch('/api/audit-logs');
  const data = await res.json();
  return data.logs || [];
}

export async function clearAllInspections(securityPassword?: string): Promise<boolean> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (securityPassword) {
    headers['X-Security-Password'] = securityPassword;
  }
  const res = await authFetch('/api/inspections', {
    method: 'DELETE',
    headers,
    body: JSON.stringify({ securityPassword }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || data.error || 'Failed to clear inspection records');
  }
  return true;
}

export async function clearAllFleetData(securityPassword?: string): Promise<{ success: boolean; message: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (securityPassword) {
    headers['X-Security-Password'] = securityPassword;
  }
  const res = await authFetch('/api/storage/clear-all', {
    method: 'POST',
    headers,
    body: JSON.stringify({ securityPassword }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to clear fleet data');
  return data;
}

export async function clearAllVehicles(securityPassword?: string): Promise<{ success: boolean; message: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (securityPassword) {
    headers['X-Security-Password'] = securityPassword;
  }
  const res = await authFetch('/api/vehicles/clear-all', {
    method: 'POST',
    headers,
    body: JSON.stringify({ securityPassword }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to clear vehicles');
  return data;
}

export async function clearAllDrivers(securityPassword?: string): Promise<{ success: boolean; message: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (securityPassword) {
    headers['X-Security-Password'] = securityPassword;
  }
  const res = await authFetch('/api/drivers/clear-all', {
    method: 'POST',
    headers,
    body: JSON.stringify({ securityPassword }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to clear drivers');
  return data;
}

export async function bulkUploadVehicles(vehicles: Partial<Vehicle>[]) {
  const res = await authFetch('/api/vehicles/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ vehicles }),
  });
  return await res.json();
}

export interface DriverRepairPlan {
  changes: { employeeId: string; name: string; field: 'designation' | 'depotName' | 'dateCreated'; from: string; to: string }[];
  needsDesignation: { employeeId: string; name: string; depot: string; designation: string }[];
  driversChanged?: number;
}

export async function fetchDriverRepairPreview(designation?: string): Promise<DriverRepairPlan> {
  const q = designation ? `?designation=${encodeURIComponent(designation)}` : '';
  const res = await authFetch(`/api/drivers/repair/preview${q}`);
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to check driver data');
  return data;
}

export async function applyDriverRepairApi(designation?: string): Promise<DriverRepairPlan> {
  const res = await authFetch('/api/drivers/repair', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ designation: designation || undefined }),
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || data.error || 'Failed to repair driver data');
  return data;
}

export async function bulkUploadDrivers(drivers: Partial<Driver>[]) {
  const res = await authFetch('/api/drivers/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ drivers }),
  });
  return await res.json();
}

export interface DayBackupDetail {
  date: string;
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

export interface BackupStatusResponse {
  success: boolean;
  backupRootDir: string;
  retentionDays: number;
  existingDays: DayBackupDetail[];
  lastBackupTime: string | null;
  lastBackupSizeKb: number;
  totalBackupsRun: number;
  status: 'idle' | 'running' | 'error';
  lastError?: string;
}

export async function fetchBackupStatus(): Promise<BackupStatusResponse> {
  const res = await authFetch('/api/backup/status');
  return await res.json();
}

export async function runManualBackup(): Promise<{
  success: boolean;
  backupRootDir: string;
  backedUpDates: string[];
  retainedDays: string[];
  purgedDays: string[];
  totalPhotosSaved: number;
  error?: string;
}> {
  const res = await authFetch('/api/backup/run', {
    method: 'POST',
  });
  return await res.json();
}

export function getBackupDownloadUrl(date: string): string {
  const token = getAuthToken();
  const base = `/api/backup/download/${encodeURIComponent(date)}`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

export function getBackupFileUrl(date: string, filename: string): string {
  const token = getAuthToken();
  const base = `/api/backup/file/${encodeURIComponent(date)}/${encodeURIComponent(filename)}`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

export function getBackupPhotoUrl(date: string, photoPath: string): string {
  const cleanPath = (photoPath || '').replace(/^\/+/, '');
  const encodedParts = cleanPath.split('/').map(encodeURIComponent).join('/');
  return `/api/backup/photos/${encodeURIComponent(date)}/${encodedParts}`;
}

export async function restoreBackupZip(file: File): Promise<{
  success: boolean;
  message: string;
  backupDate?: string;
  inspectionsRestored?: number;
  photosRestored?: number;
  error?: string;
}> {
  const arrayBuffer = await file.arrayBuffer();
  const res = await authFetch('/api/backup/restore', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/zip',
      'X-Filename': encodeURIComponent(file.name),
    },
    body: arrayBuffer,
  });
  return await res.json();
}

export async function pruneActiveDbInspections(maxDays: number = 45): Promise<{
  success: boolean;
  prunedCount: number;
  remainingCount: number;
  message: string;
}> {
  const res = await authFetch('/api/storage/prune-inspections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ maxDays }),
  });
  return await res.json();
}

export async function fetchExecutiveAnalytics(filters?: {
  timeframe?: string;
  branch?: string;
  truckCategory?: string;
  dateFrom?: string;
  dateTo?: string;
}): Promise<ExecutiveAnalyticsData> {
  const params = new URLSearchParams();
  if (filters?.timeframe) params.append('timeframe', filters.timeframe);
  if (filters?.branch && filters.branch !== 'ALL') params.append('branch', filters.branch);
  if (filters?.truckCategory && filters.truckCategory !== 'ALL') params.append('truckCategory', filters.truckCategory);
  if (filters?.dateFrom) params.append('dateFrom', filters.dateFrom);
  if (filters?.dateTo) params.append('dateTo', filters.dateTo);

  const res = await authFetch(`/api/analytics?${params.toString()}`);
  const data = await res.json();
  if (!data.success) {
    throw new Error(data.message || data.error || 'Failed to fetch analytics');
  }
  return data.data;
}

export async function seedDemoInspections(daysBack: number = 30): Promise<{
  success: boolean;
  message: string;
  seededCount: number;
  totalInspections: number;
}> {
  const res = await authFetch('/api/analytics/seed-demo', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ daysBack }),
  });
  return await res.json();
}

// ----------------- OPERATIONS HIERARCHY API CLIENT -----------------
export async function fetchRegions(): Promise<RegionItem[]> {
  const res = await authFetch('/api/operations/regions');
  const d = await res.json();
  return d.data || [];
}

export async function createRegionApi(item: Partial<RegionItem>): Promise<RegionItem> {
  const res = await authFetch('/api/operations/regions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(item),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to create region');
  return d.data;
}

export async function updateRegionApi(id: string, updates: Partial<RegionItem>): Promise<RegionItem> {
  const res = await authFetch(`/api/operations/regions/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to update region');
  return d.data;
}

export async function deleteRegionApi(id: string): Promise<boolean> {
  const res = await authFetch(`/api/operations/regions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to delete region');
  return d.deleted;
}

export async function fetchOperationHours(): Promise<OperationHours | null> {
  try {
    const res = await authFetch('/api/operations/operation-window');
    const d = await res.json();
    return d.success ? cleanOperationHours(d.data) : null;
  } catch {
    return null;
  }
}

/** Saves the hours of one depot, one route, or (neither) of all depots; gives back the hours of all of them */
export async function saveOperationHoursApi(of: { depot?: string; route?: string }, setting: HoursSetting): Promise<OperationHours> {
  const res = await authFetch('/api/operations/operation-window', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...setting, ...of }),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to save the operation hours');
  return cleanOperationHours(d.data);
}

export async function fetchDepots(): Promise<DepotItem[]> {
  const res = await authFetch('/api/operations/depots');
  const d = await res.json();
  return d.data || [];
}

export async function createDepotApi(item: Partial<DepotItem>): Promise<DepotItem> {
  const res = await authFetch('/api/operations/depots', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(item),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to create depot');
  return d.data;
}

export async function updateDepotApi(id: string, updates: Partial<DepotItem>): Promise<DepotItem> {
  const res = await authFetch(`/api/operations/depots/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to update depot');
  return d.data;
}

export async function deleteDepotApi(id: string): Promise<boolean> {
  const res = await authFetch(`/api/operations/depots/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to delete depot');
  return d.deleted;
}

export async function fetchRoutes(): Promise<RouteItem[]> {
  const res = await authFetch('/api/operations/routes');
  const d = await res.json();
  return d.data || [];
}

export async function createRouteApi(item: Partial<RouteItem>): Promise<RouteItem> {
  const res = await authFetch('/api/operations/routes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(item),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to create route');
  return d.data;
}

export async function updateRouteApi(id: string, updates: Partial<RouteItem>): Promise<RouteItem> {
  const res = await authFetch(`/api/operations/routes/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to update route');
  return d.data;
}

export async function deleteRouteApi(id: string): Promise<boolean> {
  const res = await authFetch(`/api/operations/routes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to delete route');
  return d.deleted;
}

export async function syncRoutesFromVehiclesApi(): Promise<{ added: number; total: number }> {
  const res = await authFetch('/api/operations/routes/sync', { method: 'POST' });
  return await res.json();
}

export async function purgeDemoDataApi(): Promise<{ success: boolean; message: string }> {
  const res = await authFetch('/api/storage/purge-demo', { method: 'POST' });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to purge demo data');
  return d;
}

export async function fetchDemoStatus(): Promise<{
  isDemoActive: boolean;
  demoPurged: boolean;
  totalVehicles: number;
  totalDrivers: number;
  totalInspections: number;
}> {
  const res = await authFetch('/api/storage/demo-status');
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to fetch demo status');
  return d;
}

// ================= RBAC & USER MANAGEMENT APIS =================

export async function fetchRbacFeatures(): Promise<RbacFeature[]> {
  const res = await authFetch('/api/rbac/features');
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to fetch RBAC features');
  return d.features || [];
}

export async function fetchRbacRoles(): Promise<RbacRole[]> {
  const res = await authFetch('/api/rbac/roles');
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to fetch RBAC roles');
  return d.roles || [];
}

export async function createRbacRoleApi(data: { name: string; description?: string; permissions?: string[] }): Promise<RbacRole> {
  const res = await authFetch('/api/rbac/roles', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to create role');
  return d.role;
}

export async function updateRbacRoleApi(roleId: string, data: { name?: string; description?: string; permissions?: string[] }): Promise<RbacRole> {
  const res = await authFetch(`/api/rbac/roles/${encodeURIComponent(roleId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to update role');
  return d.role;
}

export async function deleteRbacRoleApi(roleId: string): Promise<boolean> {
  const res = await authFetch(`/api/rbac/roles/${encodeURIComponent(roleId)}`, {
    method: 'DELETE',
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to delete role');
  return d.success;
}

export async function fetchRbacUsers(): Promise<RbacUser[]> {
  const res = await authFetch('/api/rbac/users');
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to fetch RBAC users');
  return d.users || [];
}

export async function createRbacUserApi(data: {
  username: string;
  name: string;
  password?: string;
  role: string;
  assignedDepot: string;
  email?: string;
  receiveReports?: boolean;
}): Promise<RbacUser> {
  const res = await authFetch('/api/rbac/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to create user');
  return d.user;
}

export async function updateRbacUserApi(
  username: string,
  data: {
    name?: string;
    password?: string;
    role?: string;
    assignedDepot?: string;
    active?: boolean;
    email?: string;
    receiveReports?: boolean;
  }
): Promise<RbacUser> {
  const res = await authFetch(`/api/rbac/users/${encodeURIComponent(username)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to update user');
  // A new password ends every session of the account; the one that changed it goes on with a new one
  if (d.token) setAuthToken(d.token, 'admin');
  return d.user;
}

export async function deleteRbacUserApi(username: string): Promise<boolean> {
  const res = await authFetch(`/api/rbac/users/${encodeURIComponent(username)}`, {
    method: 'DELETE',
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to delete user');
  return d.success;
}

// ----------------- PHOTO QA & DRIVER PATTERN API -----------------

export async function updateInspectionPhotoQaApi(
  inspectionId: string,
  payload: {
    photoUrlOrSlot: string;
    photoQuality: 'correct' | 'wrong_part' | 'wrong_position';
    accuracyType: 'accurate' | 'false_positive' | 'false_negative';
    adminNote?: string;
    auditedBy?: string;
  }
): Promise<InspectionRecord> {
  const res = await authFetch(`/api/inspections/${encodeURIComponent(inspectionId)}/photo-qa`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to save photo QA decision');
  return d.inspection;
}

export async function fetchDriverQaPatternReportApi(filters?: {
  dateFrom?: string;
  dateTo?: string;
  depot?: string;
  driverId?: string;
}): Promise<DriverQaReportResult> {
  const params = new URLSearchParams();
  if (filters?.dateFrom) params.append('dateFrom', filters.dateFrom);
  if (filters?.dateTo) params.append('dateTo', filters.dateTo);
  if (filters?.depot && filters.depot !== 'ALL') params.append('depot', filters.depot);
  if (filters?.driverId && filters.driverId !== 'ALL') params.append('driverId', filters.driverId);

  const res = await authFetch(`/api/admin/driver-qa-patterns?${params.toString()}`);
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to fetch driver QA pattern report');
  return d.report;
}

export async function fetchUninspectedDriversReportApi(filters?: {
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  depot?: string;
  search?: string;
  designation?: string;
  sortBy?: 'missedCount' | 'name' | 'depot' | 'employeeId';
  sortOrder?: 'asc' | 'desc';
}): Promise<UninspectedDriversReportResult> {
  const params = new URLSearchParams();
  if (filters?.date) params.append('date', filters.date);
  if (filters?.dateFrom) params.append('dateFrom', filters.dateFrom);
  if (filters?.dateTo) params.append('dateTo', filters.dateTo);
  if (filters?.depot && filters.depot !== 'ALL') params.append('depot', filters.depot);
  if (filters?.search) params.append('search', filters.search);
  if (filters?.designation && filters.designation !== 'ALL') params.append('designation', filters.designation);
  if (filters?.sortBy) params.append('sortBy', filters.sortBy);
  if (filters?.sortOrder) params.append('sortOrder', filters.sortOrder);

  const res = await authFetch(`/api/admin/uninspected-drivers?${params.toString()}`);
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to fetch uninspected drivers report');
  return d;
}

export async function seedSampleDriverQaAuditsApi(): Promise<{ seededInspections: number; auditedPhotosCount: number }> {
  const res = await authFetch('/api/admin/driver-qa-seed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });
  const d = await res.json();
  if (!d.success) throw new Error(d.message || d.error || 'Failed to seed sample driver QA audits');
  return d;
}

// ================= Checklist Manager (CMS) =================

export interface ChecklistApiError extends Error {
  status?: number;
  details?: string[];
}

async function checklistCall<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(url, init);
  let d: any = null;
  try {
    d = await res.json();
  } catch {}
  if (!res.ok || !d?.success) {
    const err: ChecklistApiError = new Error(d?.error || d?.message || `Request failed (${res.status})`);
    err.status = res.status;
    err.details = Array.isArray(d?.details) ? d.details : [];
    throw err;
  }
  return d as T;
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function fetchActiveChecklist(): Promise<{
  version: number;
  config: import('./checklistModel').ChecklistConfig;
  today: { date: string; dayOfWeek: number; isWeeklyDay: boolean };
}> {
  return checklistCall('/api/checklist/active');
}

export interface ChecklistAdminState {
  draft: import('./checklistModel').ChecklistConfig;
  draftRevision: number;
  draftUpdatedAt: string;
  draftUpdatedBy: string;
  hasUnpublishedChanges: boolean;
  published: { version: number; publishedAt: string; publishedBy: string; note?: string; config: import('./checklistModel').ChecklistConfig };
  history: { version: number; publishedAt: string; publishedBy: string; note: string }[];
  lockedIds: string[];
  today?: { date: string; dayOfWeek: number };
}

export const fetchChecklistAdmin = () => checklistCall<ChecklistAdminState>('/api/checklist/admin');
export const saveChecklistDraftApi = (config: unknown, expectedRevision: number) =>
  checklistCall<ChecklistAdminState>('/api/checklist/draft', jsonInit('PUT', { config, expectedRevision }));
export const discardChecklistDraftApi = (expectedRevision: number) =>
  checklistCall<ChecklistAdminState>('/api/checklist/draft/discard', jsonInit('POST', { expectedRevision }));
export const restoreChecklistVersionApi = (version: number, expectedRevision: number) =>
  checklistCall<ChecklistAdminState>('/api/checklist/draft/restore', jsonInit('POST', { version, expectedRevision }));
export const publishChecklistApi = (expectedRevision: number, note: string) =>
  checklistCall<ChecklistAdminState>('/api/checklist/publish', jsonInit('POST', { expectedRevision, note }));
export const uploadChecklistSamplePhotoApi = (dataUrl: string) =>
  checklistCall<{ url: string }>('/api/checklist/sample-photo', jsonInit('POST', { dataUrl })).then((d) => d.url);

// ================= Email reports =================

async function emailCall<T = any>(url: string, init?: RequestInit): Promise<T> {
  const res = await authFetch(url, init);
  let d: any = null;
  try {
    d = await res.json();
  } catch {}
  if (!res.ok || !d?.success) throw new Error(d?.error || d?.message || `Request failed (${res.status})`);
  return d as T;
}
const emailJson = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const fetchEmailReports = () => emailCall('/api/email-reports');
export const saveEmailReportSettingsApi = (settings: unknown) => emailCall('/api/email-reports/settings', emailJson('PUT', { settings }));
export const saveEmailTemplateApi = (template: unknown) => emailCall('/api/email-reports/templates', emailJson('POST', { template }));
export const deleteEmailTemplateApi = (id: string) => emailCall(`/api/email-reports/templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const previewEmailTemplateApi = (body: { template: unknown; scope: unknown; period: unknown; username?: string; subject?: string }) =>
  emailCall('/api/email-reports/preview', emailJson('POST', body));
/** A test email goes to a staff member who has an email address (never to a typed address) */
export const sendTestEmailApi = (username: string) => emailCall('/api/email-reports/test', emailJson('POST', { username }));
export const sendEmailReportNowApi = (scheduleId: string, opts: { username?: string; period?: unknown } = {}) =>
  emailCall('/api/email-reports/send-now', emailJson('POST', { scheduleId, ...opts }));

/** Downloads the report file (needs the session token, so not a plain link) */
export async function downloadEmailReportFile(body: { scheduleId?: string; template?: unknown; scope: unknown; period: unknown; username?: string; format: 'xlsx' | 'csv' }) {
  const res = await authFetch('/api/email-reports/export', emailJson('POST', body));
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try {
      msg = (await res.json())?.error || msg;
    } catch {}
    throw new Error(msg);
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || `report.${body.format}`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
