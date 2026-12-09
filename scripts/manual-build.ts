/**
 * Writes the user manuals (English and Bahasa Melayu, admin and driver editions) as Word files
 * into docs/manuals/. Uses the default positions; the copy downloaded from the app's User Manual
 * tab uses the live permission matrix and the real system address instead.
 *
 *   npm run manual:build
 */
import fs from 'fs';
import path from 'path';
import { buildManualDocx } from '../server/manualDocx';
import { DEFAULT_MANUAL_ROLES } from '../src/lib/manual/defaultRoles';

const OUT = path.join(process.cwd(), 'docs', 'manuals');
const IMAGES = path.join(process.cwd(), 'public', 'manual');
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BULAN = ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'];

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const now = new Date();
  for (const lang of ['en', 'ms'] as const) {
    const date = `${now.getDate()} ${(lang === 'ms' ? BULAN : MONTHS)[now.getMonth()]} ${now.getFullYear()}`;
    for (const edition of ['staff', 'driver'] as const) {
      const buf = await buildManualDocx({ lang, edition, roles: DEFAULT_MANUAL_ROLES, site: '', imageDir: IMAGES, date });
      const file = path.join(OUT, `${edition === 'driver' ? 'Driver' : 'Admin'}_Manual_${lang === 'ms' ? 'BM' : 'EN'}.docx`);
      fs.writeFileSync(file, buf);
      console.log(`  wrote ${path.relative(process.cwd(), file)} (${Math.round(buf.length / 1024)} KB)`);
    }
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
