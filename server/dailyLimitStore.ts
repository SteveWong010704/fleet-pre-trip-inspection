/** Inspections per day for each driver position (data/inspection_limits.json) */
import path from 'path';
import { DATA_DIR } from './paths';
import { readJsonFile, writeJsonFile } from './jsonFile';
import { cleanDailyLimits, dailyLimitFor, dailyLimitProblems, type DailyLimitRule, type DailyLimitRules } from '../src/lib/dailyLimits';

const FILE = path.join(DATA_DIR, 'inspection_limits.json');
let rules: DailyLimitRules | null = null;

export function getDailyLimits(): DailyLimitRules {
  return (rules ||= cleanDailyLimits(readJsonFile(FILE)));
}

export const getDailyLimitFor = (designation: unknown): DailyLimitRule => dailyLimitFor(getDailyLimits(), designation);

/** Throws with a readable message when a number is not valid */
export function saveDailyLimits(input: unknown): DailyLimitRules {
  const problems = dailyLimitProblems(input);
  if (problems.length) throw new Error(problems.join(' '));
  const next = cleanDailyLimits(input);
  writeJsonFile(FILE, next);
  return (rules = next);
}
