/**
 * Every date and time shown or compared in this system is Malaysia time (UTC+8, Asia/Kuala_Lumpur),
 * whatever time zone the browser or the server machine is set to.
 * Stored timestamps stay as absolute ISO instants (…Z); only the display / calendar-day maths goes through here.
 */

export const KL_TZ = 'Asia/Kuala_Lumpur';

const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: KL_TZ,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23',
});

type Input = Date | string | number | null | undefined;

function toDate(input: Input): Date | null {
  if (input === null || input === undefined || input === '') return null;
  const d = input instanceof Date ? input : new Date(input);
  return Number.isNaN(d.getTime()) ? null : d;
}

function klParts(d: Date) {
  const p: Record<string, string> = {};
  for (const x of parts.formatToParts(d)) p[x.type] = x.value;
  return p;
}

/** 'YYYY-MM-DD' of the Malaysia calendar day (today when no value is given). '' when the value is not a date. */
export function klDate(input: Input = new Date()): string {
  const d = toDate(input);
  if (!d) return '';
  const p = klParts(d);
  return `${p.year}-${p.month}-${p.day}`;
}

/** '30/11/2026 14:05' */
export function klDateTime(input: Input, fallback = '-'): string {
  const d = toDate(input);
  if (!d) return fallback;
  const p = klParts(d);
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}`;
}

/** '30/11/2026 14:05:09' */
export function klDateTimeSeconds(input: Input, fallback = '-'): string {
  const d = toDate(input);
  if (!d) return fallback;
  const p = klParts(d);
  return `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}:${p.second}`;
}

/** '14:05' */
export function klTime(input: Input, fallback = '-'): string {
  const d = toDate(input);
  if (!d) return fallback;
  const p = klParts(d);
  return `${p.hour}:${p.minute}`;
}

/** '14:05:09' */
export function klTimeSeconds(input: Input, fallback = '-'): string {
  const d = toDate(input);
  if (!d) return fallback;
  const p = klParts(d);
  return `${p.hour}:${p.minute}:${p.second}`;
}

/** '30/11/2026' */
export function klDayMonthYear(input: Input, fallback = '-'): string {
  const d = toDate(input);
  if (!d) return fallback;
  const p = klParts(d);
  return `${p.day}/${p.month}/${p.year}`;
}

/** Add whole calendar days to a 'YYYY-MM-DD' string (no time zone involved). */
export function klAddDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
