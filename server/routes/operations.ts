import express from 'express';
import {
  getRegions, createRegion, updateRegion, deleteRegion,
  getDepots, createDepot, updateDepot, deleteDepot,
  getRoutes, createRoute, updateRoute, deleteRoute, syncRoutes,
  addAuditLog,
} from '../storage';
import { requireAdmin, requirePermission } from '../http/security';
import { windowLabel, type HoursSetting, type OperationWindow } from '../../src/lib/operationWindow';
import { WEEKDAY_SHORT } from '../../src/lib/reportScope';
import { getOperationHours, saveOperationHours, type HoursOf } from '../operationWindowStore';

/**
 * The code in the address of an edit / delete. A regular expression instead of ':id' so that a code
 * with "/" in it (e.g. a feeder shared by two branches, "FDIP/TP") still works: the server in front
 * of FOMS turns %2F back into "/" before the request arrives.
 */
const idOf = (req: express.Request): string => String((req.params as Record<string, string>)[0] ?? '');

const canManage = requirePermission('operations');

/** The times of a depot or route for the audit log */
function hoursText(setting: HoursSetting | undefined): string {
  const dates = Object.keys(setting?.dates || {});
  const parts = [
    setting?.beforeEnd ? `every day ${windowLabel(setting as OperationWindow)}` : '',
    ...Object.entries(setting?.weekdays || {}).map(([day, w]) => `${WEEKDAY_SHORT[Number(day)]} ${windowLabel(w)}`),
    dates.length > 0 ? `${dates.length} date(s) from ${dates[0]} to ${dates[dates.length - 1]}` : '',
  ].filter(Boolean);
  return parts.join(', ') || 'no own times';
}

/** Reading is open to all staff (almost every screen has a depot filter), changing is not */
export function registerOperationsRoutes(app: express.Express) {
  // When the operation of each depot starts and ends (Before / During / After operation)
  app.get('/api/operations/operation-window', requireAdmin, (_req, res) => {
    res.json({ success: true, data: getOperationHours() });
  });
  // { depot } or { route } = the times of that one; neither = the times of all depots
  app.put('/api/operations/operation-window', canManage, (req, res) => {
    try {
      const { depot, route, ...setting } = req.body || {};
      const code = String(depot || route || '').trim().toUpperCase();
      const of: HoursOf = code ? { kind: depot ? 'depots' : 'routes', code } : null;
      if (of && !(depot ? getDepots() : getRoutes()).some((x) => x.code === code)) throw new Error(`${code} is not in the list of ${of.kind}.`);
      const was = getOperationHours();
      const next = saveOperationHours(of, setting);
      const [before, after] = [was, next].map((h) => hoursText(of ? h[of.kind][of.code] : h));
      if (before !== after || JSON.stringify(was) !== JSON.stringify(next)) {
        const user = (req as any).user || {};
        addAuditLog({
          eventType: 'OPERATIONS', operator: String(user.sub || user.name || 'admin'), ip: '', severity: 'info',
          details: `Operation hours of ${of ? `${depot ? 'depot' : 'route'} ${code}` : 'all depots'} changed: ${after} (was: ${before}).`,
        });
      }
      res.json({ success: true, data: next });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // ----------------- OPERATIONS HIERARCHY API (REGIONS, DEPOTS, ROUTES) -----------------
  app.get('/api/operations/regions', requireAdmin, (req, res) => {
    try {
      res.json({ success: true, data: getRegions() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/operations/regions', canManage, (req, res) => {
    try {
      const created = createRegion(req.body);
      res.json({ success: true, data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.put(/^\/api\/operations\/regions\/(.+)$/, canManage, (req, res) => {
    try {
      const updated = updateRegion(idOf(req), req.body);
      res.json({ success: true, data: updated });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.delete(/^\/api\/operations\/regions\/(.+)$/, canManage, (req, res) => {
    try {
      const deleted = deleteRegion(idOf(req));
      res.json({ success: true, deleted });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.get('/api/operations/depots', requireAdmin, (req, res) => {
    try {
      res.json({ success: true, data: getDepots() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/operations/depots', canManage, (req, res) => {
    try {
      const created = createDepot(req.body);
      res.json({ success: true, data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.put(/^\/api\/operations\/depots\/(.+)$/, canManage, (req, res) => {
    try {
      const updated = updateDepot(idOf(req), req.body);
      res.json({ success: true, data: updated });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.delete(/^\/api\/operations\/depots\/(.+)$/, canManage, (req, res) => {
    try {
      const deleted = deleteDepot(idOf(req));
      res.json({ success: true, deleted });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.get('/api/operations/routes', requireAdmin, (req, res) => {
    try {
      res.json({ success: true, data: getRoutes() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/operations/routes', canManage, (req, res) => {
    try {
      const created = createRoute(req.body);
      res.json({ success: true, data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.put(/^\/api\/operations\/routes\/(.+)$/, canManage, (req, res) => {
    try {
      const updated = updateRoute(idOf(req), req.body);
      res.json({ success: true, data: updated });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.delete(/^\/api\/operations\/routes\/(.+)$/, canManage, (req, res) => {
    try {
      const deleted = deleteRoute(idOf(req));
      res.json({ success: true, deleted });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.post('/api/operations/routes/sync', canManage, (req, res) => {
    try {
      const syncRes = syncRoutes();
      res.json({ success: true, ...syncRes });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });
}
