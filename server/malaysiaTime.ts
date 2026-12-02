/** Dates and times in Malaysia (UTC+8), whatever time zone the server machine is set to. */

const KL_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const dayOfWeek = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function malaysiaNow(now: Date = new Date()) {
  const p = Object.fromEntries(KL_PARTS.formatToParts(now).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, time: `${p.hour}:${p.minute}`, dayOfWeek: dayOfWeek(date), dayOfMonth: Number(p.day) };
}

/** '2026-12-07' -> '07/12/2026' */
export const ddmmyyyy = (date: string) => date.split('-').reverse().join('/');

/** Every calendar date from `from` to `to`, inclusive (at most `limit` days) */
export function dateRange(from: string, to: string, limit = 62): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < limit; d = addDays(d, 1)) out.push(d);
  return out;
}
