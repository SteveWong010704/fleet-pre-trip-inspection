/**
 * Scheduler behaviour with a fake clock and a fake mail sender. Runs in a throw-away working
 * folder (the service writes data/email_reports.json), so it never touches real data.
 */
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let dir = '';
let svc: typeof import('../server/emailReportService');
let sent: { to: string; subject: string }[] = [];
let failFor = new Set<string>();

const at = (iso: string) => new Date(iso);
const sentTo = (email: string) => sent.filter((m) => m.to === email).length;
const run = (id = 'daily_missing_inspection') => svc.getEmailReportState().runs[id];
const logHas = (re: RegExp) => svc.getEmailReportState().log.some((l) => re.test(l.detail));

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'email-sched-'));
  process.chdir(dir);
  process.env.DB_TYPE = 'json';
  process.env.MAIL_HOST = 'json';
  process.env.MAIL_FROM = 'reports@test.local';
  process.env.ADMIN_PASSWORD = 'test-admin-pass-123';
  svc = await import('../server/emailReportService');
  const storage = await import('../server/storage');
  const rbac = await import('../server/rbacService');
  // One route in depot ZS1 that nobody inspects (reports count routes, not drivers)
  storage.createDriver({ loginId: 'S1', employeeId: 'ES1', name: 'Sched Driver', password: 'x', designation: 'SALESMAN', depot: 'ZS1' });
  (await import('../server/operationsService')).createRoute({ code: 'ZS1R01', depotId: 'ZS1' });
  // Recipients are staff accounts: two people for depot ZS1 who receive the daily report
  rbac.initRbacStore();
  for (const u of ['good', 'bad']) {
    await rbac.createRbacUser({ username: u, name: u.toUpperCase(), password: `${u}-pass-123`, role: 'Logistic Admin', assignedDepot: 'ZS1', email: `${u}@example.com`, receiveReports: true });
  }
  svc.setMailSenderForTests(async (m) => {
    if (failFor.has(m.to)) throw new Error('SMTP connection refused');
    sent.push({ to: m.to, subject: m.subject });
    return `<${sent.length}@test>`;
  });
});
after(() => {
  process.chdir(tmpdir());
  // Removed when the process exits, so late background writes do not hit a missing folder
  process.on('exit', () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  });
});

test('first start: a send time that has already passed today is NOT sent retroactively', async () => {
  const now = at('2026-12-07T23:05:00Z'); // Tuesday 08 Dec 07:05 Malaysia
  svc.loadEmailReportState(now);
  assert.equal(run().done, true);
  assert.match(run().note || '', /First start/);
  await svc.runDueSchedules(now); // the two staff members already have the toggle on: still no catch-up
  assert.equal(svc.getEmailReportState().recipients.daily_missing_inspection.length, 2);
  assert.equal(sent.length, 0);
});

test('a failed recipient is retried every 10 minutes; nobody is mailed twice', async () => {
  failFor = new Set(['bad@example.com']);
  const t0 = at('2026-12-08T23:00:00Z'); // Wednesday 09 Dec 07:00
  await svc.runDueSchedules(t0);
  assert.equal(sentTo('good@example.com'), 1);
  assert.equal(sentTo('bad@example.com'), 0);
  assert.equal(run().attempts, 1);
  assert.equal(run().done, false);

  await svc.runDueSchedules(at('2026-12-08T23:05:00Z')); // too soon: no retry
  assert.equal(run().attempts, 1);

  await svc.runDueSchedules(at('2026-12-08T23:11:00Z')); // retry: bad fails again, good is NOT mailed again
  assert.equal(run().attempts, 2);
  assert.equal(sentTo('good@example.com'), 1);

  failFor = new Set();
  await svc.runDueSchedules(at('2026-12-08T23:22:00Z')); // bad works now
  assert.equal(sentTo('bad@example.com'), 1);
  assert.equal(sentTo('good@example.com'), 1);
  assert.equal(run().done, true);

  await svc.runDueSchedules(at('2026-12-08T23:40:00Z')); // finished for the day
  assert.equal(sent.length, 2);
  assert.match(sent[0].subject, /08\/12\/2026/); // the report is about the day before (Tuesday)
});

test('gives up after 4 tries and says so in the log', async () => {
  failFor = new Set(['bad@example.com']);
  const before = sentTo('good@example.com');
  for (const minute of [0, 11, 22, 33, 44, 55]) {
    await svc.runDueSchedules(new Date(Date.parse('2026-12-09T23:00:00Z') + minute * 60_000)); // Thursday 10 Dec
  }
  assert.equal(run().attempts, 4);
  assert.equal(run().done, true);
  assert.equal(sentTo('good@example.com'), before + 1);
  assert.ok(logHas(/Gave up after 4 tries/));
});

test('mail not set up: nothing sent, one note a day, and the same day catches up once it is fixed', async () => {
  failFor = new Set();
  const saved = process.env.MAIL_HOST;
  delete process.env.MAIL_HOST;
  const t0 = at('2026-12-10T23:00:00Z'); // Friday 11 Dec 07:00
  const before = sent.length;
  await svc.runDueSchedules(t0);
  await svc.runDueSchedules(at('2026-12-10T23:30:00Z'));
  assert.equal(sent.length, before);
  assert.equal(run().done, false);
  assert.equal(svc.getEmailReportState().log.filter((l) => /not set up/.test(l.detail)).length, 1);

  process.env.MAIL_HOST = saved; // fixed and restarted later the same day
  await svc.runDueSchedules(at('2026-12-11T03:00:00Z'));
  assert.equal(sent.length, before + 2);
  assert.equal(run().done, true);
});

test('changing the schedule after its time has passed starts tomorrow, not now', async () => {
  const now = at('2026-12-12T02:00:00Z'); // Saturday 12 Dec 10:00
  const s = JSON.parse(JSON.stringify(svc.getEmailReportState().settings)); // a copy, like the browser sends
  s.schedules[0].time = '08:00';
  svc.saveEmailReportSettings(s, now);
  const before = sent.length;
  await svc.runDueSchedules(now);
  assert.equal(sent.length, before);
  assert.match(run().note || '', /starts tomorrow/);

  // Sunday: not yet 08:00 -> nothing; after 08:00 -> the Saturday report goes out
  await svc.runDueSchedules(at('2026-12-12T23:30:00Z')); // Sunday 13 Dec 07:30
  assert.equal(sent.length, before);
  await svc.runDueSchedules(at('2026-12-13T00:05:00Z')); // 08:05
  assert.equal(sent.length, before + 2);
});

test('Monday morning: the day before is Sunday, so nothing is sent', async () => {
  const before = sent.length;
  await svc.runDueSchedules(at('2026-12-13T23:30:00Z')); // Monday 14 Dec 07:30 (the schedule is now at 08:00)
  assert.equal(sent.length, before);
  await svc.runDueSchedules(at('2026-12-14T00:10:00Z')); // Monday 08:10
  assert.equal(sent.length, before);
  assert.equal(run().done, true);
  assert.ok(logHas(/Sunday is not a working day/));
});

test('settings and run state were written only inside the throw-away folder', () => {
  assert.ok(existsSync(path.join(dir, 'data', 'email_reports.json')));
});
