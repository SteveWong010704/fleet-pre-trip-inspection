import express from 'express';
import { getDriverByLogin, getDriverInspectionStatus, getVehicleByPlate, getVehicleDailyInspection } from '../storage';
import { requireAuth, tryGetAuthUser, type AuthTokenPayload } from '../http/security';
import type { InspectionRecord } from '../../src/types';

/** How many inspections a driver did today and may still do (set per position in Inspection Limits) */
export function driverDay(driverId: string) {
  const status = getDriverInspectionStatus(driverId);
  return {
    hasInspectedToday: status.hasReachedLimit,
    hasReachedLimit: status.hasReachedLimit,
    inspectionCount: status.currentCount,
    maxAllowed: status.maxAllowed,
    isSupervisor: status.isSupervisor,
    canRecheck: status.canRecheck,
    designation: status.designation,
    inspection: status.latestInspection,
  };
}

/** Enough to say "this truck was done today, by whom", without the inspection itself */
const inShort = (i: InspectionRecord): Partial<InspectionRecord> => ({
  id: i.id, vehicleNo: i.vehicleNo, driverId: i.driverId, driverName: i.driverName, formattedDate: i.formattedDate,
  timestamp: i.timestamp, overallResult: i.overallResult, items: [], photos: [],
});

/** Whether a truck was inspected today. `full`: with the whole inspection, for its certificate. */
export function truckDay(plate: string, full: boolean) {
  const existing = getVehicleDailyInspection(plate);
  return { hasInspectedToday: Boolean(existing), full, inspection: existing && !full ? inShort(existing) : existing };
}

export function registerDailyCheckRoutes(app: express.Express) {
  app.get('/api/drivers/daily-check/:driverId', requireAuth, (req, res) => {
    const user = (req as any).user as AuthTokenPayload;
    if (user.role === 'driver' && getDriverByLogin(req.params.driverId) !== getDriverByLogin(user.sub)) {
      return res.status(403).json({ success: false, message: 'You can only see your own inspections.' });
    }
    res.json({ success: true, ...driverDay(req.params.driverId) });
  });

  // Asked before signing in as well (a truck's QR code was scanned). The whole inspection goes to
  // someone who is signed in, or who has the code on the truck's own sticker.
  app.get('/api/vehicles/daily-check/:plate', (req, res) => {
    const sticker = String(req.query.token || '').trim().toUpperCase();
    const own = sticker ? getVehicleByPlate(req.params.plate)?.qrToken?.toUpperCase() : undefined;
    const full = Boolean(tryGetAuthUser(req)) || (Boolean(own) && own === sticker);
    res.json({ success: true, ...truckDay(req.params.plate, full) });
  });
}
