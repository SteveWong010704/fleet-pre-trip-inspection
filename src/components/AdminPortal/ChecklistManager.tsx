import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ListChecks,
  Save,
  Send,
  RotateCcw,
  History,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  Pencil,
  X,
  Smartphone,
  AlertTriangle,
  CheckCircle2,
  Image as ImageIcon,
  Upload,
  Lock,
  RefreshCw,
  FileText,
  Eye,
  MapPin,
} from 'lucide-react';
import type { AdminUser, InspectionCheckItem, InspectionPhoto, Vehicle, Driver } from '../../types';
import {
  fetchChecklistAdmin,
  saveChecklistDraftApi,
  discardChecklistDraftApi,
  restoreChecklistVersionApi,
  publishChecklistApi,
  uploadChecklistSamplePhotoApi,
  fetchDepots,
  type ChecklistAdminState,
  type ChecklistApiError,
} from '../../lib/api';
import {
  CHECKLIST_TEMPLATE_IDS,
  WEEKDAY_NAMES,
  BUILT_IN_SAMPLE_SVG_KEYS,
  builtInSampleSvg,
  cloneChecklistConfig,
  createInspectionItems,
  getBranchSetting,
  getCustomisedBranches,
  normalizeChecklistConfig,
  resolveChecklist,
  validateChecklistConfig,
  type ChecklistBranchSetting,
  type ChecklistCheckpoint,
  type ChecklistConfig,
  type ChecklistFrequency,
  type ChecklistSubCheck,
  type ChecklistTemplateId,
  type ChecklistTexts,
} from '../../lib/checklistModel';
import { Checklist10Points } from '../DriverApp/Checklist10Points';

// ------------------------------------------------------------------ helpers

const FREQ_LABEL: Record<ChecklistFrequency, string> = { daily: 'Daily', weekly: 'Weekly', off: 'Off' };
const FREQ_STYLE: Record<ChecklistFrequency, string> = {
  daily: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  weekly: 'bg-amber-50 text-amber-800 border-amber-200',
  off: 'bg-slate-100 text-slate-500 border-slate-200',
};

const slugify = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50);

const move = <T,>(list: T[], from: number, to: number): T[] => {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  const [x] = next.splice(from, 1);
  next.splice(to, 0, x);
  return next;
};

/** Re-encodes a picked photo as a JPEG of at most 1600px (also drops the phone's EXIF data) */
async function photoFileToDataUrl(file: File, max = 1600): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That file is not a photo.'));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.width * scale));
    canvas.height = Math.max(1, Math.round(img.height * scale));
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** What changed between the published checklist and the draft, in words */
function summarizeChanges(published: ChecklistConfig, draft: ChecklistConfig): string[] {
  const out: string[] = [];
  if (published.weeklyDay !== draft.weeklyDay) {
    out.push(`Weekly day: ${WEEKDAY_NAMES[published.weeklyDay]} → ${WEEKDAY_NAMES[draft.weeklyDay]}`);
  }
  for (const cp of draft.checkpoints) {
    const old = published.checkpoints.find((c) => c.id === cp.id);
    if (!old) out.push(`New checkpoint: ${cp.title}`);
    else if (old.active !== cp.active) out.push(`${cp.active ? 'Switched on' : 'Switched off'}: ${cp.title}`);
    else if (JSON.stringify(old) !== JSON.stringify(cp)) out.push(`Changed: ${cp.title}`);
  }
  for (const t of draft.templates) {
    const old = published.templates.find((x) => x.id === t.id);
    if (!old) continue;
    for (const e of t.entries) {
      const oe = old.entries.find((x) => x.checkpointId === e.checkpointId);
      const title = draft.checkpoints.find((c) => c.id === e.checkpointId)?.title || e.checkpointId;
      const { branchOverrides: newRules, ...newRest } = e;
      const { branchOverrides: oldRules, ...oldRest } = oe || ({} as typeof e);
      if (oe && oe.frequency !== e.frequency) out.push(`${t.id}: ${title} ${FREQ_LABEL[oe.frequency]} → ${FREQ_LABEL[e.frequency]}`);
      else if (oe && JSON.stringify(oldRest) !== JSON.stringify(newRest)) out.push(`${t.id}: ${title} photo slots / sub-checks / wording`);
      const branches = new Set([...Object.keys(newRules || {}), ...Object.keys(oldRules || {})]);
      const changedBranches = [...branches].filter((b) => JSON.stringify(newRules?.[b]) !== JSON.stringify(oldRules?.[b]));
      if (changedBranches.length > 0) out.push(`${t.id}: ${title} — branch rules for ${changedBranches.join(', ')}`);
    }
    // Only a real reorder of existing cards counts (a new checkpoint is simply added at the end)
    const sameOrder = (a: string[], b: string[]) => {
      const common = a.filter((id) => b.includes(id));
      return JSON.stringify(common) === JSON.stringify(b.filter((id) => a.includes(id)));
    };
    if (!sameOrder(old.entries.map((e) => e.checkpointId), t.entries.map((e) => e.checkpointId))) {
      out.push(`${t.id}: card order on the weekly day`);
    }
    if (!sameOrder(old.normalDayOrder, t.normalDayOrder)) out.push(`${t.id}: card order on normal days`);
    if (old.normalDayLabel !== t.normalDayLabel || old.weeklyDayLabel !== t.weeklyDayLabel) out.push(`${t.id}: banner label`);
  }
  if (JSON.stringify(published.texts) !== JSON.stringify(draft.texts)) out.push('Declaration / banner wording');
  return out;
}

const isAllowed = (admin: AdminUser | null, feature: string) =>
  Boolean(admin && (admin.role === 'Global Admin' || admin.username === 'steve' || (admin.permissions || []).includes(feature)));

// ------------------------------------------------------------------ small form parts

const inputCls =
  'w-full bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60';

const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode; className?: string }> = ({ label, hint, children, className }) => (
  <label className={`block space-y-1 ${className || ''}`}>
    <span className="block text-[11px] font-bold text-slate-700">{label}</span>
    {children}
    {hint && <span className="block text-[10px] text-slate-400">{hint}</span>}
  </label>
);

const Section: React.FC<{ title: string; subtitle?: string; children: React.ReactNode; right?: React.ReactNode }> = ({ title, subtitle, children, right }) => (
  <div className="border border-slate-200 rounded-2xl p-4 space-y-3 bg-white">
    <div className="flex items-start justify-between gap-2">
      <div>
        <h4 className="text-xs font-black uppercase tracking-wider text-slate-800">{title}</h4>
        {subtitle && <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>}
      </div>
      {right}
    </div>
    {children}
  </div>
);

const FreqSelect: React.FC<{ value: ChecklistFrequency; onChange: (f: ChecklistFrequency) => void; testId?: string; disabled?: boolean }> = ({ value, onChange, testId, disabled }) => (
  <select
    value={value}
    disabled={disabled}
    data-testid={testId}
    onChange={(e) => onChange(e.target.value as ChecklistFrequency)}
    className={`text-[11px] font-bold rounded-lg border px-2 py-1 cursor-pointer disabled:cursor-not-allowed ${FREQ_STYLE[value]}`}
  >
    <option value="daily">Daily</option>
    <option value="weekly">Weekly</option>
    <option value="off">Off</option>
  </select>
);

const ImagePicker: React.FC<{
  url?: string;
  fallbackSvg?: string;
  disabled?: boolean;
  onUploaded: (url: string) => void;
  onRemove: () => void;
}> = ({ url, fallbackSvg, disabled, onUploaded, onRemove }) => {
  const ref = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const shown = url || fallbackSvg;
  return (
    <div className="flex items-center gap-3">
      <div className="w-28 h-20 rounded-lg bg-slate-900 border border-slate-200 overflow-hidden flex items-center justify-center flex-shrink-0">
        {shown ? (
          <img src={shown} alt="" className="w-full h-full object-contain" onError={(e) => fallbackSvg && (e.currentTarget.src = fallbackSvg)} />
        ) : (
          <ImageIcon className="w-6 h-6 text-slate-500" />
        )}
      </div>
      <div className="space-y-1">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => ref.current?.click()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[11px] font-bold disabled:opacity-50 cursor-pointer"
          >
            {busy ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
            <span>{url ? 'Replace photo' : 'Upload photo'}</span>
          </button>
          {url && (
            <button
              type="button"
              disabled={disabled}
              onClick={onRemove}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-bold disabled:opacity-50 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Remove</span>
            </button>
          )}
        </div>
        {!url && fallbackSvg && <p className="text-[10px] text-slate-400">Showing the built-in drawing</p>}
        {url && <p className="text-[10px] text-slate-400 font-mono break-all">{url}</p>}
        {error && <p className="text-[10px] text-rose-600 font-bold">{error}</p>}
      </div>
      <input
        ref={ref}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setError('');
          setBusy(true);
          try {
            onUploaded(await uploadChecklistSamplePhotoApi(await photoFileToDataUrl(file)));
          } catch (err: any) {
            setError(err.message || 'Upload failed');
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
};

const SubCheckEditor: React.FC<{ list: ChecklistSubCheck[]; onChange: (list: ChecklistSubCheck[]) => void }> = ({ list, onChange }) => (
  <div className="space-y-1.5">
    {list.length === 0 && <p className="text-[11px] text-slate-400">No sub-checks on this card.</p>}
    {list.map((sc, i) => (
      <div key={i} className="grid grid-cols-12 gap-1.5 items-center">
        <input
          className={`${inputCls} col-span-4`}
          value={sc.label}
          placeholder="Text the driver sees"
          onChange={(e) => {
            const next = [...list];
            const autoKey = !sc.key || sc.key === slugify(sc.label);
            next[i] = { ...sc, label: e.target.value, ...(autoKey ? { key: slugify(e.target.value) } : {}) };
            onChange(next);
          }}
        />
        <input
          className={`${inputCls} col-span-4`}
          value={sc.subtext || ''}
          placeholder="Small text under it (optional)"
          onChange={(e) => {
            const next = [...list];
            next[i] = { ...sc, subtext: e.target.value };
            onChange(next);
          }}
        />
        <input
          className={`${inputCls} col-span-2 font-mono`}
          value={sc.key}
          title="Saved with each inspection. Keep it the same once drivers have used it."
          placeholder="key"
          onChange={(e) => {
            const next = [...list];
            next[i] = { ...sc, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') };
            onChange(next);
          }}
        />
        <div className="col-span-2 flex gap-1 justify-end">
          <button type="button" className="p-1 rounded bg-slate-100 cursor-pointer" onClick={() => onChange(move(list, i, i - 1))} title="Move up">
            <ArrowUp className="w-3 h-3" />
          </button>
          <button type="button" className="p-1 rounded bg-slate-100 cursor-pointer" onClick={() => onChange(move(list, i, i + 1))} title="Move down">
            <ArrowDown className="w-3 h-3" />
          </button>
          <button type="button" className="p-1 rounded bg-rose-50 text-rose-600 cursor-pointer" onClick={() => onChange(list.filter((_, j) => j !== i))} title="Remove">
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>
    ))}
    <button
      type="button"
      onClick={() => onChange([...list, { key: '', label: '' }])}
      className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 cursor-pointer"
    >
      <Plus className="w-3 h-3" /> Add sub-check
    </button>
  </div>
);

const LinesEditor: React.FC<{ value: string[]; onChange: (v: string[]) => void; rows?: number; placeholder?: string }> = ({ value, onChange, rows = 4, placeholder }) => {
  // Keep the raw text while typing (so an empty line does not vanish under the cursor)
  const [text, setText] = useState(value.join('\n'));
  useEffect(() => {
    if (text.split('\n').map((l) => l.trim()).filter(Boolean).join('\n') !== value.join('\n')) setText(value.join('\n'));
  }, [value.join('\n')]);
  return (
    <textarea
      className={`${inputCls} font-medium`}
      rows={rows}
      value={text}
      placeholder={placeholder}
      onChange={(e) => {
        setText(e.target.value);
        onChange(e.target.value.split('\n').map((l) => l.trim()).filter(Boolean));
      }}
    />
  );
};

// ------------------------------------------------------------------ phone preview

const PhonePreview: React.FC<{
  config: ChecklistConfig;
  templateId: ChecklistTemplateId;
  branches: string[];
  initialBranch: string;
  onClose: () => void;
}> = ({ config, templateId, branches, initialBranch, onClose }) => {
  const [weekly, setWeekly] = useState(false);
  const [template, setTemplate] = useState<ChecklistTemplateId>(templateId);
  const [branch, setBranch] = useState(initialBranch);
  const configKey = JSON.stringify(config);
  const resolved = useMemo(
    () => resolveChecklist(config, { templateId: template, branch, isWeeklyDay: weekly, version: -1 }),
    [configKey, template, weekly, branch]
  );
  const [items, setItems] = useState<InspectionCheckItem[]>(() => createInspectionItems(resolved));
  const [photos, setPhotos] = useState<InspectionPhoto[]>([]);
  const [done, setDone] = useState(false);
  useEffect(() => {
    setItems(createInspectionItems(resolved));
    setPhotos([]);
    setDone(false);
  }, [resolved]);
  const vehicle = { vehicleNo: 'PREVIEW', truckCategory: template, brand: 'PREVIEW', model: template, branch: branch || 'BL' } as unknown as Vehicle;
  const driver = { name: 'PREVIEW DRIVER', loginId: '0000', employeeId: 'PREVIEW', designation: 'DRIVER', depot: 'BL' } as unknown as Driver;
  const photoCount = resolved.items.reduce((n, i) => n + i.requiredPhotos, 0);

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-md flex flex-col h-[96dvh] max-h-[900px] overflow-hidden">
        <div className="p-3 border-b border-slate-100 space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-black text-slate-900">
              <Smartphone className="w-4 h-4 text-blue-600" />
              <span>Driver phone preview (draft)</span>
            </div>
            <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer" aria-label="Close preview">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {CHECKLIST_TEMPLATE_IDS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTemplate(t)}
                className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${template === t ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600'}`}
              >
                {t}
              </button>
            ))}
            <span className="w-px h-4 bg-slate-200 mx-1" />
            <button type="button" onClick={() => setWeekly(false)} className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${!weekly ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'}`}>
              Normal day
            </button>
            <button type="button" onClick={() => setWeekly(true)} className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${weekly ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-600'}`}>
              {WEEKDAY_NAMES[config.weeklyDay]} (weekly)
            </button>
            <select
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              aria-label="Truck branch"
              className="ml-auto bg-slate-100 border border-slate-200 rounded-lg px-2 py-1 font-bold text-slate-700 cursor-pointer"
            >
              <option value="">Truck of any other branch</option>
              {branches.map((b) => (
                <option key={b} value={b}>Truck of branch {b}</option>
              ))}
            </select>
          </div>
          <p className="text-[10px] text-slate-500">
            {resolved.items.length} cards • {photoCount} photos. Nothing is saved from the preview.
          </p>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden bg-slate-50 p-2">
          {resolved.items.length === 0 ? (
            <div className="text-center text-xs text-slate-500 p-8">No cards on this day.</div>
          ) : done ? (
            <div className="text-center text-xs text-emerald-700 font-bold p-8 space-y-2">
              <CheckCircle2 className="w-8 h-8 mx-auto" />
              <div>End of the cards. Drivers continue to the meter & declaration step.</div>
              <button type="button" onClick={() => setDone(false)} className="text-blue-600 underline cursor-pointer">Back to the cards</button>
            </div>
          ) : (
            <Checklist10Points
              key={`${template}-${weekly}-${resolved.items.map((i) => i.id).join(',')}`}
              previewMode
              vehicle={vehicle}
              driver={driver}
              items={items}
              checklist={resolved}
              onItemsChange={setItems}
              photos={photos}
              onPhotosChange={setPhotos}
              onProceed={() => setDone(true)}
            />
          )}
        </div>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ main screen

export const ChecklistManager: React.FC<{ activeAdmin: AdminUser | null }> = ({ activeAdmin }) => {
  const canEdit = isAllowed(activeAdmin, 'checklist_edit');
  const canPublish = isAllowed(activeAdmin, 'checklist_publish');

  const [server, setServer] = useState<ChecklistAdminState | null>(null);
  const [draft, setDraft] = useState<ChecklistConfig | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string; details?: string[] } | null>(null);
  const [view, setView] = useState<'checkpoints' | 'texts' | 'history'>('checkpoints');
  const [templateId, setTemplateId] = useState<ChecklistTemplateId>('Small Truck');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishNote, setPublishNote] = useState('');
  // '' = the default for every branch; otherwise the branch (depot code) being edited
  const [scope, setScope] = useState('');
  const [depots, setDepots] = useState<{ code: string; name?: string }[]>([]);
  const [branchPick, setBranchPick] = useState<string[]>([]);
  useEffect(() => {
    fetchDepots()
      .then((list) => setDepots(list.map((d) => ({ code: String(d.code || d.id || '').trim().toUpperCase(), name: d.name })).filter((d) => d.code)))
      .catch(() => setDepots([]));
  }, []);
  useEffect(() => setBranchPick([]), [editingId]);
  // The draft as it was when the checkpoint window opened: "Cancel" goes back to it
  const [editSnapshot, setEditSnapshot] = useState<ChecklistConfig | null>(null);
  const cancelEditorRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!editingId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelEditorRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editingId]);

  const load = async () => {
    setLoadError('');
    try {
      const st = await fetchChecklistAdmin();
      setServer(st);
      setDraft(cloneChecklistConfig(st.draft));
    } catch (err: any) {
      setLoadError(err.message || 'Could not load the checklist');
    }
  };
  useEffect(() => {
    load();
  }, []);

  const dirty = Boolean(server && draft && JSON.stringify(normalizeChecklistConfig(draft)) !== JSON.stringify(server.draft));
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const problems = useMemo(
    () => (draft && server ? validateChecklistConfig(normalizeChecklistConfig(draft), server.lockedIds) : []),
    [draft, server]
  );
  const changes = useMemo(() => (server && draft ? summarizeChanges(server.published.config, normalizeChecklistConfig(draft)) : []), [server, draft]);

  if (loadError) {
    return (
      <div className="bg-white border border-rose-200 rounded-2xl p-6 text-sm text-rose-700 space-y-3">
        <div className="font-bold">{loadError}</div>
        <button type="button" onClick={load} className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold cursor-pointer">Try again</button>
      </div>
    );
  }
  if (!server || !draft) {
    return (
      <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-slate-500 text-xs">
        <RefreshCw className="w-6 h-6 animate-spin mx-auto text-blue-600 mb-2" />
        Loading the checklist…
      </div>
    );
  }

  const locked = new Set(server.lockedIds);
  const update = (fn: (d: ChecklistConfig) => void) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = cloneChecklistConfig(prev);
      fn(next);
      return next;
    });
  };
  const templateOf = (d: ChecklistConfig) => d.templates.find((t) => t.id === templateId)!;
  const template = templateOf(draft);
  const cpById = new Map<string, ChecklistCheckpoint>(draft.checkpoints.map((c) => [c.id, c]));
  const entryOf = (d: ChecklistConfig, tid: ChecklistTemplateId, id: string) => {
    const t = d.templates.find((x) => x.id === tid)!;
    let e = t.entries.find((x) => x.checkpointId === id);
    if (!e) {
      e = { checkpointId: id, frequency: 'off', slotFrequency: {} };
      t.entries.push(e);
      t.normalDayOrder.push(id);
    }
    return e;
  };

  // Branches: every depot, plus any branch that already has its own rule
  const branchCodes = [...new Set([...depots.map((d) => d.code), ...getCustomisedBranches(draft)])].sort();
  const depotName = (code: string) => depots.find((d) => d.code === code)?.name;
  const settingOf = (e: ReturnType<typeof entryOf>) => getBranchSetting(e, scope);
  /** Edits the default (branch '') or one branch's own setting (created from the default first) */
  const editSetting = (d: ChecklistConfig, cpId: string, fn: (s: ChecklistBranchSetting) => void, branch: string = scope) => {
    const e = entryOf(d, templateId, cpId);
    if (!branch) return fn(e);
    e.branchOverrides = e.branchOverrides || {};
    if (!e.branchOverrides[branch]) e.branchOverrides[branch] = { frequency: e.frequency, slotFrequency: { ...e.slotFrequency } };
    fn(e.branchOverrides[branch]);
  };
  const resetBranch = (d: ChecklistConfig, cpId: string, branch: string) => {
    const e = entryOf(d, templateId, cpId);
    if (!e.branchOverrides) return;
    delete e.branchOverrides[branch];
    if (Object.keys(e.branchOverrides).length === 0) delete e.branchOverrides;
  };
  const scopeSelect = (testId: string) => (
    <select
      value={scope}
      data-testid={testId}
      onChange={(e) => setScope(e.target.value)}
      className={`${inputCls} ${scope ? '!bg-amber-50 !border-amber-400 font-bold' : ''}`}
    >
      <option value="">All branches (default)</option>
      {branchCodes.map((b) => (
        <option key={b} value={b}>
          Branch {b}
          {depotName(b) && depotName(b) !== b ? ` — ${depotName(b)}` : ''}
          {getCustomisedBranches(draft).includes(b) ? '  • has own rules' : ''}
        </option>
      ))}
    </select>
  );

  const openEditor = (id: string, before: ChecklistConfig = draft) => {
    setEditSnapshot(cloneChecklistConfig(before));
    setEditingId(id);
  };
  const closeEditor = () => {
    setEditingId(null);
    setEditSnapshot(null);
  };
  const editorChanged = Boolean(editSnapshot && JSON.stringify(editSnapshot) !== JSON.stringify(draft));
  const cancelEditor = () => {
    if (editorChanged && !window.confirm('Throw away the changes you made in this window?')) return;
    if (editSnapshot) setDraft(editSnapshot);
    closeEditor();
  };
  cancelEditorRef.current = cancelEditor;

  const run = async (fn: () => Promise<ChecklistAdminState>, success: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const st = await fn();
      setServer(st);
      setDraft(cloneChecklistConfig(st.draft));
      setNotice({ type: 'success', text: success });
      return true;
    } catch (err) {
      const e = err as ChecklistApiError;
      setNotice({ type: 'error', text: e.message, details: e.details });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveDraft = () => run(() => saveChecklistDraftApi(normalizeChecklistConfig(draft), server.draftRevision), 'Draft saved. Drivers are not affected until you publish.');

  const addCheckpoint = () => {
    const before = draft;
    const code = Math.max(0, ...draft.checkpoints.map((c) => c.code)) + 1;
    let id = `checkpoint_${code}`;
    while (cpById.has(id)) id = `${id}_new`;
    update((d) => {
      d.checkpoints.push({
        id,
        code,
        auditName: 'New Checkpoint',
        active: true,
        category: 'General',
        title: 'New Checkpoint',
        subtext: '',
        slots: [{ index: 0, name: 'Photo', shortLabel: 'Photo', description: '' }],
        sample: { enabled: false, title: '', description: '', instructions: [] },
        subChecks: [],
        defectTags: [],
        banner: { icon: 'flash', title: '⚡ MANDATORY: FLASHLIGHT ON (⚡)', subtitle: 'Turn on camera flash before capturing' },
        cameraConfirm: null,
      });
      for (const tid of CHECKLIST_TEMPLATE_IDS) {
        entryOf(d, tid, id).frequency = tid === templateId ? 'daily' : 'off';
      }
    });
    // Cancel in the window removes the new checkpoint again
    openEditor(id, before);
  };

  // ---------------------------------------------------------------- header

  const pub = server.published;
  const header = (
    <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-blue-600 font-bold text-xs uppercase tracking-wider">
            <ListChecks className="w-4 h-4" />
            <span>Checklist Manager</span>
          </div>
          <h2 className="text-lg font-bold text-slate-900 mt-1">Inspection checkpoints, photos & wording</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Drivers use <strong>{pub.version === 0 ? 'the built-in checklist (version 0)' : `version ${pub.version}`}</strong>
            {pub.publishedAt && (
              <>
                {' '}published {new Date(pub.publishedAt).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' })} by {pub.publishedBy}
              </>
            )}
            . Changes are saved as a draft first and reach drivers only when published.
          </p>
          <div className="flex flex-wrap gap-1.5 mt-2 text-[10px] font-bold">
            {dirty && <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200">Unsaved changes</span>}
            {!dirty && server.hasUnpublishedChanges && (
              <span className="px-2 py-0.5 rounded-full bg-blue-100 text-blue-800 border border-blue-200">Saved draft not published yet</span>
            )}
            {!dirty && !server.hasUnpublishedChanges && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200">Draft = published</span>
            )}
            {!canEdit && (
              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 inline-flex items-center gap-1">
                <Lock className="w-3 h-3" /> View only
              </span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 lg:justify-end">
          <button
            type="button"
            onClick={() => setShowPreview(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
          >
            <Smartphone className="w-4 h-4" /> Preview on phone
          </button>
          {canEdit && (
            <>
              <button
                type="button"
                disabled={!dirty || busy}
                onClick={() => setDraft(cloneChecklistConfig(server.draft))}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold disabled:opacity-40 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" /> Undo unsaved
              </button>
              <button
                type="button"
                disabled={!dirty || busy || problems.length > 0}
                onClick={saveDraft}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-40 cursor-pointer"
              >
                <Save className="w-4 h-4" /> Save draft
              </button>
            </>
          )}
          {canPublish && (
            <button
              type="button"
              disabled={dirty || busy || !server.hasUnpublishedChanges || problems.length > 0}
              title={dirty ? 'Save the draft first' : !server.hasUnpublishedChanges ? 'Nothing to publish' : ''}
              onClick={() => {
                setPublishNote('');
                setPublishOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              <Send className="w-4 h-4" /> Publish to drivers
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div
          role={notice.type === 'error' ? 'alert' : 'status'}
          className={`p-3 rounded-xl text-xs font-bold border ${
            notice.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <span>{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="cursor-pointer" aria-label="Dismiss">
              <X className="w-4 h-4" />
            </button>
          </div>
          {notice.details && notice.details.length > 0 && (
            <ul className="list-disc list-inside font-medium mt-1 space-y-0.5">
              {notice.details.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          )}
          {notice.type === 'error' && notice.text.includes('Reload') && (
            <button type="button" onClick={load} className="mt-2 px-2.5 py-1 rounded-lg bg-rose-600 text-white cursor-pointer">Reload</button>
          )}
        </div>
      )}

      {problems.length > 0 && (
        <div className="p-3 rounded-xl text-xs border bg-amber-50 border-amber-200 text-amber-900" data-testid="checklist-problems">
          <div className="font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4" /> Fix these before saving ({problems.length}):
          </div>
          <ul className="list-disc list-inside mt-1 space-y-0.5">
            {problems.slice(0, 12).map((p, i) => (
              <li key={i}>{p}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-xl w-fit text-xs font-bold">
        {[
          { id: 'checkpoints', label: 'Checkpoints & photos', icon: ListChecks },
          { id: 'texts', label: 'Declaration & wording', icon: FileText },
          { id: 'history', label: `Versions (${server.history.length})`, icon: History },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setView(t.id as any)}
            className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 cursor-pointer ${view === t.id ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600'}`}
          >
            <t.icon className="w-3.5 h-3.5" />
            {t.label}
          </button>
        ))}
      </div>
    </div>
  );

  // ---------------------------------------------------------------- checkpoints view

  const weeklyRows = template.entries.filter((e) => cpById.has(e.checkpointId));
  const normalRows = template.normalDayOrder.filter((id) => {
    const e = template.entries.find((x) => x.checkpointId === id);
    return e && settingOf(e).frequency === 'daily' && cpById.get(id)?.active;
  });
  const countFor = (weekly: boolean) => {
    const r = resolveChecklist(draft, { templateId, branch: scope, isWeeklyDay: weekly });
    return `${r.items.length} cards • ${r.items.reduce((n, i) => n + i.requiredPhotos, 0)} photos`;
  };

  // Not a disabled <fieldset>: view-only staff must still switch truck type and open cards
  const ro = !canEdit;
  const checkpointsView = (
    <div className="space-y-4 min-w-0">
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
        <Field label="Weekly day" hint="Malaysia time. Weekly checkpoints and photos are added on this day.">
          <select
            className={inputCls}
            value={draft.weeklyDay}
            disabled={ro}
            data-testid="weekly-day"
            onChange={(e) => update((d) => (d.weeklyDay = Number(e.target.value)))}
          >
            {WEEKDAY_NAMES.map((n, i) => (
              <option key={n} value={i}>{n}</option>
            ))}
          </select>
        </Field>
        <div className="md:col-span-2">
          <span className="block text-[11px] font-bold text-slate-700 mb-1">Truck type (template)</span>
          <div className="flex gap-1.5">
            {CHECKLIST_TEMPLATE_IDS.map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTemplateId(t)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${templateId === t ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
        <div className="md:col-span-3 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <Field label="Show cards for branch" hint="Only to look. Exceptions are changed inside each checkpoint (Edit).">
            {scopeSelect('branch-scope')}
          </Field>
          {scope && (
            <div className="md:col-span-2 p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-[11px] text-amber-900 font-semibold flex items-start gap-2">
              <MapPin className="w-4 h-4 flex-shrink-0" />
              <span>
                Showing what trucks of branch <strong>{scope}</strong> get. Rows marked &quot;{scope} exception&quot; differ from the
                default. To change an exception, open the checkpoint with Edit.
              </span>
            </div>
          )}
        </div>
        <Field label="Banner on normal days" hint={`${countFor(false)}. {points} and {photos} show the real counts.`}>
          <input className={inputCls} disabled={ro} value={template.normalDayLabel} onChange={(e) => update((d) => (templateOf(d).normalDayLabel = e.target.value))} />
        </Field>
        <Field label={`Banner on ${WEEKDAY_NAMES[draft.weeklyDay]}`} hint={countFor(true)}>
          <input className={inputCls} disabled={ro} value={template.weeklyDayLabel} onChange={(e) => update((d) => (templateOf(d).weeklyDayLabel = e.target.value))} />
        </Field>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <div className="xl:col-span-2 bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
          <div className="p-3 border-b border-slate-100 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">{templateId}: checkpoints</h3>
              <p className="text-[11px] text-slate-500">
                Order on {WEEKDAY_NAMES[draft.weeklyDay]}. <strong>Daily</strong> = every day, <strong>Weekly</strong> = only on {WEEKDAY_NAMES[draft.weeklyDay]}, <strong>Off</strong> = not for {templateId}.
              </p>
            </div>
            <button
              type="button"
              onClick={addCheckpoint}
              disabled={ro}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold cursor-pointer disabled:opacity-40"
            >
              <Plus className="w-3.5 h-3.5" /> Add checkpoint
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs" data-testid="checkpoint-table">
              <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-2 py-2 text-left">Order</th>
                  <th className="px-2 py-2 text-left">Checkpoint</th>
                  <th className="px-2 py-2 text-left">{templateId}</th>
                  <th className="px-2 py-2 text-left">Photos</th>
                  <th className="px-2 py-2 text-right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {weeklyRows.map((entry, i) => {
                  const cp = cpById.get(entry.checkpointId)!;
                  const st = settingOf(entry);
                  const rules = Object.keys(entry.branchOverrides || {});
                  const daily = cp.slots.filter((s) => (st.slotFrequency[String(s.index)] || 'daily') === 'daily').length;
                  const weekly = cp.slots.filter((s) => (st.slotFrequency[String(s.index)] || 'daily') !== 'off').length;
                  return (
                    <tr key={cp.id} className={`${!cp.active ? 'opacity-50' : ''} ${scope && st.custom ? 'bg-amber-50/60' : ''}`} data-testid={`row-${cp.id}`}>
                      <td className="px-2 py-2 whitespace-nowrap">
                        <button type="button" disabled={ro} className="p-1 rounded bg-slate-100 mr-1 cursor-pointer disabled:opacity-40" title="Move up" onClick={() => update((d) => (templateOf(d).entries = move(templateOf(d).entries, i, i - 1)))}>
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button type="button" disabled={ro} className="p-1 rounded bg-slate-100 cursor-pointer disabled:opacity-40" title="Move down" onClick={() => update((d) => (templateOf(d).entries = move(templateOf(d).entries, i, i + 1)))}>
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </td>
                      <td className="px-2 py-2">
                        <div className="font-bold text-slate-900">
                          <span className="font-mono text-slate-400 mr-1">#{cp.code}</span>
                          {cp.title}
                        </div>
                        <div className="text-[10px] text-slate-400 font-mono flex items-center gap-1">
                          {cp.id}
                          {locked.has(cp.id) && <Lock className="w-2.5 h-2.5" />}
                          {!cp.active && <span className="text-rose-600 font-bold">• switched off</span>}
                          {cp.sample.enabled && <span className="text-emerald-600">• sample photo</span>}
                        </div>
                        {!scope && rules.length > 0 && (
                          <div className="text-[10px] font-bold text-amber-700" data-testid={`rules-${cp.id}`}>
                            Exception: {rules.join(', ')}
                          </div>
                        )}
                        {scope && st.custom && (
                          <div className="text-[10px] font-bold text-amber-700">{scope} exception</div>
                        )}
                      </td>
                      <td className="px-2 py-2">
                        <FreqSelect
                          testId={`freq-${cp.id}`}
                          disabled={ro || Boolean(scope)}
                          value={st.frequency}
                          onChange={(f) => update((d) => editSetting(d, cp.id, (x) => (x.frequency = f)))}
                        />
                      </td>
                      <td className="px-2 py-2 text-[11px] text-slate-600 whitespace-nowrap">
                        {cp.slots.length === 0 ? '—' : daily === weekly ? `${daily}` : `${daily} daily / ${weekly} weekly`}
                      </td>
                      <td className="px-2 py-2 text-right">
                        <button
                          type="button"
                                    onClick={() => openEditor(cp.id)}
                          data-testid={`edit-${cp.id}`}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 text-[11px] font-bold cursor-pointer"
                        >
                          {canEdit ? <Pencil className="w-3 h-3" /> : <Eye className="w-3 h-3" />} {canEdit ? 'Edit' : 'View'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-3 space-y-2 h-fit">
          <h3 className="text-sm font-bold text-slate-900">Order on normal days</h3>
          <p className="text-[11px] text-slate-500">Only the Daily checkpoints of {templateId}.</p>
          <ol className="space-y-1">
            {normalRows.map((id, i) => (
              <li key={id} className="flex items-center gap-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg px-2 py-1">
                <span className="font-mono font-bold text-blue-600 w-5">{i + 1}.</span>
                <span className="flex-1 truncate">{cpById.get(id)?.title}</span>
                <button
                  type="button"
                  disabled={ro}
                  className="p-1 rounded bg-white border border-slate-200 cursor-pointer disabled:opacity-40"
                  title="Move up"
                  onClick={() =>
                    update((d) => {
                      const t = templateOf(d);
                      const prevId = normalRows[i - 1];
                      if (!prevId) return;
                      t.normalDayOrder = move(t.normalDayOrder, t.normalDayOrder.indexOf(id), t.normalDayOrder.indexOf(prevId));
                    })
                  }
                >
                  <ArrowUp className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  disabled={ro}
                  className="p-1 rounded bg-white border border-slate-200 cursor-pointer disabled:opacity-40"
                  title="Move down"
                  onClick={() =>
                    update((d) => {
                      const t = templateOf(d);
                      const nextId = normalRows[i + 1];
                      if (!nextId) return;
                      t.normalDayOrder = move(t.normalDayOrder, t.normalDayOrder.indexOf(id), t.normalDayOrder.indexOf(nextId));
                    })
                  }
                >
                  <ArrowDown className="w-3 h-3" />
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );

  // ---------------------------------------------------------------- texts view

  const setText = (key: keyof ChecklistTexts, value: any) => update((d) => ((d.texts as any)[key] = value));
  const texts = draft.texts;
  const textsView = (
    <fieldset disabled={!canEdit} className="space-y-4 min-w-0">
      <Section title="Declaration (step 3)" subtitle="The tick box the driver must confirm before submitting.">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Card title"><input className={inputCls} value={texts.declarationTitle} onChange={(e) => setText('declarationTitle', e.target.value)} /></Field>
          <Field label="Card subtitle"><input className={inputCls} value={texts.declarationSubtitle} onChange={(e) => setText('declarationSubtitle', e.target.value)} /></Field>
          <Field label="Heading above the statement"><input className={inputCls} value={texts.declarationHeading} onChange={(e) => setText('declarationHeading', e.target.value)} /></Field>
          <Field label="Link to the full rules"><input className={inputCls} value={texts.declarationLinkLabel} onChange={(e) => setText('declarationLinkLabel', e.target.value)} /></Field>
          <Field label="Statement the driver confirms" className="md:col-span-2">
            <textarea className={inputCls} rows={3} value={texts.declarationStatement} onChange={(e) => setText('declarationStatement', e.target.value)} />
          </Field>
        </div>
      </Section>
      <Section title="Full rules (pop-up)">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Title"><input className={inputCls} value={texts.rulesTitle} onChange={(e) => setText('rulesTitle', e.target.value)} /></Field>
          <Field label="Subtitle"><input className={inputCls} value={texts.rulesSubtitle} onChange={(e) => setText('rulesSubtitle', e.target.value)} /></Field>
          <Field label="Introduction" className="md:col-span-2">
            <textarea className={inputCls} rows={2} value={texts.rulesIntro} onChange={(e) => setText('rulesIntro', e.target.value)} />
          </Field>
        </div>
        <div className="space-y-2">
          {texts.rules.map((r, i) => (
            <div key={i} className="grid grid-cols-12 gap-1.5 items-start">
              <input className={`${inputCls} col-span-4`} value={r.title} placeholder="Rule title" onChange={(e) => setText('rules', texts.rules.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
              <textarea className={`${inputCls} col-span-7`} rows={2} value={r.text} placeholder="Rule text" onChange={(e) => setText('rules', texts.rules.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
              <div className="col-span-1 flex flex-col gap-1 items-end">
                <button type="button" className="p-1 rounded bg-slate-100 cursor-pointer" title="Move up" onClick={() => setText('rules', move(texts.rules, i, i - 1))}><ArrowUp className="w-3 h-3" /></button>
                <button type="button" className="p-1 rounded bg-rose-50 text-rose-600 cursor-pointer" title="Remove" onClick={() => setText('rules', texts.rules.filter((_, j) => j !== i))}><Trash2 className="w-3 h-3" /></button>
              </div>
            </div>
          ))}
          <button type="button" onClick={() => setText('rules', [...texts.rules, { title: '', text: '' }])} className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 cursor-pointer">
            <Plus className="w-3 h-3" /> Add rule
          </button>
        </div>
      </Section>
      <Section title="All checkpoints passed (banner)" subtitle="{points} shows the real number of cards.">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <Field label="Title"><input className={inputCls} value={texts.passBannerTitle} onChange={(e) => setText('passBannerTitle', e.target.value)} /></Field>
          <Field label="Text"><input className={inputCls} value={texts.passBannerText} onChange={(e) => setText('passBannerText', e.target.value)} /></Field>
        </div>
      </Section>
    </fieldset>
  );

  // ---------------------------------------------------------------- history view

  const historyRows = [...server.history];
  if (!historyRows.some((h) => h.version === 0)) {
    historyRows.push({ version: 0, publishedAt: '', publishedBy: 'built-in', note: 'Original checklist before the Checklist Manager' });
  }
  const historyView = (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
      <table className="w-full text-xs">
        <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
          <tr>
            <th className="px-3 py-2 text-left">Version</th>
            <th className="px-3 py-2 text-left">Published</th>
            <th className="px-3 py-2 text-left">By</th>
            <th className="px-3 py-2 text-left">Note</th>
            <th className="px-3 py-2 text-right" />
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {historyRows.map((h) => (
            <tr key={h.version}>
              <td className="px-3 py-2 font-mono font-bold">
                v{h.version}
                {h.version === pub.version && <span className="ml-1.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[9px]">LIVE</span>}
              </td>
              <td className="px-3 py-2">{h.publishedAt ? new Date(h.publishedAt).toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' }) : '—'}</td>
              <td className="px-3 py-2">{h.publishedBy}</td>
              <td className="px-3 py-2 text-slate-600">{h.note || '—'}</td>
              <td className="px-3 py-2 text-right">
                {canEdit && (
                  <button
                    type="button"
                    disabled={busy || dirty}
                    title={dirty ? 'Save or undo your unsaved changes first' : 'Copy this version into the draft (publish it afterwards)'}
                    onClick={() => {
                      if (window.confirm(`Replace the draft with version ${h.version}? Drivers are not affected until you publish.`)) {
                        run(() => restoreChecklistVersionApi(h.version, server.draftRevision), `Version ${h.version} copied into the draft. Check it, then publish.`);
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 text-[11px] font-bold disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" /> Restore to draft
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && server.hasUnpublishedChanges && (
        <div className="p-3 border-t border-slate-100 flex justify-end">
          <button
            type="button"
            disabled={busy || dirty}
            onClick={() => {
              if (window.confirm('Throw away the saved draft and start again from the published version?')) {
                run(() => discardChecklistDraftApi(server.draftRevision), 'Draft reset to the published version.');
              }
            }}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-xs font-bold disabled:opacity-40 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" /> Discard saved draft
          </button>
        </div>
      )}
    </div>
  );

  // ---------------------------------------------------------------- checkpoint editor

  const editing = editingId ? cpById.get(editingId) : undefined;
  const editor = editing && (() => {
    const cp = editing;
    const entry = template.entries.find((e) => e.checkpointId === cp.id) || { checkpointId: cp.id, frequency: 'off' as const, slotFrequency: {} };
    const setCp = (fn: (c: ChecklistCheckpoint) => void) => update((d) => fn(d.checkpoints.find((c) => c.id === cp.id)!));
    const setEntry = (fn: (e: ReturnType<typeof entryOf>) => void) => update((d) => fn(entryOf(d, templateId, cp.id)));
    const rules = entry.branchOverrides || {};
    const ruleBranches = Object.keys(rules).sort();
    const setRule = (branch: string, fn: (s: ChecklistBranchSetting) => void) => update((d) => editSetting(d, cp.id, fn, branch));
    const freeBranches = branchCodes.filter((b) => !rules[b]);
    const isLocked = locked.has(cp.id);
    const svg = builtInSampleSvg(cp.sample.fallbackSvg) || undefined;

    const renameId = (raw: string) => {
      const next = raw.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 60);
      if (!next || next === cp.id || cpById.has(next)) return;
      update((d) => {
        d.checkpoints.find((c) => c.id === cp.id)!.id = next;
        for (const t of d.templates) {
          t.entries.forEach((e) => e.checkpointId === cp.id && (e.checkpointId = next));
          t.normalDayOrder = t.normalDayOrder.map((x) => (x === cp.id ? next : x));
        }
      });
      setEditingId(next);
    };
    const deleteNew = () => {
      if (!window.confirm(`Delete "${cp.title}"? It has never been published, so no inspection uses it.`)) return;
      update((d) => {
        d.checkpoints = d.checkpoints.filter((c) => c.id !== cp.id);
        d.templates.forEach((t) => {
          t.entries = t.entries.filter((e) => e.checkpointId !== cp.id);
          t.normalDayOrder = t.normalDayOrder.filter((x) => x !== cp.id);
        });
      });
      closeEditor();
    };

    return (
      <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-start justify-center p-3 sm:p-6 overflow-y-auto">
        <div className="bg-slate-50 rounded-3xl max-w-4xl w-full shadow-2xl border border-slate-200" data-testid="checkpoint-editor">
          <div className="p-4 border-b border-slate-200 bg-white rounded-t-3xl flex items-center justify-between gap-2 sticky top-0 z-10">
            <div>
              <div className="text-[10px] font-mono text-slate-400">#{cp.code} • {cp.id}</div>
              <h3 className="text-base font-black text-slate-900">{cp.title || 'Untitled checkpoint'}</h3>
              <p className="text-[11px] text-slate-500">
                Shared by both truck types. Rows marked <strong>{templateId}</strong> apply only to {templateId}.
              </p>
            </div>
            <button
              type="button"
              onClick={cancelEditor}
              aria-label="Close without keeping changes"
              title="Close (Esc): changes made in this window are thrown away"
              className="p-2 rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
              data-testid="editor-close"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <fieldset disabled={!canEdit} className="p-4 space-y-4 min-w-0">
            <Section title="Basics">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <Field label="ID" hint={isLocked ? 'Used by past inspections: cannot change' : 'Saved with every inspection'}>
                  <input className={`${inputCls} font-mono`} defaultValue={cp.id} disabled={isLocked || !canEdit} onBlur={(e) => renameId(e.target.value)} />
                </Field>
                <Field label="Audit number" hint="Column order in the audit & photo file names">
                  <input type="number" className={inputCls} value={cp.code} onChange={(e) => setCp((c) => (c.code = Math.trunc(Number(e.target.value))))} />
                </Field>
                <Field label="Audit name" className="md:col-span-2">
                  <input className={inputCls} value={cp.auditName} onChange={(e) => setCp((c) => (c.auditName = e.target.value))} />
                </Field>
                <Field label="Category" className="md:col-span-2">
                  <input className={inputCls} value={cp.category} onChange={(e) => setCp((c) => (c.category = e.target.value))} />
                </Field>
                <Field label={`${templateId}: how often (default)`} hint={ruleBranches.length ? `Except ${ruleBranches.join(', ')}` : 'Every branch'}>
                  <FreqSelect testId="default-freq" value={entry.frequency} onChange={(f) => setEntry((e) => (e.frequency = f))} />
                </Field>
                <Field label="Switched on" hint="Off = hidden for every truck type">
                  <input type="checkbox" className="w-4 h-4 accent-blue-600" checked={cp.active} onChange={(e) => setCp((c) => (c.active = e.target.checked))} />
                </Field>
                <Field label="Card title" className="md:col-span-4">
                  <input className={inputCls} value={cp.title} onChange={(e) => setCp((c) => (c.title = e.target.value))} />
                </Field>
                <Field label="Instruction under the title" className="md:col-span-4">
                  <textarea className={inputCls} rows={2} value={cp.subtext} onChange={(e) => setCp((c) => (c.subtext = e.target.value))} />
                </Field>
                <Field label={`${templateId}: title on normal days (optional)`} className="md:col-span-2" hint="Empty = same as above">
                  <input className={inputCls} value={entry.normalDayTitle || ''} onChange={(e) => setEntry((x) => (x.normalDayTitle = e.target.value || undefined))} />
                </Field>
                <Field label={`${templateId}: instruction on normal days (optional)`} className="md:col-span-2" hint="Empty = same as above">
                  <textarea className={inputCls} rows={2} value={entry.normalDaySubtext || ''} onChange={(e) => setEntry((x) => (x.normalDaySubtext = e.target.value || undefined))} />
                </Field>
              </div>
            </Section>

            <Section
              title={`Branch exceptions (${templateId})`}
              subtitle="By the truck's branch. A branch listed here does its own thing; every other branch follows the default above."
            >
              {ruleBranches.length === 0 ? (
                <p className="text-[11px] text-slate-400">No exceptions: every branch follows the default.</p>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-amber-200">
                  <table className="w-full text-xs" data-testid="exception-table">
                    <thead className="bg-amber-50 text-[10px] uppercase tracking-wider text-amber-900">
                      <tr>
                        <th className="px-2 py-1.5 text-left">Branch</th>
                        <th className="px-2 py-1.5 text-left">How often</th>
                        {cp.slots.map((slot) => (
                          <th key={slot.index} className="px-2 py-1.5 text-left normal-case">{slot.shortLabel || slot.name}</th>
                        ))}
                        <th className="px-2 py-1.5" />
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-100 bg-white">
                      {ruleBranches.map((b) => {
                        const rule = rules[b];
                        return (
                          <tr key={b} data-testid={`exception-${b}`}>
                            <td className="px-2 py-1.5 font-mono font-bold whitespace-nowrap">
                              {b}
                              {depotName(b) && depotName(b) !== b && <span className="ml-1 font-sans font-normal text-[10px] text-slate-500">{depotName(b)}</span>}
                            </td>
                            <td className="px-2 py-1.5">
                              <FreqSelect testId={`exception-${b}-freq`} value={rule.frequency} onChange={(f) => setRule(b, (x) => (x.frequency = f))} />
                            </td>
                            {cp.slots.map((slot) => (
                              <td key={slot.index} className="px-2 py-1.5">
                                <FreqSelect
                                  testId={`exception-${b}-slot-${slot.index}`}
                                  disabled={rule.frequency === 'off'}
                                  value={rule.slotFrequency[String(slot.index)] || 'daily'}
                                  onChange={(f) =>
                                    setRule(b, (x) => {
                                      if (f === 'daily') delete x.slotFrequency[String(slot.index)];
                                      else x.slotFrequency[String(slot.index)] = f;
                                    })
                                  }
                                />
                              </td>
                            ))}
                            <td className="px-2 py-1.5 text-right">
                              <button
                                type="button"
                                title={`Remove the exception: ${b} follows the default again`}
                                onClick={() => update((d) => resetBranch(d, cp.id, b))}
                                className="p-1 rounded bg-rose-50 text-rose-600 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 bg-white p-2.5 space-y-2">
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className="font-bold text-slate-700">Add exceptions:</span>
                  <button type="button" className="font-bold text-blue-600 cursor-pointer" onClick={() => setBranchPick(freeBranches)}>Tick all</button>
                  <button type="button" className="font-bold text-blue-600 cursor-pointer" onClick={() => setBranchPick([])}>Untick all</button>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-5 md:grid-cols-8 gap-1 max-h-40 overflow-y-auto" data-testid="branch-grid">
                  {freeBranches.length === 0 && <p className="text-[11px] text-slate-400 col-span-full">Every branch already has an exception.</p>}
                  {freeBranches.map((b) => (
                    <label key={b} className="flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-xs cursor-pointer select-none hover:bg-slate-50" title={depotName(b) || b}>
                      <input
                        type="checkbox"
                        value={b}
                        className="w-4 h-4 accent-blue-600"
                        checked={branchPick.includes(b)}
                        onChange={(e) => setBranchPick((prev) => (e.target.checked ? [...prev, b] : prev.filter((x) => x !== b)))}
                      />
                      <span className="font-mono font-bold text-slate-800">{b}</span>
                    </label>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="font-bold text-slate-700">{branchPick.length} ticked → add as</span>
                  {(['daily', 'weekly', 'off'] as ChecklistFrequency[]).map((f) => (
                    <button
                      key={f}
                      type="button"
                      disabled={branchPick.length === 0}
                      data-testid={`apply-${f}`}
                      onClick={() => {
                        update((d) => branchPick.forEach((b) => editSetting(d, cp.id, (x) => (x.frequency = f), b)));
                        setBranchPick([]);
                      }}
                      className={`px-2.5 py-1 rounded-lg border font-bold cursor-pointer disabled:opacity-40 ${FREQ_STYLE[f]}`}
                    >
                      {FREQ_LABEL[f]}
                    </button>
                  ))}
                  <span className="text-[10px] text-slate-500">Photos start the same as the default; change them in the table.</span>
                </div>
              </div>
            </Section>

            <Section
              title="Photo slots"
              subtitle={`Each slot is one required photo. No slots = no photo for this card. The ${templateId} column is the default; branch exceptions are set in the table above.`}
              right={
                <button
                  type="button"
                  onClick={() =>
                    update((d) => {
                      const c = d.checkpoints.find((x) => x.id === cp.id)!;
                      const index = Math.max(-1, ...c.slots.map((s) => s.index)) + 1;
                      c.slots.push({ index, name: `Photo ${c.slots.length + 1}`, shortLabel: `Photo ${c.slots.length + 1}`, description: '' });
                      // On a checkpoint drivers already use, a new slot starts Off everywhere, so no truck
                      // type or branch suddenly needs an extra photo. Switch it on where it is wanted.
                      if (isLocked) {
                        for (const t of d.templates) {
                          for (const e of t.entries.filter((x) => x.checkpointId === cp.id)) {
                            e.slotFrequency[String(index)] = 'off';
                            Object.values(e.branchOverrides || {}).forEach((o) => (o.slotFrequency[String(index)] = 'off'));
                          }
                        }
                      }
                    })
                  }
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add photo slot
                </button>
              }
            >
              {cp.slots.length === 0 && <p className="text-[11px] text-slate-400">This card asks for no photo.</p>}
              {cp.slots.map((slot, i) => (
                <div key={slot.index} className="border border-slate-200 rounded-xl p-3 space-y-2 bg-slate-50/60">
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
                    <Field label="Name" className="md:col-span-3">
                      <input className={inputCls} value={slot.name} onChange={(e) => setCp((c) => (c.slots[i].name = e.target.value))} />
                    </Field>
                    <Field label="Short label (button)" className="md:col-span-2">
                      <input className={inputCls} value={slot.shortLabel} onChange={(e) => setCp((c) => (c.slots[i].shortLabel = e.target.value))} />
                    </Field>
                    <Field label="Description" className="md:col-span-4">
                      <input className={inputCls} value={slot.description} onChange={(e) => setCp((c) => (c.slots[i].description = e.target.value))} />
                    </Field>
                    <Field label={`${templateId} (default)`} className="md:col-span-2">
                      <FreqSelect
                        testId={`slot-freq-${slot.index}`}
                        value={entry.slotFrequency[String(slot.index)] || 'daily'}
                        onChange={(f) =>
                          setEntry((x) => {
                            if (f === 'daily') delete x.slotFrequency[String(slot.index)];
                            else x.slotFrequency[String(slot.index)] = f;
                          })
                        }
                      />
                    </Field>
                    <div className="md:col-span-1 flex gap-1 justify-end">
                      <button type="button" className="p-1 rounded bg-white border border-slate-200 cursor-pointer" title="Move up" onClick={() => setCp((c) => (c.slots = move(c.slots, i, i - 1)))}>
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        className="p-1 rounded bg-rose-50 text-rose-600 cursor-pointer"
                        title="Remove slot"
                        onClick={() => {
                          if (!isLocked || window.confirm('Drivers have used this checkpoint. Old photos keep their name, but this slot will no longer be asked. Remove it? (Setting it to "Off" is reversible.)')) {
                            update((d) => {
                              const c = d.checkpoints.find((x) => x.id === cp.id)!;
                              c.slots = c.slots.filter((s) => s.index !== slot.index);
                              d.templates.forEach((t) =>
                                t.entries.forEach((e) => {
                                  if (e.checkpointId !== cp.id) return;
                                  delete e.slotFrequency[String(slot.index)];
                                  Object.values(e.branchOverrides || {}).forEach((o) => delete o.slotFrequency[String(slot.index)]);
                                })
                              );
                            });
                          }
                        }}
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                  {cp.sample.enabled && (
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center border-t border-slate-200 pt-2">
                      <div className="md:col-span-5">
                        <span className="block text-[11px] font-bold text-slate-700 mb-1">Sample photo for this slot (optional)</span>
                        <ImagePicker
                          url={slot.sample?.imageUrl}
                          disabled={!canEdit}
                          onUploaded={(url) => setCp((c) => (c.slots[i].sample = { ...(c.slots[i].sample || {}), imageUrl: url }))}
                          onRemove={() => setCp((c) => (c.slots[i].sample = { ...(c.slots[i].sample || {}), imageUrl: undefined }))}
                        />
                      </div>
                      <Field label="Sample title" className="md:col-span-3">
                        <input className={inputCls} value={slot.sample?.title || ''} onChange={(e) => setCp((c) => (c.slots[i].sample = { ...(c.slots[i].sample || {}), title: e.target.value }))} />
                      </Field>
                      <Field label="File name shown" className="md:col-span-4">
                        <input className={inputCls} value={slot.sample?.fileName || ''} onChange={(e) => setCp((c) => (c.slots[i].sample = { ...(c.slots[i].sample || {}), fileName: e.target.value }))} />
                      </Field>
                    </div>
                  )}
                </div>
              ))}
            </Section>

            <Section
              title="Sample photo & guide"
              subtitle="The example the driver sees above the camera buttons."
              right={
                <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 cursor-pointer">
                  <input type="checkbox" className="w-4 h-4 accent-blue-600" checked={cp.sample.enabled} onChange={(e) => setCp((c) => (c.sample.enabled = e.target.checked))} data-testid="sample-enabled" />
                  Show a sample
                </label>
              }
            >
              {cp.sample.enabled ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <ImagePicker
                      url={cp.sample.imageUrl}
                      fallbackSvg={svg}
                      disabled={!canEdit}
                      onUploaded={(url) => setCp((c) => (c.sample.imageUrl = url))}
                      onRemove={() => setCp((c) => (c.sample.imageUrl = undefined))}
                    />
                    <Field label="Built-in drawing when there is no photo">
                      <select className={inputCls} value={cp.sample.fallbackSvg || ''} onChange={(e) => setCp((c) => (c.sample.fallbackSvg = e.target.value || undefined))}>
                        <option value="">None</option>
                        {BUILT_IN_SAMPLE_SVG_KEYS.map((k) => (
                          <option key={k} value={k}>{k}</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                  <div className="space-y-2">
                    <Field label="Title"><input className={inputCls} value={cp.sample.title} onChange={(e) => setCp((c) => (c.sample.title = e.target.value))} /></Field>
                    <Field label="Short guide"><input className={inputCls} value={cp.sample.description} onChange={(e) => setCp((c) => (c.sample.description = e.target.value))} /></Field>
                    <Field label="File name shown"><input className={inputCls} value={cp.sample.fileName || ''} onChange={(e) => setCp((c) => (c.sample.fileName = e.target.value || undefined))} /></Field>
                    <Field label="Instructions (one per line)">
                      <LinesEditor value={cp.sample.instructions} rows={3} onChange={(v) => setCp((c) => (c.sample.instructions = v))} />
                    </Field>
                  </div>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">No sample photo on this card.</p>
              )}
            </Section>

            <Section
              title="Sub-checks (tick boxes)"
              subtitle="All ticked by default. Unticking one marks the card as a defect."
              right={
                <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    className="w-4 h-4 accent-blue-600"
                    checked={Boolean(entry.subChecks)}
                    onChange={(e) => setEntry((x) => (x.subChecks = e.target.checked ? [...cp.subChecks] : undefined))}
                  />
                  Different list for {templateId}
                </label>
              }
            >
              {entry.subChecks ? (
                <>
                  <p className="text-[11px] font-bold text-amber-700">{templateId} only:</p>
                  <SubCheckEditor list={entry.subChecks} onChange={(list) => setEntry((x) => (x.subChecks = list))} />
                </>
              ) : (
                <SubCheckEditor list={cp.subChecks} onChange={(list) => setCp((c) => (c.subChecks = list))} />
              )}
            </Section>

            <Section title="Defect reasons" subtitle="The driver taps these when the card is a defect (one per line).">
              <LinesEditor value={cp.defectTags} rows={5} onChange={(v) => setCp((c) => (c.defectTags = v))} />
            </Section>

            <Section title="Yellow banner on the card">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <Field label="Style">
                  <select className={inputCls} value={cp.banner.icon} onChange={(e) => setCp((c) => (c.banner.icon = e.target.value as 'flash' | 'key'))}>
                    <option value="flash">⚡ Flashlight</option>
                    <option value="key">🔑 Start engine</option>
                  </select>
                </Field>
                <Field label="Title" className="md:col-span-3"><input className={inputCls} value={cp.banner.title} onChange={(e) => setCp((c) => (c.banner.title = e.target.value))} /></Field>
                <Field label="Subtitle" className="md:col-span-4"><input className={inputCls} value={cp.banner.subtitle} onChange={(e) => setCp((c) => (c.banner.subtitle = e.target.value))} /></Field>
              </div>
            </Section>

            <Section
              title="Pop-up before the camera opens"
              subtitle="The driver must confirm it before every photo of this card (e.g. start the engine)."
              right={
                <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    className="w-4 h-4 accent-blue-600"
                    checked={Boolean(cp.cameraConfirm)}
                    onChange={(e) =>
                      setCp((c) => (c.cameraConfirm = e.target.checked ? { title: 'Before you take the photo', subtitle: '', steps: [], confirmLabel: 'OK — OPEN CAMERA' } : null))
                    }
                  />
                  Ask first
                </label>
              }
            >
              {cp.cameraConfirm ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <Field label="Title"><input className={inputCls} value={cp.cameraConfirm.title} onChange={(e) => setCp((c) => (c.cameraConfirm!.title = e.target.value))} /></Field>
                    <Field label="Subtitle"><input className={inputCls} value={cp.cameraConfirm.subtitle} onChange={(e) => setCp((c) => (c.cameraConfirm!.subtitle = e.target.value))} /></Field>
                    <Field label="Button"><input className={inputCls} value={cp.cameraConfirm.confirmLabel} onChange={(e) => setCp((c) => (c.cameraConfirm!.confirmLabel = e.target.value))} /></Field>
                  </div>
                  {cp.cameraConfirm.steps.map((s, i) => (
                    <div key={i} className="grid grid-cols-12 gap-1.5">
                      <input className={`${inputCls} col-span-3`} placeholder="Bold part" value={s.title} onChange={(e) => setCp((c) => (c.cameraConfirm!.steps[i].title = e.target.value))} />
                      <input className={`${inputCls} col-span-8`} placeholder="Step text" value={s.text} onChange={(e) => setCp((c) => (c.cameraConfirm!.steps[i].text = e.target.value))} />
                      <button type="button" className="col-span-1 p-1 rounded bg-rose-50 text-rose-600 cursor-pointer justify-self-end" title="Remove step" onClick={() => setCp((c) => c.cameraConfirm!.steps.splice(i, 1))}>
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                  <button type="button" onClick={() => setCp((c) => c.cameraConfirm!.steps.push({ title: '', text: '' }))} className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 cursor-pointer">
                    <Plus className="w-3 h-3" /> Add step
                  </button>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">The camera opens straight away.</p>
              )}
            </Section>

          </fieldset>
          <div className="p-4 border-t border-slate-200 bg-white rounded-b-3xl flex flex-wrap items-center justify-between gap-2 sticky bottom-0">
            <div className="flex items-center gap-2">
              {canEdit && !isLocked && (
                <button
                  type="button"
                  onClick={deleteNew}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-xs font-bold cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete this new checkpoint
                </button>
              )}
              <span className="text-[10px] text-slate-500 max-w-xs">
                {canEdit ? 'Apply keeps the changes in the draft. Press Save draft, then Publish, before drivers see them.' : 'View only.'}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={cancelEditor}
                data-testid="editor-cancel"
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 cursor-pointer"
              >
                {canEdit ? 'Cancel' : 'Close'}
              </button>
              {canEdit && (
                <button
                  type="button"
                  onClick={closeEditor}
                  data-testid="editor-apply"
                  className="px-4 py-2 rounded-xl text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 cursor-pointer"
                >
                  Apply
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  })();

  // ---------------------------------------------------------------- publish confirmation

  const publishModal = publishOpen && (
    <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4" data-testid="publish-modal">
        <h3 className="text-base font-black text-slate-900">Publish to all drivers?</h3>
        <p className="text-xs text-slate-600">
          Drivers get the new checklist on their next vehicle. A driver already in the middle of an inspection finishes with the old one.
        </p>
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 max-h-56 overflow-y-auto">
          <div className="text-[11px] font-bold text-slate-700 mb-1">What changes ({changes.length}):</div>
          <ul className="list-disc list-inside text-[11px] text-slate-700 space-y-0.5">
            {changes.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
        <Field label="Note for the version history (optional)">
          <input className={inputCls} value={publishNote} maxLength={300} onChange={(e) => setPublishNote(e.target.value)} placeholder="e.g. Brake check every day from December" />
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => setPublishOpen(false)} className="px-4 py-2 text-xs font-bold text-slate-600 rounded-xl hover:bg-slate-100 cursor-pointer">Cancel</button>
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              const ok = await run(() => publishChecklistApi(server.draftRevision, publishNote), 'Published. Drivers get it on their next vehicle.');
              if (ok) setPublishOpen(false);
            }}
            className="px-4 py-2 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'Publishing…' : `Publish version ${Math.max(pub.version, ...server.history.map((h) => h.version)) + 1}`}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {header}
      {view === 'checkpoints' && checkpointsView}
      {view === 'texts' && textsView}
      {view === 'history' && historyView}
      {editor}
      {publishModal}
      {showPreview && (
        <PhonePreview
          config={normalizeChecklistConfig(draft)}
          templateId={templateId}
          branches={branchCodes}
          initialBranch={scope}
          onClose={() => setShowPreview(false)}
        />
      )}
    </div>
  );
};
