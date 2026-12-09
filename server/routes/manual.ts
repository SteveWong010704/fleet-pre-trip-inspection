import express from 'express';
import path from 'path';
import { getRbacRoles, getSettings } from '../storage';
import { requirePermission } from '../http/security';
import { buildManualDocx } from '../manualDocx';
import { malaysiaNow } from '../malaysiaTime';
import { logger } from '../logger';

// Any signed-in, active staff account (no particular tab needed)
const requireStaff = requirePermission();

/** Positions and their permissions, for the "Who can do this" boxes */
function manualRoles() {
  return getRbacRoles().map((r: any) => ({ name: String(r.name), permissions: Array.isArray(r.permissions) ? r.permissions.map(String) : [] }));
}

/** The address staff open, from the QR address setting (never stored in the repository) */
function siteAddress(fallback: unknown): string {
  const saved = String(getSettings().publicBaseUrl || '').trim();
  const value = saved || String(fallback || '').trim();
  return /^https?:\/\/[^\s<>"]{1,200}$/i.test(value) ? value.replace(/\/+$/, '/') : '';
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const BULAN = ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'];

export function registerManualRoutes(app: express.Express) {
  app.get('/api/manual/meta', requireStaff, (req, res) => {
    try {
      res.json({ success: true, roles: manualRoles(), site: siteAddress('') });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.get('/api/manual/download', requireStaff, async (req, res) => {
    try {
      const lang = req.query.lang === 'ms' ? 'ms' : 'en';
      const edition = req.query.edition === 'driver' ? 'driver' : 'staff';
      const { date } = malaysiaNow();
      const [y, m, d] = date.split('-').map(Number);
      const buf = await buildManualDocx({
        lang,
        edition,
        roles: manualRoles(),
        site: siteAddress(req.query.site),
        imageDir: path.join(process.cwd(), 'public', 'manual'),
        date: `${d} ${(lang === 'ms' ? BULAN : MONTHS)[m - 1]} ${y}`,
      });
      const name = `${edition === 'driver' ? 'Driver' : 'Admin'}_Manual_${lang === 'ms' ? 'BM' : 'EN'}_${date}.docx`;
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
      res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
      res.send(buf);
    } catch (err: any) {
      logger.error('MANUAL', `Manual download failed: ${err.message}`);
      res.status(500).json({ success: false, error: 'Could not build the manual' });
    }
  });
}
