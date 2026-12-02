/**
 * Email reports: the daily "who did not do an inspection" report per depot.
 *
 * - Settings, per-day run state and the send log live in data/email_reports.json.
 * - Mail is sent through SMTP configured in .env (MAIL_HOST, MAIL_USER, MAIL_PASSWORD ...);
 *   the password is never stored in the web app or in git.
 * - A scheduler checks once a minute (Malaysia time). A schedule runs at most once a day.
 *   Recipients whose mail failed are retried (every 10 minutes, at most 4 tries) and nobody
 *   who already got the mail gets it twice. If the server was off at the set time the
 *   report goes out when it is back (the same day); a freshly installed or just-edited
 *   schedule never sends retroactively.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
import * as XLSX from 'xlsx';
import { getUninspectedDriversReport, getLatestInspectionDateIndex, getDrivers, isStartupSyncFinished } from './storage';
import { getDepots } from './operationsService';
import { getRbacUsers, normalizeStaffEmail } from './rbacService';
import { getDriverDepots, parseAssignedDepots } from '../src/types';

const DATA_DIR = path.join(process.cwd(), 'data');
const STORE_FILE = path.join(DATA_DIR, 'email_reports.json');
const LOG_LIMIT = 500;
const MAX_ATTEMPTS = 4;
const RETRY_AFTER_MS = 10 * 60_000;
const UNASSIGNED = 'NO DEPOT';

// ---------------------------------------------------------------- types

export type ReportAttachment = 'xlsx' | 'csv' | 'none';
export type ScheduleFrequency = 'daily' | 'weekly' | 'monthly';

export interface EmailSchedule {
  id: string;
  name: string;
  enabled: boolean;
  reportType: 'missing_inspection';
  /** HH:MM, Malaysia time */
  time: string;
  frequency: ScheduleFrequency;
  /** weekly: 0 = Sunday ... 6 = Saturday */
  weekday: number;
  /** monthly: 1 - 28 */
  monthDay: number;
  /** Which day the report is about */
  dataDay: 'yesterday' | 'today';
  includeBodyTable: boolean;
  attachment: ReportAttachment;
  /** Also send when every driver inspected ("All completed") */
  sendWhenAllDone: boolean;
  /** {date} {depots} {missing} {total} are replaced */
  subject: string;
  /** People without a staff login: depots 'ALL' or 'BL,KL' */
  extraRecipients: { email: string; depots: string }[];
}

export interface EmailReportSettings {
  schedules: EmailSchedule[];
  /** Days that count as working days (0 = Sunday ... 6 = Saturday) */
  workDays: number[];
  /** Days with no inspection expected (public holidays) */
  holidays: { date: string; name: string }[];
}

export interface EmailSendLog {
  id: string;
  at: string;
  scheduleId: string;
  scheduleName: string;
  reportDate: string;
  trigger: 'schedule' | 'manual' | 'test';
  to: string;
  depots: string;
  status: 'sent' | 'failed' | 'skipped';
  detail: string;
}

/** What happened on one calendar day for a schedule */
export interface RunState {
  date: string;
  /** Recipients already handled (sent or deliberately skipped): never mailed twice */
  sent: string[];
  attempts: number;
  lastAttemptAt: string;
  done: boolean;
  note?: string;
}

interface StoreState {
  settings: EmailReportSettings;
  runs: Record<string, RunState>;
  /** Malaysia date on which "mail is not set up" was last written to the log */
  mailWarnDate: string;
  log: EmailSendLog[];
}

export class EmailReportError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

// ---------------------------------------------------------------- defaults & store

export const DEFAULT_SUBJECT = '[Missing Inspection] {date} — {depots}: {missing} not done';

function defaultSchedule(): EmailSchedule {
  return {
    id: 'daily_missing_inspection',
    name: 'Daily missing inspection',
    enabled: true,
    reportType: 'missing_inspection',
    time: '07:00',
    frequency: 'daily',
    weekday: 1,
    monthDay: 1,
    dataDay: 'yesterday',
    includeBodyTable: true,
    attachment: 'xlsx',
    sendWhenAllDone: true,
    subject: DEFAULT_SUBJECT,
    extraRecipients: [],
  };
}

export function defaultEmailSettings(): EmailReportSettings {
  return { schedules: [defaultSchedule()], workDays: [1, 2, 3, 4, 5, 6], holidays: [] };
}

let state: StoreState = { settings: defaultEmailSettings(), runs: {}, mailWarnDate: '', log: [] };

function persist() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${STORE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmp, STORE_FILE);
}

function load() {
  try {
    if (!fs.existsSync(STORE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf-8'));
    const runs: Record<string, RunState> = {};
    for (const [id, r] of Object.entries<any>(raw?.runs && typeof raw.runs === 'object' ? raw.runs : {})) {
      if (!r || !/^\d{4}-\d{2}-\d{2}$/.test(String(r.date))) continue;
      runs[id] = {
        date: String(r.date),
        sent: Array.isArray(r.sent) ? r.sent.map(String) : [],
        attempts: Math.max(0, Math.trunc(Number(r.attempts) || 0)),
        lastAttemptAt: String(r.lastAttemptAt || ''),
        done: Boolean(r.done),
        ...(r.note ? { note: String(r.note).slice(0, 200) } : {}),
      };
    }
    state = {
      settings: normalizeEmailSettings(raw?.settings || defaultEmailSettings()),
      runs,
      mailWarnDate: String(raw?.mailWarnDate || ''),
      log: Array.isArray(raw?.log) ? raw.log.slice(0, LOG_LIMIT) : [],
    };
  } catch (err) {
    console.error('[Email Reports] Could not read email_reports.json, using defaults:', err);
  }
}

// ---------------------------------------------------------------- cleaning & validation

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

/** Copies known fields with types enforced; throws EmailReportError with a readable message. */
export function normalizeEmailSettings(input: any): EmailReportSettings {
  const schedules: EmailSchedule[] = (Array.isArray(input?.schedules) ? input.schedules : []).slice(0, 10).map((s: any, i: number) => {
    const time = str(s?.time, 5) || '07:00';
    if (!TIME_RE.test(time)) throw new EmailReportError(`Schedule ${i + 1}: the time must be HH:MM (24-hour).`);
    const frequency: ScheduleFrequency = s?.frequency === 'weekly' || s?.frequency === 'monthly' ? s.frequency : 'daily';
    const weekday = Math.trunc(Number(s?.weekday));
    const monthDay = Math.trunc(Number(s?.monthDay));
    const extras = (Array.isArray(s?.extraRecipients) ? s.extraRecipients : []).slice(0, 50).map((r: any) => {
      let email: string;
      try {
        email = normalizeStaffEmail(r?.email);
      } catch (err: any) {
        throw new EmailReportError(`Schedule ${i + 1}: ${err.message}.`);
      }
      const depots = parseAssignedDepots(str(r?.depots, 200));
      return { email, depots: depots.length ? depots.join(',') : 'ALL' };
    }).filter((r: { email: string }) => r.email);
    return {
      id: /^[a-z0-9_]{2,40}$/.test(String(s?.id || '')) ? String(s.id) : `schedule_${i + 1}`,
      name: str(s?.name, 80) || `Schedule ${i + 1}`,
      enabled: s?.enabled !== false,
      reportType: 'missing_inspection' as const,
      time,
      frequency,
      weekday: weekday >= 0 && weekday <= 6 ? weekday : 1,
      monthDay: monthDay >= 1 && monthDay <= 28 ? monthDay : 1,
      dataDay: s?.dataDay === 'today' ? ('today' as const) : ('yesterday' as const),
      includeBodyTable: s?.includeBodyTable !== false,
      attachment: s?.attachment === 'csv' || s?.attachment === 'none' ? s.attachment : ('xlsx' as const),
      sendWhenAllDone: s?.sendWhenAllDone !== false,
      subject: str(s?.subject, 200) || DEFAULT_SUBJECT,
      extraRecipients: extras,
    };
  });
  if (schedules.length === 0) throw new EmailReportError('There must be at least one schedule.');
  const ids = new Set<string>();
  for (const s of schedules) {
    if (ids.has(s.id)) s.id = `${s.id}_${ids.size + 1}`;
    ids.add(s.id);
  }
  const workDays = Array.from(
    new Set((Array.isArray(input?.workDays) ? input.workDays : []).map((d: any) => Math.trunc(Number(d))).filter((d: number) => d >= 0 && d <= 6))
  ).sort() as number[];
  if (workDays.length === 0) throw new EmailReportError('Choose at least one working day.');
  const holidays = (Array.isArray(input?.holidays) ? input.holidays : []).slice(0, 200).map((h: any) => {
    const date = str(h?.date, 10);
    if (!DATE_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
      throw new EmailReportError(`Holiday "${str(h?.name, 60) || date}": the date must be YYYY-MM-DD.`);
    }
    return { date, name: str(h?.name, 80) || 'Public holiday' };
  });
  holidays.sort((a: { date: string }, b: { date: string }) => a.date.localeCompare(b.date));
  return { schedules, workDays, holidays };
}

// ---------------------------------------------------------------- Malaysia time

const KL_PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kuala_Lumpur',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function malaysiaNow(now: Date = new Date()) {
  const p = Object.fromEntries(KL_PARTS.formatToParts(now).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, time: `${p.hour}:${p.minute}`, dayOfWeek: dayOfWeek(date), dayOfMonth: Number(p.day) };
}

export const dayOfWeek = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** null when the date is a working day, otherwise why not */
export function nonWorkingReason(date: string, settings: EmailReportSettings = state.settings): string | null {
  const holiday = settings.holidays.find((h) => h.date === date);
  if (holiday) return `Public holiday (${holiday.name})`;
  if (!settings.workDays.includes(dayOfWeek(date))) return `${WEEKDAY[dayOfWeek(date)]} is not a working day`;
  return null;
}

// ---------------------------------------------------------------- the report

export interface MissingDriverRow {
  depot: string;
  name: string;
  employeeId: string;
  loginId: string;
  designation: string;
  phone: string;
  /** The truck this driver inspected most recently (not necessarily on the report day) */
  lastVehicle: string;
  lastInspection: string;
}

export interface DepotReport {
  depot: string;
  depotName: string;
  totalDrivers: number;
  inspected: number;
  missing: MissingDriverRow[];
  rate: number;
}

export interface MissingInspectionReport {
  date: string;
  depots: DepotReport[];
  /** Every driver counted once, even when he covers several depots */
  totals: { drivers: number; inspected: number; missing: number; rate: number };
  /** Some driver (Senior / Executive SPV) appears under more than one depot */
  hasSharedDrivers: boolean;
}

interface FullDriver {
  key: string;
  depots: string[];
  missing: boolean;
  row: Omit<MissingDriverRow, 'depot'>;
}
interface FullReport {
  date: string;
  drivers: FullDriver[];
}

/** Every depot that has drivers or exists in Manage Route, Depo, Region */
export function getAllDepotCodes(): string[] {
  const codes = new Set<string>();
  try {
    getDepots().forEach((d: any) => {
      const c = String(d.code || d.id || '').trim().toUpperCase();
      if (c) codes.add(c);
    });
  } catch {}
  getDrivers({ status: 'A' }).forEach((d) => getDriverDepots(d).forEach((c) => codes.add(c)));
  return [...codes].sort();
}

function depotNameOf(code: string): string {
  try {
    const d: any = getDepots().find((x: any) => String(x.code || x.id || '').toUpperCase() === code);
    return (d?.name && String(d.name)) || code;
  } catch {
    return code;
  }
}

/**
 * One scan of the inspections for `date`: every active driver, with the depots he covers and
 * whether he did an inspection. Built once per run and sliced per recipient, because the scan
 * reads every stored inspection.
 */
export function buildFullReport(date: string): FullReport {
  const lastDate = getLatestInspectionDateIndex(date);
  const r = getUninspectedDriversReport({ dateFrom: date, dateTo: date, sortBy: 'name', sortOrder: 'asc' });
  return {
    date,
    drivers: r.drivers.map((d) => {
      const depots = String(d.depot || '').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);
      return {
        key: String(d.employeeId || d.loginId || d.name).toUpperCase(),
        depots: depots.length ? depots : [UNASSIGNED],
        missing: d.missedCount > 0,
        row: {
          name: d.name,
          employeeId: d.employeeId,
          loginId: d.loginId,
          designation: d.designation,
          phone: d.phone || '',
          lastVehicle: d.assignedVehicle || '',
          lastInspection: lastDate([d.employeeId, d.loginId, d.name]) || 'Never',
        },
      };
    }),
  };
}

/** The report for some depots (empty = every depot). Depots with no active driver are left out. */
export function sliceReport(full: FullReport, depots: string[] = []): MissingInspectionReport {
  const wanted = depots.length ? new Set(depots.map((d) => d.toUpperCase())) : null;
  const codes = new Set<string>();
  for (const d of full.drivers) for (const c of d.depots) if (!wanted || wanted.has(c)) codes.add(c);

  const depotReports: DepotReport[] = [...codes].sort().map((code) => {
    const inDepot = full.drivers.filter((d) => d.depots.includes(code));
    const missing = inDepot.filter((d) => d.missing).map((d) => ({ depot: code, ...d.row }));
    return {
      depot: code,
      depotName: depotNameOf(code),
      totalDrivers: inDepot.length,
      inspected: inDepot.length - missing.length,
      missing,
      rate: Math.round(((inDepot.length - missing.length) / inDepot.length) * 100),
    };
  });

  let drivers = 0;
  let missing = 0;
  let hasSharedDrivers = false;
  for (const d of full.drivers) {
    const inside = d.depots.filter((c) => codes.has(c));
    if (inside.length === 0) continue;
    drivers += 1;
    if (d.missing) missing += 1;
    if (inside.length > 1) hasSharedDrivers = true;
  }
  return {
    date: full.date,
    depots: depotReports,
    totals: { drivers, inspected: drivers - missing, missing, rate: drivers ? Math.round(((drivers - missing) / drivers) * 100) : 100 },
    hasSharedDrivers,
  };
}

export function buildMissingInspectionReport(date: string, depots: string[] = []): MissingInspectionReport {
  return sliceReport(buildFullReport(date), depots);
}

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const ddmmyyyy = (date: string) => date.split('-').reverse().join('/');

export function reportSubject(template: string, report: MissingInspectionReport): string {
  const codes = report.depots.map((d) => d.depot);
  const depots = codes.length === 0 ? 'No depots' : codes.length > 4 ? `${codes.length} depots` : codes.join(', ');
  return template
    .replace(/\{date\}/g, ddmmyyyy(report.date))
    .replace(/\{depots\}/g, depots)
    .replace(/\{missing\}/g, String(report.totals.missing))
    .replace(/\{total\}/g, String(report.totals.drivers));
}

/** Email body (inline styles only: email programs ignore <style>) */
export function reportHtml(report: MissingInspectionReport, opts: { includeTable: boolean; attachmentName?: string }): string {
  const th = 'style="text-align:left;padding:6px 8px;background:#f1f5f9;border:1px solid #e2e8f0;font-size:12px"';
  const td = 'style="padding:6px 8px;border:1px solid #e2e8f0;font-size:12px"';
  const parts: string[] = [];
  parts.push(`<div style="font-family:Segoe UI,Arial,sans-serif;color:#0f172a;max-width:900px">`);
  parts.push(`<h2 style="margin:0 0 4px;font-size:18px">Missing pre-trip inspection — ${esc(ddmmyyyy(report.date))} (${esc(WEEKDAY[dayOfWeek(report.date)])})</h2>`);
  if (report.totals.missing === 0) {
    parts.push(`<p style="margin:8px 0;padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;font-weight:bold">All completed ✓ 全部完成 — every driver did the inspection.</p>`);
  } else {
    parts.push(`<p style="margin:8px 0;color:#9f1239;font-weight:bold">${report.totals.missing} of ${report.totals.drivers} drivers did not do the inspection.</p>`);
  }
  if (opts.includeTable) {
    parts.push(`<table style="border-collapse:collapse;margin:8px 0 16px"><tr><th ${th}>Depot</th><th ${th}>Drivers</th><th ${th}>Inspected</th><th ${th}>Not done</th><th ${th}>Completed</th></tr>`);
    for (const d of report.depots) {
      const color = d.missing.length ? '#9f1239' : '#065f46';
      parts.push(
        `<tr><td ${td}><b>${esc(d.depot)}</b>${d.depotName !== d.depot ? ` ${esc(d.depotName)}` : ''}</td><td ${td}>${d.totalDrivers}</td><td ${td}>${d.inspected}</td>` +
          `<td ${td}><b style="color:${color}">${d.missing.length}</b></td><td ${td}>${d.missing.length ? `${d.rate}%` : 'All completed ✓'}</td></tr>`
      );
    }
    if (report.depots.length > 1) {
      parts.push(
        `<tr><td ${td}><b>Total</b></td><td ${td}><b>${report.totals.drivers}</b></td><td ${td}><b>${report.totals.inspected}</b></td>` +
          `<td ${td}><b>${report.totals.missing}</b></td><td ${td}><b>${report.totals.rate}%</b></td></tr>`
      );
    }
    parts.push(`</table>`);
    for (const d of report.depots.filter((x) => x.missing.length)) {
      parts.push(`<h3 style="margin:12px 0 4px;font-size:14px">${esc(d.depot)} — not done (${d.missing.length})</h3>`);
      parts.push(`<table style="border-collapse:collapse"><tr><th ${th}>Name</th><th ${th}>Employee ID</th><th ${th}>Designation</th><th ${th}>Phone</th><th ${th}>Last vehicle</th><th ${th}>Last inspection</th></tr>`);
      for (const m of d.missing) {
        parts.push(
          `<tr><td ${td}>${esc(m.name)}</td><td ${td}>${esc(m.employeeId)}</td><td ${td}>${esc(m.designation)}</td><td ${td}>${esc(m.phone)}</td><td ${td}>${esc(m.lastVehicle)}</td>` +
            `<td ${td}>${esc(m.lastInspection === 'Never' ? 'Never' : ddmmyyyy(m.lastInspection))}</td></tr>`
        );
      }
      parts.push(`</table>`);
    }
  }
  if (report.hasSharedDrivers) {
    parts.push(`<p style="font-size:11px;color:#475569;margin-top:10px">Drivers who cover several depots (Senior / Executive SPV) are listed under each of their depots but counted once in the total.</p>`);
  }
  if (opts.attachmentName) parts.push(`<p style="font-size:12px;color:#475569">Attached: ${esc(opts.attachmentName)}</p>`);
  parts.push(`<p style="font-size:11px;color:#94a3b8;margin-top:16px">Sent automatically by the Fleet Pre-Trip Inspection System. Only working days are reported: Sundays and public holidays are not.</p></div>`);
  return parts.join('');
}

/** A cell that Excel would run as a formula (= @, or +/- not followed by a digit) is stored as text */
const csvSafe = (v: unknown) => {
  const s = String(v ?? '');
  return /^[=@]/.test(s) || /^[+-](?![\d\s])/.test(s) ? `'${s}` : s;
};

function missingRows(report: MissingInspectionReport, safe: (v: unknown) => string = (v) => String(v ?? '')) {
  return report.depots.flatMap((d) =>
    d.missing.map((m) => ({
      Date: ddmmyyyy(report.date),
      Depot: m.depot,
      Name: safe(m.name),
      'Employee ID': safe(m.employeeId),
      'Login ID': safe(m.loginId),
      Designation: safe(m.designation),
      Phone: safe(m.phone),
      'Last vehicle': safe(m.lastVehicle),
      'Last inspection': m.lastInspection === 'Never' ? 'Never' : ddmmyyyy(m.lastInspection),
    }))
  );
}

export function reportFile(report: MissingInspectionReport, format: 'xlsx' | 'csv'): { filename: string; content: Buffer; contentType: string } {
  const depots = report.depots.map((d) => d.depot.replace(/[^A-Z0-9_-]/gi, '')).join('-') || 'ALL';
  const base = `missing_inspection_${depots.length > 40 ? 'ALL' : depots}_${report.date}`;
  if (format === 'csv') {
    const rows = missingRows(report, csvSafe);
    const sheet = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Date: ddmmyyyy(report.date), Depot: '', Name: 'All completed' }]);
    return { filename: `${base}.csv`, content: Buffer.from('﻿' + XLSX.utils.sheet_to_csv(sheet), 'utf-8'), contentType: 'text/csv' };
  }
  const rows = missingRows(report);
  const summary: Record<string, unknown>[] = report.depots.map((d) => ({
    Date: ddmmyyyy(report.date),
    Depot: d.depot,
    'Depot name': d.depotName,
    Drivers: d.totalDrivers,
    Inspected: d.inspected,
    'Not done': d.missing.length,
    'Completed %': d.rate,
  }));
  if (report.depots.length > 1) {
    summary.push({
      Date: ddmmyyyy(report.date),
      Depot: 'TOTAL',
      'Depot name': 'Each driver counted once',
      Drivers: report.totals.drivers,
      Inspected: report.totals.inspected,
      'Not done': report.totals.missing,
      'Completed %': report.totals.rate,
    });
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(summary), 'Summary');
  XLSX.utils.book_append_sheet(
    book,
    XLSX.utils.json_to_sheet(rows.length ? rows : [{ Date: ddmmyyyy(report.date), Depot: '', Name: 'All completed ✓' }]),
    'Not done'
  );
  return {
    filename: `${base}.xlsx`,
    content: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}

// ---------------------------------------------------------------- recipients

export interface Recipient {
  email: string;
  /** [] = every depot */
  depots: string[];
  source: string;
}

/** Staff with the toggle on (their assigned depots) + the schedule's extra addresses, one entry per email */
export function resolveRecipients(schedule: EmailSchedule): Recipient[] {
  const byEmail = new Map<string, Recipient>();
  const add = (email: string, depots: string[], source: string) => {
    const key = email.toLowerCase();
    const prev = byEmail.get(key);
    if (!prev) return byEmail.set(key, { email: key, depots, source });
    // ALL wins; otherwise combine the depots
    prev.depots = prev.depots.length === 0 || depots.length === 0 ? [] : [...new Set([...prev.depots, ...depots])].sort();
    prev.source = `${prev.source}, ${source}`;
  };
  for (const u of getRbacUsers()) {
    if (u.active && u.receiveReports && u.email) add(u.email, parseAssignedDepots(u.assignedDepot), `staff @${u.username}`);
  }
  for (const r of schedule.extraRecipients) add(r.email, parseAssignedDepots(r.depots), 'extra address');
  return [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
}

// ---------------------------------------------------------------- mail transport

export function getMailStatus() {
  const host = (process.env.MAIL_HOST || '').trim();
  const user = (process.env.MAIL_USER || '').trim();
  const from = (process.env.MAIL_FROM || user).trim();
  return {
    configured: host === 'json' || Boolean(host && from),
    /** MAIL_HOST=json: messages are built and logged but never leave the server */
    testMode: host === 'json',
    host,
    port: Number(process.env.MAIL_PORT || 587),
    from,
    user,
    hasPassword: Boolean(process.env.MAIL_PASSWORD),
  };
}

let transporter: nodemailer.Transporter | null = null;
let transporterKey = '';

function getTransporter(): nodemailer.Transporter {
  const s = getMailStatus();
  if (!s.configured) {
    throw new EmailReportError('Email is not set up on the server yet (MAIL_HOST / MAIL_USER / MAIL_PASSWORD in .env).', 503);
  }
  const key = `${s.host}|${s.port}|${s.user}|${process.env.MAIL_SECURE}`;
  if (transporter && key === transporterKey) return transporter;
  transporter = s.testMode
    ? nodemailer.createTransport({ jsonTransport: true })
    : nodemailer.createTransport({
        host: s.host,
        port: s.port,
        secure: (process.env.MAIL_SECURE || '').trim().toLowerCase() === 'true' || s.port === 465,
        auth: s.user ? { user: s.user, pass: process.env.MAIL_PASSWORD || '' } : undefined,
        connectionTimeout: 20_000,
        greetingTimeout: 20_000,
        socketTimeout: 60_000,
      });
  transporterKey = key;
  return transporter;
}

interface MailMessage {
  to: string;
  subject: string;
  html: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

let senderOverride: ((message: MailMessage) => Promise<string>) | null = null;
/** Tests only: replaces the real mail sender */
export function setMailSenderForTests(fn: ((message: MailMessage) => Promise<string>) | null) {
  senderOverride = fn;
}

async function sendMail(message: MailMessage): Promise<string> {
  if (senderOverride) return senderOverride(message);
  const s = getMailStatus();
  const name = (process.env.MAIL_FROM_NAME || 'Fleet Inspection System').replace(/["\r\n]/g, '');
  const info = await getTransporter().sendMail({ from: `"${name}" <${s.from || 'noreply@localhost'}>`, ...message });
  return info.messageId || 'sent';
}

// ---------------------------------------------------------------- sending

function addLog(entry: Omit<EmailSendLog, 'id' | 'at'>): EmailSendLog {
  const full: EmailSendLog = { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), ...entry };
  state.log = [full, ...state.log].slice(0, LOG_LIMIT);
  return full;
}

export function getScheduleReportDate(schedule: EmailSchedule, today: string = malaysiaNow().date): string {
  return schedule.dataDay === 'today' ? today : addDays(today, -1);
}

/**
 * Builds and sends one schedule's report to every recipient (or only `onlyTo`).
 * Non-working days are logged as skipped, never sent. `alreadyDone` recipients are left out
 * (a retry must not mail anybody twice) and `onDone` is told about each one handled.
 */
export async function runSchedule(
  schedule: EmailSchedule,
  opts: {
    reportDate: string;
    trigger: 'schedule' | 'manual';
    onlyTo?: string;
    ignoreNonWorkingDay?: boolean;
    alreadyDone?: Set<string>;
    onDone?: (email: string) => void;
  }
): Promise<EmailSendLog[]> {
  const results: EmailSendLog[] = [];
  const base = { scheduleId: schedule.id, scheduleName: schedule.name, reportDate: opts.reportDate, trigger: opts.trigger };
  const reason = nonWorkingReason(opts.reportDate);
  if (reason && !opts.ignoreNonWorkingDay) {
    results.push(addLog({ ...base, to: '-', depots: '-', status: 'skipped', detail: `${reason}: no report` }));
    persist();
    return results;
  }
  let recipients = resolveRecipients(schedule);
  if (opts.onlyTo) {
    const only = normalizeStaffEmail(opts.onlyTo);
    const match = recipients.find((r) => r.email === only);
    recipients = [{ email: only, depots: match ? match.depots : [], source: 'manual' }];
  }
  if (recipients.length === 0) {
    results.push(addLog({ ...base, to: '-', depots: '-', status: 'skipped', detail: 'Nobody receives this report yet (turn on "Email daily reports" in User Management)' }));
    persist();
    return results;
  }
  let full: FullReport | null = null;
  for (const r of recipients) {
    if (opts.alreadyDone?.has(r.email)) continue;
    const depotLabel = r.depots.length ? r.depots.join(',') : 'ALL';
    try {
      full = full || buildFullReport(opts.reportDate);
      const report = sliceReport(full, r.depots);
      if (report.depots.length === 0) {
        results.push(addLog({ ...base, to: r.email, depots: depotLabel, status: 'skipped', detail: 'No active drivers in these depots' }));
        opts.onDone?.(r.email);
        continue;
      }
      if (report.totals.missing === 0 && !schedule.sendWhenAllDone) {
        results.push(addLog({ ...base, to: r.email, depots: depotLabel, status: 'skipped', detail: 'All completed and "send when all done" is off' }));
        opts.onDone?.(r.email);
        continue;
      }
      const file = schedule.attachment === 'none' ? undefined : reportFile(report, schedule.attachment);
      const messageId = await sendMail({
        to: r.email,
        subject: reportSubject(schedule.subject, report),
        html: reportHtml(report, { includeTable: schedule.includeBodyTable, attachmentName: file?.filename }),
        attachments: file ? [file] : undefined,
      });
      results.push(
        addLog({ ...base, to: r.email, depots: depotLabel, status: 'sent', detail: `${report.totals.missing} not done of ${report.totals.drivers} (${messageId})` })
      );
      opts.onDone?.(r.email);
    } catch (err: any) {
      results.push(addLog({ ...base, to: r.email, depots: depotLabel, status: 'failed', detail: String(err?.message || err).slice(0, 300) }));
    }
    persist();
  }
  persist();
  return results;
}

export async function sendTestEmail(to: string): Promise<EmailSendLog> {
  const email = normalizeStaffEmail(to);
  if (!email) throw new EmailReportError('Enter an email address.');
  const base = { scheduleId: '-', scheduleName: 'Test email', reportDate: malaysiaNow().date, trigger: 'test' as const, to: email, depots: '-' };
  try {
    const id = await sendMail({
      to: email,
      subject: 'Fleet Inspection System — test email',
      html: '<p style="font-family:Arial,sans-serif">This is a test from the Fleet Pre-Trip Inspection System. If you can read this, the daily reports can be emailed.</p>',
    });
    const entry = addLog({ ...base, status: 'sent', detail: id });
    persist();
    return entry;
  } catch (err: any) {
    const entry = addLog({ ...base, status: 'failed', detail: String(err?.message || err).slice(0, 300) });
    persist();
    return entry;
  }
}

// ---------------------------------------------------------------- scheduler

export function isDueToday(s: EmailSchedule, now: ReturnType<typeof malaysiaNow>): boolean {
  if (!s.enabled) return false;
  if (s.frequency === 'weekly' && now.dayOfWeek !== s.weekday) return false;
  if (s.frequency === 'monthly' && now.dayOfMonth !== s.monthDay) return false;
  return now.time >= s.time;
}

let ticking = false;

/** One scheduler pass. Exported for tests. */
export async function runDueSchedules(now: Date = new Date()): Promise<void> {
  if (ticking) return;
  // Wait for the start-up sync with SQL Server: the report must not be built from half-loaded data
  if (!isStartupSyncFinished()) return;
  ticking = true;
  try {
    const kl = malaysiaNow(now);
    for (const s of state.settings.schedules) {
      if (!isDueToday(s, kl)) continue;
      let run = state.runs[s.id];
      if (!run || run.date !== kl.date) {
        run = state.runs[s.id] = { date: kl.date, sent: [], attempts: 0, lastAttemptAt: '', done: false };
      }
      if (run.done) continue;
      if (run.attempts > 0 && now.getTime() - Date.parse(run.lastAttemptAt) < RETRY_AFTER_MS) continue;

      if (!getMailStatus().configured) {
        // Not marked as done: once the mail settings are added (and the server restarted), the same
        // day's report still goes out. Only written to the log once a day.
        if (state.mailWarnDate !== kl.date) {
          state.mailWarnDate = kl.date;
          addLog({
            scheduleId: s.id, scheduleName: s.name, reportDate: getScheduleReportDate(s, kl.date), trigger: 'schedule',
            to: '-', depots: '-', status: 'failed', detail: 'Email is not set up on the server (MAIL_HOST / MAIL_USER / MAIL_PASSWORD in .env): nothing sent',
          });
        }
        persist();
        continue;
      }

      // Counted and saved before sending, so a crash can never lead to endless repeats
      run.attempts += 1;
      run.lastAttemptAt = now.toISOString();
      persist();
      const results = await runSchedule(s, {
        reportDate: getScheduleReportDate(s, kl.date),
        trigger: 'schedule',
        alreadyDone: new Set(run.sent),
        onDone: (email) => {
          if (!run!.sent.includes(email)) run!.sent.push(email);
          persist();
        },
      });
      const failed = results.filter((r) => r.status === 'failed').length;
      if (failed === 0) {
        run.done = true;
      } else if (run.attempts >= MAX_ATTEMPTS) {
        run.done = true;
        run.note = `${failed} email(s) could not be sent after ${run.attempts} tries`;
        addLog({
          scheduleId: s.id, scheduleName: s.name, reportDate: getScheduleReportDate(s, kl.date), trigger: 'schedule',
          to: '-', depots: '-', status: 'failed', detail: `Gave up after ${run.attempts} tries (${failed} not sent). Use "Send now" after fixing the mail settings.`,
        });
      }
      persist();
    }
  } catch (err) {
    console.error('[Email Reports] Scheduler error:', err);
  } finally {
    ticking = false;
  }
}

/**
 * Loads the saved state. On the very first start nothing is sent for a time that has already
 * passed today: reports begin at the next scheduled time, for everybody at once.
 */
export function loadEmailReportState(now: Date = new Date()) {
  const existed = fs.existsSync(STORE_FILE);
  load();
  if (existed) return;
  const kl = malaysiaNow(now);
  for (const s of state.settings.schedules) {
    if (isDueToday(s, kl)) {
      state.runs[s.id] = { date: kl.date, sent: [], attempts: 0, lastAttemptAt: '', done: true, note: 'First start: reports begin at the next scheduled time' };
    }
  }
  persist();
}

export function initEmailReports() {
  loadEmailReportState();
  if ((process.env.DISABLE_EMAIL_SCHEDULER || '').trim().toLowerCase() === 'true') {
    console.log('[Email Reports] Scheduler disabled (DISABLE_EMAIL_SCHEDULER=true).');
    return;
  }
  const timer = setInterval(() => void runDueSchedules(), 60_000);
  if (timer.unref) timer.unref();
  // First check after 2 minutes: gives the SQL Server sync time to finish (see isStartupSyncFinished)
  const first = setTimeout(() => void runDueSchedules(), 120_000);
  if (first.unref) first.unref();
  const mail = getMailStatus();
  console.log(`[Email Reports] Scheduler on. Mail ${mail.testMode ? 'in TEST mode (nothing is really sent)' : mail.configured ? `via ${mail.host}` : 'NOT set up (MAIL_HOST in .env)'}.`);
}

// ---------------------------------------------------------------- admin API helpers

export function getEmailReportState() {
  return {
    settings: state.settings,
    runs: state.runs,
    log: state.log.slice(0, 200),
    mail: getMailStatus(),
    recipients: Object.fromEntries(state.settings.schedules.map((s) => [s.id, resolveRecipients(s)])),
    depots: getAllDepotCodes(),
    now: malaysiaNow(),
  };
}

/** Same time, day and on/off = same schedule as far as "when does it run" goes */
const timingKey = (s: EmailSchedule) => [s.id, s.enabled, s.time, s.frequency, s.weekday, s.monthDay].join('|');

export function saveEmailReportSettings(input: unknown, now: Date = new Date()) {
  const next = normalizeEmailSettings(input);
  const kl = malaysiaNow(now);
  for (const s of next.schedules) {
    const old = state.settings.schedules.find((x) => x.id === s.id);
    const changed = !old || timingKey(old) !== timingKey(s);
    // A new or re-timed schedule whose time has already passed today starts tomorrow:
    // saving settings never causes a surprise email
    if (changed && isDueToday(s, kl) && state.runs[s.id]?.date !== kl.date) {
      state.runs[s.id] = { date: kl.date, sent: [], attempts: 0, lastAttemptAt: '', done: true, note: 'Changed after the send time: starts tomorrow' };
    }
  }
  state.settings = next;
  persist();
  return getEmailReportState();
}

export function getSchedule(id: string): EmailSchedule {
  const s = state.settings.schedules.find((x) => x.id === id);
  if (!s) throw new EmailReportError('Schedule not found.', 404);
  return s;
}
