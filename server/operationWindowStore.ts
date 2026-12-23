/** The times that split an inspection into Before / During / After operation (data/operation_window.json) */
import path from 'path';
import { DATA_DIR } from './paths';
import { readJsonFile, writeJsonFile } from './jsonFile';
import { cleanOperationWindow, operationWindowProblems, type OperationWindow } from '../src/lib/operationWindow';

const FILE = path.join(DATA_DIR, 'operation_window.json');
let current: OperationWindow | null = null;

export function getOperationWindow(): OperationWindow {
  return (current ||= cleanOperationWindow(readJsonFile(FILE)));
}

/** Throws with a readable message when a time is not valid */
export function saveOperationWindow(input: unknown): OperationWindow {
  const problems = operationWindowProblems(input);
  if (problems.length) throw new Error(problems.join(' '));
  const next = cleanOperationWindow(input);
  writeJsonFile(FILE, next);
  return (current = next);
}
