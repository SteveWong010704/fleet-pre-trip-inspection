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
  vehicle: { truckCategory?: string; model?: string } | null,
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

export function builtInResolvedChecklist(
  vehicle: { truckCategory?: string; model?: string } | null,
  override: boolean | undefined = modeOverride()
): ResolvedChecklist {
  return resolveChecklist(BUILT_IN_CHECKLIST, {
    vehicle,
    isWeeklyDay: override ?? new Date().getDay() === BUILT_IN_CHECKLIST.weeklyDay,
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
