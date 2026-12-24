/** A text a spreadsheet would run as a formula: starts with = + - @ and is not just a number, a phone or '-' */
const RUNS_AS_FORMULA = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-][\d\s().-]*$/;

/**
 * One cell of a CSV file. Texts are always quoted; one that a spreadsheet would run as a formula gets
 * an apostrophe in front, so what somebody typed in a form stays a text when the file is opened.
 */
export function csvCell(value: unknown): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  const text = String(value ?? '');
  const safe = RUNS_AS_FORMULA.test(text) && !PLAIN_NUMBER.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

export const csvRow = (cells: readonly unknown[]): string => cells.map(csvCell).join(',');
