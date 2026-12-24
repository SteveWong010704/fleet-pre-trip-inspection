import express from 'express';
import {
  getVehicles, getVehicleByPlate, updateVehicle, createVehicle, deleteVehicle,
  regenerateVehicleQrToken, bulkImportVehicles, RuleError,
} from '../storage';
import { requireAdmin, requireAnyPermission, requirePermission, requireSecurityPassword, tryGetAuthUser } from '../http/security';
import { getStaffAccess } from '../rbacService';
import type { Vehicle } from '../../src/types';

const canEdit = requirePermission('fleet');

/** A staff account sees the fuel card PIN and the QR code of a truck only when its work needs them. */
function forStaff(username: string): (v: Vehicle) => Vehicle {
  const permissions = getStaffAccess(username)?.permissions || [];
  const pin = permissions.includes('fleet');
  const qr = pin || permissions.includes('qr') || permissions.includes('bulk');
  return (v) => (pin ? v : { ...v, pinNo: '****', ...(qr ? {} : { qrToken: '****' }) });
}

/** What the driver app needs to know about a truck, and nothing else */
function forDriver(v: Vehicle, tokenMatches: boolean) {
  return {
    no: v.no, vehicleNo: v.vehicleNo, branch: v.branch, area: v.area, assignedRoute: v.assignedRoute, region: v.region,
    brand: v.brand, model: v.model, truckCategory: v.truckCategory, tonnage: v.tonnage,
    currentStatus: v.currentStatus, currentOdometer: v.currentOdometer,
    qrToken: tokenMatches ? v.qrToken : '****',
  };
}

export function registerVehicleRoutes(app: express.Express) {
  // Vehicles list with filters (staff only)
  app.get('/api/vehicles', requireAdmin, (req, res) => {
    try {
      const { branch, status, search } = req.query;
      const vehicles = getVehicles({
        branch: branch as string,
        status: status as string,
        search: search as string,
      }).map(forStaff((req as any).user.sub));
      res.json({ success: true, count: vehicles.length, vehicles });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Verify Vehicle QR Code endpoint
  app.get('/api/vehicles/verify-qr', (req, res) => {
    try {
      const plate = ((req.query.plate as string) || '').trim().toUpperCase();
      const token = (
        (req.query.token as string) ||
        (req.query.qrToken as string) ||
        (req.query.t as string) ||
        ''
      ).trim().toUpperCase();

      if (!plate || !token) {
        return res.status(400).json({
          success: false,
          valid: false,
          message: 'Both vehicle plate and QR security token are required for verification',
        });
      }

      const vehicle = getVehicleByPlate(plate);
      if (!vehicle) {
        return res.status(404).json({
          success: false,
          valid: false,
          message: `Vehicle ${plate} was not found in fleet roster`,
        });
      }

      const isValid = Boolean(vehicle.qrToken && vehicle.qrToken.toUpperCase() === token);
      if (!isValid) {
        return res.status(403).json({
          success: false,
          valid: false,
          message: 'Invalid or expired QR security token. Please scan the genuine vehicle windshield decal.',
        });
      }

      return res.json({
        success: true,
        valid: true,
        vehicle: forDriver(vehicle, true),
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Vehicle by plate (Checks QR security token when supplied)
  app.get('/api/vehicles/:plate', (req, res) => {
    try {
      const authUser = tryGetAuthUser(req);
      const vehicle = getVehicleByPlate(req.params.plate);
      if (!vehicle) {
        return res.status(404).json({ success: false, message: 'Vehicle not found' });
      }

      const queryToken = (
        (req.query.token as string) ||
        (req.query.qrToken as string) ||
        (req.query.t as string) ||
        ''
      ).trim().toUpperCase();

      const isTokenMatched = Boolean(
        vehicle.qrToken && queryToken && vehicle.qrToken.toUpperCase() === queryToken
      );

      if (authUser?.role === 'admin') {
        return res.json({ success: true, vehicle: forStaff(authUser.sub)(vehicle), qrVerified: true });
      }

      res.json({
        success: true,
        vehicle: forDriver(vehicle, isTokenMatched),
        qrVerified: isTokenMatched,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Regenerate static QR token for vehicle (Admin & Master Password protected)
  app.post('/api/vehicles/:plate/regenerate-qr-token', requireAnyPermission('fleet', 'qr'), requireSecurityPassword, (req, res) => {
    try {
      const updated = regenerateVehicleQrToken(req.params.plate);
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Vehicle not found' });
      }
      res.json({ success: true, vehicle: updated });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Create single vehicle (Admin only)
  app.post('/api/vehicles/create', canEdit, (req, res) => {
    try {
      const vehicleData = req.body;
      if (!vehicleData.vehicleNo) {
        return res.status(400).json({ success: false, message: 'Vehicle plate number is required' });
      }
      const created = createVehicle(vehicleData);
      res.json({ success: true, vehicle: created });
    } catch (err: any) {
      res.status(err instanceof RuleError ? 400 : 500).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Update vehicle (Admin only)
  app.post('/api/vehicles/update', canEdit, (req, res) => {
    try {
      const { vehicleNo, updates } = req.body;
      if (!vehicleNo) {
        return res.status(400).json({ success: false, message: 'Vehicle plate is required' });
      }
      const updated = updateVehicle(vehicleNo, updates || {});
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Vehicle not found' });
      }
      res.json({ success: true, vehicle: updated });
    } catch (err: any) {
      res.status(err instanceof RuleError ? 400 : 500).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Delete vehicle (Admin only)
  app.delete('/api/vehicles/:plate', canEdit, (req, res) => {
    try {
      const deleted = deleteVehicle(req.params.plate);
      if (!deleted) {
        return res.status(404).json({ success: false, message: 'Vehicle not found' });
      }
      res.json({ success: true, message: `Vehicle ${req.params.plate} successfully deleted.` });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Bulk import vehicles (Admin only)
  app.post('/api/vehicles/bulk', requirePermission('bulk'), async (req, res) => {
    try {
      const { vehicles } = req.body;
      if (!Array.isArray(vehicles) || vehicles.length === 0) {
        return res.status(400).json({ success: false, message: 'Invalid vehicles array' });
      }
      const result = await bulkImportVehicles(vehicles);
      res.json({ success: true, ...result, message: `Successfully updated ${result.updated} and added ${result.added} vehicles.` });
    } catch (err: any) {
      res.status(err instanceof RuleError ? 400 : 500).json({ success: false, message: err.message, error: err.message });
    }
  });
}
