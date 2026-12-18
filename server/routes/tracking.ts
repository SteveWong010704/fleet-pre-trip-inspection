import express from 'express';
import { requirePermission, type AuthTokenPayload } from '../http/security';
import { getStaffAccess } from '../rbacService';
import * as T from '../tracker/trackingService';

const actorOf = (req: express.Request): T.TrackingActor => {
  const user = (req as any).user as AuthTokenPayload;
  return { username: user.sub, name: getStaffAccess(user.sub)?.name || user.name };
};

const h = (fn: (req: express.Request) => unknown) => async (req: express.Request, res: express.Response) => {
  try {
    res.json({ success: true, data: (await fn(req)) ?? null });
  } catch (err: any) {
    const status = err instanceof T.TrackingError ? err.status : 500;
    if (status === 500) console.error('[Tracking]', err);
    res.status(status).json({ success: false, message: status === 500 ? 'Could not load tracking data. Please try again.' : err.message });
  }
};

/** GPS tracking (Tracking tab) */
export function registerTrackingRoutes(app: express.Express) {
  const view = requirePermission('tracking');
  const setup = requirePermission('tracking', 'tracking_setup');
  const q = (r: express.Request, k: string) => (typeof r.query[k] === 'string' ? (r.query[k] as string) : '');
  app.get('/api/tracking/fleet', view, h((r) => T.listFleet(actorOf(r))));
  app.get('/api/tracking/day', view, h((r) => T.getDay(actorOf(r), q(r, 'vehicle'), q(r, 'date'))));
  app.get('/api/tracking/report', view, h((r) => T.getReport(actorOf(r), q(r, 'from'), q(r, 'to'), q(r, 'vehicles'))));
  app.get('/api/tracking/events', view, h((r) => T.getEvents(actorOf(r), q(r, 'from'), q(r, 'to'), q(r, 'places') === '1')));
  app.get('/api/tracking/messages', view, h((r) => T.getMessages(actorOf(r), q(r, 'vehicle'), q(r, 'from'), q(r, 'to'))));
  app.get('/api/tracking/address', view, h(async (r) => ({ address: await T.addressOf(q(r, 'lat'), q(r, 'lng')) })));
  app.get('/api/tracking/settings', view, h(() => T.getTrackingSettings()));
  app.put('/api/tracking/settings', setup, h((r) => T.saveTrackingSettings(r.body, actorOf(r))));
}
