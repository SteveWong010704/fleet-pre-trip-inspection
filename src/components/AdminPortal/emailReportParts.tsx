import React, { useEffect, useState } from 'react';
import { X, Smartphone, Monitor, AlertTriangle, Loader2, Eye } from 'lucide-react';
import { previewEmailTemplateApi } from '../../lib/api';
import {
  PERIOD_LABELS,
  SCHEDULE_PERIODS,
  type EmailTemplate,
  type PeriodFilter,
  type PeriodType,
  type ScopeFilter,
} from '../../lib/emailTemplateModel';

// Shapes returned by GET /api/email-reports
export interface StaffInfo {
  username: string;
  name: string;
  email: string;
  assignedDepot: string;
  receiveReports: boolean;
}
export interface DepotInfo {
  code: string;
  name: string;
  regionId: string;
}
export interface RegionInfo {
  id: string;
  name: string;
}

export const inputCls =
  'w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';

export const Field: React.FC<{ label: string; hint?: string; className?: string; children: React.ReactNode }> = ({ label, hint, className, children }) => (
  <label className={`block space-y-1 ${className || ''}`}>
    <span className="block text-[11px] font-bold text-slate-700">{label}</span>
    {children}
    {hint && <span className="block text-[10px] text-slate-400">{hint}</span>}
  </label>
);

export const Card: React.FC<{ title?: string; subtitle?: string; right?: React.ReactNode; className?: string; children: React.ReactNode }> = ({
  title,
  subtitle,
  right,
  className,
  children,
}) => (
  <div className={`bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3 ${className || ''}`}>
    {(title || right) && (
      <div className="flex items-start justify-between gap-2">
        <div>
          {title && <h3 className="text-sm font-bold text-slate-900">{title}</h3>}
          {subtitle && <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
        {right}
      </div>
    )}
    {children}
  </div>
);

export const Chip: React.FC<{ on: boolean; onClick: () => void; children: React.ReactNode; title?: string }> = ({ on, onClick, children, title }) => (
  <button
    type="button"
    title={title}
    onClick={onClick}
    aria-pressed={on}
    className={`px-2 py-1 rounded-full border text-[11px] font-bold transition-colors ${
      on ? 'bg-blue-600 border-blue-600 text-white' : 'bg-white border-slate-300 text-slate-600 hover:border-blue-400'
    }`}
  >
    {children}
  </button>
);

const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** All depots / some depots / some regions. An empty choice falls back to "all" on the server. */
export const ScopeEditor: React.FC<{
  value: ScopeFilter;
  onChange: (v: ScopeFilter) => void;
  depots: DepotInfo[];
  regions: RegionInfo[];
}> = ({ value, onChange, depots, regions }) => (
  <div className="space-y-2">
    <div className="flex gap-1.5 flex-wrap">
      <Chip on={value.mode === 'all'} onClick={() => onChange({ mode: 'all', depots: [], regions: [] })}>
        All depots
      </Chip>
      <Chip on={value.mode === 'regions'} onClick={() => onChange({ mode: 'regions', depots: [], regions: value.regions })}>
        By region
      </Chip>
      <Chip on={value.mode === 'depots'} onClick={() => onChange({ mode: 'depots', depots: value.depots, regions: [] })}>
        By depot
      </Chip>
    </div>
    {value.mode === 'regions' && (
      <div className="flex gap-1.5 flex-wrap">
        {regions.length === 0 && <span className="text-[11px] text-slate-400">No regions set up yet.</span>}
        {regions.map((r) => (
          <Chip key={r.id} on={value.regions.includes(r.id)} onClick={() => onChange({ ...value, regions: toggle(value.regions, r.id) })}>
            {r.name}
          </Chip>
        ))}
        {regions.length > 0 && value.regions.length === 0 && <span className="text-[11px] text-amber-700">Tick at least one region (none = all depots).</span>}
      </div>
    )}
    {value.mode === 'depots' && (
      <div className="flex gap-1.5 flex-wrap max-h-32 overflow-auto">
        {depots.map((d) => (
          <Chip key={d.code} on={value.depots.includes(d.code)} title={d.name} onClick={() => onChange({ ...value, depots: toggle(value.depots, d.code) })}>
            {d.code}
          </Chip>
        ))}
        {value.depots.length === 0 && <span className="text-[11px] text-amber-700">Tick at least one depot (none = all depots).</span>}
      </div>
    )}
  </div>
);

/**
 * The email in a frame that is exactly as tall as the email, so the whole message is on the page
 * and there is a single scrollbar. "allow-same-origin" is needed to measure the height; without
 * "allow-scripts" nothing inside the email can run, so it stays harmless.
 */
const AutoHeightFrame: React.FC<{ html: string }> = ({ html }) => {
  const ref = React.useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(400);
  const measure = React.useCallback(() => {
    const doc = ref.current?.contentDocument;
    if (!doc) return;
    const h = Math.max(doc.documentElement?.scrollHeight || 0, doc.body?.scrollHeight || 0);
    if (h > 0) setHeight(h + 8);
  }, []);
  React.useEffect(() => {
    const id = window.setTimeout(measure, 150);
    window.addEventListener('resize', measure);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('resize', measure);
    };
  }, [html, measure]);
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body{margin:0;padding:12px;background:#fff}</style></head><body>${html}</body></html>`;
  return <iframe ref={ref} title="Email preview" sandbox="allow-same-origin" srcDoc={doc} onLoad={measure} scrolling="no" className="w-full border-0 block" style={{ height }} />;
};

export const PeriodSelect: React.FC<{
  value: PeriodFilter;
  onChange: (v: PeriodFilter) => void;
  allowCustom?: boolean;
  className?: string;
}> = ({ value, onChange, allowCustom, className }) => {
  const types: PeriodType[] = allowCustom ? [...SCHEDULE_PERIODS, 'custom'] : SCHEDULE_PERIODS;
  return (
    <div className={`space-y-1.5 ${className || ''}`}>
      <select
        className={inputCls}
        value={value.type}
        onChange={(e) => {
          const type = e.target.value as PeriodType;
          onChange(type === 'custom' ? { type, from: value.from || '', to: value.to || '' } : type === 'lastN' ? { type, days: value.days || 14 } : { type });
        }}
      >
        {types.map((t) => (
          <option key={t} value={t}>
            {PERIOD_LABELS[t]}
          </option>
        ))}
      </select>
      {value.type === 'lastN' && (
        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
          <input type="number" min={1} max={90} className={`${inputCls} max-w-[90px]`} value={value.days || 14} onChange={(e) => onChange({ type: 'lastN', days: Math.min(90, Math.max(1, Math.trunc(Number(e.target.value)) || 1)) })} />
          days up to yesterday
        </div>
      )}
      {value.type === 'custom' && (
        <div className="flex items-center gap-1.5">
          <input type="date" className={inputCls} value={value.from || ''} onChange={(e) => onChange({ ...value, from: e.target.value, to: value.to && value.to >= e.target.value ? value.to : e.target.value })} />
          <span className="text-[11px] text-slate-400">to</span>
          <input type="date" className={inputCls} value={value.to || ''} min={value.from || undefined} onChange={(e) => onChange({ ...value, to: e.target.value })} />
        </div>
      )}
    </div>
  );
};

interface PreviewResult {
  html: string;
  text: string;
  subject: string;
  problems: string[];
  blockedReason: string;
  nonWorkingReason: string | null;
  period: { label: string; workingDays: number };
  totals: { drivers?: number; inspected?: number; missing?: number } | null;
}

/** The email as people will get it, with real data. Nothing is sent. */
export const PreviewModal: React.FC<{
  title: string;
  template: EmailTemplate;
  scope: ScopeFilter;
  period: PeriodFilter;
  subject?: string;
  staff: StaffInfo[];
  /** Pre-select this person ("view as") */
  asUser?: string;
  onClose: () => void;
}> = ({ title, template, scope, period: initialPeriod, subject, staff, asUser, onClose }) => {
  const [period, setPeriod] = useState<PeriodFilter>(initialPeriod);
  const [username, setUsername] = useState(asUser || '');
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await previewEmailTemplateApi({ template, scope, period, username: username || undefined, subject });
        if (!cancelled) {
          setResult(r as PreviewResult);
          setError('');
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message || 'Could not build the preview.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [template, scope, period, username, subject]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-3" role="dialog" aria-modal="true" aria-label="Email preview">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl h-[96dvh] flex flex-col overflow-hidden">
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <Eye className="w-4 h-4 text-blue-600" /> Preview — {title}
          </h3>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100" aria-label="Close preview">
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-4 py-3 border-b border-slate-100 grid gap-3 sm:grid-cols-3 items-end bg-slate-50">
          <Field label="Dates">
            <PeriodSelect value={period} onChange={setPeriod} allowCustom />
          </Field>
          <Field label="View as" hint="Each person only sees the depots assigned to them.">
            <select className={inputCls} value={username} onChange={(e) => setUsername(e.target.value)}>
              <option value="">Everyone (all chosen depots)</option>
              {staff
                .filter((s) => s.email)
                .map((s) => (
                  <option key={s.username} value={s.username}>
                    {s.name} — {s.assignedDepot}
                  </option>
                ))}
            </select>
          </Field>
          <div className="flex gap-1.5 justify-end">
            <button type="button" onClick={() => setDevice('desktop')} className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 border ${device === 'desktop' ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-300 text-slate-600'}`}>
              <Monitor className="w-3.5 h-3.5" /> Desktop
            </button>
            <button type="button" onClick={() => setDevice('mobile')} className={`px-2.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 border ${device === 'mobile' ? 'bg-blue-600 text-white border-blue-600' : 'bg-white border-slate-300 text-slate-600'}`}>
              <Smartphone className="w-3.5 h-3.5" /> Mobile
            </button>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain bg-slate-200 p-3">
          {error && (
            <div className="bg-rose-50 border border-rose-200 text-rose-800 text-xs rounded-lg p-3 flex gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
            </div>
          )}
          {result && (
            <div className="mx-auto space-y-2" style={{ maxWidth: device === 'mobile' ? 375 : 760 }}>
              <div className="bg-white rounded-lg px-3 py-2 text-xs shadow-sm">
                <span className="text-slate-400">Subject: </span>
                <span className="font-bold text-slate-900">{result.subject}</span>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {result.period.label} • {result.period.workingDays} working day(s)
                </div>
              </div>
              {result.problems.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-lg p-2.5">
                  {result.problems.map((p) => (
                    <div key={p}>• {p}</div>
                  ))}
                </div>
              )}
              {(result.blockedReason || result.nonWorkingReason) && (
                <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-lg p-2.5">
                  {result.nonWorkingReason ? `${result.nonWorkingReason}: nothing is expected, so no email would be sent. ` : ''}
                  {result.blockedReason}
                </div>
              )}
              <div className="bg-white rounded-lg shadow-sm overflow-hidden relative">
                {loading && (
                  <div className="absolute top-2 right-2 text-slate-400">
                    <Loader2 className="w-4 h-4 animate-spin" />
                  </div>
                )}
                {/* sandbox with no permissions: no scripts, no navigation, nothing from the email can run */}
                <AutoHeightFrame html={result.html} />
              </div>
            </div>
          )}
          {!result && !error && (
            <div className="flex justify-center py-10 text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin" />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
