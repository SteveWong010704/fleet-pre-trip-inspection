import { logger } from '../logger';

/** "imei:vehicle,imei" → Map. Invalid entries are skipped with a warning. */
export function parseAllowedImeis(value: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (value || '').split(/[,;\s]+/)) {
    if (!part) continue;
    const [imei, vehicle = ''] = part.split(':');
    if (/^\d{14,17}$/.test(imei)) out.set(imei, vehicle.trim().toUpperCase());
    else logger.warn('TRACKER', `Ignoring TRACKER_IMEIS entry that is not an IMEI: ${part.slice(0, 20)}`);
  }
  return out;
}

