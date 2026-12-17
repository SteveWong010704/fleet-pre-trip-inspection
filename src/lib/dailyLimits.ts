/**
 * How many inspections each driver position may do per day. Set in Drivers & Accounts →
 * Inspection Limits, kept on the server, and used by the server and the driver app.
 */
import { DRIVER_DESIGNATIONS, normalizeDesignation } from './driverRules';

export interface DailyLimitRule {
  /** Inspections one person may submit per calendar day (Malaysia time) */
  perDay: number;
  /** May inspect a truck that somebody already inspected today */
  recheck: boolean;
}
export type DailyLimitRules = Record<string, DailyLimitRule>;

export const MAX_PER_DAY = 50;

export const DEFAULT_DAILY_LIMITS: DailyLimitRules = {
  'SALESMAN': { perDay: 1, recheck: false },
  'FEEDER': { perDay: 2, recheck: false },
  'SPARE FEEDER': { perDay: 5, recheck: false },
  'FEEDER SPV': { perDay: 5, recheck: true },
  'SPV': { perDay: 3, recheck: true },
  'SENIOR SPV': { perDay: 3, recheck: true },
  'EXECUTIVE SPV': { perDay: 3, recheck: true },
  'DELIVERY': { perDay: 1, recheck: false },
  'ATS': { perDay: 1, recheck: false },
};

/** Stored rules -> one valid rule for every position (a missing or damaged one gets its default) */
export function cleanDailyLimits(input: any): DailyLimitRules {
  const out: DailyLimitRules = {};
  for (const d of DRIVER_DESIGNATIONS) {
    const dflt = DEFAULT_DAILY_LIMITS[d];
    const raw = input?.[d];
    const n = Number(raw?.perDay);
    out[d] = {
      perDay: Number.isInteger(n) && n >= 1 && n <= MAX_PER_DAY ? n : dflt.perDay,
      recheck: typeof raw?.recheck === 'boolean' ? raw.recheck : dflt.recheck,
    };
  }
  return out;
}

/** What is wrong with rules an admin typed (empty = fine) */
export function dailyLimitProblems(input: any): string[] {
  const out: string[] = [];
  for (const d of DRIVER_DESIGNATIONS) {
    const n = input?.[d]?.perDay;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_PER_DAY) out.push(`${d}: enter a whole number from 1 to ${MAX_PER_DAY}.`);
  }
  return out;
}

/** The rule of a driver. Old designations that are not in the list: a supervisor counts as SPV, anyone else 1 a day. */
export function dailyLimitFor(rules: DailyLimitRules, designation: unknown): DailyLimitRule {
  const known = normalizeDesignation(designation);
  if (known) return rules[known];
  return /SPV|SUPERVISOR/i.test(String(designation ?? '')) ? rules['SPV'] : { perDay: 1, recheck: false };
}
