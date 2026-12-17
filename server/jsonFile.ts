import fs from 'fs';
import path from 'path';

/** Reads a JSON file, or its .bak copy when the file is damaged. undefined = there is none yet. */
export function readJsonFile(file: string): any {
  for (const f of [file, `${file}.bak`]) {
    try {
      if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch (err) {
      console.error(`[Storage] Could not read ${f}:`, err);
    }
  }
  return undefined;
}

/** Atomic write (temp file, then rename); the previous version is kept as .bak */
export function writeJsonFile(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1), 'utf8');
  if (fs.existsSync(file)) {
    try { fs.copyFileSync(file, `${file}.bak`); } catch {}
  }
  fs.renameSync(tmp, file);
}
