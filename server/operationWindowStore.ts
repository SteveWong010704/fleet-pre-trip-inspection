/** When the operation of each depot starts and ends (data/operation_window.json) */
import path from 'path';
import { DATA_DIR } from './paths';
import { readJsonFile, writeJsonFile } from './jsonFile';
import {
  cleanHours, cleanOperationHours, hasHours, hoursProblems, operationWindowProblems, type HoursSetting, type OperationHours,
} from '../src/lib/operationWindow';

const FILE = path.join(DATA_DIR, 'operation_window.json');
let current: OperationHours | null = null;

export type HoursOf = { kind: 'depots' | 'routes'; code: string } | null;

export function getOperationHours(): OperationHours {
  return (current ||= cleanOperationHours(readJsonFile(FILE)));
}

function store(next: OperationHours): OperationHours {
  writeJsonFile(FILE, next);
  return (current = next);
}

/**
 * Saves the times of one depot or route, or (of = null) of all depots. Nothing set = it follows the
 * wider setting again. Throws with a readable message when a time is not valid.
 */
export function saveOperationHours(of: HoursOf, input: any): OperationHours {
  const before = getOperationHours();
  // A page from before there were exceptions only sends the two times: the exceptions stay
  const wanted: HoursSetting = of ? input : { weekdays: before.weekdays, dates: before.dates, ...input };
  const problems = of ? hoursProblems(wanted) : [...operationWindowProblems(wanted), ...hoursProblems({ ...wanted, beforeEnd: '', afterStart: '' })];
  if (problems.length) throw new Error(problems.slice(0, 5).join(' '));
  const setting = cleanHours(wanted);
  if (!of) return store({ ...before, weekdays: undefined, dates: undefined, ...setting } as OperationHours);
  const list = { ...before[of.kind] };
  if (hasHours(setting)) list[of.code] = setting;
  else delete list[of.code];
  return store({ ...before, [of.kind]: list });
}

/** A depot or route got another code (to = '' when it was deleted): its times go with it */
export function moveOperationHours(kind: 'depots' | 'routes', from: string, to: string): void {
  const hours = getOperationHours();
  const setting = hours[kind][from];
  if (!setting || from === to) return;
  const list = { ...hours[kind] };
  delete list[from];
  if (to) list[to] = setting;
  store({ ...hours, [kind]: list });
}
