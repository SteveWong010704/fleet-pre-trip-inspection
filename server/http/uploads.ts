import fs from 'fs';
import path from 'path';
import express from 'express';
import { getBackupRootDir } from '../backupService';
import { UPLOADS_DIR } from '../paths';

const PHOTO_PATH = /^\/(\d{4}-\d{2}-\d{2})\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-][A-Za-z0-9._-]*\.(?:jpe?g|png|webp))$/;

/**
 * Looks for a photo that is not in the uploads folder any more: in the backup of its day, and only
 * in the folder of its own truck. A photo is never replaced by one of another truck or check point.
 */
async function findPhoto(day: string, plate: string, name: string): Promise<{ file: string; exact: boolean } | null> {
  const backup = path.join(getBackupRootDir(), `backup_${day}`);
  const folders = [
    path.join(UPLOADS_DIR, day, plate),
    path.join(backup, 'upload', day, plate),
    path.join(backup, 'photos', plate),
    path.join(backup, plate),
  ];
  const listed = await Promise.all(folders.map((dir) => fs.promises.readdir(dir).catch(() => [] as string[])));
  for (const [i, names] of listed.entries()) {
    const same = names.find((n) => n.toLowerCase() === name.toLowerCase());
    if (same) return { file: path.join(folders[i], same), exact: true };
  }
  // Older versions named the only photo of a check point differently: 01_Tires.jpg, 01_Tires_Wheels.jpg
  const code = name.match(/^\d{2}_/)?.[0];
  for (const [i, names] of listed.entries()) {
    const sameCheck = code ? names.filter((n) => n.startsWith(code)) : [];
    if (sameCheck.length === 1) return { file: path.join(folders[i], sameCheck[0]), exact: false };
  }
  return null;
}

/** /uploads/<date>/<plate>/<photo> */
export function registerUploads(app: express.Express): void {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '7d', index: false, redirect: false }));

  app.use('/uploads', async (req, res) => {
    let wanted = '';
    try { wanted = decodeURIComponent(req.path).replace(/\\/g, '/'); } catch { /* not a valid address */ }
    const match = req.method === 'GET' || req.method === 'HEAD' ? PHOTO_PATH.exec(wanted) : null;
    const found = match && (await findPhoto(match[1], match[2].toUpperCase(), match[3]).catch(() => null));
    if (!match || !found) return void res.status(404).end();
    if (found.exact && !found.file.startsWith(UPLOADS_DIR + path.sep)) {
      // Back to its place, so the next one who looks at it does not have to search again
      const target = path.join(UPLOADS_DIR, match[1], match[2].toUpperCase(), match[3]);
      await fs.promises.mkdir(path.dirname(target), { recursive: true })
        .then(() => fs.promises.copyFile(found.file, target, fs.constants.COPYFILE_EXCL))
        .catch(() => {});
    }
    res.sendFile(path.resolve(found.file), { maxAge: '1d' }, (err) => {
      if (err && !res.headersSent) res.status(404).end();
    });
  });
}
