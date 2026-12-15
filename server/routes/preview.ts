import type { Express } from 'express';
import { requireAdmin } from '../http/security';

/** Vercel preview only (demo data). Never registered on the company server. */
export function registerPreviewRoutes(app: Express) {
  app.get('/api/preview/info', (_req, res) => { res.json({ success: true, preview: true }); });
  // The preview's entry (scripts/vercel/entry.ts) sees the header and starts again from the demo data
  app.post('/api/preview/reset', requireAdmin, (_req, res) => {
    res.setHeader('x-preview-reset', '1');
    res.json({ success: true });
  });
}
