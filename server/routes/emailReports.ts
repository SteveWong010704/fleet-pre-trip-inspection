import express from 'express';
import { addAuditLog } from '../storage';
import { requirePermission } from '../http/security';
import {
  EmailReportError,
  getEmailReportState,
  saveEmailReportSettings,
  sendTestEmail,
  runSchedule,
  getSchedule,
  buildMissingInspectionReport,
  reportHtml,
  reportFile,
  reportSubject,
  nonWorkingReason,
  malaysiaNow,
  addDays,
} from '../emailReportService';
import { parseAssignedDepots } from '../../src/types';

const who = (req: express.Request) => {
  const s = (req as any).staff;
  return `${s.username} (${s.name})`;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const reportDateOf = (value: unknown) => {
  const d = String(value || '').trim() || addDays(malaysiaNow().date, -1);
  if (!DATE_RE.test(d) || Number.isNaN(Date.parse(`${d}T00:00:00Z`))) throw new EmailReportError('The date must be YYYY-MM-DD.');
  return d;
};
function fail(res: express.Response, err: any) {
  const status = err instanceof EmailReportError ? err.status : /valid email/.test(String(err?.message)) ? 400 : 500;
  res.status(status).json({ success: false, error: err?.message || 'Unexpected error' });
}

const canManage = requirePermission('email_reports');

export function registerEmailReportRoutes(app: express.Express) {
  app.get('/api/email-reports', canManage, (req, res) => {
    res.json({ success: true, ...getEmailReportState() });
  });

  app.put('/api/email-reports/settings', canManage, (req, res) => {
    try {
      const result = saveEmailReportSettings(req.body?.settings);
      addAuditLog({
        eventType: 'EMAIL_REPORT_SETTINGS_SAVED',
        operator: who(req),
        ip: req.ip || '',
        details: `Email report settings saved (${result.settings.schedules.length} schedule(s), ${result.settings.holidays.length} holiday(s)).`,
        severity: 'info',
      });
      res.json({ success: true, ...result });
    } catch (err) {
      fail(res, err);
    }
  });

  // The report as the email would show it (no email is sent)
  app.post('/api/email-reports/preview', canManage, (req, res) => {
    try {
      const date = reportDateOf(req.body?.date);
      const depots = parseAssignedDepots(req.body?.depots);
      const schedule = req.body?.scheduleId ? getSchedule(String(req.body.scheduleId)) : null;
      const report = buildMissingInspectionReport(date, depots);
      res.json({
        success: true,
        report,
        nonWorkingReason: nonWorkingReason(date),
        subject: schedule ? reportSubject(schedule.subject, report) : '',
        html: reportHtml(report, { includeTable: schedule ? schedule.includeBodyTable : true }),
      });
    } catch (err) {
      fail(res, err);
    }
  });

  app.get('/api/email-reports/download', canManage, (req, res) => {
    try {
      const date = reportDateOf(req.query.date);
      const format = req.query.format === 'csv' ? 'csv' : 'xlsx';
      const file = reportFile(buildMissingInspectionReport(date, parseAssignedDepots(String(req.query.depots || ''))), format);
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
      res.send(file.content);
    } catch (err) {
      fail(res, err);
    }
  });

  app.post('/api/email-reports/test', canManage, async (req, res) => {
    try {
      const entry = await sendTestEmail(String(req.body?.to || ''));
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

  // Send a schedule's report now (to everyone, or only to one address)
  app.post('/api/email-reports/send-now', canManage, async (req, res) => {
    try {
      const schedule = getSchedule(String(req.body?.scheduleId || ''));
      const date = reportDateOf(req.body?.date);
      const results = await runSchedule(schedule, {
        reportDate: date,
        trigger: 'manual',
        onlyTo: req.body?.to ? String(req.body.to) : undefined,
        ignoreNonWorkingDay: Boolean(req.body?.ignoreNonWorkingDay),
      });
      const sent = results.filter((r) => r.status === 'sent').length;
      addAuditLog({
        eventType: 'EMAIL_REPORT_SENT_MANUALLY',
        operator: who(req),
        ip: req.ip || '',
        details: `"${schedule.name}" for ${date} sent by hand: ${sent} sent, ${results.length - sent} not sent.`,
        severity: 'info',
      });
      res.json({ success: true, results, ...getEmailReportState() });
    } catch (err) {
      fail(res, err);
    }
  });
}
