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

/**
 * An exception: a position in some depots gets its own limit, e.g. ATS in BL and KL may do 3 a day.
 * Optional dates (Malaysia days, inclusive) make it temporary; empty = no start / no end.
 */
export interface DailyLimitException {
  id: string;
  designation: string;
  /** Depot codes; the driver's depot (or one of a multi-depot SPV's depots) must be one of them */
  depots: string[];
  perDay: number;
  recheck: boolean;
  from: string;
  to: string;
  note: string;
}

export const MAX_EXCEPTIONS = 200;

const isDay = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const depotList = (v: unknown): string[] =>
  [...new Set((Array.isArray(v) ? v : String(v ?? '').split(/[,;\s]+/)).map((d) => String(d).trim().toUpperCase()).filter((d) => /^[A-Z0-9_-]{1,20}$/.test(d)))];

/** What is wrong with exceptions an admin typed (empty = fine) */
export function limitExceptionProblems(input: any): string[] {
  if (!Array.isArray(input)) return ['Exceptions must be a list.'];
  if (input.length > MAX_EXCEPTIONS) return [`At most ${MAX_EXCEPTIONS} exceptions.`];
  const out: string[] = [];
  input.forEach((e: any, i: number) => {
    const n = `Exception ${i + 1}`;
    if (!normalizeDesignation(e?.designation)) out.push(`${n}: choose a position.`);
    if (!depotList(e?.depots).length) out.push(`${n}: enter at least one depot code.`);
    const k = e?.perDay;
    if (typeof k !== 'number' || !Number.isInteger(k) || k < 1 || k > MAX_PER_DAY) out.push(`${n}: enter a whole number from 1 to ${MAX_PER_DAY}.`);
    if (e?.from && !isDay(e.from)) out.push(`${n}: the start date is not valid.`);
    if (e?.to && !isDay(e.to)) out.push(`${n}: the end date is not valid.`);
    if (isDay(e?.from) && isDay(e?.to) && e.to < e.from) out.push(`${n}: the end date is before the start date.`);
  });
  return out;
}

/** Stored exceptions -> only the valid ones */
export function cleanLimitExceptions(input: any): DailyLimitException[] {
  if (!Array.isArray(input)) return [];
  const out: DailyLimitException[] = [];
  input.slice(0, MAX_EXCEPTIONS).forEach((e: any, i: number) => {
    const designation = normalizeDesignation(e?.designation);
    const depots = depotList(e?.depots);
    const perDay = Number(e?.perDay);
    if (!designation || !depots.length || !Number.isInteger(perDay) || perDay < 1 || perDay > MAX_PER_DAY) return;
    out.push({
      id: /^[\w-]{1,40}$/.test(String(e?.id ?? '')) ? String(e.id) : `EX-${Date.now().toString(36)}-${i}`,
      designation, depots, perDay,
      recheck: e?.recheck === true,
      from: isDay(e?.from) ? e.from : '',
      to: isDay(e?.to) ? e.to : '',
      note: String(e?.note ?? '').trim().slice(0, 120),
    });
  });
  return out;
}

/** The exceptions that apply to this position, depot(s) and day */
export function matchingExceptions(exceptions: readonly DailyLimitException[], designation: unknown, depots: unknown, day: string): DailyLimitException[] {
  const known = normalizeDesignation(designation);
  if (!known) return [];
  const mine = depotList(depots);
  return exceptions.filter((e) => e.designation === known && e.depots.some((d) => mine.includes(d)) && (!e.from || day >= e.from) && (!e.to || day <= e.to));
}

/** The rule of a driver. Old designations that are not in the list: a supervisor counts as SPV, anyone else 1 a day. */
export function dailyLimitFor(
  rules: DailyLimitRules,
  designation: unknown,
  exception?: { depots: unknown; exceptions: readonly DailyLimitException[]; day: string },
): DailyLimitRule {
  const known = normalizeDesignation(designation);
  const base = known ? rules[known] : /SPV|SUPERVISOR/i.test(String(designation ?? '')) ? rules['SPV'] : { perDay: 1, recheck: false };
  if (!exception) return base;
  const hits = matchingExceptions(exception.exceptions, designation, exception.depots, exception.day);
  if (!hits.length) return base;
  // An exception replaces the position's rule; when several match, the most generous wins
  return { perDay: Math.max(...hits.map((e) => e.perDay)), recheck: hits.some((e) => e.recheck) };
}
