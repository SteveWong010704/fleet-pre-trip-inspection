import test from 'node:test';
import assert from 'node:assert/strict';
import { klDate, klDateTime, klDateTimeSeconds, klTime, klDayMonthYear, klAddDays } from '../src/lib/klTime';

test('Malaysia time (UTC+8): a UTC instant is shown 8 hours later, on the right calendar day', () => {
  // 16:30 UTC on 30 Nov is already 00:30 on 1 Dec in Malaysia
  assert.equal(klDate('2026-11-30T16:30:00.000Z'), '2026-12-01');
  assert.equal(klDateTime('2026-11-30T16:30:00.000Z'), '01/12/2026 00:30');
  assert.equal(klDateTimeSeconds('2026-12-03T01:02:03Z'), '03/12/2026 09:02:03');
  assert.equal(klTime('2026-12-03T15:59:00Z'), '23:59');
  assert.equal(klDayMonthYear('2026-12-31T20:00:00Z'), '01/01/2027');
});

test('midnight shows as 00, never 24', () => {
  assert.equal(klTime('2026-12-03T16:00:00Z'), '00:00');
});

test('bad values never throw', () => {
  assert.equal(klDateTime(undefined), '-');
  assert.equal(klDateTime('not a date', 'n/a'), 'n/a');
  assert.equal(klDate(''), '');
});

test('adding days works on calendar dates', () => {
  assert.equal(klAddDays('2026-12-01', -7), '2026-11-24');
  assert.equal(klAddDays('2026-12-31', 1), '2027-01-01');
});
