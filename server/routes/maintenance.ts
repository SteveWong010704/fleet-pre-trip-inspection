import express from 'express';
import { requireAdmin, requireAuth, type AuthTokenPayload } from '../http/security';
import { getStaffAccess } from '../rbacService';
import * as M from '../maintenance/service';

type Req = express.Request & { user?: AuthTokenPayload; actor?: M.Actor };

/** Staff with ANY of these features (Global Admin always) */
function requireAny(...features: string[]) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    requireAdmin(req, res, () => {
      const user = (req as Req).user!;
      const access = getStaffAccess(user.sub);
      if (!access) return res.status(403).json({ success: false, message: 'This staff account is inactive or no longer exists' });
      if (features.length && !access.isGlobalAdmin && !features.some((f) => access.permissions.includes(f))) {
        return res.status(403).json({ success: false, message: `Your role needs one of: ${features.join(', ')}` });
      }
      (req as Req).actor = { username: access.username, name: access.name };
      next();
    });
  };
}

const VIEW = ['maintenance', 'maintenance_tech', 'maintenance_setup', 'inventory'];
const MANAGE = ['maintenance'];
const WORK = ['maintenance', 'maintenance_tech'];
const SETUP = ['maintenance_setup'];
const STOCK = ['inventory'];

/** Wraps a handler: JSON result, MaintenanceError -> its status */
const h = (fn: (req: Req) => unknown) => async (req: express.Request, res: express.Response) => {
  try {
    const data = await fn(req as Req);
    res.json({ success: true, data });
  } catch (err: any) {
    const status = err instanceof M.MaintenanceError ? err.status : 500;
    if (status === 500) console.error('[Maintenance]', err);
    res.status(status).json({ success: false, message: err.message || 'Something went wrong' });
  }
};

const SETUP_KINDS = ['outlets', 'vendors', 'jobTypes', 'approverRoles', 'parts'] as const;
const kindOf = (k: string) => {
  if (!(SETUP_KINDS as readonly string[]).includes(k)) throw new M.MaintenanceError('Unknown setup list', 404);
  return k as (typeof SETUP_KINDS)[number];
};

export function registerMaintenanceRoutes(app: express.Express) {
  M.initMaintenance();
  const base = '/api/maintenance';

  // ---- overview, lookups
  app.get(`${base}/overview`, requireAny(...VIEW), h((r) => M.overview(r.actor!.username)));
  app.get(`${base}/setup`, requireAny(), h(() => M.getSetup()));
  app.get(`${base}/lorries`, requireAny(...VIEW), h((r) => M.lorries(r.actor!.username)));
  app.get(`${base}/me`, requireAny(), h((r) => ({ approverRoles: M.myApproverRoles(r.actor!.username) })));

  // ---- setup (everything editable)
  app.post(`${base}/setup/:kind`, requireAny(...SETUP), h((r) => M.upsertSetup(kindOf(r.params.kind), r.body, r.actor!, true)));
  app.put(`${base}/setup/:kind/:id`, requireAny(...SETUP), h((r) => M.upsertSetup(kindOf(r.params.kind), { ...r.body, id: r.params.id }, r.actor!, false)));
  app.delete(`${base}/setup/:kind/:id`, requireAny(...SETUP), h((r) => M.deleteSetup(kindOf(r.params.kind), r.params.id, r.actor!)));
  app.put(`${base}/settings`, requireAny(...SETUP), h((r) => M.updateSettings(r.body, r.actor!)));
  app.post(`${base}/setup-restore-job-types`, requireAny(...SETUP), h((r) => M.restoreDefaultJobTypes(r.actor!)));

  // ---- defects
  app.get(`${base}/issues`, requireAny(...VIEW), h((r) => M.listIssues(r.actor!.username, { status: String(r.query.status || ''), plate: String(r.query.plate || '') })));
  app.post(`${base}/issues`, requireAny(...MANAGE), h((r) => M.createManualIssue(r.body, r.actor!)));
  app.post(`${base}/issues/no-repair`, requireAny(...MANAGE), h((r) => M.markNoRepair(Array.isArray(r.body?.ids) ? r.body.ids : [], r.body?.reason, r.actor!)));
  app.post(`${base}/issues/:id/reopen`, requireAny(...MANAGE), h((r) => M.reopenIssue(r.params.id, r.actor!)));

  // ---- jobs
  app.get(`${base}/jobs`, requireAny(...VIEW), h((r) => M.listJobs(r.actor!.username, { status: String(r.query.status || ''), plate: String(r.query.plate || ''), outletId: String(r.query.outletId || '') })));
  app.get(`${base}/jobs/:id`, requireAny(...VIEW), h((r) => M.getJob(r.params.id, r.actor!.username)));
  app.post(`${base}/jobs`, requireAny(...MANAGE), h((r) => M.createJob(r.body, r.actor!)));
  app.put(`${base}/jobs/:id`, requireAny(...WORK), h((r) => M.updateJob(r.params.id, r.body || {}, r.actor!)));
  app.post(`${base}/jobs/:id/sign`, requireAny(), h((r) => M.signJob(r.params.id, r.body?.decision === 'rejected' ? 'rejected' : 'approved', String(r.body?.note || ''), r.actor!)));
  app.post(`${base}/jobs/:id/book`, requireAny(...MANAGE), h((r) => M.bookJob(r.params.id, String(r.body?.start || ''), r.actor!)));
  app.post(`${base}/jobs/:id/cancel-booking`, requireAny(...MANAGE), h((r) => M.cancelBooking(r.params.id, r.actor!)));
  app.post(`${base}/jobs/:id/check-in`, requireAny(...WORK), h((r) => M.checkIn(r.params.id, r.actor!)));
  app.put(`${base}/jobs/:id/steps/:stepId`, requireAny(...WORK), h((r) => M.updateStep(r.params.id, r.params.stepId, r.body || {}, r.actor!)));
  app.post(`${base}/jobs/:id/steps/:stepId/complete`, requireAny(...WORK), h((r) => M.completeStep(r.params.id, r.params.stepId, r.body || {}, r.actor!)));
  app.post(`${base}/jobs/:id/attachments`, requireAny(...WORK), h((r) => M.addAttachment(r.params.id, r.body?.stepId || null, { name: r.body?.name, dataBase64: r.body?.dataBase64, kind: r.body?.kind }, r.actor!)));
  app.post(`${base}/jobs/:id/parts`, requireAny(...WORK), h((r) => M.addPartLine(r.params.id, r.body, r.actor!)));
  app.delete(`${base}/jobs/:id/parts/:lineId`, requireAny(...WORK), h((r) => M.removePartLine(r.params.id, r.params.lineId, r.actor!)));
  app.post(`${base}/jobs/:id/costs`, requireAny(...WORK), h((r) => M.addCostLine(r.params.id, r.body, r.actor!)));
  app.delete(`${base}/jobs/:id/costs/:lineId`, requireAny(...WORK), h((r) => M.removeCostLine(r.params.id, r.params.lineId, r.actor!)));
  app.post(`${base}/jobs/:id/complete`, requireAny(...WORK), h((r) => M.completeJob(r.params.id, r.body || {}, r.actor!)));
  app.post(`${base}/jobs/:id/cancel`, requireAny(...MANAGE), h((r) => M.cancelJob(r.params.id, String(r.body?.reason || ''), r.actor!)));
  app.get(`${base}/approvals`, requireAny(), h((r) => M.myApprovals(r.actor!)));

  // ---- booking
  app.get(`${base}/outlets/:id/slots`, requireAny(...VIEW), h((r) => M.outletSlots(r.params.id, String(r.query.date || M.maintenanceToday()))));

  // ---- inventory
  app.get(`${base}/inventory`, requireAny(...VIEW), h((r) => M.inventory(String(r.query.outletId || '') || undefined)));
  app.get(`${base}/movements`, requireAny(...VIEW), h((r) => M.listMovements({ partId: String(r.query.partId || '') || undefined, outletId: String(r.query.outletId || '') || undefined })));
  app.post(`${base}/stock-in`, requireAny(...STOCK), h((r) => M.stockIn(r.body, r.actor!)));
  app.post(`${base}/transfer`, requireAny(...STOCK), h((r) => M.transferStock(r.body, r.actor!)));
  app.post(`${base}/stock-take`, requireAny(...STOCK), h((r) => M.stockTake(r.body, r.actor!)));
  app.post(`${base}/parts-import`, requireAny(...STOCK, ...SETUP), h((r) => M.importParts(r.body?.rows, String(r.body?.outletId || ''), r.actor!)));

  // ---- due, history, reports, lorry moves
  app.get(`${base}/due`, requireAny(...VIEW), h((r) => M.dueList(r.actor!.username)));
  app.put(`${base}/schedules/:plate`, requireAny(...MANAGE), h((r) => M.setSchedule(r.params.plate, r.body || {}, r.actor!)));
  app.get(`${base}/vehicles/:plate/history`, requireAny(...VIEW, 'fleet'), h((r) => M.vehicleHistory(r.params.plate, r.actor!.username)));
  app.get(`${base}/reports/costs`, requireAny(...MANAGE), h((r) => M.costReport(r.actor!.username, String(r.query.from || ''), String(r.query.to || ''))));
  app.get(`${base}/custody`, requireAny(...VIEW), h(() => M.whereIsEveryLorry()));
  app.post(`${base}/custody`, requireAny(...WORK), h((r) => M.recordCustody(r.body, r.actor!)));

  // ---- spare feeder in the driver app
  app.get('/api/driver/custody/places', requireAuth, h(() => M.custodyPlaces()));
  app.post('/api/driver/custody', requireAuth, h((r) => {
    if (r.user?.role !== 'driver') throw new M.MaintenanceError('Driver session required', 403);
    return M.driverCustody(r.user.sub, r.body);
  }));
}
