/** Inspections per day for each driver position (data/inspection_limits.json) and per-depot exceptions (data/inspection_limit_exceptions.json) */
import path from 'path';
import { DATA_DIR } from './paths';
import { readJsonFile, writeJsonFile } from './jsonFile';
import {
  cleanDailyLimits, cleanLimitExceptions, dailyLimitFor, dailyLimitProblems, limitExceptionProblems,
  type DailyLimitException, type DailyLimitRule, type DailyLimitRules,
} from '../src/lib/dailyLimits';

const FILE = path.join(DATA_DIR, 'inspection_limits.json');
const EXCEPTIONS_FILE = path.join(DATA_DIR, 'inspection_limit_exceptions.json');
let rules: DailyLimitRules | null = null;
let exceptions: DailyLimitException[] | null = null;

const klDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });

export function getDailyLimits(): DailyLimitRules {
  return (rules ||= cleanDailyLimits(readJsonFile(FILE)));
}

export function getLimitExceptions(): DailyLimitException[] {
  return (exceptions ||= cleanLimitExceptions(readJsonFile(EXCEPTIONS_FILE)));
}

/**
 * The limit of a driver today: the position's rule, or an exception for the driver's depot.
 * depots = the driver's depot plus, for a multi-depot SPV, the other depots covered ('BL,KL').
 */
export const getDailyLimitFor = (designation: unknown, depots: unknown = ''): DailyLimitRule =>
  dailyLimitFor(getDailyLimits(), designation, { depots, exceptions: getLimitExceptions(), day: klDay.format(new Date()) });

/** Throws with a readable message when a number is not valid */
export function saveDailyLimits(input: unknown): DailyLimitRules {
  const problems = dailyLimitProblems(input);
  if (problems.length) throw new Error(problems.join(' '));
  const next = cleanDailyLimits(input);
  writeJsonFile(FILE, next);
  return (rules = next);
}

/** Throws with a readable message when an exception is not valid */
export function saveLimitExceptions(input: unknown): DailyLimitException[] {
  const problems = limitExceptionProblems(input);
  if (problems.length) throw new Error(problems.join(' '));
  const next = cleanLimitExceptions(input);
  writeJsonFile(EXCEPTIONS_FILE, next);
  return (exceptions = next);
}
