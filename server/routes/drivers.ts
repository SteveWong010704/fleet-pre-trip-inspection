import express from 'express';
import {
  getDrivers, verifyDriverLogin, updateDriver, createDriver, deleteDriver,
  bulkImportDrivers, unlockDriver, planDriverRepair, applyDriverRepair, RuleError,
} from '../storage';
import { passwordForStorage } from '../passwordHash';
import { requirePermission, authRateLimiter, signToken, tryGetAuthUser } from '../http/security';
import { getStaffAccess } from '../rbacService';
import { driverDay, truckDay } from './dailyCheck';

const canEdit = requirePermission('drivers');
const statusOf = (err: unknown) => (err instanceof RuleError ? 400 : 500);
/** Screens that list drivers */
const LIST_FEATURES = ['drivers', 'bulk', 'history'];

export function registerDriverRoutes(app: express.Express) {
  // Drivers list (staff whose screens show it; everybody else, e.g. the sign-in screen, gets the number)
  app.get('/api/drivers', (req, res) => {
    try {
      const authUser = tryGetAuthUser(req);
      const { depot, status, search } = req.query;
      const drivers = getDrivers({
        depot: depot as string,
        status: status as string,
        search: search as string,
      });

      const permissions = authUser?.role === 'admin' ? getStaffAccess(authUser.sub)?.permissions || [] : [];
      if (!LIST_FEATURES.some((f) => permissions.includes(f))) {
        return res.json({ success: true, count: drivers.length, drivers: [] });
      }

      // Hide sensitive password fields from all API responses
      const safeDrivers = drivers.map(({ password, ...rest }) => rest);
      res.json({ success: true, count: safeDrivers.length, drivers: safeDrivers });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Create single driver (Admin only)
  app.post('/api/drivers/create', canEdit, async (req, res) => {
    try {
      const driverData = { ...req.body };
      if (!driverData.name && !driverData.employeeId && !driverData.loginId) {
        return res.status(400).json({ success: false, message: 'Driver details required' });
      }
      if (driverData.password) driverData.password = await passwordForStorage(String(driverData.password));
      const { password: _pw, ...created } = createDriver(driverData);
      res.json({ success: true, driver: created });
    } catch (err: any) {
      res.status(statusOf(err)).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Update driver (Admin only)
  app.post('/api/drivers/update', canEdit, async (req, res) => {
    try {
      const { identifier, updates, originalIdentifier, originalEmployeeId, originalLoginId } = req.body;
      const targetId = originalIdentifier || originalEmployeeId || originalLoginId || identifier;
      if (!targetId) {
        return res.status(400).json({ success: false, message: 'Driver identifier is required' });
      }
      const safeUpdates = { ...(updates || {}) };
      if (safeUpdates.password) safeUpdates.password = await passwordForStorage(String(safeUpdates.password));
      const updated = updateDriver(targetId, safeUpdates, {
        originalEmployeeId,
        originalLoginId,
        fallbackIdentifier: identifier,
      });
      if (!updated) {
        return res.status(404).json({ success: false, message: 'Driver not found' });
      }
      const { password: _pw, ...safeUpdated } = updated;
      res.json({ success: true, driver: safeUpdated });
    } catch (err: any) {
      res.status(statusOf(err)).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Delete driver (Admin only)
  app.delete('/api/drivers/:id', canEdit, (req, res) => {
    try {
      const deleted = deleteDriver(req.params.id);
      if (!deleted) {
        return res.status(404).json({ success: false, message: 'Driver not found' });
      }
      res.json({ success: true, message: `Driver ${req.params.id} successfully removed.` });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Driver Authentication (with brute-force protection & JWT token issuance)
  app.post('/api/drivers/login', authRateLimiter, async (req, res) => {
    try {
      const { loginId, password, plate } = req.body;
      if (!loginId) {
        return res.status(400).json({ success: false, message: 'Driver ID is required' });
      }
      const result = await verifyDriverLogin(String(loginId), String(password || ''));
      if (!result.success || !result.driver) {
        return res.status(401).json(result);
      }
      const token = signToken({
        sub: result.driver.employeeId || result.driver.loginId,
        name: result.driver.name,
        role: 'driver',
      });
      // Never send the password (or its hash) back to the client
      const { password: _omitPassword, ...safeDriver } = result.driver;
      // With what the app needs to know next, so it does not have to ask for it
      const id = result.driver.employeeId || result.driver.loginId;
      res.json({ ...result, driver: safeDriver, token, daily: driverDay(id), ...(plate ? { truck: truckDay(String(plate), true) } : {}) });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Unlock driver account (Admin only)
  app.post('/api/drivers/unlock', canEdit, (req, res) => {
    try {
      const { identifier } = req.body;
      if (!identifier) {
        return res.status(400).json({ success: false, message: 'Driver identifier is required' });
      }
      const result = unlockDriver(identifier);
      if (!result.success || !result.driver) {
        return res.status(404).json(result);
      }
      const { password: _pw, ...safeDriver } = result.driver;
      res.json({ ...result, driver: safeDriver });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Driver data repair: see what would change (Admin only, changes nothing)
  app.get('/api/drivers/repair/preview', canEdit, (req, res) => {
    try {
      const designation = typeof req.query.designation === 'string' ? req.query.designation : undefined;
      res.json({ success: true, ...planDriverRepair(designation) });
    } catch (err: any) {
      res.status(500).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Driver data repair: apply it (Admin only)
  app.post('/api/drivers/repair', canEdit, async (req, res) => {
    try {
      const designation = typeof req.body?.designation === 'string' ? req.body.designation : undefined;
      const operator = tryGetAuthUser(req)?.name || 'Admin';
      res.json({ success: true, ...(await applyDriverRepair(designation, operator)) });
    } catch (err: any) {
      res.status(statusOf(err)).json({ success: false, message: err.message, error: err.message });
    }
  });

  // Bulk import drivers (Admin only)
  app.post('/api/drivers/bulk', requirePermission('bulk'), async (req, res) => {
    try {
      const { drivers } = req.body;
      if (!Array.isArray(drivers) || drivers.length === 0) {
        return res.status(400).json({ success: false, message: 'Invalid drivers array' });
      }
      const result = await bulkImportDrivers(drivers);
      res.json({ success: true, ...result, message: `Successfully updated ${result.updated} and added ${result.added} drivers.` });
    } catch (err: any) {
      res.status(statusOf(err)).json({ success: false, message: err.message, error: err.message });
    }
  });
}
