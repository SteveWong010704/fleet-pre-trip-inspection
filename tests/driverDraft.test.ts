import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftRejectReason, tokenClaims, DRAFT_MAX_AGE_MS, type DriverDraft } from '../src/lib/driverDraft';
import { klDate } from '../src/lib/klTime';
import { isPeakHours } from '../server/backupService';

const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (claims: object) => `${b64url({ alg: 'HS256' })}.${b64url(claims)}.sig`;

const NOW = Date.parse('2026-03-10T01:00:00Z'); // 09:00 in Malaysia
const DAY = klDate(new Date(NOW));
const validToken = token({ sub: 'D100', role: 'driver', exp: NOW / 1000 + 3600 });

const draft = (over: Partial<DriverDraft> = {}): DriverDraft => ({
  version: 1,
  savedAt: NOW - 60_000,
  day: DAY,
  tokenSub: 'D100',
  step: 'checklist',
  driver: { loginId: 'D100', employeeId: 'D100', name: 'Test Driver' } as any,
  vehicle: { vehicleNo: 'ZZ 1234' } as any,
  checklist: null,
  items: [],
  photos: [{ url: 'data:image/jpeg;base64,AAAA', itemId: 'tires_wheels' } as any],
  cardIndex: 2,
  quota: null,
  canRecheck: false,
  ...over,
});

const ctx = (over: Partial<{ now: number; token: string | null; urlPlate: string | null }> = {}) => ({
  now: NOW,
  token: validToken,
  urlPlate: null,
  ...over,
});

test('a draft of the same driver, day and truck is restored', () => {
  assert.equal(draftRejectReason(draft(), ctx()), null);
  // the QR link of the same truck (any spacing / case) still restores
  assert.equal(draftRejectReason(draft(), ctx({ urlPlate: 'zz1234' })), null);
  assert.equal(draftRejectReason(draft({ step: 'declaration' }), ctx()), null);
  assert.equal(draftRejectReason(draft({ step: 'scanner', vehicle: null }), ctx()), null);
});

test('a draft is not restored without a valid sign-in of the same driver', () => {
  assert.equal(draftRejectReason(draft(), ctx({ token: null })), 'not signed in');
  assert.equal(draftRejectReason(draft(), ctx({ token: 'garbage' })), 'not signed in');
  assert.equal(draftRejectReason(draft(), ctx({ token: token({ sub: 'D100', role: 'admin', exp: NOW / 1000 + 60 }) })), 'not signed in');
  assert.equal(draftRejectReason(draft(), ctx({ token: token({ sub: 'D100', role: 'driver', exp: NOW / 1000 - 1 }) })), 'sign-in expired');
  assert.equal(draftRejectReason(draft(), ctx({ token: token({ sub: 'D200', role: 'driver', exp: NOW / 1000 + 60 }) })), 'another driver');
});

test('an old draft, or one of another truck, is not restored', () => {
  assert.equal(draftRejectReason(draft({ day: '2020-01-01' }), ctx()), 'another day');
  assert.equal(draftRejectReason(draft({ savedAt: NOW - DRAFT_MAX_AGE_MS - 1 }), ctx()), 'too old');
  assert.equal(draftRejectReason(draft(), ctx({ urlPlate: 'ZZ9999' })), 'another truck');
  assert.equal(draftRejectReason(draft({ vehicle: null }), ctx()), 'no vehicle');
  assert.equal(draftRejectReason(null, ctx()), 'no draft');
  assert.equal(draftRejectReason(draft({ step: 'certificate' as any }), ctx()), 'unknown step');
});

test('tokenClaims reads the subject, role and expiry', () => {
  assert.deepEqual(tokenClaims(validToken), { sub: 'D100', exp: NOW / 1000 + 3600, role: 'driver' });
  assert.equal(tokenClaims(null), null);
  assert.equal(tokenClaims('a.b.c'), null);
});

test('automatic backups wait from 04:00 to 09:59 and 17:00 to 19:59 Malaysia time', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 2, 10, h - 8 < 0 ? h + 16 : h - 8, 30));
  const peak = Array.from({ length: 24 }, (_, h) => h).filter((h) => isPeakHours(at(h)));
  assert.deepEqual(peak, [4, 5, 6, 7, 8, 9, 17, 18, 19]);
});
