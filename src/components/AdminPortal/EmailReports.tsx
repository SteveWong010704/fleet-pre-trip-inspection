import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarOff,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  FileText,
  Info,
  LayoutTemplate,
  Mail,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Send,
  Settings as SettingsIcon,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  deleteEmailTemplateApi,
  downloadEmailReportFile,
  fetchEmailReports,
  saveEmailReportSettingsApi,
  saveEmailTemplateApi,
  sendEmailReportNowApi,
  sendTestEmailApi,
} from '../../lib/api';
import {
  BLOCK_CATALOG,
  MAX_RECIPIENTS,
  PERIOD_LABELS,
  DEFAULT_SUBJECT,
  defaultPeriod,
  defaultScope,
  type EmailReportSettings,
  type EmailSchedule,
  type EmailTemplate,
} from '../../lib/emailTemplateModel';
import { Card, Chip, Field, PeriodSelect, PreviewModal, ScopeEditor, inputCls, type DepotInfo, type RegionInfo, type StaffInfo } from './emailReportParts';
import { EmailTemplateBuilder } from './EmailTemplateBuilder';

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
  settings: EmailReportSettings;
  templates: EmailTemplate[];
  runs: Record<string, RunInfo>;
  log: LogEntry[];
  mail: { configured: boolean; testMode: boolean; host: string; port: number; from: string; user: string; hasPassword: boolean };
  recipients: Record<string, { username: string; name: string; email: string; assignedDepot: string }[]>;
  staff: StaffInfo[];
  depots: DepotInfo[];
  regions: RegionInfo[];
  now: { date: string; time: string; dayOfWeek: number };
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const klTime = (iso: string) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' });
const MAX_SCHEDULES = 10;

const STATUS_STYLE: Record<LogEntry['status'], string> = {
  sent: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  failed: 'bg-rose-50 text-rose-800 border-rose-200',
  skipped: 'bg-slate-100 text-slate-600 border-slate-200',
};

type Tab = 'reports' | 'templates' | 'log' | 'settings';

function describeWhen(s: EmailSchedule) {
  if (s.frequency === 'weekly') return `Every ${DAYS[s.weekday]} at ${s.time}`;
  if (s.frequency === 'monthly') return `Day ${s.monthDay} of every month at ${s.time}`;
  return `Every day at ${s.time}`;
}

function describeScope(s: EmailSchedule) {
  if (s.scope.mode === 'depots') return s.scope.depots.join(', ');
  if (s.scope.mode === 'regions') return `Region ${s.scope.regions.join(', ')}`;
  return 'All depots';
}

export const EmailReports: React.FC = () => {
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<EmailReportSettings | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [tab, setTab] = useState<Tab>('reports');
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<EmailTemplate | null>(null);
  const [preview, setPreview] = useState<{ title: string; template: EmailTemplate; schedule?: EmailSchedule } | null>(null);
  const [pickTemplate, setPickTemplate] = useState(false);
  const [newHoliday, setNewHoliday] = useState({ date: '', name: '' });

  const load = async (keepDraft = false) => {
    try {
      const s: State = await fetchEmailReports();
      setState(s);
      if (!keepDraft) setDraft(JSON.parse(JSON.stringify(s.settings)));
      setLoadError('');
    } catch (e: any) {
      setLoadError(e?.message || 'Could not load the email reports.');
    }
  };
  useEffect(() => {
    load();
  }, []);

  const dirty = useMemo(() => Boolean(state && draft && JSON.stringify(state.settings) !== JSON.stringify(draft)), [state, draft]);

  // Warn before leaving the page with unsaved changes
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const act = async (fn: () => Promise<any>, ok: (r: any) => string, after?: (r: any) => void) => {
    setBusy(true);
    setNotice(null);
    try {
      const r = await fn();
      setNotice({ type: 'success', text: ok(r) });
      after?.(r);
    } catch (e: any) {
      setNotice({ type: 'error', text: e?.message || 'Something went wrong.' });
    } finally {
      setBusy(false);
    }
  };

  if (loadError && !state) {
    return (
      <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-xl p-4 flex items-center gap-2">
        <AlertTriangle className="w-4 h-4" /> {loadError}
        <button type="button" onClick={() => load()} className="ml-auto underline font-bold">Try again</button>
      </div>
    );
  }
  if (!state || !draft) return <div className="text-xs text-slate-400 p-6">Loading…</div>;

  const templateById = (id: string) => state.templates.find((t) => t.id === id);
  const setSchedule = (id: string, patch: Partial<EmailSchedule>) => setDraft({ ...draft, schedules: draft.schedules.map((s) => (s.id === id ? { ...s, ...patch } : s)) });

  const saveSettings = () =>
    act(
      () => saveEmailReportSettingsApi(draft),
      () => 'Saved.',
      (r) => {
        setState(r);
        setDraft(JSON.parse(JSON.stringify(r.settings)));
      }
    );

  const addSchedule = (t: EmailTemplate) => {
    if (draft.schedules.length >= MAX_SCHEDULES) return;
    const id = `schedule_${Date.now().toString(36)}`;
    const s: EmailSchedule = {
      id,
      name: t.name,
      enabled: true,
      templateId: t.id,
      scope: defaultScope(),
      period: { type: t.suggested.period },
      time: t.suggested.time,
      frequency: t.suggested.frequency,
      weekday: t.suggested.weekday,
      monthDay: 1,
      attachment: 'xlsx',
      subject: t.suggested.subject || DEFAULT_SUBJECT,
      sendWhenNothingFound: false,
      onlyIfRateBelow: 0,
      recipientMode: 'pick',
      recipientUsers: [],
    };
    setDraft({ ...draft, schedules: [...draft.schedules, s] });
    setOpenId(id);
    setPickTemplate(false);
    setTab('reports');
  };

  const copyTemplate = (t: EmailTemplate): EmailTemplate => {
    const c: EmailTemplate = JSON.parse(JSON.stringify(t));
    return { ...c, id: `tpl_${Date.now().toString(36)}`, name: t.builtIn ? `${t.name} (my copy)` : `${t.name} (copy)`, builtIn: false, updatedAt: undefined };
  };

  const tabBtn = (id: Tab, label: string, Icon: React.ComponentType<{ className?: string }>) => (
    <button
      key={id}
      type="button"
      onClick={() => setTab(id)}
      aria-pressed={tab === id}
      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 border ${tab === id ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'}`}
    >
      <Icon className="w-3.5 h-3.5" /> {label}
    </button>
  );

  // ---------------------------------------------------------------- template builder takes the whole screen
  if (editing) {
    return (
      <div className="space-y-3">
        {notice && <NoticeBar notice={notice} onClose={() => setNotice(null)} />}
        <EmailTemplateBuilder
          initial={editing}
          staff={state.staff}
          depots={state.depots}
          regions={state.regions}
          saving={busy}
          isNew={!state.templates.some((x) => x.id === editing.id && !x.builtIn)}
          onClose={() => setEditing(null)}
          onSave={(t) =>
            act(
              () => saveEmailTemplateApi(t),
              () => `Template "${t.name}" saved.`,
              (r) => {
                setState(r);
                setEditing(null);
              }
            )
          }
        />
      </div>
    );
  }

  const staffName = (u: string) => state.staff.find((s) => s.username.toLowerCase() === u.toLowerCase())?.name || u;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2 mr-2">
          <Mail className="w-5 h-5 text-blue-600" /> Email reports
        </h2>
        {tabBtn('reports', 'Reports', Mail)}
        {tabBtn('templates', 'Templates', LayoutTemplate)}
        {tabBtn('log', 'Send log', FileText)}
        {tabBtn('settings', 'Settings', SettingsIcon)}
        <div className="flex-1" />
        <button type="button" onClick={() => load(dirty)} className="p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50" aria-label="Refresh" title="Refresh">
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
        {dirty && (
          <>
            <button type="button" onClick={() => setDraft(JSON.parse(JSON.stringify(state.settings)))} className="px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-300 bg-white hover:bg-slate-50">
              Cancel changes
            </button>
            <button type="button" onClick={saveSettings} disabled={busy} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1">
              <Save className="w-3.5 h-3.5" /> Save changes
            </button>
          </>
        )}
      </div>

      {!state.mail.configured && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-xl p-3 flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            Email is not set up on the server yet, so nothing can be sent. Add <code className="font-bold">MAIL_HOST</code>, <code className="font-bold">MAIL_USER</code>, <code className="font-bold">MAIL_PASSWORD</code> and <code className="font-bold">MAIL_FROM</code> to the server's <code>.env</code> file and restart it.
          </div>
        </div>
      )}
      {state.mail.testMode && (
        <div className="bg-blue-50 border border-blue-200 text-blue-900 text-xs rounded-xl p-3 flex gap-2">
          <Info className="w-4 h-4 shrink-0 mt-0.5" /> Test mode (<code>MAIL_HOST=json</code>): emails are built and logged but never leave the server.
        </div>
      )}
      {notice && <NoticeBar notice={notice} onClose={() => setNotice(null)} />}

      {/* ---------------------------------------------------------------- reports */}
      {tab === 'reports' && (
        <div className="space-y-3">
          {draft.schedules.map((s) => {
            const t = templateById(s.templateId);
            const open = openId === s.id;
            const run = state.runs[s.id];
            const saved = state.settings.schedules.find((x) => x.id === s.id);
            const people = state.recipients[s.id] || [];
            const picked = new Set(s.recipientUsers.map((u) => u.toLowerCase()));
            const noRecipients = s.recipientMode === 'pick' ? s.recipientUsers.length === 0 : people.length === 0;
            const canAct = Boolean(saved) && !dirty && !busy;
            return (
              <Card key={s.id}>
                <div className="flex items-center gap-2 flex-wrap">
                  <label className="flex items-center gap-1.5 cursor-pointer" title={s.enabled ? 'Switched on' : 'Switched off'}>
                    <input type="checkbox" checked={s.enabled} onChange={(e) => setSchedule(s.id, { enabled: e.target.checked })} aria-label={`Switch ${s.name} on or off`} />
                  </label>
                  <button type="button" className="flex-1 text-left min-w-0" onClick={() => setOpenId(open ? null : s.id)}>
                    <div className="text-sm font-bold text-slate-900 truncate">{s.name}</div>
                    <div className="text-[11px] text-slate-500 truncate">
                      {t?.name || 'Template missing'} • {describeWhen(s)} • {describeScope(s)} • {PERIOD_LABELS[s.period.type]}
                    </div>
                  </button>
                  <span className="text-[11px] text-slate-500 flex items-center gap-1" title="People who will receive it">
                    <Users className="w-3.5 h-3.5" /> {s.recipientMode === 'pick' ? s.recipientUsers.length : people.length}
                  </span>
                  {run && (
                    <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full border ${run.done ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-amber-50 text-amber-800 border-amber-200'}`}>
                      {run.date}: {run.done ? 'done' : `trying (${run.attempts})`}
                    </span>
                  )}
                  <button type="button" onClick={() => setOpenId(open ? null : s.id)} className="p-1 rounded hover:bg-slate-100" aria-label={open ? 'Close' : 'Open'}>
                    {open ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                </div>
                {s.enabled && noRecipients && (
                  <div className="bg-amber-50 border border-amber-200 text-amber-900 text-[11px] rounded-lg p-2">
                    Nobody will receive this report yet.{' '}
                    {s.recipientMode === 'pick'
                      ? 'Tick the staff below.'
                      : 'Add an email address to a staff account in User Management and turn on "Email daily reports" for them, or switch this report to "Pick people".'}
                  </div>
                )}
                {run?.note && <div className="text-[11px] text-slate-500">{run.note}</div>}

                {open && (
                  <div className="space-y-4 border-t border-slate-100 pt-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Report name">
                        <input className={inputCls} maxLength={80} value={s.name} onChange={(e) => setSchedule(s.id, { name: e.target.value })} />
                      </Field>
                      <Field label="Template (the layout)">
                        <div className="flex gap-1.5">
                          <select className={inputCls} value={s.templateId} onChange={(e) => setSchedule(s.id, { templateId: e.target.value })}>
                            {state.templates.map((x) => (
                              <option key={x.id} value={x.id}>
                                {x.name}
                                {x.builtIn ? '' : ' (mine)'}
                              </option>
                            ))}
                          </select>
                          {t && !t.builtIn && (
                            <button type="button" onClick={() => setEditing(t)} className="px-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50" aria-label="Edit this template" title="Edit this template">
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </Field>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Which depots" hint="Each person still only receives the depots assigned to them.">
                        <ScopeEditor value={s.scope} onChange={(scope) => setSchedule(s.id, { scope })} depots={state.depots} regions={state.regions} />
                      </Field>
                      <Field label="Which dates" hint="Sundays and public holidays are never counted.">
                        <PeriodSelect value={s.period} onChange={(period) => setSchedule(s.id, { period })} />
                      </Field>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-4">
                      <Field label="How often">
                        <select className={inputCls} value={s.frequency} onChange={(e) => setSchedule(s.id, { frequency: e.target.value as any })}>
                          <option value="daily">Every day</option>
                          <option value="weekly">Every week</option>
                          <option value="monthly">Every month</option>
                        </select>
                      </Field>
                      {s.frequency === 'weekly' && (
                        <Field label="On">
                          <select className={inputCls} value={s.weekday} onChange={(e) => setSchedule(s.id, { weekday: Number(e.target.value) })}>
                            {WEEK_ORDER.map((d) => (
                              <option key={d} value={d}>{DAYS[d]}</option>
                            ))}
                          </select>
                        </Field>
                      )}
                      {s.frequency === 'monthly' && (
                        <Field label="Day of month">
                          <select className={inputCls} value={s.monthDay} onChange={(e) => setSchedule(s.id, { monthDay: Number(e.target.value) })}>
                            {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                              <option key={d} value={d}>{d}</option>
                            ))}
                          </select>
                        </Field>
                      )}
                      <Field label="Time (Malaysia)">
                        <input type="time" className={inputCls} value={s.time} onChange={(e) => e.target.value && setSchedule(s.id, { time: e.target.value })} />
                      </Field>
                      <Field label="Attach a file">
                        <select className={inputCls} value={s.attachment} onChange={(e) => setSchedule(s.id, { attachment: e.target.value as any })}>
                          <option value="xlsx">Excel (.xlsx)</option>
                          <option value="csv">CSV</option>
                          <option value="none">No file</option>
                        </select>
                      </Field>
                    </div>

                    <Field label="Email subject" hint="Variables: {date} {depots} {missing} {total} {rate} {recipient}">
                      <input className={inputCls} maxLength={200} value={s.subject} onChange={(e) => setSchedule(s.id, { subject: e.target.value })} />
                    </Field>
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input type="checkbox" checked={s.sendWhenNothingFound} onChange={(e) => setSchedule(s.id, { sendWhenNothingFound: e.target.checked })} />
                      Send the email even when there is nothing to report (for example everybody inspected)
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700 flex-wrap">
                      <input type="checkbox" checked={s.onlyIfRateBelow > 0} onChange={(e) => setSchedule(s.id, { onlyIfRateBelow: e.target.checked ? 90 : 0 })} />
                      Send only when the completed % is below
                      <input
                        type="number" min={1} max={100} disabled={s.onlyIfRateBelow === 0}
                        className={`${inputCls} max-w-[80px] disabled:opacity-40`}
                        value={s.onlyIfRateBelow || ''}
                        onChange={(e) => setSchedule(s.id, { onlyIfRateBelow: Math.min(100, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })}
                      />
                      %
                    </label>

                    {/* recipients: staff accounts only */}
                    <div className="space-y-2">
                      <div className="text-[11px] font-bold text-slate-700">Who receives it</div>
                      <div className="flex gap-1.5 flex-wrap">
                        <Chip on={s.recipientMode === 'toggle'} onClick={() => setSchedule(s.id, { recipientMode: 'toggle' })}>
                          Staff with “Email daily reports” turned on
                        </Chip>
                        <Chip on={s.recipientMode === 'pick'} onClick={() => setSchedule(s.id, { recipientMode: 'pick' })}>
                          Pick people
                        </Chip>
                      </div>
                      {s.recipientMode === 'toggle' ? (
                        <div className="text-[11px] text-slate-500 space-y-1">
                          <div>Turn the switch on or off for a person in User Management. Right now:</div>
                          {people.length === 0 ? <div className="text-slate-400">Nobody.</div> : <div className="flex flex-wrap gap-1">{people.map((p) => <span key={p.username} className="bg-slate-100 rounded-full px-2 py-0.5" title={p.email}>{p.name} • {p.assignedDepot}</span>)}</div>}
                        </div>
                      ) : (
                        <div className="border border-slate-200 rounded-xl max-h-56 overflow-auto divide-y divide-slate-100">
                          {state.staff.length === 0 && <div className="p-3 text-xs text-slate-400">No staff accounts.</div>}
                          {state.staff.map((p) => {
                            const on = picked.has(p.username.toLowerCase());
                            return (
                              <label key={p.username} className={`flex items-center gap-2 px-3 py-1.5 text-xs ${p.email ? 'cursor-pointer hover:bg-slate-50' : 'opacity-50 cursor-not-allowed'}`}>
                                <input
                                  type="checkbox"
                                  disabled={!p.email || (!on && s.recipientUsers.length >= MAX_RECIPIENTS)}
                                  checked={on}
                                  onChange={() =>
                                    setSchedule(s.id, { recipientUsers: on ? s.recipientUsers.filter((u) => u.toLowerCase() !== p.username.toLowerCase()) : [...s.recipientUsers, p.username.toLowerCase()] })
                                  }
                                />
                                <span className="font-bold text-slate-800">{p.name}</span>
                                <span className="text-slate-400">{p.username}</span>
                                <span className="ml-auto text-slate-500">{p.email || 'no email — add it in User Management'}</span>
                                <span className="text-[10px] bg-slate-100 rounded px-1.5 py-0.5 text-slate-600">{p.assignedDepot}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                      {s.recipientMode === 'pick' && s.recipientUsers.some((u) => !state.staff.find((p) => p.username.toLowerCase() === u && p.email)) && (
                        <div className="text-[11px] text-amber-700">
                          Some ticked people have no email or are no longer active, so they are skipped: {s.recipientUsers.filter((u) => !state.staff.find((p) => p.username.toLowerCase() === u && p.email)).map(staffName).join(', ')}.
                        </div>
                      )}
                    </div>

                    <ScheduleActions
                      schedule={s}
                      saved={Boolean(saved) && !dirty}
                      busy={busy || !canAct}
                      staff={state.staff}
                      onPreview={() => t && setPreview({ title: s.name, template: t, schedule: s })}
                      onDownload={(format) =>
                        t &&
                        act(() => downloadEmailReportFile({ template: t, scope: s.scope, period: s.period, format }), () => `${format.toUpperCase()} downloaded.`)
                      }
                      onTest={(u) => act(() => sendTestEmailApi(u), (r) => `Test email sent to ${r.entry?.to}.`, () => load(true))}
                      onSendNow={(u) =>
                        act(
                          () => sendEmailReportNowApi(s.id, { username: u || undefined }),
                          (r) => {
                            const sent = (r.results || []).filter((x: any) => x.status === 'sent').length;
                            return `Sent ${sent} of ${(r.results || []).length}. See the Send log for details.`;
                          },
                          (r) => {
                            setState(r);
                          }
                        )
                      }
                      onDelete={() => {
                        if (draft.schedules.length <= 1) return setNotice({ type: 'error', text: 'There must be at least one report.' });
                        if (window.confirm(`Delete the report "${s.name}"? (Remember to press Save changes.)`)) setDraft({ ...draft, schedules: draft.schedules.filter((x) => x.id !== s.id) });
                      }}
                    />
                  </div>
                )}
              </Card>
            );
          })}
          <div className="flex gap-2 items-center">
            <button type="button" disabled={draft.schedules.length >= MAX_SCHEDULES} onClick={() => setPickTemplate(true)} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-white border border-slate-300 hover:bg-slate-50 flex items-center gap-1 disabled:opacity-40">
              <Plus className="w-3.5 h-3.5" /> Add a report
            </button>
            <span className="text-[11px] text-slate-400">Each report = a template + depots + dates + time + people. Up to {MAX_SCHEDULES}.</span>
          </div>
          {pickTemplate && (
            <Card title="Which template?" right={<button type="button" onClick={() => setPickTemplate(false)} className="p-1 rounded hover:bg-slate-100" aria-label="Close"><X className="w-4 h-4" /></button>}>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {state.templates.map((t) => (
                  <button key={t.id} type="button" onClick={() => addSchedule(t)} className="text-left border border-slate-200 hover:border-blue-400 rounded-xl p-3 bg-white">
                    <div className="text-xs font-bold text-slate-900">{t.name}</div>
                    <div className="text-[11px] text-slate-500">{t.description}</div>
                  </button>
                ))}
              </div>
            </Card>
          )}
        </div>
      )}

      {/* ---------------------------------------------------------------- templates */}
      {tab === 'templates' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <p className="text-xs text-slate-500 flex-1">A template is only the layout. Built-in templates cannot be changed: make a copy and change the copy.</p>
            <button
              type="button"
              onClick={() => setEditing(copyTemplate(state.templates.find((t) => t.id === 'tpl_blank') || state.templates[0]))}
              className="px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> New template
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {state.templates.map((t) => {
              const usedBy = draft.schedules.filter((s) => s.templateId === t.id);
              return (
                <Card key={t.id} className="flex flex-col">
                  <div className="flex items-start gap-2">
                    <span className="w-2 h-8 rounded-full shrink-0" style={{ background: t.style.accent }} />
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-slate-900">{t.name}</div>
                      <div className="text-[10px] text-slate-400">{t.builtIn ? 'Built-in' : 'Mine'} • {t.blocks.length} blocks</div>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500 flex-1">{t.description}</p>
                  <div className="flex flex-wrap gap-1">
                    {t.blocks.map((b) => (
                      <span key={b.id} className="text-[10px] bg-slate-100 text-slate-600 rounded px-1.5 py-0.5">{BLOCK_CATALOG[b.type].label}</span>
                    ))}
                  </div>
                  {usedBy.length > 0 && <div className="text-[10px] text-slate-400">Used by: {usedBy.map((s) => s.name).join(', ')}</div>}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button type="button" onClick={() => setPreview({ title: t.name, template: t })} className="px-2 py-1 rounded-lg text-[11px] font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1"><Eye className="w-3 h-3" /> Preview</button>
                    <button type="button" onClick={() => addSchedule(t)} disabled={draft.schedules.length >= MAX_SCHEDULES} className="px-2 py-1 rounded-lg text-[11px] font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1 disabled:opacity-40"><Plus className="w-3 h-3" /> Use</button>
                    <button type="button" onClick={() => setEditing(t.builtIn ? copyTemplate(t) : t)} className="px-2 py-1 rounded-lg text-[11px] font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1">
                      {t.builtIn ? <><Copy className="w-3 h-3" /> Make a copy</> : <><Pencil className="w-3 h-3" /> Edit</>}
                    </button>
                    {!t.builtIn && (
                      <>
                        <button type="button" onClick={() => setEditing(copyTemplate(t))} className="px-2 py-1 rounded-lg text-[11px] font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1"><Copy className="w-3 h-3" /> Copy</button>
                        <button
                          type="button"
                          disabled={usedBy.length > 0 || busy}
                          title={usedBy.length ? 'Used by a report' : 'Delete'}
                          onClick={() => window.confirm(`Delete the template "${t.name}"?`) && act(() => deleteEmailTemplateApi(t.id), () => 'Template deleted.', (r) => setState(r))}
                          className="px-2 py-1 rounded-lg text-[11px] font-bold border border-rose-200 text-rose-700 bg-white hover:bg-rose-50 flex items-center gap-1 disabled:opacity-40"
                        >
                          <Trash2 className="w-3 h-3" /> Delete
                        </button>
                      </>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------------- log */}
      {tab === 'log' && (
        <Card title="Send log" subtitle="The latest 200 emails (sent, failed or skipped). Shown in Malaysia time.">
          {state.log.length === 0 ? (
            <div className="text-xs text-slate-400">Nothing yet.</div>
          ) : (
            <div className="overflow-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-[10px] uppercase text-slate-400">
                    <th className="py-1 pr-3">When</th><th className="pr-3">Report</th><th className="pr-3">For</th><th className="pr-3">To</th><th className="pr-3">Result</th><th>Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {state.log.map((l) => (
                    <tr key={l.id} className="align-top">
                      <td className="py-1.5 pr-3 whitespace-nowrap text-slate-500">{klTime(l.at)}</td>
                      <td className="pr-3">{l.scheduleName} <span className="text-[10px] text-slate-400">{l.trigger}</span></td>
                      <td className="pr-3 whitespace-nowrap">{l.reportDate}</td>
                      <td className="pr-3 break-all">{l.to}</td>
                      <td className="pr-3"><span className={`px-1.5 py-0.5 rounded-full border text-[10px] font-bold ${STATUS_STYLE[l.status]}`}>{l.status}</span></td>
                      <td className="text-slate-500 break-words">{l.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {/* ---------------------------------------------------------------- settings */}
      {tab === 'settings' && (
        <div className="grid gap-3 lg:grid-cols-2">
          <Card title="Privacy and size" subtitle="Applies to every email and file.">
            <label className="flex items-start gap-2 text-xs text-slate-700">
              <input type="checkbox" className="mt-0.5" checked={draft.policy.hidePhoneNumbers} onChange={(e) => setDraft({ ...draft, policy: { ...draft.policy, hidePhoneNumbers: e.target.checked } })} />
              <span><b>Leave phone numbers out</b> of all emails and attached files.</span>
            </label>
            <Field label="Most rows in one table in the email" hint="The attached file always has every row.">
              <input type="number" className={`${inputCls} max-w-[120px]`} min={5} max={500} value={draft.policy.maxRowsPerTable} onChange={(e) => setDraft({ ...draft, policy: { ...draft.policy, maxRowsPerTable: Math.min(500, Math.max(5, Math.trunc(Number(e.target.value)) || 5)) } })} />
            </Field>
            <div className="text-[11px] text-slate-500">
              Sending: {state.mail.configured ? (state.mail.testMode ? 'test mode' : `${state.mail.host}:${state.mail.port} as ${state.mail.from}`) : 'not set up'}.
            </div>
          </Card>
          <Card title="Working days" subtitle="Reports only count these days (and never public holidays).">
            <div className="flex gap-1.5 flex-wrap">
              {WEEK_ORDER.map((d) => {
                const on = draft.workDays.includes(d);
                return (
                  <Chip key={d} on={on} onClick={() => setDraft({ ...draft, workDays: on ? draft.workDays.filter((x) => x !== d) : [...draft.workDays, d].sort() })}>
                    {DAYS[d].slice(0, 3)}
                  </Chip>
                );
              })}
            </div>
            <div className="pt-2 space-y-2">
              <div className="text-[11px] font-bold text-slate-700 flex items-center gap-1"><CalendarOff className="w-3.5 h-3.5" /> Public holidays</div>
              {draft.holidays.length === 0 && <div className="text-[11px] text-slate-400">None added.</div>}
              {draft.holidays.map((h) => (
                <div key={h.date} className="flex items-center gap-2 text-xs">
                  <span className="font-mono">{h.date}</span> <span className="flex-1 text-slate-600">{h.name}</span>
                  <button type="button" onClick={() => setDraft({ ...draft, holidays: draft.holidays.filter((x) => x.date !== h.date) })} className="p-1 rounded hover:bg-rose-50 text-rose-600" aria-label={`Remove ${h.name}`}><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              ))}
              <div className="flex gap-1.5">
                <input type="date" className={inputCls} value={newHoliday.date} onChange={(e) => setNewHoliday({ ...newHoliday, date: e.target.value })} aria-label="Holiday date" />
                <input className={inputCls} placeholder="Name" maxLength={80} value={newHoliday.name} onChange={(e) => setNewHoliday({ ...newHoliday, name: e.target.value })} aria-label="Holiday name" />
                <button
                  type="button"
                  disabled={!newHoliday.date || draft.holidays.some((h) => h.date === newHoliday.date)}
                  onClick={() => {
                    setDraft({ ...draft, holidays: [...draft.holidays, { date: newHoliday.date, name: newHoliday.name.trim() || 'Public holiday' }].sort((a, b) => a.date.localeCompare(b.date)) });
                    setNewHoliday({ date: '', name: '' });
                  }}
                  className="px-2.5 rounded-lg text-xs font-bold bg-blue-600 text-white disabled:opacity-40"
                >
                  Add
                </button>
              </div>
            </div>
          </Card>
        </div>
      )}

      {preview && (
        <PreviewModal
          title={preview.title}
          template={preview.template}
          scope={preview.schedule?.scope || defaultScope()}
          period={preview.schedule?.period || { type: preview.template.suggested.period || defaultPeriod().type }}
          subject={preview.schedule?.subject}
          staff={state.staff}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
};

const NoticeBar: React.FC<{ notice: { type: 'success' | 'error'; text: string }; onClose: () => void }> = ({ notice, onClose }) => (
  <div role="status" className={`text-xs rounded-xl p-3 flex items-center gap-2 border ${notice.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'}`}>
    {notice.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
    <span className="flex-1">{notice.text}</span>
    <button type="button" onClick={onClose} aria-label="Dismiss" className="p-0.5"><X className="w-3.5 h-3.5" /></button>
  </div>
);

const ScheduleActions: React.FC<{
  schedule: EmailSchedule;
  saved: boolean;
  busy: boolean;
  staff: StaffInfo[];
  onPreview: () => void;
  onDownload: (f: 'xlsx' | 'csv') => void;
  onTest: (username: string) => void;
  onSendNow: (username: string) => void;
  onDelete: () => void;
}> = ({ saved, busy, staff, onPreview, onDownload, onTest, onSendNow, onDelete }) => {
  const [to, setTo] = useState('');
  const withEmail = staff.filter((s) => s.email);
  return (
    <div className="border-t border-slate-100 pt-3 space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <button type="button" onClick={onPreview} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1"><Eye className="w-3.5 h-3.5" /> Preview with real data</button>
        <button type="button" onClick={() => onDownload('xlsx')} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1"><Download className="w-3.5 h-3.5" /> Excel</button>
        <button type="button" onClick={() => onDownload('csv')} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1"><Download className="w-3.5 h-3.5" /> CSV</button>
        <div className="flex-1" />
        <button type="button" onClick={onDelete} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-rose-200 text-rose-700 bg-white hover:bg-rose-50 flex items-center gap-1"><Trash2 className="w-3.5 h-3.5" /> Delete report</button>
      </div>
      <div className="flex flex-wrap items-end gap-2 bg-slate-50 border border-slate-200 rounded-xl p-2.5">
        <Field label="Send to one staff member" className="min-w-[220px] flex-1">
          <select className={inputCls} value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose…</option>
            {withEmail.map((s) => (
              <option key={s.username} value={s.username}>{s.name} — {s.email}</option>
            ))}
          </select>
        </Field>
        <button type="button" disabled={busy || !to} onClick={() => onTest(to)} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 flex items-center gap-1"><Send className="w-3.5 h-3.5" /> Send a test mail</button>
        <button type="button" disabled={busy || !to} onClick={() => onSendNow(to)} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 flex items-center gap-1"><Send className="w-3.5 h-3.5" /> Send this report to them now</button>
        <button
          type="button"
          disabled={busy}
          onClick={() => window.confirm('Send this report now to everybody on its list?') && onSendNow('')}
          className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 flex items-center gap-1"
        >
          <Send className="w-3.5 h-3.5" /> Send to everybody now
        </button>
        {!saved && <div className="basis-full text-[11px] text-amber-700">Press “Save changes” first: sending uses the saved report.</div>}
        {withEmail.length === 0 && <div className="basis-full text-[11px] text-slate-500">No staff has an email address yet. Add one in User Management.</div>}
      </div>
    </div>
  );
};
