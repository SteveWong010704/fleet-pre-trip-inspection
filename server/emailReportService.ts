/**
 * Email reports: schedules, templates, recipients and sending.
 *
 * - Settings, custom templates, per-day run state and the send log live in data/email_reports.json.
 * - Mail is sent through SMTP configured in .env (MAIL_HOST, MAIL_USER, MAIL_PASSWORD ...);
 *   the password is never stored in the web app or in git.
 * - Recipients are always staff accounts (their email is kept in User Management): a schedule
 *   either mails everybody with the "Email daily reports" toggle on, or only the staff ticked in
 *   it. Each person only receives the depots assigned to him, whatever the template asks for.
 * - A scheduler checks once a minute (Malaysia time). A schedule runs at most once a day.
 *   Recipients whose mail failed are retried (every 10 minutes, at most 4 tries) and nobody who
 *   already got the mail gets it twice. If the server was off at the set time the report goes out
 *   when it is back (the same day); a freshly installed or just-edited schedule never sends
 *   retroactively.
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import nodemailer, { type Transporter } from 'nodemailer';
import * as XLSX from 'xlsx';
import { getDrivers, isStartupSyncFinished } from './storage';
import { getDepots, getRegions } from './operationsService';
import { getRbacUsers } from './rbacService';
import { parseAssignedDepots } from '../src/types';
import {
  BUILT_IN_TEMPLATES,
  DEFAULT_SUBJECT,
  DEFAULT_TEMPLATE_ID,
  LIMITS,
  MAX_RECIPIENTS,
  RETIRED_TEMPLATE_IDS,
  SCHEDULE_PERIODS,
  defaultPeriod,
  defaultScope,
  fillVariables,
  normalizePeriod,
  normalizeScope,
  normalizeTemplate,
  templateProblems,
  type EmailPolicy,
  type EmailReportSettings,
  type EmailSchedule,
  type EmailTemplate,
  type PeriodFilter,
  type ReportAttachment,
  type ScheduleFrequency,
  type ScopeFilter,
} from '../src/lib/emailTemplateModel';
import { ReportEngine, depotSetFromAssigned, previousPeriod, resolvePeriod, type ReportPeriod } from './emailReportData';
import { renderEmail, type ExportTable, type RenderedEmail } from './emailRender';
import { dayOfWeek, malaysiaNow, WEEKDAY_NAMES, dateRange } from './malaysiaTime';
import { DATA_DIR } from './paths';

export { malaysiaNow, addDays, dayOfWeek } from './malaysiaTime';
export { DEFAULT_SUBJECT } from '../src/lib/emailTemplateModel';
export type { EmailSchedule, EmailReportSettings, EmailPolicy } from '../src/lib/emailTemplateModel';


const STORE_FILE = path.join(DATA_DIR, 'email_reports.json');
const LOG_LIMIT = 500;
const MAX_ATTEMPTS = 4;
const RETRY_AFTER_MS = 10 * 60_000;

// ---------------------------------------------------------------- types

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
  /** Templates made by the users (the built-in ones live in code) */
  templates: EmailTemplate[];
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

// ---------------------------------------------------------------- email addresses

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,20}$/;

// ---------------------------------------------------------------- defaults & store

export const defaultPolicy = (): EmailPolicy => ({ hidePhoneNumbers: false, maxRowsPerTable: 100 });

function defaultSchedule(): EmailSchedule {
  return {
    id: 'daily_missing_inspection',
    name: 'Daily missing inspection',
    enabled: true,
    templateId: DEFAULT_TEMPLATE_ID,
    scope: defaultScope(),
    period: defaultPeriod(),
    time: '07:00',
    frequency: 'daily',
    weekday: 1,
    monthDay: 1,
    attachment: 'xlsx',
    subject: DEFAULT_SUBJECT,
    sendWhenNothingFound: true,
    onlyIfRateBelow: 0,
    recipientMode: 'toggle',
    recipientUsers: [],
  };
}

export function defaultEmailSettings(): EmailReportSettings {
  return { schedules: [defaultSchedule()], workDays: [1, 2, 3, 4, 5, 6], holidays: [], policy: defaultPolicy() };
}

let state: StoreState = { settings: defaultEmailSettings(), templates: [], runs: {}, mailWarnDate: '', log: [] };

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
    const templates = (Array.isArray(raw?.templates) ? raw.templates : [])
      .slice(0, LIMITS.templates)
      .map((t: any) => normalizeTemplate(t))
      .filter((t: EmailTemplate) => !BUILT_IN_TEMPLATES.some((b) => b.id === t.id));
    state = {
      settings: normalizeEmailSettings(raw?.settings || defaultEmailSettings(), new Set([...BUILT_IN_TEMPLATES.map((t) => t.id), ...templates.map((t: EmailTemplate) => t.id)])),
      templates,
      runs,
      mailWarnDate: String(raw?.mailWarnDate || ''),
      log: Array.isArray(raw?.log) ? raw.log.slice(0, LOG_LIMIT) : [],
    };
    // The first version let people type extra addresses; recipients are staff accounts now. Say so in
    // the log (once: the file is rewritten right away without them) so nobody silently stops receiving.
    const legacy = (Array.isArray(raw?.settings?.schedules) ? raw.settings.schedules : []).flatMap((s: any) =>
      (Array.isArray(s?.extraRecipients) ? s.extraRecipients : []).map((r: any) => ({ schedule: String(s?.name || s?.id || ''), email: String(r?.email || '') }))
    ).filter((x: { email: string }) => x.email);
    for (const x of legacy) {
      addLog({
        scheduleId: '-', scheduleName: x.schedule, reportDate: malaysiaNow().date, trigger: 'schedule', to: x.email, depots: '-', status: 'skipped',
        detail: 'This typed-in address is no longer used. Add it to a staff account in User Management and turn on "Email daily reports" (or tick that person in the report).',
      });
    }
    if (legacy.length) persist();
  } catch (err) {
    console.error('[Email Reports] Could not read email_reports.json, using defaults:', err);
  }
}

// ---------------------------------------------------------------- templates

export const getAllTemplates = (): EmailTemplate[] => [...BUILT_IN_TEMPLATES, ...state.templates];
const templateIds = () => new Set(getAllTemplates().map((t) => t.id));

export function getTemplate(id: string): EmailTemplate | undefined {
  return getAllTemplates().find((t) => t.id === id);
}

export function saveTemplate(input: unknown): EmailTemplate {
  const template = normalizeTemplate(input);
  if (BUILT_IN_TEMPLATES.some((b) => b.id === template.id)) {
    throw new EmailReportError('The built-in templates cannot be changed. Make a copy and change the copy.');
  }
  const problems = templateProblems(template);
  if (problems.length) throw new EmailReportError(problems.join(' '));
  template.updatedAt = new Date().toISOString();
  const index = state.templates.findIndex((t) => t.id === template.id);
  if (index < 0 && state.templates.length >= LIMITS.templates) throw new EmailReportError(`At most ${LIMITS.templates} templates.`);
  if (index >= 0) state.templates[index] = template;
  else state.templates.push(template);
  persist();
  return template;
}

export function deleteTemplate(id: string) {
  if (BUILT_IN_TEMPLATES.some((b) => b.id === id)) throw new EmailReportError('The built-in templates cannot be deleted.');
  const user = state.settings.schedules.find((s) => s.templateId === id);
  if (user) throw new EmailReportError(`The template is used by the report "${user.name}". Change that report first.`);
  const before = state.templates.length;
  state.templates = state.templates.filter((t) => t.id !== id);
  if (state.templates.length === before) throw new EmailReportError('Template not found.', 404);
  persist();
}

// ---------------------------------------------------------------- cleaning & validation

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const str = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

/**
 * Copies known fields with types enforced; throws EmailReportError with a readable message.
 * Also reads the first version of the settings (one schedule, extra email addresses): those
 * addresses are not kept, recipients are staff accounts now.
 */
export function normalizeEmailSettings(input: any, knownTemplates: Set<string> = templateIds()): EmailReportSettings {
  const schedules: EmailSchedule[] = (Array.isArray(input?.schedules) ? input.schedules : []).slice(0, 10).map((s: any, i: number) => {
    const time = str(s?.time, 5) || '07:00';
    if (!TIME_RE.test(time)) throw new EmailReportError(`Report ${i + 1}: the time must be HH:MM (24-hour).`);
    const rawTemplateId = str(s?.templateId, 60) || DEFAULT_TEMPLATE_ID;
    // a built-in template that was merged into another one
    const templateId = RETIRED_TEMPLATE_IDS[rawTemplateId] || rawTemplateId;
    if (!knownTemplates.has(templateId)) throw new EmailReportError(`Report ${i + 1}: the template no longer exists.`);
    const frequency: ScheduleFrequency = s?.frequency === 'weekly' || s?.frequency === 'monthly' ? s.frequency : 'daily';
    const weekday = Math.trunc(Number(s?.weekday));
    const monthDay = Math.trunc(Number(s?.monthDay));
    // the first version had dataDay: 'yesterday' | 'today'
    const period: PeriodFilter = s?.period ? normalizePeriod(s.period) : { type: s?.dataDay === 'today' ? 'today' : 'yesterday' };
    if (!SCHEDULE_PERIODS.includes(period.type)) period.type = 'yesterday';
    const recipientUsers = Array.from(new Set((Array.isArray(s?.recipientUsers) ? s.recipientUsers : []).map((u: any) => str(u, 40).toLowerCase()).filter(Boolean))) as string[];
    if (recipientUsers.length > MAX_RECIPIENTS) throw new EmailReportError(`Report ${i + 1}: at most ${MAX_RECIPIENTS} recipients.`);
    return {
      id: /^[a-z0-9_]{2,40}$/.test(String(s?.id || '')) ? String(s.id) : `schedule_${i + 1}_${Date.now().toString(36)}`,
      name: str(s?.name, 80) || `Report ${i + 1}`,
      enabled: s?.enabled !== false,
      templateId,
      scope: normalizeScope(s?.scope),
      period,
      time,
      frequency,
      weekday: weekday >= 0 && weekday <= 6 ? weekday : 1,
      monthDay: monthDay >= 1 && monthDay <= 28 ? monthDay : 1,
      attachment: (s?.attachment === 'csv' || s?.attachment === 'none' ? s.attachment : 'xlsx') as ReportAttachment,
      subject: str(s?.subject, 200) || DEFAULT_SUBJECT,
      sendWhenNothingFound: s?.sendWhenNothingFound !== undefined ? s.sendWhenNothingFound !== false : s?.sendWhenAllDone !== false,
      onlyIfRateBelow: Math.min(100, Math.max(0, Math.trunc(Number(s?.onlyIfRateBelow)) || 0)),
      recipientMode: s?.recipientMode === 'pick' ? 'pick' : 'toggle',
      recipientUsers,
    } satisfies EmailSchedule;
  });
  if (schedules.length === 0) throw new EmailReportError('There must be at least one report.');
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
  const rows = Math.trunc(Number(input?.policy?.maxRowsPerTable));
  const policy: EmailPolicy = {
    hidePhoneNumbers: Boolean(input?.policy?.hidePhoneNumbers),
    maxRowsPerTable: Number.isFinite(rows) ? Math.min(LIMITS.rows, Math.max(5, rows)) : 100,
  };
  return { schedules, workDays, holidays, policy };
}

// ---------------------------------------------------------------- working days

/** null when the date is a working day, otherwise why not */
export function nonWorkingReason(date: string, settings: EmailReportSettings = state.settings): string | null {
  const holiday = settings.holidays.find((h) => h.date === date);
  if (holiday) return `Public holiday (${holiday.name})`;
  if (!settings.workDays.includes(dayOfWeek(date))) return `${WEEKDAY_NAMES[dayOfWeek(date)]} is not a working day`;
  return null;
}

const isWorkingDay = (date: string) => nonWorkingReason(date) === null;

/** A public holiday in the Email Reports calendar (shared with the maintenance outlet booking) */
export const isPublicHoliday = (date: string) => state.settings.holidays.some((h) => h.date === date);

// ---------------------------------------------------------------- recipients

export interface StaffEntry {
  username: string;
  name: string;
  email: string;
  assignedDepot: string;
  receiveReports: boolean;
}

const usableEmail = (e?: string) => Boolean(e && EMAIL_RE.test(e));

/** Active staff with an email address (who can receive anything) */
export function listStaffWithEmail(): StaffEntry[] {
  return getRbacUsers()
    .filter((u) => u.active && usableEmail(u.email))
    .map((u) => ({ username: u.username, name: u.name, email: u.email!, assignedDepot: u.assignedDepot || 'ALL', receiveReports: Boolean(u.receiveReports) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Everybody who may be ticked, also those without an email (shown greyed out) */
export function listStaffForPicker() {
  return getRbacUsers()
    .filter((u) => u.active)
    .map((u) => ({ username: u.username, name: u.name, email: u.email || '', assignedDepot: u.assignedDepot || 'ALL', receiveReports: Boolean(u.receiveReports) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveRecipients(schedule: EmailSchedule): StaffEntry[] {
  const picked = new Set(schedule.recipientUsers.map((u) => u.toLowerCase()));
  return listStaffWithEmail().filter((u) => (schedule.recipientMode === 'pick' ? picked.has(u.username.toLowerCase()) : u.receiveReports));
}

/** A staff member with an email address: the only kind of person a test or a manual send can go to */
export function findStaff(username: string): StaffEntry {
  const u = listStaffWithEmail().find((x) => x.username.toLowerCase() === String(username || '').toLowerCase());
  if (!u) throw new EmailReportError('Choose a staff member who has an email address (add it in User Management).');
  return u;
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

let transporter: Transporter | null = null;
let transporterKey = '';

function getTransporter(): Transporter {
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
  text?: string;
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

/** Any other part of the system sending a plain notification through the same mail settings */
export async function sendSystemMail(message: MailMessage): Promise<string> {
  if (!getMailStatus().configured) throw new Error('Email is not configured');
  return sendMail(message);
}

// ---------------------------------------------------------------- building a report

const csvSafe = (v: unknown) => {
  const s = String(v ?? '');
  return typeof v === 'string' && (/^[=@]/.test(s) || /^[+-](?![\d\s])/.test(s)) ? `'${s}` : s;
};

/** The attachment for the tables of a rendered email */
export function buildAttachment(tables: ExportTable[], format: 'xlsx' | 'csv', baseName: string) {
  const asObjects = (t: ExportTable, safe: (v: unknown) => unknown = (v) => v) =>
    t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c.label, safe(r[i])])));
  if (format === 'csv') {
    const t = tables.find((x) => x.kind === 'missingDrivers') || tables[0];
    const rows = t ? asObjects(t, csvSafe) : [];
    const sheet = XLSX.utils.json_to_sheet(rows.length ? rows : [{ Result: 'All completed' }]);
    return { filename: `${baseName}.csv`, content: Buffer.from('﻿' + XLSX.utils.sheet_to_csv(sheet), 'utf-8'), contentType: 'text/csv' };
  }
  const book = XLSX.utils.book_new();
  for (const t of tables) {
    const rows = asObjects(t);
    XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows.length ? rows : [Object.fromEntries(t.columns.map((c, i) => [c.label, i === 0 ? 'Nothing to report ✓' : '']))]), t.name);
  }
  if (tables.length === 0) XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet([{ Result: 'This report has no tables' }]), 'Report');
  return {
    filename: `${baseName}.xlsx`,
    content: XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer,
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'report';

function regionNamesOf(scope: ScopeFilter): string {
  if (scope.mode !== 'regions') return '';
  const wanted = new Set(scope.regions);
  return getRegions().filter((r: any) => wanted.has(String(r.id).toUpperCase())).map((r: any) => String(r.name || r.id)).join(', ');
}

interface BuiltEmail {
  rendered: RenderedEmail;
  subject: string;
  period: ReportPeriod;
  fileBase: string;
}

/** Builds the email one person would get (nothing is sent) */
export function buildEmailFor(
  engine: ReportEngine,
  template: EmailTemplate,
  opts: {
    scope: ScopeFilter;
    period: PeriodFilter;
    subject: string;
    attachment: ReportAttachment;
    /** The person's assigned depots ([] = ALL) and name */
    assigned: string[];
    name: string;
    today: string;
    forceWorkingDays?: boolean;
  }
): BuiltEmail {
  const settings = state.settings;
  const resolve = (p: PeriodFilter) => {
    const r = resolvePeriod(p, opts.today, isWorkingDay);
    // A day or range chosen by hand is reported even if it is a Sunday or a holiday
    if (opts.forceWorkingDays && r.dates.length === 0) r.dates = dateRange(r.from, r.to);
    return r;
  };
  const period = resolve(opts.period);
  let fileBase = '';
  const rendered = renderEmail(template, {
    engine,
    today: opts.today,
    schedulePeriod: period,
    resolvePeriod: resolve,
    previousPeriod: (p) => previousPeriod(p, isWorkingDay),
    scheduleScope: opts.scope,
    cap: depotSetFromAssigned(opts.assigned),
    recipientName: opts.name,
    regionNames: regionNamesOf(opts.scope),
    policy: settings.policy,
    appUrl: (process.env.APP_URL || '').trim(),
    attachmentName: (vars) => {
      if (opts.attachment === 'none') return undefined;
      const depots = vars.depots.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'ALL';
      fileBase = `${slug(template.name)}_${depots.slice(0, 40)}_${period.from}${period.single ? '' : `_to_${period.to}`}`;
      return `${fileBase}.${opts.attachment}`;
    },
  });
  return { rendered, subject: fillVariables(opts.subject, rendered.variables), period, fileBase };
}

const newEngine = () => new ReportEngine(isWorkingDay);

// ---------------------------------------------------------------- sending

function addLog(entry: Omit<EmailSendLog, 'id' | 'at'>): EmailSendLog {
  const full: EmailSendLog = { id: crypto.randomBytes(6).toString('hex'), at: new Date().toISOString(), ...entry };
  state.log = [full, ...state.log].slice(0, LOG_LIMIT);
  return full;
}

const periodText = (p: ReportPeriod) => (p.from === p.to ? p.from : `${p.from}..${p.to}`);

/**
 * Builds and sends one schedule to every recipient (or only `onlyUsername`). A period with no
 * working day is logged as skipped, never sent. `alreadyDone` recipients are left out (a retry
 * must not mail anybody twice) and `onDone` is told about each one handled.
 */
export async function runSchedule(
  schedule: EmailSchedule,
  opts: {
    today?: string;
    /** Instead of the schedule's own dates (send now) */
    period?: PeriodFilter;
    trigger: 'schedule' | 'manual';
    onlyUsername?: string;
    ignoreNonWorkingDay?: boolean;
    alreadyDone?: Set<string>;
    onDone?: (email: string) => void;
  }
): Promise<EmailSendLog[]> {
  const results: EmailSendLog[] = [];
  const today = opts.today || malaysiaNow().date;
  const periodFilter = opts.period || schedule.period;
  const period = resolvePeriod(periodFilter, today, isWorkingDay);
  const base = { scheduleId: schedule.id, scheduleName: schedule.name, reportDate: periodText(period), trigger: opts.trigger };
  const skip = (to: string, depots: string, detail: string) => results.push(addLog({ ...base, to, depots, status: 'skipped', detail }));

  const template = getTemplate(schedule.templateId);
  if (!template) {
    results.push(addLog({ ...base, to: '-', depots: '-', status: 'failed', detail: 'The template of this report no longer exists' }));
    persist();
    return results;
  }
  if (period.dates.length === 0 && !opts.ignoreNonWorkingDay) {
    skip('-', '-', `${period.single ? nonWorkingReason(period.from) || 'Not a working day' : 'No working day in this period'}: no report`);
    persist();
    return results;
  }
  let recipients = resolveRecipients(schedule);
  if (opts.onlyUsername) recipients = [findStaff(opts.onlyUsername)];
  if (recipients.length === 0) {
    skip('-', '-', schedule.recipientMode === 'pick'
      ? 'Nobody is ticked for this report (or the ticked people have no email address)'
      : 'Nobody receives this report yet (turn on "Email daily reports" in User Management, or tick people in the report)');
    persist();
    return results;
  }
  if (recipients.length > MAX_RECIPIENTS) {
    skip('-', '-', `More than ${MAX_RECIPIENTS} recipients: only the first ${MAX_RECIPIENTS} get this report`);
    recipients = recipients.slice(0, MAX_RECIPIENTS);
  }

  const engine = newEngine();
  for (const r of recipients) {
    if (opts.alreadyDone?.has(r.email)) continue;
    const assigned = parseAssignedDepots(r.assignedDepot);
    const depotLabel = assigned.length ? assigned.join(',') : 'ALL';
    try {
      const built = buildEmailFor(engine, template, {
        scope: schedule.scope, period: periodFilter, subject: schedule.subject, attachment: schedule.attachment,
        assigned, name: r.name, today, forceWorkingDays: opts.ignoreNonWorkingDay,
      });
      const { rendered } = built;
      if (rendered.blockedReason || !rendered.hasData) {
        skip(r.email, depotLabel, rendered.blockedReason || 'Nothing to report: no active routes or trucks in these depots');
        opts.onDone?.(r.email);
        continue;
      }
      if (!rendered.hasFindings && !schedule.sendWhenNothingFound) {
        skip(r.email, depotLabel, 'Nothing to report and "send even when nothing is found" is off');
        opts.onDone?.(r.email);
        continue;
      }
      if (schedule.onlyIfRateBelow > 0 && rendered.totals.rate >= schedule.onlyIfRateBelow) {
        skip(r.email, depotLabel, `Completed ${rendered.totals.rate}% is not below ${schedule.onlyIfRateBelow}%: no email needed`);
        opts.onDone?.(r.email);
        continue;
      }
      const file = schedule.attachment === 'none' ? undefined : buildAttachment(rendered.tables, schedule.attachment, built.fileBase);
      const messageId = await sendMail({
        to: r.email,
        subject: built.subject,
        html: rendered.html,
        text: rendered.text,
        attachments: file ? [file] : undefined,
      });
      results.push(addLog({
        ...base, to: r.email, depots: depotLabel, status: 'sent',
        detail: `${rendered.totals.missing} not done of ${rendered.totals.routes} routes (${messageId})`,
      }));
      opts.onDone?.(r.email);
    } catch (err: any) {
      results.push(addLog({ ...base, to: r.email, depots: depotLabel, status: 'failed', detail: String(err?.message || err).slice(0, 300) }));
    }
    persist();
  }
  persist();
  return results;
}

export async function sendTestEmail(username: string): Promise<EmailSendLog> {
  const staff = findStaff(username);
  const base = { scheduleId: '-', scheduleName: 'Test email', reportDate: malaysiaNow().date, trigger: 'test' as const, to: staff.email, depots: '-' };
  try {
    const id = await sendMail({
      to: staff.email,
      subject: 'Fleet Inspection System — test email',
      html: '<p style="font-family:Arial,sans-serif">This is a test from the Fleet Pre-Trip Inspection System. If you can read this, the reports can be emailed.</p>',
      text: 'This is a test from the Fleet Pre-Trip Inspection System. If you can read this, the reports can be emailed.',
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

// ---------------------------------------------------------------- preview & export (admin screen)

export function previewTemplate(input: {
  template: unknown;
  scope: unknown;
  period: unknown;
  username?: string;
  subject?: string;
}) {
  const template = normalizeTemplate(input.template);
  const scope = normalizeScope(input.scope);
  const period = normalizePeriod(input.period, true);
  const staff = input.username ? findStaff(input.username) : null;
  const built = buildEmailFor(newEngine(), template, {
    scope, period, subject: input.subject || DEFAULT_SUBJECT, attachment: 'none',
    assigned: staff ? parseAssignedDepots(staff.assignedDepot) : [], name: staff ? staff.name : 'Preview',
    today: malaysiaNow().date, forceWorkingDays: period.type === 'custom',
  });
  return {
    template,
    problems: templateProblems(template),
    html: built.rendered.html,
    text: built.rendered.text,
    subject: built.subject,
    variables: built.rendered.variables,
    totals: built.rendered.totals,
    hasFindings: built.rendered.hasFindings,
    blockedReason: built.rendered.blockedReason || (built.rendered.hasData ? '' : 'Nothing to show: no active routes or trucks in these depots'),
    period: { from: built.period.from, to: built.period.to, workingDays: built.period.dates.length, label: built.period.label },
    nonWorkingReason: built.period.dates.length === 0 && built.period.single ? nonWorkingReason(built.period.from) : null,
  };
}

export function exportReport(input: { scheduleId?: string; template?: unknown; scope: unknown; period: unknown; username?: string; format: 'xlsx' | 'csv' }) {
  const template = input.scheduleId ? getTemplate(getSchedule(input.scheduleId).templateId) : normalizeTemplate(input.template);
  if (!template) throw new EmailReportError('Template not found.', 404);
  const staff = input.username ? findStaff(input.username) : null;
  const period = normalizePeriod(input.period, true);
  const built = buildEmailFor(newEngine(), template, {
    scope: normalizeScope(input.scope), period, subject: DEFAULT_SUBJECT, attachment: input.format,
    assigned: staff ? parseAssignedDepots(staff.assignedDepot) : [], name: staff ? staff.name : 'Export',
    today: malaysiaNow().date, forceWorkingDays: period.type === 'custom',
  });
  return buildAttachment(built.rendered.tables, input.format, built.fileBase || slug(template.name));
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
            scheduleId: s.id, scheduleName: s.name, reportDate: kl.date, trigger: 'schedule',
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
        today: kl.date,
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
          scheduleId: s.id, scheduleName: s.name, reportDate: kl.date, trigger: 'schedule',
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

function listDepotInfo() {
  const byCode = new Map<string, { code: string; name: string; regionId: string }>();
  try {
    getDepots().forEach((d: any) => {
      const code = String(d.code || d.id || '').trim().toUpperCase();
      if (code) byCode.set(code, { code, name: String(d.name || code), regionId: String(d.regionId || '').toUpperCase() });
    });
  } catch {}
  getDrivers({ status: 'A' }).forEach((d) => {
    const code = String(d.depot || '').trim().toUpperCase();
    if (code && !byCode.has(code)) byCode.set(code, { code, name: code, regionId: '' });
  });
  return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
}

export function getEmailReportState() {
  return {
    settings: state.settings,
    templates: getAllTemplates(),
    runs: state.runs,
    log: state.log.slice(0, 200),
    mail: getMailStatus(),
    recipients: Object.fromEntries(state.settings.schedules.map((s) => [s.id, resolveRecipients(s).map((r) => ({ username: r.username, name: r.name, email: r.email, assignedDepot: r.assignedDepot }))])),
    staff: listStaffForPicker(),
    depots: listDepotInfo(),
    regions: getRegions().map((r: any) => ({ id: String(r.id).toUpperCase(), name: String(r.name || r.id) })),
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
  if (!s) throw new EmailReportError('Report not found.', 404);
  return s;
}
