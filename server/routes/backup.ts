import express from 'express';
import fs from 'fs';
import path from 'path';
import {
  getBackupStatus,
  performDailyBackup,
  getBackupRootDir,
  currentZipOf,
  dayZipSources,
  restoreFromBackupZip,
} from '../backupService';
import { pipeZip } from '../backup/zipStream';
import { logger } from '../logger';
import { requirePermission, backupHeavyLimiter } from '../http/security';

const canBackup = requirePermission('backup');
// A backup ZIP is sent as it is; nothing else in the system accepts a file of this size
const zipBody = express.raw({ type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'], limit: '300mb' });

export function registerBackupRoutes(app: express.Express) {
  // Automated Rolling Backup Endpoints (Admin only)
  app.get('/api/backup/status', canBackup, async (req, res) => {
    try {
      const status = await getBackupStatus();
      res.json({ success: true, ...status });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/backup/run', canBackup, backupHeavyLimiter, async (req, res) => {
    try {
      const result = await performDailyBackup('manual_admin_trigger');
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Download entire day's backup (Admin only)
  app.get('/api/backup/download/:date', canBackup, async (req, res) => {
    try {
      const date = req.params.date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ success: false, message: 'Invalid date format (expected YYYY-MM-DD)' });
      }

      const ready = await currentZipOf(date);
      const sources = ready ? [] : await dayZipSources(date);
      if (!ready && sources.length === 0) {
        return res.status(404).json({ success: false, message: `Backup archive for ${date} not found.` });
      }

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="fleet_backup_${date}.zip"`);
      if (ready) return res.sendFile(path.resolve(ready));

      // No finished ZIP yet (today, or a day that changed): it is put together while it downloads,
      // one file at a time, so nobody else has to wait for it
      res.setHeader('Cache-Control', 'no-store, no-transform');
      await pipeZip(sources, res);
    } catch (err: any) {
      if (!res.headersSent) return res.status(500).json({ success: false, error: err.message });
      // The browser stopped the download, or a file could not be read half way
      logger.warn('BACKUP', `Download of ${req.params.date} stopped early: ${err?.message || err}`);
      res.destroy();
    }
  });

  // Download specific file from a day's backup (Admin only)
  app.get('/api/backup/file/:date/:filename', canBackup, (req, res) => {
    try {
      const { date, filename } = req.params;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ success: false, message: 'Invalid date format (expected YYYY-MM-DD)' });
      }

      const cleanFileName = path.basename(filename);
      const rootDir = path.resolve(getBackupRootDir());
      const filePath = path.resolve(rootDir, `backup_${date}`, cleanFileName);

      // Path traversal security check
      if (!filePath.startsWith(rootDir)) {
        return res.status(403).json({ success: false, message: 'Access denied: invalid file path' });
      }

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({ success: false, message: `File ${cleanFileName} not found in ${date} backup` });
      }

      if (cleanFileName.endsWith('.csv')) {
        res.setHeader('Content-Type', 'text/csv');
      } else if (cleanFileName.endsWith('.json')) {
        res.setHeader('Content-Type', 'application/json');
      } else {
        res.setHeader('Content-Type', 'text/plain');
      }

      res.setHeader('Content-Disposition', `attachment; filename="${cleanFileName}"`);
      return res.sendFile(filePath);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Serve or view backed-up photo from date archive (supports flat names or nested paths like plate/01_Tires_Wheels.jpg)
  app.get(['/api/backup/photos/:date/:photoName', '/api/backup/photos/:date/*'], async (req, res) => {
    try {
      const date = req.params.date;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ success: false, message: 'Invalid date format' });
      }

      const rawParam = req.params.photoName || (req.params as any)[0] || '';
      const cleanParam = decodeURIComponent(rawParam).replace(/\\/g, '/');
      if (!/\.(jpe?g|png|webp)$/i.test(cleanParam)) {
        return res.status(404).json({ success: false, message: 'Photo not found in backup archive' });
      }
      const dayFolder = path.resolve(getBackupRootDir(), `backup_${date}`);
      const baseName = path.basename(cleanParam);
      const segments = cleanParam.split('/').filter(Boolean);
      const plateFolder = segments.length > 1 ? segments[segments.length - 2] : '';

      // Where the photo can be, in priority order; the last ones only for a bare file name
      const candidatePaths = [
        path.resolve(dayFolder, cleanParam),
        path.resolve(dayFolder, 'upload', date, cleanParam),
        path.resolve(dayFolder, 'photos', cleanParam),
        ...(plateFolder
          ? [path.resolve(dayFolder, 'upload', date, plateFolder, baseName), path.resolve(dayFolder, 'photos', plateFolder, baseName)]
          : [path.resolve(dayFolder, 'photos', baseName)]),
      ];

      for (const p of candidatePaths) {
        // Enforce boundary check
        if (!p.startsWith(dayFolder + path.sep)) continue;
        const isFile = await fs.promises.stat(p).then((s) => s.isFile(), () => false);
        if (isFile) {
          res.setHeader('Content-Type', /\.png$/i.test(p) ? 'image/png' : /\.webp$/i.test(p) ? 'image/webp' : 'image/jpeg');
          // Cache photo responses to avoid re-fetching
          res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
          return res.sendFile(p);
        }
      }

      return res.status(404).json({ success: false, message: 'Photo not found in backup archive' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Upload and restore from a day's backup ZIP archive (Admin only with rate limiting)
  app.post('/api/backup/restore', canBackup, backupHeavyLimiter, zipBody, async (req, res) => {
    try {
      let zipBuffer: Buffer | null = null;
      let originalFilename = (req.headers['x-filename'] as string) || '';

      if (Buffer.isBuffer(req.body)) {
        zipBuffer = req.body;
      } else if (req.body && typeof req.body === 'object' && req.body.zipBase64) {
        zipBuffer = Buffer.from(req.body.zipBase64, 'base64');
        if (req.body.filename) originalFilename = req.body.filename;
      }

      if (!zipBuffer || zipBuffer.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'No ZIP payload received. Please upload a valid .zip backup file.',
        });
      }

      if (originalFilename) {
        try {
          originalFilename = decodeURIComponent(originalFilename);
        } catch {}
      }

      const result = await restoreFromBackupZip(zipBuffer, originalFilename);
      res.json(result);
    } catch (err: any) {
      console.error('[Backup Restore Error]', err);
      res.status(500).json({ success: false, error: err.message || 'Failed to restore backup archive' });
    }
  });
}
