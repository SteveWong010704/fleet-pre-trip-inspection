import { fetchActiveChecklist } from './api';
import { BUILT_IN_CHECKLIST } from './checklistDefaults';
import { resolveChecklist, type ChecklistConfig, type ResolvedChecklist } from './checklistModel';

/** ?mode=saturday / ?mode=weekday in the address forces the weekly / normal set (testing switch, as before) */
function modeOverride(): boolean | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const mode = new URLSearchParams(window.location.search).get('mode');
    if (mode === 'saturday' || mode === 'weekly') return true;
    if (mode === 'weekday' || mode === 'normal') return false;
  } catch {}
  return undefined;
}

/**
 * The cards for this vehicle today: the published checklist and the Malaysia day from the
 * server. If the server cannot be reached the built-in checklist and the phone's own day are
 * used, so a driver is never blocked.
 */
export async function loadResolvedChecklist(
  vehicle: { truckCategory?: string; model?: string; branch?: string } | null,
  timeoutMs = 8000
): Promise<ResolvedChecklist> {
  const override = modeOverride();
  try {
    const active = await Promise.race([
      fetchActiveChecklist(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
    return resolveChecklist(active.config, {
      vehicle,
      isWeeklyDay: override ?? active.today.isWeeklyDay,
      version: active.version,
    });
  } catch (err) {
    console.warn('[Checklist] Using the built-in checklist:', err);
    return builtInResolvedChecklist(vehicle, override);
  }
}

/** Day of the week in Malaysia (UTC+8), whatever time zone the phone is set to */
export function malaysiaDayOfWeek(now: Date = new Date()): number {
  try {
    const day = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'short' }).format(now);
    const index = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(day);
    if (index >= 0) return index;
  } catch {}
  // Very old browsers without time-zone support: shift UTC by +8 hours
  return new Date(now.getTime() + 8 * 3600_000).getUTCDay();
}

export function builtInResolvedChecklist(
  vehicle: { truckCategory?: string; model?: string; branch?: string } | null,
  override: boolean | undefined = modeOverride()
): ResolvedChecklist {
  return resolveChecklist(BUILT_IN_CHECKLIST, {
    vehicle,
    isWeeklyDay: override ?? malaysiaDayOfWeek() === BUILT_IN_CHECKLIST.weeklyDay,
    version: 0,
  });
}

/** Published config for screens that read old records (audit). Built-in until loaded. */
export async function loadPublishedChecklistConfig(): Promise<ChecklistConfig> {
  try {
    return (await fetchActiveChecklist()).config;
  } catch {
    return BUILT_IN_CHECKLIST;
  }
}
