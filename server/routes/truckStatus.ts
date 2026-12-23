import express from 'express';
import { requirePermission, type AuthTokenPayload } from '../http/security';
import { getStaffAccess } from '../rbacService';
import { addAuditLog } from '../storage';
import { getDailyLimits, getLimitExceptions, saveDailyLimits, saveLimitExceptions } from '../dailyLimitStore';
import * as T from '../truckStatusService';

const actorOf = (req: express.Request): T.TruckStatusActor => {
  const user = (req as any).user as AuthTokenPayload;
  return { username: user.sub, name: getStaffAccess(user.sub)?.name || user.name };
};

const h = (fn: (req: express.Request) => unknown) => (req: express.Request, res: express.Response) => {
  try {
    res.json({ success: true, data: fn(req) ?? null });
  } catch (err: any) {
    const status = err instanceof T.TruckStatusError ? err.status : 500;
    if (status === 500) console.error('[Truck Status]', err);
    res.status(status).json({ success: false, message: err.message || 'Something went wrong' });
  }
};

/** Truck Status (Puspakom / workshop / HQ) and the inspections-per-day setup */
export function registerTruckStatusRoutes(app: express.Express) {
  T.seedPreviewTruckStatus();
  const can = requirePermission('truck_status');
  app.get('/api/truck-status', can, h((r) => T.listTruckStatus(actorOf(r))));
  app.post('/api/truck-status/out', can, h((r) => T.markTrucksOut(r.body, actorOf(r))));
  app.post('/api/truck-status/return', can, h((r) => ({ count: T.returnTrucks(r.body, actorOf(r)) })));
  app.put('/api/truck-status/:id', can, h((r) => T.updateTruckStatus(r.params.id, r.body, actorOf(r))));
  app.delete('/api/truck-status/:id', can, h((r) => T.deleteTruckStatus(r.params.id, actorOf(r))));

  const drivers = requirePermission('drivers');
  app.get('/api/inspection-limits', drivers, h(() => getDailyLimits()));
  app.get('/api/inspection-limits/exceptions', drivers, h(() => getLimitExceptions()));
  app.put('/api/inspection-limits/exceptions', drivers, (req, res) => {
    try {
      const before = getLimitExceptions();
      const list = saveLimitExceptions(req.body?.exceptions);
      const text = (e: { designation: string; depots: string[]; perDay: number; recheck: boolean; from: string; to: string }) =>
        `${e.designation} in ${e.depots.join('/')}: ${e.perDay} a day${e.recheck ? ', same truck again' : ''}${e.from || e.to ? ` (${e.from || '…'} to ${e.to || '…'})` : ''}`;
      const was = new Set(before.map(text));
      const now = new Set(list.map(text));
      const added = [...now].filter((t) => !was.has(t));
      const removed = [...was].filter((t) => !now.has(t));
      if (added.length || removed.length) {
        const who = actorOf(req);
        addAuditLog({
          eventType: 'INSPECTION_LIMITS', operator: `${who.username} (${who.name})`, ip: '', severity: 'info',
          details: `Inspection limit exceptions changed.${added.length ? ` Added: ${added.join('; ')}.` : ''}${removed.length ? ` Removed: ${removed.join('; ')}.` : ''}`,
        });
      }
      res.json({ success: true, data: list });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message });
    }
  });
  app.put('/api/inspection-limits', drivers, (req, res) => {
    try {
      const before = getDailyLimits();
      const rules = saveDailyLimits(req.body?.rules);
      const changed = Object.keys(rules).filter((d) => rules[d].perDay !== before[d].perDay || rules[d].recheck !== before[d].recheck);
      const who = actorOf(req);
      if (changed.length) {
        addAuditLog({
          eventType: 'INSPECTION_LIMITS', operator: `${who.username} (${who.name})`, ip: '', severity: 'info',
          details: `Inspections per day changed: ${changed.map((d) => `${d} ${before[d].perDay} → ${rules[d].perDay}${rules[d].recheck !== before[d].recheck ? ` (re-inspect ${rules[d].recheck ? 'on' : 'off'})` : ''}`).join(', ')}`,
        });
      }
      res.json({ success: true, data: rules });
    } catch (err: any) {
      res.status(400).json({ success: false, message: err.message });
    }
  });
}
