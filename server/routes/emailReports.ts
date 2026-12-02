import express from 'express';
import { addAuditLog } from '../storage';
import { requirePermission } from '../http/security';
import {
  EmailReportError,
  deleteTemplate,
  exportReport,
  getEmailReportState,
  getSchedule,
  previewTemplate,
  runSchedule,
  saveEmailReportSettings,
  saveTemplate,
  sendTestEmail,
} from '../emailReportService';
import { normalizePeriod } from '../../src/lib/emailTemplateModel';

const who = (req: express.Request) => {
  const s = (req as any).staff;
  return `${s.username} (${s.name})`;
};

function fail(res: express.Response, err: any) {
  const status = err instanceof EmailReportError ? err.status : 500;
  res.status(status).json({ success: false, error: err?.message || 'Unexpected error' });
}

const canManage = requirePermission('email_reports');

export function registerEmailReportRoutes(app: express.Express) {
  app.get('/api/email-reports', canManage, (req, res) => {
    try {
      res.json({ success: true, ...getEmailReportState() });
    } catch (err) {
      fail(res, err);
    }
  });

  app.put('/api/email-reports/settings', canManage, (req, res) => {
    try {
      const result = saveEmailReportSettings(req.body?.settings);
      addAuditLog({
        eventType: 'EMAIL_REPORT_SETTINGS_SAVED',
        operator: who(req),
        ip: req.ip || '',
        details: `Email report settings saved (${result.settings.schedules.length} report(s), ${result.settings.holidays.length} holiday(s)).`,
        severity: 'info',
      });
      res.json({ success: true, ...result });
    } catch (err) {
      fail(res, err);
    }
  });

  // Create or change one of the custom templates (the built-in ones cannot be changed)
  app.post('/api/email-reports/templates', canManage, (req, res) => {
    try {
      const template = saveTemplate(req.body?.template);
      addAuditLog({
        eventType: 'EMAIL_TEMPLATE_SAVED',
        operator: who(req),
        ip: req.ip || '',
        details: `Email template "${template.name}" saved (${template.blocks.length} blocks).`,
        severity: 'info',
      });
      res.json({ success: true, template, ...getEmailReportState() });
    } catch (err) {
      fail(res, err);
    }
  });

  app.delete('/api/email-reports/templates/:id', canManage, (req, res) => {
    try {
      deleteTemplate(String(req.params.id));
      addAuditLog({
        eventType: 'EMAIL_TEMPLATE_DELETED',
        operator: who(req),
        ip: req.ip || '',
        details: `Email template ${req.params.id} deleted.`,
        severity: 'warning',
      });
      res.json({ success: true, ...getEmailReportState() });
    } catch (err) {
      fail(res, err);
    }
  });

  // The email as one person would get it, from a template that may not be saved yet (no email is sent)
  app.post('/api/email-reports/preview', canManage, (req, res) => {
    try {
      res.json({
        success: true,
        ...previewTemplate({
          template: req.body?.template,
          scope: req.body?.scope,
          period: req.body?.period,
          username: req.body?.username ? String(req.body.username) : undefined,
          subject: req.body?.subject ? String(req.body.subject) : undefined,
        }),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  // The Excel / CSV file of a report
  app.post('/api/email-reports/export', canManage, (req, res) => {
    try {
      const file = exportReport({
        scheduleId: req.body?.scheduleId ? String(req.body.scheduleId) : undefined,
        template: req.body?.template,
        scope: req.body?.scope,
        period: req.body?.period,
        username: req.body?.username ? String(req.body.username) : undefined,
        format: req.body?.format === 'csv' ? 'csv' : 'xlsx',
      });
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.send(file.content);
    } catch (err) {
      fail(res, err);
    }
  });

  // A test email goes to a staff member who has an email address, never to a typed address
  app.post('/api/email-reports/test', canManage, async (req, res) => {
    try {
      const entry = await sendTestEmail(String(req.body?.username || ''));
      addAuditLog({
        eventType: 'EMAIL_TEST_SENT',
        operator: who(req),
        ip: req.ip || '',
        details: `Test email to ${entry.to}: ${entry.status}${entry.status === 'failed' ? ` (${entry.detail})` : ''}.`,
        severity: entry.status === 'sent' ? 'info' : 'warning',
      });
      res.json({ success: entry.status === 'sent', entry, error: entry.status === 'sent' ? undefined : entry.detail });
    } catch (err) {
      fail(res, err);
    }
  });

  // Send a report now: to everybody on its list, or only to one staff member
  app.post('/api/email-reports/send-now', canManage, async (req, res) => {
    try {
      const schedule = getSchedule(String(req.body?.scheduleId || ''));
      const period = req.body?.period ? normalizePeriod(req.body.period, true) : undefined;
      const results = await runSchedule(schedule, {
        period,
        trigger: 'manual',
        onlyUsername: req.body?.username ? String(req.body.username) : undefined,
        ignoreNonWorkingDay: true,
      });
      const sent = results.filter((r) => r.status === 'sent').length;
      addAuditLog({
        eventType: 'EMAIL_REPORT_SENT_MANUALLY',
        operator: who(req),
        ip: req.ip || '',
        details: `"${schedule.name}" sent by hand: ${sent} sent, ${results.length - sent} not sent.`,
        severity: 'info',
      });
      res.json({ success: true, results, ...getEmailReportState() });
    } catch (err) {
      fail(res, err);
    }
  });
}
