import React, { useEffect, useMemo, useState } from 'react';
import {
  Mail,
  Save,
  Send,
  RefreshCw,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Download,
  Eye,
  CalendarOff,
  Clock,
  X,
  Users,
} from 'lucide-react';
import {
  fetchEmailReports,
  saveEmailReportSettingsApi,
  previewEmailReportApi,
  sendTestEmailApi,
  sendEmailReportNowApi,
  downloadEmailReportFile,
} from '../../lib/api';

// Shapes returned by /api/email-reports (see server/emailReportService.ts)
interface Schedule {
  id: string;
  name: string;
  enabled: boolean;
  reportType: 'missing_inspection';
  time: string;
  frequency: 'daily' | 'weekly' | 'monthly';
  weekday: number;
  monthDay: number;
  dataDay: 'yesterday' | 'today';
  includeBodyTable: boolean;
  attachment: 'xlsx' | 'csv' | 'none';
  sendWhenAllDone: boolean;
  subject: string;
  extraRecipients: { email: string; depots: string }[];
}
interface Settings {
  schedules: Schedule[];
  workDays: number[];
  holidays: { date: string; name: string }[];
}
interface LogEntry {
  id: string;
  at: string;
  scheduleName: string;
  reportDate: string;
  trigger: string;
  to: string;
  depots: string;
  status: 'sent' | 'failed' | 'skipped';
  detail: string;
}
interface RunInfo {
  date: string;
  sent: string[];
  attempts: number;
  done: boolean;
  note?: string;
}
interface State {
  settings: Settings;
  runs: Record<string, RunInfo>;
  log: LogEntry[];
  mail: { configured: boolean; testMode: boolean; host: string; port: number; from: string; user: string; hasPassword: boolean };
  recipients: Record<string, { email: string; depots: string[]; source: string }[]>;
  depots: string[];
  now: { date: string; time: string; dayOfWeek: number };
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const inputCls =
  'w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const klTime = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' });

const Card: React.FC<{ title: string; icon: React.ComponentType<{ className?: string }>; subtitle?: string; right?: React.ReactNode; children: React.ReactNode }> = ({
  title,
  icon: Icon,
  subtitle,
  right,
  children,
}) => (
  <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
    <div className="flex items-start justify-between gap-2">
      <div>
        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
          <Icon className="w-4 h-4 text-blue-600" />
          {title}
        </h3>
        {subtitle && <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>}
      </div>
      {right}
    </div>
    {children}
  </div>
);

const Field: React.FC<{ label: string; hint?: string; className?: string; children: React.ReactNode }> = ({ label, hint, className, children }) => (
  <label className={`block space-y-1 ${className || ''}`}>
    <span className="block text-[11px] font-bold text-slate-700">{label}</span>
    {children}
    {hint && <span className="block text-[10px] text-slate-400">{hint}</span>}
  </label>
);

const STATUS_STYLE: Record<LogEntry['status'], string> = {
  sent: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  failed: 'bg-rose-50 text-rose-800 border-rose-200',
  skipped: 'bg-slate-100 text-slate-600 border-slate-200',
};

export const EmailReports: React.FC = () => {
  const [state, setState] = useState<State | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testTo, setTestTo] = useState('');
  const [previewDate, setPreviewDate] = useState('');
  const [previewDepots, setPreviewDepots] = useState('');
  const [preview, setPreview] = useState<{ html: string; subject: string; nonWorkingReason: string | null; totals: any } | null>(null);
  const [sendTo, setSendTo] = useState('');

  // Refreshes recipients and the send log without touching unsaved settings
  const refresh = async () => {
    try {
      setState(await fetchEmailReports());
    } catch {}
  };

  const load = async () => {
    setLoadError('');
    try {
      const s: State = await fetchEmailReports();
      setState(s);
      setSettings(JSON.parse(JSON.stringify(s.settings)));
      setPreviewDate((prev) => prev || addDays(s.now.date, -1));
    } catch (err: any) {
      setLoadError(err.message || 'Could not load email reports');
    }
  };
  useEffect(() => {
    load();
  }, []);

  const dirty = Boolean(state && settings && JSON.stringify(settings) !== JSON.stringify(state.settings));

  const act = async (fn: () => Promise<any>, success: (r: any) => string) => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await fn();
      if (r?.settings) {
        setState(r);
        setSettings(JSON.parse(JSON.stringify(r.settings)));
      }
      setNotice({ type: 'success', text: success(r) });
      return r;
    } catch (err: any) {
      setNotice({ type: 'error', text: err.message || 'Failed' });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const schedule = settings?.schedules[0];
  const setSchedule = (i: number, patch: Partial<Schedule>) =>
    setSettings((prev) => (prev ? { ...prev, schedules: prev.schedules.map((s, j) => (j === i ? { ...s, ...patch } : s)) } : prev));
  const lastLog = useMemo(() => state?.log.slice(0, 100) || [], [state]);

  if (loadError) {
    return (
      <div className="bg-white border border-rose-200 rounded-2xl p-6 text-sm text-rose-700 space-y-3">
        <div className="font-bold">{loadError}</div>
        <button type="button" onClick={load} className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold cursor-pointer">Try again</button>
      </div>
    );
  }
  if (!state || !settings || !schedule) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-slate-500 text-xs">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto text-blue-600 mb-2" />
        Loading email reports…
      </div>
    );
  }

  const mail = state.mail;

  const runPreview = () =>
    act(
      async () => {
        const r = await previewEmailReportApi(previewDate, previewDepots, schedule.id);
        setPreview({ html: r.html, subject: r.subject, nonWorkingReason: r.nonWorkingReason, totals: r.report.totals });
        return r;
      },
      (r) => `Report for ${previewDate}: ${r.report.totals.missing} not done of ${r.report.totals.drivers}.`
    );

  return (
    <div className="space-y-4" data-testid="email-reports">
      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-blue-600 font-bold text-xs uppercase tracking-wider">
              <Mail className="w-4 h-4" />
              <span>Email Reports</span>
            </div>
            <h2 className="text-lg font-bold text-slate-900 mt-1">Daily report: who did not do the inspection</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Each person gets the depots assigned to them in User Management (tick &quot;Email daily reports&quot; there). Malaysia time; now{' '}
              {state.now.date} {state.now.time}.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!dirty || busy}
              onClick={() => setSettings(JSON.parse(JSON.stringify(state.settings)))}
              className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              Undo changes
            </button>
            <button
              type="button"
              disabled={!dirty || busy}
              data-testid="email-save"
              onClick={() => act(() => saveEmailReportSettingsApi(settings), () => 'Settings saved.')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              <Save className="w-4 h-4" /> Save settings
            </button>
          </div>
        </div>
        {dirty && <div className="text-[11px] font-bold text-amber-700">Unsaved changes</div>}
        {notice && (
          <div
            role={notice.type === 'error' ? 'alert' : 'status'}
            className={`p-3 rounded-xl text-xs font-bold border flex items-start justify-between gap-2 ${
              notice.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Mail server */}
        <Card
          title="Mail server"
          icon={Mail}
          subtitle="Set in the server's .env file (MAIL_HOST, MAIL_USER, MAIL_PASSWORD). The password is never shown here."
          right={
            mail.testMode ? (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-violet-100 text-violet-800 border border-violet-200">TEST mode</span>
            ) : mail.configured ? (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">Set up</span>
            ) : (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">Not set up</span>
            )
          }
        >
          {mail.testMode && (
            <p className="text-[11px] font-bold text-violet-800 bg-violet-50 border border-violet-200 rounded-lg p-2" data-testid="mail-test-mode">
              TEST mode (MAIL_HOST=json): emails are made and logged but NOT really sent. Change MAIL_HOST in .env to send for real.
            </p>
          )}
          {!mail.configured && (
            <p className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2" data-testid="mail-not-set-up">
              Nothing can be sent yet. Add MAIL_HOST, MAIL_USER, MAIL_PASSWORD (and MAIL_FROM) to the server&apos;s .env and restart. Until then the schedule
              only writes a note to the log; when it is fixed the same day&apos;s report is sent after the restart.
            </p>
          )}
          <dl className="grid grid-cols-3 gap-2 text-xs">
            <div>
              <dt className="text-[10px] font-bold text-slate-400 uppercase">Server</dt>
              <dd className="font-mono">{mail.host ? `${mail.host}:${mail.port}` : '—'}</dd>
            </div>
            <div className="col-span-2">
              <dt className="text-[10px] font-bold text-slate-400 uppercase">Sent from</dt>
              <dd className="font-mono break-all">{mail.from || '—'}</dd>
            </div>
          </dl>
          <div className="flex gap-2">
            <input
              className={inputCls}
              type="email"
              value={testTo}
              placeholder="Send a test email to…"
              onChange={(e) => setTestTo(e.target.value)}
            />
            <button
              type="button"
              disabled={busy || !testTo.trim()}
              onClick={() => act(() => sendTestEmailApi(testTo).finally(refresh), () => `Test email sent to ${testTo}.`)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5" /> Test
            </button>
          </div>
        </Card>

        {/* Working days & holidays */}
        <Card title="Working days & public holidays" icon={CalendarOff} subtitle="No report is sent for a day that is not a working day.">
          <div className="flex flex-wrap gap-1.5">
            {DAYS.map((d, i) => {
              const on = settings.workDays.includes(i);
              return (
                <label key={d} className={`flex items-center gap-1.5 px-2 py-1 rounded-lg border text-xs cursor-pointer select-none ${on ? 'bg-blue-50 border-blue-300 font-bold' : 'border-slate-200'}`}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) =>
                      setSettings({ ...settings, workDays: e.target.checked ? [...settings.workDays, i].sort() : settings.workDays.filter((x) => x !== i) })
                    }
                    className="w-3.5 h-3.5 accent-blue-600"
                  />
                  {d.slice(0, 3)}
                </label>
              );
            })}
          </div>
          <div className="space-y-1.5 max-h-48 overflow-y-auto" data-testid="holidays">
            {settings.holidays.length === 0 && <p className="text-[11px] text-slate-400">No public holidays entered yet.</p>}
            {settings.holidays.map((h, i) => (
              <div key={i} className="grid grid-cols-12 gap-1.5 items-center">
                <input
                  type="date"
                  className={`${inputCls} col-span-5`}
                  value={h.date}
                  onChange={(e) => setSettings({ ...settings, holidays: settings.holidays.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)) })}
                />
                <input
                  className={`${inputCls} col-span-6`}
                  value={h.name}
                  placeholder="e.g. Hari Raya Aidilfitri"
                  onChange={(e) => setSettings({ ...settings, holidays: settings.holidays.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
                />
                <button
                  type="button"
                  title="Remove"
                  onClick={() => setSettings({ ...settings, holidays: settings.holidays.filter((_, j) => j !== i) })}
                  className="col-span-1 p-1 rounded bg-rose-50 text-rose-600 cursor-pointer justify-self-end"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setSettings({ ...settings, holidays: [...settings.holidays, { date: state.now.date, name: '' }] })}
            className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Add public holiday
          </button>
        </Card>
      </div>

      {/* Schedules */}
      {settings.schedules.map((s, i) => {
        const recipients = state.recipients[s.id] || [];
        return (
          <Card
            key={s.id}
            title={s.name}
            icon={Clock}
            subtitle={(() => {
              const run = state.runs[s.id];
              if (!run) return 'Not run yet';
              const status = run.done ? (run.note ? run.note : `done, ${run.sent.length} handled`) : `in progress, try ${run.attempts} of 4`;
              return `Last run: ${run.date} (${status})`;
            })()}
            right={
              <label className="flex items-center gap-1.5 text-xs font-bold cursor-pointer select-none">
                <input type="checkbox" checked={s.enabled} onChange={(e) => setSchedule(i, { enabled: e.target.checked })} className="w-4 h-4 accent-blue-600" />
                {s.enabled ? 'On' : 'Off'}
              </label>
            }
          >
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <Field label="Name">
                <input className={inputCls} value={s.name} onChange={(e) => setSchedule(i, { name: e.target.value })} />
              </Field>
              <Field label="Send at (Malaysia time)">
                <input type="time" className={inputCls} value={s.time} data-testid="schedule-time" onChange={(e) => setSchedule(i, { time: e.target.value })} />
              </Field>
              <Field label="How often">
                <select className={inputCls} value={s.frequency} onChange={(e) => setSchedule(i, { frequency: e.target.value as Schedule['frequency'] })}>
                  <option value="daily">Every day</option>
                  <option value="weekly">Once a week</option>
                  <option value="monthly">Once a month</option>
                </select>
              </Field>
              {s.frequency === 'weekly' && (
                <Field label="On">
                  <select className={inputCls} value={s.weekday} onChange={(e) => setSchedule(i, { weekday: Number(e.target.value) })}>
                    {DAYS.map((d, j) => (
                      <option key={d} value={j}>{d}</option>
                    ))}
                  </select>
                </Field>
              )}
              {s.frequency === 'monthly' && (
                <Field label="Day of month">
                  <input type="number" min={1} max={28} className={inputCls} value={s.monthDay} onChange={(e) => setSchedule(i, { monthDay: Number(e.target.value) })} />
                </Field>
              )}
              <Field label="Report is about">
                <select className={inputCls} value={s.dataDay} onChange={(e) => setSchedule(i, { dataDay: e.target.value as Schedule['dataDay'] })}>
                  <option value="yesterday">Yesterday</option>
                  <option value="today">Today (so far)</option>
                </select>
              </Field>
              <Field label="Attachment">
                <select className={inputCls} value={s.attachment} onChange={(e) => setSchedule(i, { attachment: e.target.value as Schedule['attachment'] })}>
                  <option value="xlsx">Excel (.xlsx)</option>
                  <option value="csv">CSV</option>
                  <option value="none">None</option>
                </select>
              </Field>
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer select-none md:pt-5">
                <input type="checkbox" checked={s.includeBodyTable} onChange={(e) => setSchedule(i, { includeBodyTable: e.target.checked })} className="w-4 h-4 accent-blue-600" />
                Table in the email
              </label>
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer select-none md:pt-5">
                <input type="checkbox" checked={s.sendWhenAllDone} onChange={(e) => setSchedule(i, { sendWhenAllDone: e.target.checked })} className="w-4 h-4 accent-blue-600" />
                Send even when all completed
              </label>
              <p className="md:col-span-4 -mt-1 text-[10px] text-slate-500">
                A new or changed schedule starts at its next time: nothing is sent for a time that has already passed today (use &quot;Send now&quot; below for that).
                If a send fails it is tried again every 10 minutes, up to 4 times, and nobody gets the same email twice.
                The report is about the working day before, so there is none on Monday morning (Sunday is not a working day); Saturday&apos;s report comes on Sunday.
              </p>
              <Field label="Subject" className="md:col-span-4" hint="{date} {depots} {missing} {total} are filled in automatically.">
                <input className={inputCls} value={s.subject} onChange={(e) => setSchedule(i, { subject: e.target.value })} />
              </Field>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" /> Who gets it now ({recipients.length})
                </div>
                {recipients.length === 0 ? (
                  <p className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg p-2">
                    Nobody yet. In User Management, give staff an email and tick &quot;Email daily reports&quot;, or add an address on the right.
                  </p>
                ) : (
                  <ul className="text-[11px] space-y-1 max-h-40 overflow-y-auto" data-testid="recipients">
                    {recipients.map((r) => (
                      <li key={r.email} className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2 py-1">
                        <span className="font-mono truncate">{r.email}</span>
                        <span className="text-slate-500 whitespace-nowrap">
                          {r.depots.length ? r.depots.join(', ') : 'ALL depots'} • {r.source}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {dirty && <p className="text-[10px] text-slate-400">The list updates after Save settings.</p>}
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-slate-700">Extra addresses (no login needed)</div>
                {s.extraRecipients.map((r, k) => (
                  <div key={k} className="grid grid-cols-12 gap-1.5">
                    <input
                      className={`${inputCls} col-span-7`}
                      type="email"
                      value={r.email}
                      placeholder="name@company.com.my"
                      onChange={(e) => setSchedule(i, { extraRecipients: s.extraRecipients.map((x, j) => (j === k ? { ...x, email: e.target.value } : x)) })}
                    />
                    <input
                      className={`${inputCls} col-span-4 font-mono`}
                      value={r.depots}
                      placeholder="ALL or BL,KL"
                      title="Depots: ALL, or codes separated by commas"
                      onChange={(e) => setSchedule(i, { extraRecipients: s.extraRecipients.map((x, j) => (j === k ? { ...x, depots: e.target.value.toUpperCase() } : x)) })}
                    />
                    <button
                      type="button"
                      title="Remove"
                      onClick={() => setSchedule(i, { extraRecipients: s.extraRecipients.filter((_, j) => j !== k) })}
                      className="col-span-1 p-1 rounded bg-rose-50 text-rose-600 cursor-pointer justify-self-end"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() => setSchedule(i, { extraRecipients: [...s.extraRecipients, { email: '', depots: 'ALL' }] })}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add address
                </button>
              </div>
            </div>
          </Card>
        );
      })}

      {/* Preview & send now */}
      <Card title="View the report / send now" icon={Eye} subtitle="See exactly what the email contains for any day and depot, download it, or send it by hand.">
        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <Field label="Day">
            <input type="date" className={inputCls} value={previewDate} max={state.now.date} onChange={(e) => setPreviewDate(e.target.value)} />
          </Field>
          <Field label="Depot">
            <select className={inputCls} value={previewDepots} onChange={(e) => setPreviewDepots(e.target.value)}>
              <option value="">All depots</option>
              {state.depots.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </Field>
          <div className="md:col-span-2 flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || !previewDate}
              data-testid="preview-report"
              onClick={runPreview}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" /> Show report
            </button>
            {(['xlsx', 'csv'] as const).map((f) => (
              <button
                key={f}
                type="button"
                disabled={busy || !previewDate}
                onClick={() => act(() => downloadEmailReportFile(previewDate, previewDepots, f), () => `${f.toUpperCase()} downloaded.`)}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-slate-100 text-slate-800 text-xs font-bold disabled:opacity-40 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> {f === 'xlsx' ? 'Excel' : 'CSV'}
              </button>
            ))}
          </div>
        </div>

        {preview && (
          <div className="space-y-2">
            {preview.nonWorkingReason && (
              <div className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> {preview.nonWorkingReason}: the schedule does not send a report for this day.
              </div>
            )}
            {preview.subject && (
              <div className="text-xs">
                <span className="text-slate-500">Subject:</span> <strong>{preview.subject}</strong>
              </div>
            )}
            <iframe
              title="Email preview"
              sandbox=""
              srcDoc={preview.html}
              className="w-full h-96 rounded-xl border border-slate-200 bg-white"
              data-testid="preview-frame"
            />
          </div>
        )}

        <div className="border-t border-slate-100 pt-3 flex flex-wrap items-end gap-2">
          <Field label={`Send "${schedule.name}" for ${previewDate || '…'} now`} className="flex-1 min-w-[220px]" hint="Empty = everyone in the list above, each with their own depots.">
            <input className={inputCls} type="email" value={sendTo} placeholder="Only to this address (optional)" onChange={(e) => setSendTo(e.target.value)} />
          </Field>
          <button
            type="button"
            disabled={busy || !previewDate || dirty}
            title={dirty ? 'Save settings first' : ''}
            onClick={() => {
              if (!window.confirm(sendTo.trim() ? `Send the report for ${previewDate} to ${sendTo.trim()}?` : `Send the report for ${previewDate} to everyone in the list?`)) return;
              act(
                () => sendEmailReportNowApi(schedule.id, previewDate, sendTo.trim() || undefined, true),
                (r) => {
                  const sent = r.results.filter((x: LogEntry) => x.status === 'sent').length;
                  return `${sent} sent, ${r.results.length - sent} not sent. See the send log below.`;
                }
              );
            }}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-40 cursor-pointer"
          >
            <Send className="w-3.5 h-3.5" /> Send now
          </button>
        </div>
      </Card>

      {/* Send log */}
      <Card
        title="Send log"
        icon={CheckCircle2}
        subtitle="Every email, sent or not, with the reason."
        right={
          <button type="button" onClick={refresh} className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 cursor-pointer" title="Refresh">
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        }
      >
        {lastLog.length === 0 ? (
          <p className="text-[11px] text-slate-400">Nothing sent yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs" data-testid="send-log">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-2 py-1.5 text-left">When</th>
                  <th className="px-2 py-1.5 text-left">Report day</th>
                  <th className="px-2 py-1.5 text-left">To</th>
                  <th className="px-2 py-1.5 text-left">Depots</th>
                  <th className="px-2 py-1.5 text-left">Status</th>
                  <th className="px-2 py-1.5 text-left">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lastLog.map((l) => (
                  <tr key={l.id}>
                    <td className="px-2 py-1.5 whitespace-nowrap">{klTime(l.at)}</td>
                    <td className="px-2 py-1.5 whitespace-nowrap">{l.reportDate}</td>
                    <td className="px-2 py-1.5 font-mono">{l.to}</td>
                    <td className="px-2 py-1.5">{l.depots}</td>
                    <td className="px-2 py-1.5">
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_STYLE[l.status]}`}>{l.status}</span>
                      <span className="ml-1 text-[10px] text-slate-400">{l.trigger}</span>
                    </td>
                    <td className="px-2 py-1.5 text-slate-600">{l.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
};
