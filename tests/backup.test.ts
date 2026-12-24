import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import AdmZip from 'adm-zip';
import type { AuditLog, InspectionRecord } from '../src/types';
import { crc32Fallback, writeZip } from '../server/backup/zipStream';
import { contentHashOf, dayPhotos, mergeAuditLogs, mergeInspections } from '../server/backup/dayContent';

// The backup runs against its own folder and a fixed clock, never against real data
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fleet-backup-'));
const backupDir = path.join(root, 'backup');
const YESTERDAY = '2026-03-10';
const TODAY = '2026-03-11';
const NIGHT = new Date(`${TODAY}T02:00:00+08:00`);
const NOON = new Date(`${TODAY}T12:00:00+08:00`);

let storage: typeof import('../server/storage');
let backup: typeof import('../server/backupService');
const cwdBefore = process.cwd();

const at = (now: Date) => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'], now });
};
const jpeg = (seed: string, size = 3000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), crypto.createHash('sha256').update(seed).digest(), crypto.randomBytes(size)]);
const inspection = (id: string, day: string, plate: string, photos = 3): InspectionRecord => {
  const folder = path.join(root, 'uploads', day, plate);
  fs.mkdirSync(folder, { recursive: true });
  const names = Array.from({ length: photos }, (_, i) => `${String(i + 1).padStart(2, '0')}_Part_${i + 1}_slot1.jpg`);
  for (const name of names) fs.writeFileSync(path.join(folder, name), jpeg(`${day}${plate}${name}`));
  return {
    id, timestamp: `${day}T06:00:00+08:00`, formattedDate: `${day.split('-').reverse().join('/')}, 06:00:00`,
    driverId: 'T1', driverName: 'Test Driver', driverDesignation: 'FEEDER', driverDepot: 'BL',
    vehicleNo: plate, vehicleBrand: 'HINO', vehicleModel: 'X', overallResult: 'Pass', items: [],
    photos: names.map((name, i) => ({ url: `/uploads/${day}/${plate}/${name}`, itemId: `part_${i}`, itemTitle: `Part ${i}`, timestamp: `${day}T06:00:00+08:00` })),
  } as unknown as InspectionRecord;
};
const folder = (day: string) => path.join(backupDir, `backup_${day}`);
const zipOf = (day: string) => path.join(backupDir, `backup_${day}.zip`);
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf-8'));
const manifest = (day: string) => readJson(path.join(folder(day), 'manifest.json'));
const filesOf = (dir: string): string[] =>
  fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath, e.name)).replace(/\\/g, '/')).sort();
const zipNames = (file: string) => new AdmZip(file).getEntries().map((e) => e.entryName).sort();
const settle = () => new Promise((r) => setTimeout(r, 20));

before(async () => {
  process.env.DB_TYPE = 'json';
  process.env.BACKUP_DIR = backupDir;
  process.chdir(root);
  at(NIGHT);
  storage = await import('../server/storage');
  backup = await import('../server/backupService');
  storage.mergeRestoredInspections([
    inspection('INSP-20260310-0001', YESTERDAY, 'TST1001'),
    inspection('INSP-20260310-0002', YESTERDAY, 'TST1002'),
    inspection('INSP-20260311-0003', TODAY, 'TST1001', 2),
  ]);
  storage.saveStoreSync();
  fs.writeFileSync(path.join(root, 'data', 'rbac_store.json'), '{"users":[]}');
  fs.writeFileSync(path.join(root, 'data', 'operation_window.json'), '{"a":1}');
  fs.writeFileSync(path.join(root, 'data', '.jwt_secret'), 'secret');
});

after(() => {
  mock.timers.reset();
  process.chdir(cwdBefore);
  // Only when the process ends: a delayed save or a log line may still be written until then
  process.on('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* temp folder */ } });
});

test('ZIP writer: every file comes back byte for byte in a normal ZIP reader', async () => {
  const dir = fs.mkdtempSync(path.join(root, 'zip-'));
  const content: Record<string, Buffer> = {
    'a.json': Buffer.from(JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ i, text: 'same text again' })))),
    'empty.txt': Buffer.alloc(0),
    'tiny.csv': Buffer.from('a,b'),
    'upload/2026-03-10/TST1001/01_Tyre.jpg': jpeg('x', 1_500_000),
    'upload/照片.jpg': jpeg('y'),
  };
  const sources = Object.keys(content).map((name, i) => {
    const file = path.join(dir, String(i));
    fs.writeFileSync(file, content[name]);
    return { name, file };
  });
  const out = path.join(dir, 'out.zip');
  await writeZip([...sources, { name: 'gone.jpg', file: path.join(dir, 'does-not-exist') }], out);
  const zip = new AdmZip(out);
  assert.equal(zip.test(), true);
  assert.deepEqual(zip.getEntries().map((e) => e.entryName).sort(), Object.keys(content).sort());
  for (const [name, data] of Object.entries(content)) assert.ok(zip.getEntry(name)!.getData().equals(data), name);
  assert.ok(fs.statSync(out).size < Object.values(content).reduce((n, b) => n + b.length, 0), 'text is compressed');
  assert.equal(fs.existsSync(`${out}.tmp`), false);
});

test('CRC32 gives the standard result, in one piece or in slices', () => {
  assert.equal(crc32Fallback(Buffer.from('123456789')), 0xcbf43926);
  const data = crypto.randomBytes(5000);
  assert.equal(crc32Fallback(data.subarray(2000), crc32Fallback(data.subarray(0, 2000))), crc32Fallback(data));
  const native = (zlib as any).crc32;
  if (native) assert.equal(crc32Fallback(data), native(data));
});

test('merging: the live record wins, records only in the backup stay, evidence is never dropped', async () => {
  const saved = [inspection('A', YESTERDAY, 'TST1'), inspection('B', YESTERDAY, 'TST2')];
  const live = [{ ...saved[0], route: 'NEW', photos: [] }, inspection('C', YESTERDAY, 'TST3')];
  const merged = mergeInspections(saved, live as InspectionRecord[]);
  assert.deepEqual(merged.map((r) => r.id).sort(), ['A', 'B', 'C']);
  const a = merged.find((r) => r.id === 'A')!;
  assert.equal(a.route, 'NEW');
  assert.equal(a.photos.length, 3);
  const log = (id: string) => ({ id, timestamp: `${YESTERDAY}T01:00:00Z` }) as AuditLog;
  assert.deepEqual(mergeAuditLogs([log('1'), log('2')], [log('2'), log('3')]).map((l) => l.id).sort(), ['1', '2', '3']);

  const reordered = saved.map((r) => Object.fromEntries(Object.entries(r).reverse())).reverse() as unknown as InspectionRecord[];
  assert.equal(await contentHashOf(saved, []), await contentHashOf(reordered, []));
  assert.notEqual(await contentHashOf(saved, []), await contentHashOf(merged, []));
});

test('photos go to the place their record points to; addresses from elsewhere are ignored', () => {
  const r = inspection('P', YESTERDAY, 'TST1001', 1);
  const day = YESTERDAY;
  r.photos.push(...['/uploads/../data/rbac_store.json', '/uploads/2026-03-10/x/..\\..\\data\\rbac_store.json', 'C:/secret.jpg', 'https://example.com/a.jpg', '/sample-photos/a.jpg'].map((url) => ({ url, timestamp: r.timestamp })));
  r.photos.push({ url: r.photos[0].url, timestamp: r.timestamp });
  r.signature = 'data:image/png;base64,AAAA';
  assert.deepEqual(dayPhotos(day, [r]).map((p) => [p.target, p.listed]), [
    [`upload/${day}/TST1001/01_Part_1_slot1.jpg`, true],
    [`upload/${day}/TST1001/signature.png`, false],
  ]);
});

test('first run: each photo is stored once, yesterday gets its ZIP, today does not', async () => {
  const result = await backup.performDailyBackup('hourly_auto_check');
  assert.equal(result.success, true, result.error);
  assert.deepEqual(result.backedUpDates, [YESTERDAY, TODAY]);

  const files = filesOf(folder(YESTERDAY));
  assert.equal(files.filter((f) => f.endsWith('.jpg')).length, 6);
  assert.ok(files.every((f) => !f.endsWith('.jpg') || f.startsWith(`upload/${YESTERDAY}/TST100`)));
  const source = fs.readFileSync(path.join(root, 'uploads', YESTERDAY, 'TST1002', '02_Part_2_slot1.jpg'));
  assert.ok(fs.readFileSync(path.join(folder(YESTERDAY), 'upload', YESTERDAY, 'TST1002', '02_Part_2_slot1.jpg')).equals(source));

  assert.equal(readJson(path.join(folder(YESTERDAY), `inspections_${YESTERDAY}.json`)).length, 2);
  const catalog = readJson(path.join(folder(YESTERDAY), 'photos_catalog.json'));
  assert.equal(catalog.length, 6);
  assert.match(catalog[0].photoUrl, new RegExp(`^/api/backup/photos/${YESTERDAY}/upload/${YESTERDAY}/TST100`));
  assert.equal(manifest(YESTERDAY).photosCount, 6);

  const today = filesOf(folder(TODAY));
  assert.ok(today.includes('fleet_store_snapshot.json') && today.includes('operation_window.json'));
  assert.ok(today.includes('server_only/rbac_store.json'));
  assert.ok(!today.some((f) => f.includes('jwt')));

  assert.equal(fs.existsSync(zipOf(TODAY)), false);
  const zipped = zipNames(zipOf(YESTERDAY));
  assert.equal(zipped.filter((f) => f.endsWith('.jpg')).length, 6);
  assert.ok(!zipped.some((f) => f.includes('rbac_store')), 'staff accounts never leave the server');
});

test('a second run without changes writes nothing at all', async () => {
  const stamp = () => filesOf(backupDir).map((f) => `${f}:${fs.statSync(path.join(backupDir, f)).mtimeMs}`);
  const earlier = stamp();
  await settle();
  await backup.performDailyBackup('hourly_auto_check');
  assert.deepEqual(stamp(), earlier);
});

test('a new inspection only adds its own photos', async () => {
  const kept = path.join(folder(TODAY), 'upload', TODAY, 'TST1001', '01_Part_1_slot1.jpg');
  const stamp = fs.statSync(kept).ctimeMs;
  storage.mergeRestoredInspections([inspection('INSP-20260311-0004', TODAY, 'TST1003', 2)]);
  storage.saveStoreSync();
  await settle();
  await backup.performDailyBackup('hourly_auto_check');
  assert.equal(fs.statSync(kept).ctimeMs, stamp, 'photos already in the backup are not written again');
  assert.equal(filesOf(path.join(folder(TODAY), 'upload')).length, 4);
  assert.equal(manifest(TODAY).inspectionsCount, 2);
});

test('a photo that arrives late is picked up by the next run', async () => {
  const late = inspection('INSP-20260311-0005', TODAY, 'TST1004', 1);
  const source = path.join(root, 'uploads', TODAY, 'TST1004', '01_Part_1_slot1.jpg');
  const data = fs.readFileSync(source);
  fs.rmSync(source);
  storage.mergeRestoredInspections([late]);
  await backup.performDailyBackup('hourly_auto_check');
  assert.equal(manifest(TODAY).missingPhotos, 1);
  fs.writeFileSync(source, data);
  await backup.performDailyBackup('hourly_auto_check');
  assert.equal(manifest(TODAY).missingPhotos, undefined);
  assert.ok(fs.readFileSync(path.join(folder(TODAY), 'upload', TODAY, 'TST1004', '01_Part_1_slot1.jpg')).equals(data));
});

test('a reviewed old inspection refreshes its day; the ZIP follows at night, a download is always complete', async () => {
  at(NOON);
  const url = `/uploads/${YESTERDAY}/TST1001/01_Part_1_slot1.jpg`;
  storage.updateInspectionPhotoQa('INSP-20260310-0001', url, { photoQuality: 'blurry', accuracyType: 'accurate', auditedBy: 'Tester', auditedAt: NOON.toISOString() } as any);
  const zipBefore = fs.statSync(zipOf(YESTERDAY)).mtimeMs;
  await settle();
  await backup.performDailyBackup('hourly_auto_check');
  assert.equal(fs.statSync(zipOf(YESTERDAY)).mtimeMs, zipBefore, 'no big ZIP work during the day');
  assert.equal(await backup.currentZipOf(YESTERDAY), null, 'the old ZIP is not offered any more');
  const sources = await backup.dayZipSources(YESTERDAY);
  assert.equal(sources.filter((s) => s.name.endsWith('.jpg')).length, 6);
  assert.ok(!sources.some((s) => s.name.includes('rbac_store')));

  at(NIGHT);
  await backup.performDailyBackup('hourly_auto_check');
  assert.equal(await backup.currentZipOf(YESTERDAY), zipOf(YESTERDAY));
  const records = JSON.parse(new AdmZip(zipOf(YESTERDAY)).readAsText(`inspections_${YESTERDAY}.json`));
  assert.equal(records.find((r: any) => r.id === 'INSP-20260310-0001').photos[0].qaAudit.photoQuality, 'blurry');
});

test('records the system no longer keeps stay in the backup', async () => {
  at(new Date('2026-04-25T02:00:00+08:00')); // 46 days later: yesterday's records are over 45 days old
  storage.pruneOldInspections(45);
  assert.ok(!storage.getInspections().some((i) => i.id === 'INSP-20260310-0001'));
  // Only one of that day's records is left in the system
  storage.mergeRestoredInspections([inspection('INSP-20260310-0002', YESTERDAY, 'TST1002')]);
  await backup.performDailyBackup('hourly_auto_check');
  const saved = readJson(path.join(folder(YESTERDAY), `inspections_${YESTERDAY}.json`));
  assert.deepEqual(saved.map((r: any) => r.id).sort(), ['INSP-20260310-0001', 'INSP-20260310-0002']);
});

test('nothing automatic runs while the drivers are inspecting', async () => {
  at(new Date('2026-04-25T06:30:00+08:00'));
  storage.mergeRestoredInspections([inspection('INSP-20260425-0009', '2026-04-25', 'TST1009')]);
  assert.deepEqual((await backup.performDailyBackup('hourly_auto_check')).backedUpDates, []);
  // "Run backup now" does run, and saves the data without building ZIP files
  const manual = await backup.performDailyBackup('manual_admin_trigger');
  assert.ok(manual.backedUpDates.includes('2026-04-25'));
  assert.equal(fs.existsSync(zipOf('2026-04-25')), false);
});

test('a backup folder made by the previous version is left as it is', async () => {
  const day = '2026-04-20';
  at(new Date('2026-04-25T02:00:00+08:00'));
  const record = inspection('INSP-20260420-0001', day, 'TST1020', 2);
  storage.mergeRestoredInspections([record]);
  const live = storage.getBackupSource().inspections.filter((i) => i.id === record.id);
  const dir = folder(day);
  for (const sub of [`upload/${day}/TST1020`, 'photos/TST1020']) {
    fs.mkdirSync(path.join(dir, sub), { recursive: true });
    for (const p of record.photos) {
      const name = path.basename(p.url);
      fs.copyFileSync(path.join(root, p.url), path.join(dir, sub, name));
      fs.copyFileSync(path.join(root, p.url), path.join(dir, sub, `Std_${name}`));
    }
  }
  fs.writeFileSync(path.join(dir, `inspections_${day}.json`), JSON.stringify(live));
  fs.writeFileSync(path.join(dir, `audit_logs_${day}.json`), '[]');
  fs.writeFileSync(path.join(dir, 'fleet_store_snapshot.json'), '{}');
  const contentHash = crypto.createHash('sha1').update(JSON.stringify(live)).update('|').update('[]').digest('hex');
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ backupDate: day, contentHash, photosCount: 2, inspectionsCount: 1, auditLogsCount: 0, folderSizeKb: 24, timestamp: '2026-04-20T23:00:00Z' }));
  fs.writeFileSync(zipOf(day), 'the ZIP of the previous version');

  const earlier = filesOf(dir).map((f) => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}`);
  await settle();
  await backup.performDailyBackup('hourly_auto_check');
  assert.deepEqual(filesOf(dir).map((f) => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}`), earlier);
  assert.equal(await backup.currentZipOf(day), zipOf(day));
  // Its photos exist four times; a ZIP made from it holds each one once, under the name of its record
  const names = (await backup.dayZipSources(day)).map((s) => s.name).filter((n) => n.endsWith('.jpg'));
  assert.deepEqual(names, record.photos.map((p) => `upload/${day}/TST1020/${path.basename(p.url)}`));

  // Records that left the system do not trigger a rewrite of that day either
  storage.updateInspectionPhotoQa(record.id, record.photos[0].url, { photoQuality: 'correct', accuracyType: 'accurate' } as any);
});

test('restore: brings back what is missing and changes nothing else', async () => {
  at(new Date('2026-04-25T02:00:00+08:00'));
  const zip = new AdmZip(zipOf(YESTERDAY));
  zip.addFile('upload/../../data/rbac_store.json', Buffer.from('{"users":["intruder"]}'));
  const gone = path.join(root, 'uploads', YESTERDAY, 'TST1001', '02_Part_2_slot1.jpg');
  const original = fs.readFileSync(gone);
  const existing = path.join(root, 'uploads', YESTERDAY, 'TST1001', '01_Part_1_slot1.jpg');
  fs.rmSync(gone);
  fs.writeFileSync(existing, 'newer photo');

  const result = await backup.restoreFromBackupZip(zip.toBuffer(), `fleet_backup_${YESTERDAY}.zip`);
  assert.equal(result.backupDate, YESTERDAY);
  assert.equal(result.inspectionsRestored, 1, result.message);
  assert.equal(result.photosRestored, 1);
  assert.ok(fs.readFileSync(gone).equals(original));
  assert.equal(fs.readFileSync(existing, 'utf-8'), 'newer photo');
  assert.ok(storage.getInspections().some((i) => i.id === 'INSP-20260310-0001'));
  assert.equal(fs.readFileSync(path.join(root, 'data', 'rbac_store.json'), 'utf-8'), '{"users":[]}');
  await assert.rejects(backup.restoreFromBackupZip(Buffer.from('not a zip')), /not a valid ZIP/);
});
