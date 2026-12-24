import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './paths';
import { logger } from './logger';

/**
 * Photos of an inspection that is not submitted yet.
 *
 * The phone sends every photo right after it is taken, while the driver walks to the next check
 * point. The submit itself then only names the photos (`uploadId`), so it is small and quick even
 * on a weak connection. A photo waits here, one folder per account, until the inspection takes it.
 */
const fsp = fs.promises;
const INBOX_DIR = path.join(DATA_DIR, 'photo_inbox');
const ID_FORMAT = /^ph_[a-f0-9]{32}$/;
/** An inspection can only be continued on the same day, so older photos can never be used again */
const KEEP_MS = 48 * 3600_000;
/** Photos one account can have waiting; retaking photos makes the oldest ones go first */
const MAX_WAITING = 120;

export const MAX_PHOTO_BYTES = 6 * 1024 * 1024;

const folderOf = (owner: string) =>
  path.join(INBOX_DIR, crypto.createHash('sha256').update(owner).digest('hex').slice(0, 32));

/** Looks at the first bytes: what the phone calls the file is not proof that it is a picture. */
export function isPicture(data: Buffer): boolean {
  if (data.length < 12) return false;
  const jpeg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  const png = data.readUInt32BE(0) === 0x89504e47;
  const webp = data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP';
  return jpeg || png || webp;
}

/** Keeps one photo for `owner` and returns the id the submit has to name. */
export async function receivePhoto(owner: string, data: Buffer): Promise<string> {
  const id = `ph_${crypto.randomBytes(16).toString('hex')}`;
  const folder = folderOf(owner);
  await fsp.mkdir(folder, { recursive: true });
  await fsp.writeFile(path.join(folder, id), data);
  const waiting = await fsp.readdir(folder);
  if (waiting.length > MAX_WAITING) await dropOldest(folder, waiting, waiting.length - MAX_WAITING);
  return id;
}

async function dropOldest(folder: string, names: string[], count: number): Promise<void> {
  const files = await Promise.all(
    names.map(async (name) => ({ name, at: (await fsp.stat(path.join(folder, name)).catch(() => null))?.mtimeMs ?? 0 }))
  );
  files.sort((a, b) => a.at - b.at);
  for (const file of files.slice(0, count)) await fsp.rm(path.join(folder, file.name), { force: true });
}

/** The waiting photos of `owner` by id. An id of somebody else, or one that is gone, is `missing`. */
export async function findPhotos(owner: string, ids: string[]): Promise<{ files: Map<string, string>; missing: string[] }> {
  const files = new Map<string, string>();
  const missing: string[] = [];
  const folder = folderOf(owner);
  await Promise.all(
    [...new Set(ids)].map(async (id) => {
      const file = path.join(folder, id);
      const there = ID_FORMAT.test(id) && (await fsp.stat(file).then((s) => s.isFile(), () => false));
      if (there) files.set(id, file);
      else missing.push(id);
    })
  );
  return { files, missing };
}

/** Moves a waiting photo to its place in the uploads folder. */
export async function takePhoto(file: string, target: string): Promise<void> {
  try {
    await fsp.rename(file, target);
  } catch {
    // Another disk, or a virus scanner has the file open for a moment: a copy does the same
    await fsp.copyFile(file, target);
    await fsp.rm(file, { force: true }).catch(() => {});
  }
}

/** Removes waiting photos that were never submitted (only files this module made). */
export async function cleanPhotoInbox(now = Date.now()): Promise<number> {
  let removed = 0;
  const owners = await fsp.readdir(INBOX_DIR).catch(() => [] as string[]);
  for (const owner of owners) {
    const folder = path.join(INBOX_DIR, owner);
    const names = await fsp.readdir(folder).catch(() => [] as string[]);
    let left = names.length;
    for (const name of names) {
      if (!ID_FORMAT.test(name)) continue;
      const file = path.join(folder, name);
      const at = (await fsp.stat(file).catch(() => null))?.mtimeMs;
      if (at === undefined || now - at < KEEP_MS) continue;
      await fsp.rm(file, { force: true }).then(() => { removed++; left--; }, () => {});
    }
    if (left === 0) await fsp.rmdir(folder).catch(() => {});
  }
  if (removed > 0) logger.info('PHOTOS', `Removed ${removed} photo(s) of inspections that were never submitted`);
  return removed;
}

export function startPhotoInboxCleaning(): void {
  const run = () => { cleanPhotoInbox().catch((err) => logger.warn('PHOTOS', `Could not clean the waiting photos: ${err?.message || err}`)); };
  setTimeout(run, 5 * 60_000).unref();
  setInterval(run, 6 * 3600_000).unref();
}
