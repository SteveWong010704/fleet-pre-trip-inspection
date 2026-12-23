import express from 'express';
import {
  getRegions, createRegion, updateRegion, deleteRegion,
  getDepots, createDepot, updateDepot, deleteDepot,
  getRoutes, createRoute, updateRoute, deleteRoute, syncRoutes,
  addAuditLog,
} from '../storage';
import { requireAuth, requireAdmin, requirePermission } from '../http/security';
import { getOperationWindow, saveOperationWindow } from '../operationWindowStore';

/**
 * The code in the address of an edit / delete. A regular expression instead of ':id' so that a code
 * with "/" in it (e.g. a feeder shared by two branches, "FDIP/TP") still works: the server in front
 * of FOMS turns %2F back into "/" before the request arrives.
 */
const idOf = (req: express.Request): string => String((req.params as Record<string, string>)[0] ?? '');

export function registerOperationsRoutes(app: express.Express) {
  // Before / During / After operation times (Inspection Audit column)
  app.get('/api/operations/operation-window', requireAuth, (_req, res) => {
    res.json({ success: true, data: getOperationWindow() });
  });
  app.put('/api/operations/operation-window', requirePermission('operations'), (req, res) => {
    try {
      const before = getOperationWindow();
      const next = saveOperationWindow(req.body);
      if (before.beforeEnd !== next.beforeEnd || before.afterStart !== next.afterStart) {
        const user = (req as any).user || {};
        addAuditLog({
          eventType: 'OPERATIONS', operator: String(user.sub || user.name || 'admin'), ip: '', severity: 'info',
          details: `Operation times changed: before operation until ${next.beforeEnd} (was ${before.beforeEnd}), after operation from ${next.afterStart} (was ${before.afterStart}).`,
        });
      }
      res.json({ success: true, data: next });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  // ----------------- OPERATIONS HIERARCHY API (REGIONS, DEPOTS, ROUTES) -----------------
  app.get('/api/operations/regions', requireAuth, (req, res) => {
    try {
      res.json({ success: true, data: getRegions() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/operations/regions', requireAdmin, (req, res) => {
    try {
      const created = createRegion(req.body);
      res.json({ success: true, data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.put(/^\/api\/operations\/regions\/(.+)$/, requireAdmin, (req, res) => {
    try {
      const updated = updateRegion(idOf(req), req.body);
      res.json({ success: true, data: updated });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.delete(/^\/api\/operations\/regions\/(.+)$/, requireAdmin, (req, res) => {
    try {
      const deleted = deleteRegion(idOf(req));
      res.json({ success: true, deleted });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.get('/api/operations/depots', requireAuth, (req, res) => {
    try {
      res.json({ success: true, data: getDepots() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/operations/depots', requireAdmin, (req, res) => {
    try {
      const created = createDepot(req.body);
      res.json({ success: true, data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.put(/^\/api\/operations\/depots\/(.+)$/, requireAdmin, (req, res) => {
    try {
      const updated = updateDepot(idOf(req), req.body);
      res.json({ success: true, data: updated });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.delete(/^\/api\/operations\/depots\/(.+)$/, requireAdmin, (req, res) => {
    try {
      const deleted = deleteDepot(idOf(req));
      res.json({ success: true, deleted });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.get('/api/operations/routes', requireAuth, (req, res) => {
    try {
      res.json({ success: true, data: getRoutes() });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/operations/routes', requireAdmin, (req, res) => {
    try {
      const created = createRoute(req.body);
      res.json({ success: true, data: created });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.put(/^\/api\/operations\/routes\/(.+)$/, requireAdmin, (req, res) => {
    try {
      const updated = updateRoute(idOf(req), req.body);
      res.json({ success: true, data: updated });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.delete(/^\/api\/operations\/routes\/(.+)$/, requireAdmin, (req, res) => {
    try {
      const deleted = deleteRoute(idOf(req));
      res.json({ success: true, deleted });
    } catch (err: any) {
      res.status(400).json({ success: false, error: err.message });
    }
  });

  app.post('/api/operations/routes/sync', requireAdmin, (req, res) => {
    try {
      const syncRes = syncRoutes();
      res.json({ success: true, ...syncRes });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });
}
