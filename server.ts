import './server/threadPool'; // has to stay the first import
import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import {
  initStore,
  saveStoreSync,
  verifyAdminLogin,
  getAuditLogs,
  getFleetStats,
  savePhotoToDisk,
  getVehicleCsvTemplate,
  getDriverCsvTemplate,
  getInspectionCsvTemplate,
  getGoogleFormCsvTemplate,
  clearAllFleetData,
  clearAllVehicles,
  clearAllDrivers,
  purgeAllDemoData,
  getDemoStatus,
  getSettings,
  updateSettings,
  pruneOldInspections,
  getDatabaseStatus,
  getExecutiveAnalytics,
  seedHistoricalInspections,
} from './server/storage';
import { initBackupService } from './server/backupService';
import { logger } from './server/logger';
import { klDate } from './src/lib/klTime';
import { demoOnly } from './server/http/demoOnly';
import { clientIpOf } from './server/http/clientIp';
import { timeRequest } from './server/http/requestTiming';
import { registerUploads } from './server/http/uploads';
import { WebFiles } from './server/http/webFiles';
import { startPhotoInboxCleaning } from './server/photoInbox';
import { startPerfWatch } from './server/perfWatch';
import { requestContext } from './server/requestContext';

// Process resilience: catch unhandled exceptions to prevent container crash
process.on('uncaughtException', (err) => {
  logger.error('PROCESS', 'Uncaught Exception handled:', err);
});
process.on('unhandledRejection', (reason) => {
  logger.error('PROCESS', 'Unhandled Promise Rejection handled:', reason);
});

import {
  authRateLimiter,
  photoUploadLimiter,
  generalApiLimiter,
  tryGetAuthUser,
  requireAuth,
  requireAdmin,
  requireAnyPermission,
  requirePermission,
  requireSecurityPassword,
  signToken,
} from './server/http/security';
import { registerOperationsRoutes } from './server/routes/operations';
import { registerRbacRoutes } from './server/routes/rbac';
import { registerManualRoutes } from './server/routes/manual';
import { registerChecklistRoutes } from './server/routes/checklist';
import { registerEmailReportRoutes } from './server/routes/emailReports';
import { initEmailReports } from './server/emailReportService';
import { registerBackupRoutes } from './server/routes/backup';
import { getClientVersion } from './server/http/version';
import { registerVehicleRoutes } from './server/routes/vehicles';
import { registerDriverRoutes } from './server/routes/drivers';
import { registerInspectionRoutes } from './server/routes/inspections';
import { registerDailyCheckRoutes } from './server/routes/dailyCheck';
import { registerMaintenanceRoutes } from './server/routes/maintenance';
import { registerTruckStatusRoutes } from './server/routes/truckStatus';
import { registerPreviewRoutes } from './server/routes/preview';
import { registerTrackingRoutes } from './server/routes/tracking';
import { startTrackerServerFromEnv } from './server/tracker/trackerServer';


function getCompressionMiddleware(): express.RequestHandler | null {
  try {
    // Dynamic require so missing optional dependency never prevents server boot
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const comp = require('compression');
    return comp({
      level: 6,
      threshold: 1024,
      filter: (req: any, res: any) => {
        if (req.headers['x-no-compression']) return false;
        return comp.filter ? comp.filter(req, res) : true;
      },
    });
  } catch {
    console.log('[Server] Note: "compression" module not installed in local environment, running with standard HTTP streaming.');
    return null;
  }
}

/** A hosted preview (Vercel) runs the app as one function: no timers, no listening port, no Vite */
const SERVERLESS = process.env.FPTI_SERVERLESS === '1';

/** Builds the Express app with every API route. startServer() adds the web pages and the port. */
export async function buildApp() {
  // Windows QuickEdit auto-mitigation to prevent console click freeze
  if (process.platform === 'win32') {
    try {
      import('child_process').then(({ exec }) => {
        exec('reg add "HKCU\\Console" /v QuickEdit /t REG_DWORD /d 0 /f', () => {});
        exec('reg add "HKCU\\Console" /v InsertMode /t REG_DWORD /d 0 /f', () => {});
        exec('reg add "HKCU\\Console\\%SystemRoot%_System32_cmd.exe" /v QuickEdit /t REG_DWORD /d 0 /f', () => {});
      }).catch(() => {});
    } catch {}
  }

  // Initialize storage & automated rolling backup service
  initStore();
  if (!SERVERLESS) {
    initBackupService();
    // Daily missing-inspection emails (Malaysia time scheduler)
    initEmailReports();
    startPhotoInboxCleaning();
    startPerfWatch();
  }

  const app = express();

  // Security hardening: hide Express identity
  app.disable('x-powered-by');
  // Only trust X-Forwarded-For from a local reverse proxy / tunnel (e.g. ngrok); LAN clients cannot spoof it
  app.set('trust proxy', 'loopback');

  // Request logger middleware: logs every HTTP request with response time, IP, and status
  app.use((req, res, next) => {
    const timing = timeRequest(req, res);
    const clientIp = clientIpOf(req);
    const log = (status: number, extra?: string) => {
      // Skip logging static bundle files in dev to avoid noise
      if (/^\/(@vite|@fs|src\/|node_modules)/.test(req.url)) return;
      // Secrets in a link (QR code, download link) do not belong in the log
      const shownUrl = (req.originalUrl || req.url).replace(/([?&](?:token|qrToken|t|authToken)=)[^&]+/gi, '$1***');
      logger.http(req.method, shownUrl, status, timing(), clientIp, extra);
    };

    res.on('finish', () => log(res.statusCode));
    res.on('close', () => {
      // Someone who waited and then gave up; without this line the log would never show it
      if (!res.writableFinished && timing().total > 1000) log(499, 'the phone or browser closed the connection');
    });

    next();
  });

  // Request context: lets audit logs record the real client IP and the authenticated user
  app.use((req, res, next) => {
    const ctx: { ip: string; user?: { username: string; name: string; role: string } } = {
      ip: clientIpOf(req),
    };
    const payload = tryGetAuthUser(req);
    if (payload) ctx.user = { username: payload.sub, name: payload.name, role: payload.role };
    requestContext.run(ctx, next);
  });

  // Security HTTP Headers
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-XSS-Protection', '1; mode=block');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(self), microphone=()');
    if (req.url.startsWith('/api/')) {
      res.setHeader('Cache-Control', 'no-store');
    }
    next();
  });

  // Gzip / Deflate compression for all responses to minimize network transit & server load
  const compMiddleware = getCompressionMiddleware();
  if (compMiddleware) {
    app.use(compMiddleware);
  }

  // Apply general API limiter to all /api routes (before anything of the request is read)
  app.use('/api', generalApiLimiter);

  // JSON & URL-encoded payload parsers. The large limit is only for base64 photos and bulk
  // imports, and only for someone who is signed in; everybody else can send a small form.
  const jsonTiny = express.json({ limit: '100kb' });
  const jsonDefault = express.json({ limit: '10mb' });
  const jsonLarge = express.json({ limit: '100mb' });
  const LARGE_BODY_PATHS = /^\/api\/(inspections|upload-photo|vehicles\/bulk|drivers\/bulk|backup\/restore)(\/|\?|$)/;
  const LOGIN_PATHS = /^\/api\/(admin|drivers)\/login(\?|$)/;
  app.use((req, res, next) => {
    if (LOGIN_PATHS.test(req.url)) return jsonTiny(req, res, next);
    const isLarge = LARGE_BODY_PATHS.test(req.url);
    if (!tryGetAuthUser(req)) return isLarge ? requireAuth(req, res, next) : jsonTiny(req, res, next);
    return (isLarge ? jsonLarge : jsonDefault)(req, res, next);
  });
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));

  // Static sample-photos directory for official inspection guidelines
  const samplePhotosDir = path.join(process.cwd(), 'public', 'sample-photos');
  if (!fs.existsSync(samplePhotosDir)) {
    try {
      fs.mkdirSync(samplePhotosDir, { recursive: true });
    } catch {}
  }
  app.use(
    '/sample-photos',
    express.static(samplePhotosDir, {
      maxAge: '7d',
      etag: true,
      lastModified: true,
    })
  );
  // User manual screenshots (public/manual), shown in the User Manual tab
  app.use('/manual', express.static(path.join(process.cwd(), 'public', 'manual'), { maxAge: '1d', etag: true, fallthrough: false }));
  registerUploads(app);

  // --- API Endpoints ---

  // Health & Telemetry check endpoint
  // Build id of the deployed web app, so open browser tabs can notice a new deploy
  app.get('/api/version', (req, res) => {
    res.json({ version: getClientVersion() });
  });

  app.get('/api/health', (req, res) => {
    const basics = { status: 'ok', time: new Date().toISOString(), uptimeSeconds: Math.floor(process.uptime()) };
    if (tryGetAuthUser(req)?.role !== 'admin') return res.json(basics);
    const mem = process.memoryUsage();
    const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
    res.json({
      ...basics,
      nodeVersion: process.version,
      memoryMb: { rss: mb(mem.rss), heapTotal: mb(mem.heapTotal), heapUsed: mb(mem.heapUsed) },
    });
  });

  // Database Connection Status (MSSQL SSMS vs JSON)
  app.get('/api/database/status', requireAnyPermission('backup', 'logs'), (req, res) => {
    res.json(getDatabaseStatus());
  });

  // System Logs Viewer endpoint (in-memory circular buffer with level filtering)
  app.get('/api/system/logs', requirePermission('logs'), (req, res) => {
    try {
      const limit = parseInt(req.query.limit as string) || 150;
      const level = req.query.level as any;
      const logs = logger.getRecentLogs(limit, level);
      res.json({ success: true, count: logs.length, logs });
    } catch (err: any) {
      logger.error('SYSTEM_LOGS', 'Failed to retrieve system logs:', err);
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // System Logs File Download endpoint (foms.log or error.log)
  app.get('/api/system/logs/download', requirePermission('logs'), (req, res) => {
    try {
      const type = (req.query.type === 'error' ? 'error' : 'app') as 'app' | 'error';
      const filePath = logger.getLogFilePath(type);
      if (fs.existsSync(filePath)) {
        res.download(filePath, `foms_${type}_${klDate()}.log`);
      } else {
        res.status(404).send('Log file not found on server');
      }
    } catch (err: any) {
      logger.error('SYSTEM_LOGS', 'Failed to download log file:', err);
      res.status(500).send('Error downloading log file');
    }
  });

  // Admin Authentication (with brute-force protection & JWT token issuance)
  app.post('/api/admin/login', authRateLimiter, async (req, res) => {
    try {
      const { username, password } = req.body;
      if (!username || !password) {
        return res.status(400).json({ success: false, message: 'Username and password are required' });
      }
      const result = await verifyAdminLogin(String(username), String(password));
      if (!result.success || !result.admin) {
        return res.status(401).json(result);
      }
      const token = signToken({
        sub: result.admin.username,
        name: result.admin.name,
        role: 'admin',
      });
      res.json({ ...result, token });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  registerDailyCheckRoutes(app);

  // Fleet overview statistics with real-time completion filtering
  app.get('/api/stats', requireAdmin, (req, res) => {
    try {
      const { branch, date, route, category, truckCategory, tonnage } = req.query;
      const stats = getFleetStats({
        branch: branch as string,
        date: date as string,
        route: route as string,
        truckCategory: (truckCategory || category) as string,
        tonnage: tonnage as string,
      });
      res.json({ success: true, stats });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Executive Compliance & Fleet Analytics
  app.get('/api/analytics', requirePermission('analytics'), (req, res) => {
    try {
      const { timeframe, branch, truckCategory, dateFrom, dateTo } = req.query;
      const analytics = getExecutiveAnalytics({
        timeframe: timeframe as string,
        branch: branch as string,
        truckCategory: truckCategory as string,
        dateFrom: dateFrom as string,
        dateTo: dateTo as string,
      });
      res.json({ success: true, data: analytics });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Seed / Refresh demo historical inspection records for executive analytics
  app.post('/api/analytics/seed-demo', requirePermission('analytics'), demoOnly, (req, res) => {
    try {
      const daysBack = Number(req.body?.daysBack) || 30;
      const result = seedHistoricalInspections(daysBack);
      res.json({ success: true, message: `Successfully seeded ${result.seededCount} historical inspections for 30-day analytics.`, ...result });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  registerOperationsRoutes(app);
  registerRbacRoutes(app);
  registerManualRoutes(app);
  registerChecklistRoutes(app);
  registerEmailReportRoutes(app);

  registerVehicleRoutes(app);
  registerDriverRoutes(app);

  registerInspectionRoutes(app);
  registerMaintenanceRoutes(app);
  registerTruckStatusRoutes(app);
  registerTrackingRoutes(app);
  if (SERVERLESS) registerPreviewRoutes(app);
  else app.get('/api/preview/info', (_req, res) => { res.json({ success: true, preview: false }); });

  // Wipe entire fleet database (Admin & Master Password protected)
  app.post('/api/storage/clear-all', requirePermission('bulk'), requireSecurityPassword, async (req, res) => {
    try {
      const result = await clearAllFleetData();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Clear all vehicles (Admin & Master Password protected)
  app.post('/api/vehicles/clear-all', requirePermission('bulk'), requireSecurityPassword, async (req, res) => {
    try {
      const result = await clearAllVehicles();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Clear all drivers (Admin & Master Password protected)
  app.post('/api/drivers/clear-all', requirePermission('bulk'), requireSecurityPassword, async (req, res) => {
    try {
      const result = await clearAllDrivers();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Purge all demo seed data (Admin protected)
  app.post('/api/storage/purge-demo', requirePermission('analytics'), demoOnly, (req, res) => {
    try {
      const result = purgeAllDemoData();
      res.json(result);
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Get demo seed data status
  app.get('/api/storage/demo-status', requirePermission('analytics'), (req, res) => {
    try {
      const status = getDemoStatus();
      res.json({ success: true, ...status });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Upload Photo (Requires authentication, rate limiting & payload validation)
  app.post('/api/upload-photo', requireAuth, photoUploadLimiter, async (req, res) => {
    try {
      const { imageBase64, vehicleNo } = req.body;
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        return res.status(400).json({ success: false, message: 'Missing image data' });
      }
      // Security check: Payload limit 15MB
      if (imageBase64.length > 15 * 1024 * 1024) {
        return res.status(413).json({ success: false, message: 'Image payload exceeds 15MB size limit' });
      }
      // Security check: Verify image format prefix
      if (!imageBase64.startsWith('data:image/') && !imageBase64.startsWith('/9j/') && !imageBase64.startsWith('iVBORw')) {
        return res.status(400).json({ success: false, message: 'Invalid image format. Supported formats: JPEG, PNG, WEBP' });
      }
      // The server chooses the folder and the name
      const fileUrl = await savePhotoToDisk(imageBase64, { vehicleNo: String(vehicleNo || '') });
      res.json({ success: true, url: fileUrl });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Reverse Geocoding API (OpenStreetMap Nominatim with in-memory caching)
  const reverseGeoCache = new Map<string, string>();
  app.get('/api/reverse-geocode', requireAuth, async (req, res) => {
    const lat = parseFloat(req.query.lat as string);
    const lng = parseFloat(req.query.lng as string);
    if (!(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) {
      return res.status(400).json({ success: false, message: 'Invalid lat/lng parameters' });
    }
    const key = `${lat.toFixed(4)},${lng.toFixed(4)}`;
    const known = reverseGeoCache.get(key);
    if (known) return res.json({ success: true, address: known });
    try {
      const answer = await fetch(
        `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1`,
        { headers: { 'User-Agent': 'FOMS-Fleet/1.0', 'Accept-Language': 'en, ms' }, signal: AbortSignal.timeout(1200) }
      );
      const data: any = answer.ok ? await answer.json() : {};
      const addr = data.address || {};
      const formatted = [
        addr.industrial || addr.commercial || addr.road || addr.building,
        addr.suburb || addr.neighbourhood || addr.city_district || addr.village,
        addr.city || addr.town || addr.district || addr.county,
        addr.state,
      ].filter(Boolean).join(', ') || data.display_name?.split(',').slice(0, 3).join(', ');
      if (formatted) {
        if (reverseGeoCache.size >= 5000) reverseGeoCache.clear();
        reverseGeoCache.set(key, formatted);
        return res.json({ success: true, address: formatted });
      }
    } catch { /* no internet, or too slow: the position itself is the answer (and is asked again next time) */ }
    res.json({ success: true, address: `GPS: ${lat.toFixed(4)}°N, ${lng.toFixed(4)}°E` });
  });

  // Settings: Public Base URL (Admin only)
  app.get('/api/settings/public-url', (req, res) => {
    try {
      const settings = getSettings();
      res.json({ success: true, publicBaseUrl: settings.publicBaseUrl || '' });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  app.post('/api/settings/public-url', requirePermission('qr'), requireSecurityPassword, (req, res) => {
    try {
      const { publicBaseUrl } = req.body;
      const updated = updateSettings({ publicBaseUrl });
      res.json({ success: true, settings: updated });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  registerBackupRoutes(app);

  // Manual maintenance trigger: prune active DB inspections older than X days (Admin only)
  app.post('/api/storage/prune-inspections', requirePermission('backup'), (req, res) => {
    try {
      const maxDays = Math.max(1, Math.floor(Number(req.body?.maxDays)) || 45);
      const result = pruneOldInspections(maxDays);
      res.json({
        success: true,
        prunedCount: result.prunedCount,
        remainingCount: result.remainingCount,
        message: `Pruned ${result.prunedCount} inspection records older than ${maxDays} days from active DB. Remaining in active DB: ${result.remainingCount}. Complete records remain preserved in 90-day C:\\ backups.`,
      });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Audit Logs (Admin only)
  app.get('/api/audit-logs', requirePermission('logs'), (req, res) => {
    try {
      const logs = getAuditLogs();
      res.json({ success: true, logs });
    } catch (err: any) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // Templates download
  app.get('/api/templates/vehicles.csv', (req, res) => {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="vehicle_bulk_template.csv"');
    res.send(getVehicleCsvTemplate());
  });

  app.get('/api/templates/drivers.csv', (req, res) => {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="driver_bulk_template.csv"');
    res.send(getDriverCsvTemplate());
  });

  app.get('/api/templates/inspections.csv', (req, res) => {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="inspection_bulk_template.csv"');
    res.send(getInspectionCsvTemplate());
  });

  app.get('/api/templates/google-form.csv', (req, res) => {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="google_form_response_template.csv"');
    res.send(getGoogleFormCsvTemplate());
  });

  // Catch-all for undefined /api/* endpoints so they return clear JSON errors instead of HTML
  app.all('/api/*', (req, res) => {
    logger.warn('ROUTER', `404 Not Found for API endpoint: ${req.method} ${req.originalUrl || req.url}`);
    res.status(404).json({
      success: false,
      error: `API route not found: ${req.method} ${req.originalUrl || req.url}`,
    });
  });

  // Global Express Error Middleware: catches any uncaught errors in API handlers and logs them cleanly
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    const status = Number(err.status) || 500;
    // 4xx: the phone lost its connection while sending, or sent something too big. Not our error
    if (status < 500) logger.warn('EXPRESS', `${req.method} ${req.path}: ${err.message}`);
    else logger.error('EXPRESS', `Error in ${req.method} ${req.path}:`, err);
    if (res.headersSent) return next(err);
    res.status(status).json({
      success: false,
      error: err.message || 'Internal Server Error',
    });
  });

  return app;
}

/** Set to true by the production build (npm run build), so npm start never runs the Vite dev server */
declare const FOMS_BUILT: boolean | undefined;

async function startServer() {
  const app = await buildApp();
  const PORT = Number(process.env.PORT) || 3000;

  // --- Vite & Client Frontend Serving ---
  // The built server (npm start) always serves the built site. The Vite dev server is only for
  // `npm run dev`: it is slow, compiles on every request and shows the source code to anyone.
  if (process.env.NODE_ENV !== 'production' && typeof FOMS_BUILT === 'undefined') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    app.use('*', async (req, res, next) => {
      if (req.originalUrl.startsWith('/api')) {
        return next();
      }
      try {
        let template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(req.originalUrl, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e) {
        if (vite) vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  } else {
    const web = new WebFiles(path.join(process.cwd(), 'dist'));
    if (!(await web.load())) logger.error('WEB', 'The web page has not been built. Run "npm run build".');
    web.watch();
    app.use(web.handler);
    // Everything else that may be downloaded is in public/. The build folder itself is never
    // opened up: it also holds the built server.
    app.use(express.static(path.join(process.cwd(), 'public'), { index: false, maxAge: '1d' }));
    // Browsers ask for this one by themselves, whatever the page says
    app.get('/favicon.ico', (_req, res) => { res.setHeader('Cache-Control', 'public, max-age=604800'); res.status(204).end(); });
    app.get(/^\/server\.cjs/i, (_req, res) => { res.status(404).end(); });
    app.get('*', web.page);
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] Fleet Pre-Trip Inspection System running on http://0.0.0.0:${PORT}`);
  });

  // Node closes idle keep-alive connections after 5s by default. When the server is busy a
  // phone can reuse a connection at the exact moment it is closed and get a connection reset.
  // A longer idle timeout (headersTimeout must stay above it) avoids that race.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  // If the port is already taken another instance is running. Exit instead of lingering as a
  // zombie: it would otherwise keep its backup timers and write to the same data files.
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      logger.error('PROCESS', `Port ${PORT} is already in use (another instance running?). Exiting.`);
      process.exit(1);
    }
    logger.error('PROCESS', 'HTTP server error:', err);
  });

  // GPS trackers (Teltonika) connect straight to us on their own TCP port; off unless TRACKER_PORT is set
  const trackerServer = await startTrackerServerFromEnv();

  const gracefulShutdown = (signal: string) => {
    console.log(`[Server] ${signal} received. Synchronously flushing data store to disk and shutting down gracefully...`);
    try {
      saveStoreSync();
    } catch (saveErr) {
      console.error('[Server Shutdown Flush Error]', saveErr);
    }
    trackerServer?.close();
    server.close(() => {
      console.log('[Server] HTTP server closed cleanly.');
      process.exit(0);
    });
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('beforeExit', () => {
    try {
      saveStoreSync();
    } catch {}
  });
}

if (!SERVERLESS) {
  startServer().catch(err => {
    console.error('Fatal Server Boot Error:', err);
  });
}
