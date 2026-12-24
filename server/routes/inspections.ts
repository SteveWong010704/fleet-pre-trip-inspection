import express from 'express';
import { demoOnly } from '../http/demoOnly';
import { issuesFromInspection } from '../maintenance/service';
import {
  hasVehicles, getVehicleByPlate, getDriverByLogin, getDriverDailyInspections, findSubmission,
  dailyLimitMessage, getVehicleDailyInspection, getInspections, addInspection, waitForInspectionPhotos,
  bulkImportInspections, clearAllInspections, updateInspectionPhotoQa,
  getDriverQaPatternReport, getUninspectedDriversReport, seedSampleDriverQaAudits,
} from '../storage';
import { getDailyLimitFor } from '../dailyLimitStore';
import { findPhotos, isPicture, MAX_PHOTO_BYTES, receivePhoto } from '../photoInbox';
import { readSubmission, SubmissionError } from '../submission';
import {
  requireAuth, requireAnyPermission, requirePermission, requireSecurityPassword, photoUploadLimiter, type AuthTokenPayload,
} from '../http/security';
import type { InspectionRecord } from '../../src/types';

const photoBody = express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: MAX_PHOTO_BYTES });
const ownerOf = (user: AuthTokenPayload) => `${user.role}:${user.sub}`;
/** After requireAuth: drivers go on, staff need what `staffOnly` asks for */
const driverOr = (staffOnly: express.RequestHandler): express.RequestHandler => (req, res, next) =>
  ((req as any).user as AuthTokenPayload).role === 'driver' ? next() : staffOnly(req, res, next);
const inShort = (i: InspectionRecord) => ({ id: i.id, driverName: i.driverName, formattedDate: i.formattedDate });

export function registerInspectionRoutes(app: express.Express) {
  // One photo of an inspection in progress, sent right after it was taken. The submit then names
  // it by the id in the answer.
  app.post('/api/inspection-photos', requireAuth, photoUploadLimiter, photoBody, async (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body) || !isPicture(req.body)) {
        return res.status(400).json({ success: false, message: 'This is not a photo (JPEG, PNG or WEBP).' });
      }
      res.json({ success: true, id: await receivePhoto(ownerOf((req as any).user), req.body) });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Submit Inspection (Protected: requires verified session, server-enforced identity to prevent IDOR)
  // Drivers for themselves; for somebody else only staff who may also import inspections
  app.post('/api/inspections', requireAuth, driverOr(requirePermission('bulk')), async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const authUser = (req as any).user as AuthTokenPayload;

      // P0 IDOR Hardening: Server strictly overrides driver identity with authenticated token claims
      const isDriver = authUser.role === 'driver';
      const driverId = isDriver ? authUser.sub : String(body.driverId || '').trim();
      const driverName = isDriver ? authUser.name : String(body.driverName || '').trim();
      const plate = String(body.vehicleNo || '').trim();
      if (!plate || !driverId) {
        return res.status(400).json({ success: false, message: 'Vehicle plate and driver ID are required' });
      }

      // The only waiting comes first. From here to addInspection() nothing else can run in
      // between, so two submits at the same moment can never both pass the checks.
      const uploadIds = (Array.isArray(body.photos) ? body.photos : [])
        .map((p: any) => p?.uploadId).filter((id: unknown): id is string => typeof id === 'string');
      const uploads = await findPhotos(ownerOf(authUser), uploadIds);

      // The answer to an earlier submit got lost on the way: the same inspection, not a second one
      const sentBefore = findSubmission(driverId, typeof body.submissionId === 'string' ? body.submissionId : undefined);
      if (sentBefore) {
        await waitForInspectionPhotos(sentBefore);
        return res.json({ success: true, inspection: sentBefore });
      }

      // Check if vehicle exists in fleet directory (if roster is not empty)
      const vehicle = getVehicleByPlate(plate);
      if (!vehicle && hasVehicles()) {
        return res.status(400).json({ success: false, message: `Vehicle ${plate} does not exist in fleet registry.` });
      }

      // Anti-Replay & Duplicate Inspection Defense: the limit of the driver's position (Inspection Limits)
      const driver = getDriverByLogin(driverId);
      // The account's own designation decides, never what the phone sent
      const designation = driver?.designation || String(body.driverDesignation || '');
      const { perDay: maxAllowed, recheck } = getDailyLimitFor(designation, `${driver?.depot || ''},${driver?.depots || ''}`);

      // 1. Has vehicle already completed inspection today?
      // (only a position that may re-inspect, SPV by default, can do it again)
      const existingVehicle = getVehicleDailyInspection(plate);
      if (existingVehicle && !recheck) {
        return res.status(409).json({
          success: false,
          message: `Vehicle Already Inspected Today: Truck ${plate} has already completed daily inspection today (${existingVehicle.id}) by ${existingVehicle.driverName}. Each truck can only be inspected once per day.`,
          existingInspection: inShort(existingVehicle),
        });
      }

      // 2. Has driver already completed the allowed inspections today?
      const doneToday = isDriver ? getDriverDailyInspections(driverId) : [];
      if (isDriver && doneToday.length >= maxAllowed) {
        return res.status(409).json({
          success: false,
          message: dailyLimitMessage(driverName, designation, doneToday.length, maxAllowed),
          existingInspection: inShort(doneToday[0]),
        });
      }

      const submission = readSubmission(body, { driverId, driverName, driver }, vehicle);
      if (uploads.missing.length > 0) {
        return res.status(409).json({
          success: false,
          code: 'PHOTOS_MISSING',
          missingUploads: uploads.missing,
          message: `${uploads.missing.length} photo(s) did not arrive. Please submit again.`,
        });
      }

      const created = addInspection(submission, uploads.files);
      // Failed items become defects in Maintenance (never blocks the inspection itself)
      try { issuesFromInspection(created); } catch (e) { console.error('[Maintenance] could not record defects:', e); }
      // Reply only once the photos are on disk (they are written without blocking the server)
      await waitForInspectionPhotos(created);
      res.json({ success: true, inspection: created });
    } catch (err: any) {
      if (err instanceof SubmissionError) return res.status(400).json({ success: false, message: err.message });
      const isConflict = err.message && (err.message.includes('Limit Reached') || err.message.includes('Already Inspected'));
      res.status(isConflict ? 409 : 500).json({ success: false, error: err.message });
    }
  });

  // Bulk import inspections (Admin only)
  app.post('/api/inspections/bulk', requirePermission('bulk'), (req, res) => {
    try {
      const { inspections } = req.body;
      if (!Array.isArray(inspections) || inspections.length === 0) {
        return res.status(400).json({ success: false, message: 'Invalid inspections array' });
      }
      const result = bulkImportInspections(inspections);
      res.json({
        success: true,
        ...result,
        message: `Successfully imported ${result.added} new records and updated ${result.updated} records (${result.passed} Passed, ${result.defects} Grounded/Defects).`,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // List inspections: staff who may see the Inspection Audit, and drivers their own
  app.get('/api/inspections', requireAuth, driverOr(requirePermission('history')), (req, res) => {
    try {
      const { vehicleNo, driverId, result, branch, route, date, dateFrom, dateTo } = req.query;
      const records = getInspections({
        vehicleNo: vehicleNo as string,
        driverId: driverId as string,
        result: result as string,
        branch: branch as string,
        route: route as string,
        date: date as string,
        dateFrom: dateFrom as string,
        dateTo: dateTo as string,
      });
      // Drivers only ever see their own inspections (the admin portal is the only screen
      // that lists inspections; the driver app does not call this endpoint).
      const authUser = (req as any).user as AuthTokenPayload;
      if (authUser?.role === 'driver') {
        const me = getDriverByLogin(authUser.sub);
        const ids = new Set(
          [authUser.sub, me?.employeeId, me?.loginId].filter(Boolean).map((x) => String(x).trim().toUpperCase())
        );
        const own = records.filter((r) => ids.has(String(r.driverId || '').trim().toUpperCase()));
        return res.json({ success: true, count: own.length, inspections: own });
      }
      res.json({ success: true, count: records.length, inspections: records });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Update photo QA audit decision (Admin only)
  app.put('/api/inspections/:id/photo-qa', requireAnyPermission('history', 'qa_pattern'), (req, res) => {
    try {
      const { id } = req.params;
      const { photoUrlOrSlot, photoQuality, accuracyType, adminNote, auditedBy } = req.body;
      if (!photoUrlOrSlot || !photoQuality || !accuracyType) {
        return res.status(400).json({
          success: false,
          error: 'photoUrlOrSlot, photoQuality, and accuracyType are required fields.',
        });
      }

      const updated = updateInspectionPhotoQa(id, photoUrlOrSlot, {
        photoQuality,
        accuracyType,
        adminNote,
        auditedBy: (req as any).user?.name || auditedBy || 'Admin',
        auditedAt: new Date().toISOString(),
      });

      if (!updated) {
        return res.status(404).json({ success: false, error: `Inspection ${id} not found.` });
      }

      res.json({ success: true, inspection: updated });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Get Driver QA & Mistake Pattern Report (Grouped by Depot and Driver)
  app.get('/api/admin/driver-qa-patterns', requirePermission('qa_pattern'), (req, res) => {
    try {
      const { dateFrom, dateTo, depot, driverId } = req.query;
      const report = getDriverQaPatternReport({
        dateFrom: dateFrom as string,
        dateTo: dateTo as string,
        depot: depot as string,
        driverId: driverId as string,
      });
      res.json({ success: true, report });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Get Uninspected Drivers Audit Compliance Report (filter date, date range, depot, sort, and search)
  app.get('/api/admin/uninspected-drivers', requirePermission('history'), (req, res) => {
    try {
      const { date, dateFrom, dateTo, depot, search, designation, sortBy, sortOrder } = req.query;
      const report = getUninspectedDriversReport({
        date: date as string,
        dateFrom: dateFrom as string,
        dateTo: dateTo as string,
        depot: depot as string,
        search: search as string,
        designation: designation as string,
        sortBy: sortBy as any,
        sortOrder: sortOrder as any,
      });
      res.json({ success: true, ...report });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Seed sample QA Audits for testing pattern analytics
  app.post('/api/admin/driver-qa-seed', requirePermission('qa_pattern'), demoOnly, (req, res) => {
    try {
      const result = seedSampleDriverQaAudits();
      res.json({ success: true, message: 'Sample driver QA audits successfully populated.', ...result });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Clear all inspections (Admin & Master Password protected)
  app.delete('/api/inspections', requirePermission('history'), requireSecurityPassword, async (req, res) => {
    try {
      await clearAllInspections();
      res.json({ success: true, message: 'All inspections cleared. Vehicles reset to Pending Inspection.' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });
}
