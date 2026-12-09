import express from 'express';
import { getRbacRoles, getSettings } from '../storage';
import { requirePermission } from '../http/security';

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

export function registerManualRoutes(app: express.Express) {
  app.get('/api/manual/meta', requireStaff, (req, res) => {
    try {
      res.json({ success: true, roles: manualRoles(), site: siteAddress('') });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });
}
