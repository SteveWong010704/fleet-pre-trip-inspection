import { authFetch } from './api';
import type { DailyLimitException, DailyLimitRules } from './dailyLimits';
import type { OffRoadStatus, TruckStatusEntry, TruckStatusRow } from './truckStatusModel';

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await authFetch(url, {
    method,
    ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) throw new Error(json.message || json.error || `Request failed (${res.status})`);
  return json.data as T;
}

export interface TruckStatusList { today: string; trucks: TruckStatusRow[]; history: TruckStatusEntry[] }
export interface TruckStatusInput { status: OffRoadStatus; from: string; to: string; note: string }

export const fetchTruckStatus = () => call<TruckStatusList>('GET', '/api/truck-status');
export const markTrucksOut = (body: TruckStatusInput & { plates: string[] }) => call<TruckStatusEntry[]>('POST', '/api/truck-status/out', body);
export const returnTrucks = (body: { plates: string[]; from: string }) => call<{ count: number }>('POST', '/api/truck-status/return', body);
export const updateTruckStatus = (id: string, body: TruckStatusInput) => call<TruckStatusEntry>('PUT', `/api/truck-status/${encodeURIComponent(id)}`, body);
export const deleteTruckStatus = (id: string) => call<null>('DELETE', `/api/truck-status/${encodeURIComponent(id)}`);

export const fetchInspectionLimits = () => call<DailyLimitRules>('GET', '/api/inspection-limits');
export const fetchLimitExceptions = () => call<DailyLimitException[]>('GET', '/api/inspection-limits/exceptions');
export const saveLimitExceptions = (exceptions: DailyLimitException[]) => call<DailyLimitException[]>('PUT', '/api/inspection-limits/exceptions', { exceptions });
export const saveInspectionLimits = (rules: DailyLimitRules) => call<DailyLimitRules>('PUT', '/api/inspection-limits', { rules });
