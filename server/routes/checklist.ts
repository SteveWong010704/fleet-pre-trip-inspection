import express from 'express';
import { addAuditLog } from '../storage';
import { requireAuth, requirePermission } from '../http/security';
import {
  ChecklistError,
  getPublishedChecklist,
  getChecklistAdminState,
  getChecklistVersion,
  saveChecklistDraft,
  discardChecklistDraft,
  restoreChecklistVersionToDraft,
  publishChecklistDraft,
  saveSamplePhoto,
  getMalaysiaToday,
} from '../checklistService';

const staffOf = (req: express.Request): { username: string; name: string } => (req as any).staff;
const who = (req: express.Request) => `${staffOf(req).username} (${staffOf(req).name})`;

function sendError(res: express.Response, err: any) {
  if (err instanceof ChecklistError) {
    return res.status(err.status).json({ success: false, error: err.message, details: err.details || [] });
  }
  return res.status(500).json({ success: false, error: err?.message || 'Unexpected error' });
}

const canView = requirePermission('checklist');
const canEdit = requirePermission('checklist', 'checklist_edit');
const canPublish = requirePermission('checklist', 'checklist_publish');

export function registerChecklistRoutes(app: express.Express) {
  // The published checklist plus today's Malaysia day (drivers and staff)
  app.get('/api/checklist/active', requireAuth, (req, res) => {
    const published = getPublishedChecklist();
    const today = getMalaysiaToday();
    res.json({
      success: true,
      version: published.version,
      config: published.config,
      today: { ...today, isWeeklyDay: today.dayOfWeek === published.config.weeklyDay },
    });
  });

  // Checklist Manager: draft, published version and history
  app.get('/api/checklist/admin', canView, (req, res) => {
    res.json({ success: true, ...getChecklistAdminState(), today: getMalaysiaToday() });
  });

  app.get('/api/checklist/versions/:version', canView, (req, res) => {
    const found = getChecklistVersion(Math.trunc(Number(req.params.version)));
    if (!found) return res.status(404).json({ success: false, error: 'Version not found' });
    res.json({ success: true, version: found });
  });

  app.put('/api/checklist/draft', canEdit, (req, res) => {
    try {
      const result = saveChecklistDraft(req.body?.config, req.body?.expectedRevision, who(req));
      addAuditLog({
        eventType: 'CHECKLIST_DRAFT_SAVED',
        operator: who(req),
        ip: req.ip || '',
        details: `Checklist draft saved (draft revision ${result.draftRevision}). Drivers are not affected until it is published.`,
        severity: 'info',
      });
      res.json({ success: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/checklist/draft/discard', canEdit, (req, res) => {
    try {
      const result = discardChecklistDraft(req.body?.expectedRevision, who(req));
      addAuditLog({
        eventType: 'CHECKLIST_DRAFT_DISCARDED',
        operator: who(req),
        ip: req.ip || '',
        details: `Checklist draft reset to the published version ${result.published.version}.`,
        severity: 'info',
      });
      res.json({ success: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/checklist/draft/restore', canEdit, (req, res) => {
    try {
      const version = Math.trunc(Number(req.body?.version));
      const result = restoreChecklistVersionToDraft(version, req.body?.expectedRevision, who(req));
      addAuditLog({
        eventType: 'CHECKLIST_VERSION_RESTORED',
        operator: who(req),
        ip: req.ip || '',
        details: `Checklist version ${version} copied into the draft (not published yet).`,
        severity: 'warning',
      });
      res.json({ success: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/checklist/publish', canPublish, (req, res) => {
    try {
      const result = publishChecklistDraft(req.body?.expectedRevision, who(req), req.body?.note);
      addAuditLog({
        eventType: 'CHECKLIST_PUBLISHED',
        operator: who(req),
        ip: req.ip || '',
        details: `Checklist version ${result.published.version} published to all drivers${result.published.note ? `: ${result.published.note}` : ''}.`,
        severity: 'warning',
      });
      res.json({ success: true, ...result });
    } catch (err) {
      sendError(res, err);
    }
  });

  app.post('/api/checklist/sample-photo', canEdit, (req, res) => {
    try {
      const saved = saveSamplePhoto(req.body?.dataUrl);
      addAuditLog({
        eventType: 'CHECKLIST_SAMPLE_PHOTO_UPLOADED',
        operator: who(req),
        ip: req.ip || '',
        details: `Sample photo uploaded: ${saved.url} (${Math.round(saved.bytes / 1024)} KB).`,
        severity: 'info',
      });
      res.json({ success: true, url: saved.url });
    } catch (err) {
      sendError(res, err);
    }
  });
}
