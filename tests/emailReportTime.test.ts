import test from 'node:test';
import assert from 'node:assert/strict';
import { malaysiaNow, nonWorkingReason, addDays, defaultEmailSettings } from '../server/emailReportService';

test('Malaysia time (UTC+8) decides "today", "now" and "yesterday"', () => {
  const a = malaysiaNow(new Date('2026-12-06T22:59:00Z')); // Mon 07 Dec 06:59 in Malaysia
  assert.deepEqual([a.date, a.time, a.dayOfWeek], ['2026-12-07', '06:59', 1]);
  const b = malaysiaNow(new Date('2026-12-06T23:00:00Z')); // Mon 07:00
  assert.equal(b.time, '07:00');
  assert.equal(addDays(b.date, -1), '2026-12-06');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
  // midnight shows as 00:xx, never 24:xx
  assert.equal(malaysiaNow(new Date('2026-12-06T16:05:00Z')).time, '00:05');
});

test('Sunday and public holidays are not working days; Monday-Saturday are', () => {
  const s = { ...defaultEmailSettings(), holidays: [{ date: '2026-12-25', name: 'Christmas' }] };
  assert.match(nonWorkingReason('2026-12-06', s)!, /Sunday/);
  assert.match(nonWorkingReason('2026-12-25', s)!, /Christmas/);
  assert.equal(nonWorkingReason('2026-12-05', s), null); // Saturday
  assert.equal(nonWorkingReason('2026-12-07', s), null); // Monday
});

test('schedule timing: at or after the set time, the right weekday / day of month, only when switched on', async () => {
  const { isDueToday, malaysiaNow: now } = await import('../server/emailReportService');
  const s = defaultEmailSettings().schedules[0];
  const at = (iso: string) => now(new Date(iso));
  assert.equal(isDueToday(s, at('2026-12-06T22:59:00Z')), false); // 06:59
  assert.equal(isDueToday(s, at('2026-12-06T23:00:00Z')), true); // 07:00
  assert.equal(isDueToday(s, at('2026-12-07T02:30:00Z')), true); // 10:30 (server was off at 07:00)
  assert.equal(isDueToday({ ...s, enabled: false }, at('2026-12-07T02:30:00Z')), false);
  assert.equal(isDueToday({ ...s, frequency: 'weekly', weekday: 2 }, at('2026-12-07T02:30:00Z')), false); // Monday
  assert.equal(isDueToday({ ...s, frequency: 'weekly', weekday: 1 }, at('2026-12-07T02:30:00Z')), true);
  assert.equal(isDueToday({ ...s, frequency: 'monthly', monthDay: 7 }, at('2026-12-07T02:30:00Z')), true);
  assert.equal(isDueToday({ ...s, frequency: 'monthly', monthDay: 8 }, at('2026-12-07T02:30:00Z')), false);
});
