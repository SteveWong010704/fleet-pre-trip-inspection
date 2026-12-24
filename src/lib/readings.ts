/**
 * Odometer and fuel as the driver entered them.
 *
 * Until December 2026 the form was filled in beforehand: 50,000 KM for a truck nobody had entered a
 * reading for, and 75% fuel. That 50,000 is treated as "not known"; it was never read from a meter.
 */
const FILLED_IN_KM = 50000;

export const NOT_ENTERED = 'Not entered';

export function knownOdometer(value: unknown): number | null {
  const km = Number(value);
  return Number.isFinite(km) && km > 0 && km !== FILLED_IN_KM ? km : null;
}

export function odometerText(value: unknown): string {
  const km = knownOdometer(value);
  return km === null ? NOT_ENTERED : `${km.toLocaleString('en-US')} KM`;
}

export function fuelText(value: number | null | undefined): string {
  return value == null ? NOT_ENTERED : `${value}%`;
}

/** Why a reading looks like a typing mistake, or null. Only a hint: the driver decides. */
export function odometerHint(entered: number | null, last: unknown): string | null {
  const before = knownOdometer(last);
  if (!entered || before === null) return null;
  if (entered < before) return 'This is lower than the last reading. Please check the number.';
  if (entered - before > 5000) return `This is ${(entered - before).toLocaleString('en-US')} KM more than the last reading. Please check the number.`;
  return null;
}
