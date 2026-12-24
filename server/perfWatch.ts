import fs from 'fs';
import path from 'path';
import { logger } from './logger';
import { DATA_DIR } from './paths';

const LOOP_CHECK_MS = 500;
const DISK_CHECK_MS = 15_000;
const WORTH_LOGGING_MS = 1000;

/**
 * Writes a line in the log when the whole server stood still, or when the disk did. Without it a
 * slow request in the log says how long it took, but not whether the program, the disk or the
 * connection was the reason.
 */
export function startPerfWatch(): void {
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = now - last - LOOP_CHECK_MS;
    last = now;
    if (late > WORTH_LOGGING_MS) logger.warn('PERF', `The program was busy for ${Math.round(late)}ms and could not answer anyone in that time`);
  }, LOOP_CHECK_MS).unref();

  let waiting = false;
  setInterval(async () => {
    if (waiting) return;
    waiting = true;
    const start = performance.now();
    // Same way as a page is read: through the worker threads, from the disk
    await fs.promises.stat(path.join(DATA_DIR, 'fleet_store.json')).catch(() => {});
    waiting = false;
    const took = performance.now() - start;
    if (took > WORTH_LOGGING_MS) logger.warn('PERF', `The disk took ${Math.round(took)}ms to answer (busy with something else, e.g. a backup, an update or a virus scan)`);
  }, DISK_CHECK_MS).unref();
}
