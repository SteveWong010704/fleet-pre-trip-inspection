import { authFetch } from './api';
import type {
  MaintenanceSetup, Issue, Job, Slot, StockMovement, CustodyEvent, DueItem, VehicleSchedule,
} from './maintenanceModel';

/** A job as the server sends it (stored job + what the screens need) */
export type JobView = Job & {
  cost: { parts: number; labour: number; vendor: number; other: number; total: number };
  statusLabel: string;
  activeStep: number;
  waitingFor: string;
  issues: Issue[];
  outletName: string;
};
export interface StockRow { partId: string; code: string; name: string; category: string; unit: string; outletId: string; outletName: string; qty: number; avgCost: number; value: number; minStock: number; low: boolean; active: boolean }
export type MovementRow = StockMovement & { partName: string; unit: string; outletName: string; vendorName: string };
export type DueRow = DueItem & { depot: string; openJob: string };
export interface Overview { openIssues: number; pendingApproval: number; toBook: number; booked: number; inProgress: number; lowStock: number; due: number }
export interface Lorry { plate: string; depot: string; model: string; route: string; held: boolean }
export interface History {
  vehicle: { plate: string; model: string; brand: string; depot: string; region: string; route: string; category: string; status: string; odometer: number | null };
  schedule: VehicleSchedule | null;
  due: DueItem[];
  totals: { parts: number; labour: number; vendor: number; other: number; total: number };
  byCategory: Record<string, number>;
  downtimeDays: number;
  jobs: JobView[];
  issues: Issue[];
  inspections: { id: string; at: string; driver: string; result: string; odometer: number | null; defects: number; summary: string }[];
  moves: CustodyEvent[];
  odometer: { at: string; km: number }[];
  tyres: { jobNo: string; at: string; parts: string; vendor: string }[];
}
export interface CostReport {
  jobs: number; total: number;
  byVehicle: { plate: string; depot: string; region: string; jobs: number; total: number; parts: number; labour: number; vendor: number; downtimeDays: number }[];
  byDepot: { depot: string; region: string; jobs: number; total: number }[];
  byType: { type: string; jobs: number; total: number }[];
  repeatIssues: { plate: string; item: string; times: number; last: string }[];
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await authFetch(`/api/maintenance${path}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try { json = await res.json(); } catch {}
  if (!res.ok || !json?.success) throw new Error(json?.message || json?.error || `Request failed (${res.status})`);
  return json.data as T;
}

const q = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const mApi = {
  overview: () => call<Overview>('GET', '/overview'),
  setup: () => call<MaintenanceSetup>('GET', '/setup'),
  me: () => call<{ approverRoles: { roleId: string; delegate: boolean }[] }>('GET', '/me'),
  lorries: () => call<Lorry[]>('GET', '/lorries'),
  saveSetup: (kind: string, item: any, isNew: boolean) => isNew ? call<any>('POST', `/setup/${kind}`, item) : call<any>('PUT', `/setup/${kind}/${encodeURIComponent(item.id)}`, item),
  deleteSetup: (kind: string, id: string) => call<boolean>('DELETE', `/setup/${kind}/${encodeURIComponent(id)}`),
  saveSettings: (s: any) => call<MaintenanceSetup>('PUT', '/settings', s),
  restoreJobTypes: () => call<MaintenanceSetup>('POST', '/setup-restore-job-types'),

  issues: (status?: string, plate?: string) => call<Issue[]>('GET', `/issues${q({ status, plate })}`),
  reportIssue: (body: { plate: string; item: string; note?: string }) => call<Issue>('POST', '/issues', body),
  noRepair: (ids: string[], reason: string) => call<string[]>('POST', '/issues/no-repair', { ids, reason }),
  reopenIssue: (id: string) => call<Issue>('POST', `/issues/${id}/reopen`),

  jobs: (status?: string, plate?: string, outletId?: string) => call<JobView[]>('GET', `/jobs${q({ status, plate, outletId })}`),
  job: (id: string) => call<JobView>('GET', `/jobs/${encodeURIComponent(id)}`),
  createJob: (body: any) => call<JobView>('POST', '/jobs', body),
  updateJob: (id: string, body: any) => call<JobView>('PUT', `/jobs/${id}`, body),
  sign: (id: string, decision: 'approved' | 'rejected', note: string) => call<JobView>('POST', `/jobs/${id}/sign`, { decision, note }),
  book: (id: string, start: string) => call<JobView>('POST', `/jobs/${id}/book`, { start }),
  cancelBooking: (id: string) => call<JobView>('POST', `/jobs/${id}/cancel-booking`),
  checkIn: (id: string) => call<JobView>('POST', `/jobs/${id}/check-in`),
  updateStep: (id: string, stepId: string, body: any) => call<JobView>('PUT', `/jobs/${id}/steps/${stepId}`, body),
  completeStep: (id: string, stepId: string, body: any) => call<JobView>('POST', `/jobs/${id}/steps/${stepId}/complete`, body),
  attach: (id: string, body: { stepId?: string; name: string; dataBase64: string; kind?: string }) => call<JobView>('POST', `/jobs/${id}/attachments`, body),
  addPart: (id: string, body: { partId: string; qty: number; remarks?: string }) => call<JobView>('POST', `/jobs/${id}/parts`, body),
  removePart: (id: string, lineId: string) => call<JobView>('DELETE', `/jobs/${id}/parts/${lineId}`),
  addCost: (id: string, body: any) => call<JobView>('POST', `/jobs/${id}/costs`, body),
  removeCost: (id: string, lineId: string) => call<JobView>('DELETE', `/jobs/${id}/costs/${lineId}`),
  complete: (id: string, body: any) => call<JobView>('POST', `/jobs/${id}/complete`, body),
  cancel: (id: string, reason: string) => call<JobView>('POST', `/jobs/${id}/cancel`, { reason }),
  approvals: () => call<JobView[]>('GET', '/approvals'),

  slots: (outletId: string, date: string) => call<{ slots: Slot[]; bookings: { jobNo: string; plate: string; start: string; end: string; status: string; jobType: string }[] }>('GET', `/outlets/${encodeURIComponent(outletId)}/slots?date=${date}`),

  inventory: (outletId?: string) => call<StockRow[]>('GET', `/inventory${q({ outletId })}`),
  movements: (outletId?: string, partId?: string) => call<MovementRow[]>('GET', `/movements${q({ outletId, partId })}`),
  stockIn: (body: any) => call<StockMovement>('POST', '/stock-in', body),
  transfer: (body: any) => call<{ ref: string }>('POST', '/transfer', body),
  stockTake: (body: any) => call<{ diff: number }>('POST', '/stock-take', body),
  importParts: (rows: any[], outletId: string) => call<{ added: number; updated: number; opening: number; errors: string[] }>('POST', '/parts-import', { rows, outletId }),

  due: () => call<DueRow[]>('GET', '/due'),
  setSchedule: (plate: string, body: any) => call<VehicleSchedule>('PUT', `/schedules/${encodeURIComponent(plate)}`, body),
  history: (plate: string) => call<History>('GET', `/vehicles/${encodeURIComponent(plate)}/history`),
  costs: (from: string, to: string) => call<CostReport>('GET', `/reports/costs${q({ from, to })}`),
  custody: () => call<CustodyEvent[]>('GET', '/custody'),
  recordMove: (body: { plate: string; action: 'pickup' | 'dropoff'; location: string; note?: string }) => call<CustodyEvent>('POST', '/custody', body),
};

/** Driver app (spare feeder) */
export async function driverCustodyPlaces(): Promise<{ id: string; name: string }[]> {
  const res = await authFetch('/api/driver/custody/places');
  const json = await res.json();
  if (!json.success) throw new Error(json.message || 'Could not load places');
  return json.data;
}
export async function driverRecordMove(body: { plate: string; action: 'pickup' | 'dropoff'; location: string; note?: string }) {
  const res = await authFetch('/api/driver/custody', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json();
  if (!json.success) throw new Error(json.message || 'Could not save');
  return json.data as CustodyEvent;
}

/** File input -> data URL (photos are shrunk to keep uploads small) */
export function readFileForUpload(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the file'));
    reader.onload = () => {
      const url = String(reader.result || '');
      if (!file.type.startsWith('image/') || file.size < 600_000) return resolve(url);
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * scale);
        c.height = Math.round(img.height * scale);
        c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => resolve(url);
      img.src = url;
    };
    reader.readAsDataURL(file);
  });
}

export const rm = (n: number) => `RM ${Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const dt = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
export const d = (iso?: string) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00+08:00` : iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: 'short', year: 'numeric' }) : '');
export const todayKL = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }).format(new Date());
