import path from 'path';

/**
 * Where the server keeps the files it writes (data, uploads, logs, backups).
 * Normally the project folder. A hosted preview (Vercel) can only write under /tmp, so it sets
 * FPTI_DATA_ROOT; nothing else changes.
 */
export const WRITABLE_ROOT = process.env.FPTI_DATA_ROOT ? path.resolve(process.env.FPTI_DATA_ROOT) : process.cwd();
export const DATA_DIR = path.join(WRITABLE_ROOT, 'data');
export const UPLOADS_DIR = path.join(WRITABLE_ROOT, 'uploads');
export const LOGS_DIR = path.join(WRITABLE_ROOT, 'logs');
export const BACKUPS_FALLBACK_DIR = path.join(WRITABLE_ROOT, 'backups');
