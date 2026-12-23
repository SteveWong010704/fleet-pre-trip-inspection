import React, { useMemo, useRef, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ArrowDown, ArrowLeft, ArrowUp, Copy, Eye, GripVertical, Plus, Redo2, Save, Trash2, Undo2, AlertTriangle } from 'lucide-react';
import {
  ACCENTS,
  BLOCK_CATALOG,
  DATE_FORMATS,
  DATE_FORMAT_LABELS,
  FONT_FAMILIES,
  HEADER_STYLES,
  TABLE_STYLES,
  THEMES,
  BLOCK_TYPES,
  DEPOT_TABLE_COLUMNS,
  EMAIL_VARIABLES,
  FONT_SIZES,
  GROUNDED_COLUMNS,
  KPI_METRICS,
  LIMITS,
  MISSING_COLUMNS,
  OPERATION_PHASES,
  TIMING_COLUMNS,
  UNINSPECTED_COLUMNS,
  WIDTHS,
  defaultPeriod,
  defaultScope,
  newBlock,
  newBlockId,
  templateProblems,
  type BlockType,
  type ColumnDef,
  type EmailBlock,
  type EmailTemplate,
} from '../../lib/emailTemplateModel';
import { FilterEditor, FormatEditor } from './emailBlockEditors';
import { Card, Chip, Field, PeriodSelect, PreviewModal, ScopeEditor, inputCls, type DepotInfo, type RegionInfo, type StaffInfo } from './emailReportParts';

const GROUPS: BlockInfoGroup[] = ['Text & layout', 'Inspection data', 'Vehicles'];
type BlockInfoGroup = (typeof BLOCK_CATALOG)[BlockType]['group'];

const COLUMN_DEFS: Partial<Record<BlockType, ColumnDef[]>> = {
  kpi: KPI_METRICS,
  depotTable: DEPOT_TABLE_COLUMNS,
  missingDrivers: MISSING_COLUMNS,
  repeatMisses: MISSING_COLUMNS,
  groundedVehicles: GROUNDED_COLUMNS,
  uninspectedVehicles: UNINSPECTED_COLUMNS,
  inspectionTiming: TIMING_COLUMNS,
};

/** One line saying what a block is set to, shown on its card */
function summary(b: EmailBlock): string {
  const p = b.props;
  const cols = (defs?: ColumnDef[]) => (defs && Array.isArray(p.columns) ? p.columns.map((k: string) => defs.find((d) => d.key === k)?.label || k).join(', ') : '');
  switch (b.type) {
    case 'header': return String(p.title || '');
    case 'kpi': return p.display === 'sentence' ? 'One sentence' : (p.metrics || []).map((k: string) => KPI_METRICS.find((d) => d.key === k)?.label || k).join(', ');
    case 'depotTable': return cols(DEPOT_TABLE_COLUMNS);
    case 'missingDrivers': return p.layout === 'inline' ? `Route codes per depot • up to ${p.maxRows}` : `${cols(MISSING_COLUMNS)} • up to ${p.maxRows} rows`;
    case 'repeatMisses': return `${p.minMissed}+ days missed • ${cols(MISSING_COLUMNS)}`;
    case 'depotRanking': return `${p.order === 'best' ? 'Best' : 'Worst'} ${p.top} depots`;
    case 'trend': return `Last ${p.days} working days • ${p.view === 'columns' ? 'columns' : 'bars'}`;
    case 'depotChart': return p.onlyProblems ? `Depots to follow up (up to ${p.top})` : p.view === 'stacked' ? 'Done vs not done, by depot' : 'Completed % by depot';
    case 'groundedVehicles': return `${cols(GROUNDED_COLUMNS)} • up to ${p.maxRows} rows`;
    case 'uninspectedVehicles': return `${cols(UNINSPECTED_COLUMNS)} • up to ${p.maxRows} rows`;
    case 'inspectionTiming': return `${(p.phases || []).length === OPERATION_PHASES.length ? 'All inspections' : (p.phases || []).join(', ')} • up to ${p.maxRows} rows`;
    case 'text': return String(p.text || '').slice(0, 90);
    case 'button': return `${p.label || ''} → ${p.url || '(no link)'}`;
    case 'footer': return String(p.text || '').slice(0, 90);
    default: return '';
  }
}

const PaletteItem: React.FC<{ type: BlockType; onAdd: (t: BlockType) => void; disabled: boolean }> = ({ type, onAdd, disabled }) => {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `pal:${type}`, data: { type }, disabled });
  const info = BLOCK_CATALOG[type];
  return (
    <button
      type="button"
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      disabled={disabled}
      onClick={() => onAdd(type)}
      title={`${info.description} — click to add, or drag it into the email`}
      className={`w-full text-left bg-white border border-slate-200 hover:border-blue-400 rounded-lg px-2.5 py-1.5 transition-colors disabled:opacity-40 ${isDragging ? 'opacity-40' : ''}`}
    >
      <span className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
        <Plus className="w-3 h-3 text-blue-600" /> {info.label}
      </span>
      <span className="block text-[10px] text-slate-400 leading-snug">{info.description}</span>
    </button>
  );
};

const SortableBlock: React.FC<{
  block: EmailBlock;
  index: number;
  count: number;
  selected: boolean;
  onSelect: () => void;
  onMove: (dir: -1 | 1) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}> = ({ block, index, count, selected, onSelect, onMove, onDuplicate, onDelete }) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: block.id });
  const info = BLOCK_CATALOG[block.type];
  const text = summary(block);
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`bg-white border rounded-xl px-2 py-2 flex items-start gap-2 ${selected ? 'border-blue-500 ring-2 ring-blue-200' : 'border-slate-200'} ${isDragging ? 'opacity-60 shadow-lg z-10 relative' : ''}`}
    >
      <button type="button" {...attributes} {...listeners} className="p-1 text-slate-400 hover:text-slate-700 cursor-grab touch-none" aria-label={`Drag ${info.label}. Or press space, then use the arrow keys.`}>
        <GripVertical className="w-4 h-4" />
      </button>
      <button type="button" onClick={onSelect} className="flex-1 text-left min-w-0">
        <span className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
          {info.label}
          {block.hideWhenEmpty && <span className="text-[9px] font-bold bg-slate-100 text-slate-500 rounded px-1">hidden when empty</span>}
          {block.placement === 'file' && <span className="text-[9px] font-bold bg-emerald-100 text-emerald-800 rounded px-1">Excel only</span>}
          {block.placement === 'email' && <span className="text-[9px] font-bold bg-sky-100 text-sky-800 rounded px-1">email only</span>}
          {(block.scope || block.period || block.filters) && <span className="text-[9px] font-bold bg-amber-100 text-amber-800 rounded px-1">own filter</span>}
        </span>
        {text && <span className="block text-[11px] text-slate-500 truncate">{text}</span>}
      </button>
      <div className="flex items-center gap-0.5 shrink-0">
        <button type="button" onClick={() => onMove(-1)} disabled={index === 0} className="p-1 rounded hover:bg-slate-100 disabled:opacity-30" aria-label="Move up">
          <ArrowUp className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => onMove(1)} disabled={index === count - 1} className="p-1 rounded hover:bg-slate-100 disabled:opacity-30" aria-label="Move down">
          <ArrowDown className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={onDuplicate} className="p-1 rounded hover:bg-slate-100" aria-label="Duplicate block">
          <Copy className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={onDelete} className="p-1 rounded hover:bg-rose-50 text-rose-600" aria-label="Delete block">
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

const CanvasDrop: React.FC<{ children: React.ReactNode; empty: boolean }> = ({ children, empty }) => {
  const { setNodeRef, isOver } = useDroppable({ id: 'canvas' });
  return (
    <div ref={setNodeRef} className={`space-y-2 min-h-[160px] rounded-xl p-1 ${isOver ? 'bg-blue-50' : ''}`}>
      {children}
      {empty && <div className="border-2 border-dashed border-slate-300 rounded-xl p-8 text-center text-xs text-slate-400">Drag a block here, or click one on the left.</div>}
    </div>
  );
};

export const EmailTemplateBuilder: React.FC<{
  initial: EmailTemplate;
  staff: StaffInfo[];
  depots: DepotInfo[];
  regions: RegionInfo[];
  saving: boolean;
  /** Not saved on the server yet (a new template or a copy): can be saved as it is */
  isNew: boolean;
  onSave: (t: EmailTemplate) => void;
  onClose: () => void;
}> = ({ initial, staff, depots, regions, saving, isNew, onSave, onClose }) => {
  const [hist, setHist] = useState<{ stack: EmailTemplate[]; at: number }>({ stack: [initial], at: 0 });
  const [selectedId, setSelectedId] = useState<string | null>(initial.blocks[0]?.id || null);
  const [dragging, setDragging] = useState<BlockType | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const last = useRef({ key: '', at: 0 });
  const t = hist.stack[hist.at];
  const savedJson = useRef(JSON.stringify(initial));
  const changed = JSON.stringify(t) !== savedJson.current;
  const dirty = changed || isNew;
  const problems = useMemo(() => templateProblems(t), [t]);

  /** key: typing in the same field is one undo step */
  const commit = (next: EmailTemplate, key = '') => {
    const now = Date.now();
    const merge = key && last.current.key === key && now - last.current.at < 1500;
    last.current = { key, at: now };
    setHist((h) => {
      const base = h.stack.slice(0, h.at + 1);
      if (merge) base[base.length - 1] = next;
      else base.push(next);
      const trimmed = base.slice(-60);
      return { stack: trimmed, at: trimmed.length - 1 };
    });
  };
  const undo = () => setHist((h) => ({ ...h, at: Math.max(0, h.at - 1) }));
  const redo = () => setHist((h) => ({ ...h, at: Math.min(h.stack.length - 1, h.at + 1) }));

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const full = t.blocks.length >= LIMITS.blocks;

  const insert = (type: BlockType, at = t.blocks.length) => {
    if (full) return;
    const b = newBlock(type);
    const blocks = [...t.blocks];
    blocks.splice(at, 0, b);
    commit({ ...t, blocks });
    setSelectedId(b.id);
  };
  const updateBlock = (id: string, patch: Partial<EmailBlock>, key = '') => commit({ ...t, blocks: t.blocks.map((b) => (b.id === id ? { ...b, ...patch } : b)) }, key);
  const setProps = (b: EmailBlock, patch: Record<string, any>, key: string) => updateBlock(b.id, { props: { ...b.props, ...patch } }, `${b.id}:${key}`);
  const move = (i: number, dir: -1 | 1) => commit({ ...t, blocks: arrayMove(t.blocks, i, i + dir) });
  const duplicate = (i: number) => {
    if (full) return;
    const copy: EmailBlock = JSON.parse(JSON.stringify(t.blocks[i]));
    copy.id = newBlockId();
    const blocks = [...t.blocks];
    blocks.splice(i + 1, 0, copy);
    commit({ ...t, blocks });
    setSelectedId(copy.id);
  };
  const remove = (i: number) => {
    const blocks = t.blocks.filter((_, k) => k !== i);
    commit({ ...t, blocks });
    if (t.blocks[i].id === selectedId) setSelectedId(blocks[Math.min(i, blocks.length - 1)]?.id || null);
  };

  const onDragStart = (e: DragStartEvent) => {
    const id = String(e.active.id);
    setDragging(id.startsWith('pal:') ? (id.slice(4) as BlockType) : null);
  };
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const activeId = String(e.active.id);
    const overId = e.over ? String(e.over.id) : '';
    if (!overId) return;
    if (activeId.startsWith('pal:')) {
      const type = activeId.slice(4) as BlockType;
      if (!BLOCK_TYPES.includes(type)) return;
      const at = t.blocks.findIndex((b) => b.id === overId);
      insert(type, at >= 0 ? at : t.blocks.length);
      return;
    }
    const from = t.blocks.findIndex((b) => b.id === activeId);
    const to = t.blocks.findIndex((b) => b.id === overId);
    if (from >= 0 && to >= 0 && from !== to) commit({ ...t, blocks: arrayMove(t.blocks, from, to) });
  };

  const selected = t.blocks.find((b) => b.id === selectedId) || null;
  const info = selected ? BLOCK_CATALOG[selected.type] : null;
  const defs = selected ? COLUMN_DEFS[selected.type] : undefined;

  const tickColumns = (b: EmailBlock, key: 'columns' | 'metrics') => (
    <div className="flex flex-wrap gap-1.5">
      {(defs || []).map((d) => {
        const list: string[] = b.props[key] || [];
        const on = list.includes(d.key);
        return (
          <Chip
            key={d.key}
            on={on}
            onClick={() => {
              // a new column goes last; the order can be changed under "Format"
              const next = on ? list.filter((k) => k !== d.key) : [...list, d.key];
              if (next.length === 0) return; // at least one
              setProps(b, { [key]: next }, key);
            }}
          >
            {d.label}
          </Chip>
        );
      })}
    </div>
  );

  const num = (b: EmailBlock, key: string, label: string, min: number, max: number) => (
    <Field label={label}>
      <input type="number" className={inputCls} min={min} max={max} value={b.props[key] ?? ''} onChange={(e) => setProps(b, { [key]: Math.min(max, Math.max(min, Math.trunc(Number(e.target.value)) || min)) }, key)} />
    </Field>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => (!changed || window.confirm('Close without saving your changes?')) && onClose()} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1">
          <ArrowLeft className="w-3.5 h-3.5" /> Cancel
        </button>
        <input className={`${inputCls} max-w-xs font-bold`} value={t.name} maxLength={80} onChange={(e) => commit({ ...t, name: e.target.value }, 'name')} aria-label="Template name" placeholder="Template name" />
        <div className="flex-1" />
        <button type="button" onClick={undo} disabled={hist.at === 0} className="p-1.5 rounded-lg border border-slate-300 bg-white disabled:opacity-40" aria-label="Undo" title="Undo">
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={redo} disabled={hist.at >= hist.stack.length - 1} className="p-1.5 rounded-lg border border-slate-300 bg-white disabled:opacity-40" aria-label="Redo" title="Redo">
          <Redo2 className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => setShowPreview(true)} className="px-2.5 py-1.5 rounded-lg text-xs font-bold border border-slate-300 bg-white hover:bg-slate-50 flex items-center gap-1">
          <Eye className="w-3.5 h-3.5" /> Preview
        </button>
        <button
          type="button"
          disabled={saving || problems.length > 0 || !dirty}
          onClick={() => onSave(t)}
          className="px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 flex items-center gap-1"
        >
          <Save className="w-3.5 h-3.5" /> {saving ? 'Saving…' : 'Save template'}
        </button>
      </div>

      {problems.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs rounded-lg p-2.5 flex gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>{problems.map((p) => <div key={p}>{p}</div>)}</div>
        </div>
      )}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
        <div className="grid gap-3 lg:grid-cols-[210px_minmax(0,1fr)_300px] items-start">
          {/* palette */}
          <Card title="Blocks" subtitle={full ? `Most ${LIMITS.blocks} blocks.` : 'Click, or drag into the email.'} className="lg:sticky lg:top-2">
            {GROUPS.map((g) => (
              <div key={g} className="space-y-1.5">
                <div className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{g}</div>
                {BLOCK_TYPES.filter((type) => BLOCK_CATALOG[type].group === g).map((type) => (
                  <PaletteItem key={type} type={type} disabled={full} onAdd={(x) => insert(x)} />
                ))}
              </div>
            ))}
          </Card>

          {/* canvas */}
          <div className="rounded-2xl bg-slate-100 border border-slate-200 p-3">
            <SortableContext items={t.blocks.map((b) => b.id)} strategy={verticalListSortingStrategy}>
              <CanvasDrop empty={t.blocks.length === 0}>
                {t.blocks.map((b, i) => (
                  <SortableBlock
                    key={b.id}
                    block={b}
                    index={i}
                    count={t.blocks.length}
                    selected={b.id === selectedId}
                    onSelect={() => setSelectedId(b.id)}
                    onMove={(d) => move(i, d)}
                    onDuplicate={() => duplicate(i)}
                    onDelete={() => remove(i)}
                  />
                ))}
              </CanvasDrop>
            </SortableContext>
          </div>

          {/* settings */}
          <div className="space-y-3">
            {selected && info ? (
              <Card title={info.label} subtitle={info.description}>
                {selected.type === 'header' && (
                  <>
                    <Field label="Title"><input className={inputCls} maxLength={200} value={selected.props.title || ''} onChange={(e) => setProps(selected, { title: e.target.value }, 'title')} /></Field>
                    <Field label="Line under the title"><input className={inputCls} maxLength={300} value={selected.props.subtitle || ''} onChange={(e) => setProps(selected, { subtitle: e.target.value }, 'subtitle')} /></Field>
                  </>
                )}
                {selected.type === 'kpi' && (
                  <>
                    <Field label="Show as">
                      <select className={inputCls} value={selected.props.display} onChange={(e) => setProps(selected, { display: e.target.value, metrics: e.target.value === 'cards' && !(selected.props.metrics || []).length ? ['routes', 'inspected', 'missing', 'rate'] : selected.props.metrics }, 'display')}>
                        <option value="cards">Number cards</option>
                        <option value="sentence">One sentence</option>
                      </select>
                    </Field>
                    {selected.props.display === 'cards' && <Field label="Numbers">{tickColumns(selected, 'metrics')}</Field>}
                    {selected.props.display === 'cards' && (
                      <>
                        <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={selected.props.progress !== false} onChange={(e) => setProps(selected, { progress: e.target.checked }, 'progress')} /> Progress bar under the completed %</label>
                        <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={Boolean(selected.props.compare)} onChange={(e) => setProps(selected, { compare: e.target.checked }, 'compare')} /> Compare with the period before (▲ ▼)</label>
                      </>
                    )}
                  </>
                )}
                {selected.type === 'depotTable' && (
                  <>
                    <Field label="Columns">{tickColumns(selected, 'columns')}</Field>
                    <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={selected.props.showTotal !== false} onChange={(e) => setProps(selected, { showTotal: e.target.checked }, 'showTotal')} /> Show a total row</label>
                    <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={selected.props.colorRate !== false} onChange={(e) => setProps(selected, { colorRate: e.target.checked }, 'colorRate')} /> Colour the completed % (green / amber / red)</label>
                    <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={Boolean(selected.props.onlyProblems)} onChange={(e) => setProps(selected, { onlyProblems: e.target.checked }, 'onlyProblems')} /> Only depots with routes not done</label>
                    <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={Boolean(selected.props.okLine)} onChange={(e) => setProps(selected, { okLine: e.target.checked }, 'okLine')} /> Depots that are all done in one grey line</label>
                  </>
                )}
                {selected.type === 'missingDrivers' && (
                  <>
                    <Field label="Show as">
                      <select className={inputCls} value={selected.props.layout || 'table'} onChange={(e) => setProps(selected, { layout: e.target.value }, 'layout')}>
                        <option value="inline">Route codes on one line per depot (BL01, BL04)</option>
                        <option value="table">Table with columns</option>
                      </select>
                    </Field>
                    {selected.props.layout !== 'inline' && (
                      <>
                        <Field label="Columns">{tickColumns(selected, 'columns')}</Field>
                        <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={selected.props.groupByDepot !== false} onChange={(e) => setProps(selected, { groupByDepot: e.target.checked }, 'groupByDepot')} /> One table per depot</label>
                      </>
                    )}
                    <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={Boolean(selected.props.okLine)} onChange={(e) => setProps(selected, { okLine: e.target.checked }, 'okLine')} /> Depots that are all done in one grey line</label>
                    {num(selected, 'maxRows', selected.props.layout === 'inline' ? 'Most route codes shown' : 'Most rows shown', 1, LIMITS.rows)}
                  </>
                )}
                {selected.type === 'depotRanking' && (
                  <>
                    <Field label="Order">
                      <select className={inputCls} value={selected.props.order} onChange={(e) => setProps(selected, { order: e.target.value }, 'order')}>
                        <option value="worst">Worst first</option>
                        <option value="best">Best first</option>
                      </select>
                    </Field>
                    {num(selected, 'top', 'How many depots', 1, 100)}
                  </>
                )}
                {selected.type === 'repeatMisses' && (
                  <>
                    {num(selected, 'minMissed', 'Missed at least (working days)', 2, 31)}
                    <Field label="Columns">{tickColumns(selected, 'columns')}</Field>
                    {num(selected, 'maxRows', 'Most rows shown', 1, LIMITS.rows)}
                  </>
                )}
                {selected.type === 'trend' && (
                  <>
                    {num(selected, 'days', 'Working days shown', 3, 14)}
                    <Field label="Chart">
                      <select className={inputCls} value={selected.props.view || 'bars'} onChange={(e) => setProps(selected, { view: e.target.value }, 'view')}>
                        <option value="bars">Horizontal bars</option>
                        <option value="columns">Columns</option>
                      </select>
                    </Field>
                  </>
                )}
                {selected.type === 'depotChart' && (
                  <>
                    <Field label="Chart">
                      <select className={inputCls} value={selected.props.view || 'rate'} onChange={(e) => setProps(selected, { view: e.target.value }, 'view')}>
                        <option value="rate">Completed % (green / amber / red)</option>
                        <option value="stacked">Done vs not done</option>
                      </select>
                    </Field>
                    {num(selected, 'top', 'Most depots shown', 1, 100)}
                    <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={Boolean(selected.props.onlyProblems)} onChange={(e) => setProps(selected, { onlyProblems: e.target.checked }, 'onlyProblems')} /> Only depots with routes not done ("Depots to follow up")</label>
                    <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={Boolean(selected.props.okLine)} onChange={(e) => setProps(selected, { okLine: e.target.checked }, 'okLine')} /> Depots that are all done in one grey line</label>
                  </>
                )}
                {(selected.type === 'groundedVehicles' || selected.type === 'uninspectedVehicles') && (
                  <>
                    <Field label="Columns">{tickColumns(selected, 'columns')}</Field>
                    {num(selected, 'maxRows', 'Most rows shown', 1, LIMITS.rows)}
                  </>
                )}
                {selected.type === 'inspectionTiming' && (
                  <>
                    <Field label="List the inspections done" hint="Times are set in Manage Route, Depo, Region → Operation times">
                      <div className="flex flex-wrap gap-1.5">
                        {OPERATION_PHASES.map((ph) => {
                          const list: string[] = selected.props.phases || [];
                          const on = list.includes(ph);
                          return (
                            <Chip
                              key={ph}
                              on={on}
                              onClick={() => {
                                const next = OPERATION_PHASES.filter((x) => (x === ph ? !on : list.includes(x)));
                                if (next.length === 0) return; // at least one
                                setProps(selected, { phases: next }, 'phases');
                              }}
                            >
                              {ph}
                            </Chip>
                          );
                        })}
                      </div>
                    </Field>
                    <Field label="Columns">{tickColumns(selected, 'columns')}</Field>
                    {num(selected, 'maxRows', 'Most rows shown', 1, LIMITS.rows)}
                    <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={selected.props.counts !== false} onChange={(e) => setProps(selected, { counts: e.target.checked }, 'counts')} /> Show how many were Before / During / After operation</label>
                  </>
                )}
                {selected.type === 'text' && (
                  <Field label="Text" hint="Variables such as {date} or {missing} are filled in. **bold**, [link text](https://…) and lines starting with - (a list) work.">
                    <textarea className={`${inputCls} min-h-[90px]`} maxLength={LIMITS.text} value={selected.props.text || ''} onChange={(e) => setProps(selected, { text: e.target.value }, 'text')} />
                  </Field>
                )}
                {selected.type === 'button' && (
                  <>
                    <Field label="Button text"><input className={inputCls} maxLength={60} value={selected.props.label || ''} onChange={(e) => setProps(selected, { label: e.target.value }, 'label')} /></Field>
                    <Field label="Link" hint="http(s)://… or a path on this system such as /">
                      <input className={inputCls} value={selected.props.url || ''} onChange={(e) => setProps(selected, { url: e.target.value }, 'url')} />
                    </Field>
                  </>
                )}
                {selected.type === 'footer' && (
                  <Field label="Text"><textarea className={`${inputCls} min-h-[60px]`} maxLength={500} value={selected.props.text || ''} onChange={(e) => setProps(selected, { text: e.target.value }, 'text')} /></Field>
                )}

                {info.hasSheet && (
                  <div className="border-t border-slate-100 pt-3">
                    <Field label="Where does this table go?">
                      <select className={inputCls} value={selected.placement || ''} onChange={(e) => updateBlock(selected.id, { placement: (e.target.value || undefined) as EmailBlock['placement'] })}>
                        <option value="">In the email and in the attached Excel</option>
                        <option value="file">Only in the attached Excel (not shown in the email)</option>
                        <option value="email">Only in the email (no sheet in the Excel)</option>
                      </select>
                    </Field>
                    <p className="mt-1 text-[11px] text-slate-500">Each table is one sheet in the Excel. Add a block and pick "Only in the attached Excel" to give the Excel a sheet the email does not show, e.g. the full "Not done" list.</p>
                  </div>
                )}
                {info.usesData && (
                  <div className="border-t border-slate-100 pt-3 space-y-2.5">
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input type="checkbox" checked={Boolean(selected.hideWhenEmpty)} onChange={(e) => updateBlock(selected.id, { hideWhenEmpty: e.target.checked })} /> Leave this block out when it has nothing to show
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input type="checkbox" checked={Boolean(selected.scope)} onChange={(e) => updateBlock(selected.id, { scope: e.target.checked ? defaultScope() : undefined })} /> Use other depots than the report
                    </label>
                    {selected.scope && <ScopeEditor value={selected.scope} onChange={(scope) => updateBlock(selected.id, { scope })} depots={depots} regions={regions} />}
                    <label className="flex items-center gap-2 text-xs text-slate-700">
                      <input type="checkbox" checked={Boolean(selected.period)} onChange={(e) => updateBlock(selected.id, { period: e.target.checked ? defaultPeriod() : undefined })} /> Use other dates than the report
                    </label>
                    {selected.period && <PeriodSelect value={selected.period} onChange={(period) => updateBlock(selected.id, { period })} />}
                    <p className="text-[10px] text-slate-400">A person never sees more than the depots assigned to them, whatever is chosen here.</p>
                  </div>
                )}
                {info.usesData && <FilterEditor block={selected} onChange={(filters) => updateBlock(selected.id, { filters })} />}
                {selected.type !== 'divider' && (
                  <FormatEditor
                    block={selected}
                    defs={defs}
                    columnKey={selected.type === 'kpi' ? 'metrics' : 'columns'}
                    onFormat={(format) => updateBlock(selected.id, { format })}
                    onProps={(patch, key) => setProps(selected, patch, key)}
                  />
                )}
              </Card>
            ) : (
              <Card title="Block" subtitle="Click a block to change it." children={null} />
            )}

            <Card title="Look">
              <Field label="Colour">
                <div className="flex gap-1.5 flex-wrap">
                  {ACCENTS.map((c) => (
                    <button key={c} type="button" onClick={() => commit({ ...t, style: { ...t.style, accent: c } })} aria-label={`Colour ${c}`} aria-pressed={t.style.accent === c} className={`w-6 h-6 rounded-full border-2 ${t.style.accent === c ? 'border-slate-900' : 'border-white ring-1 ring-slate-300'}`} style={{ background: c }} />
                  ))}
                </div>
              </Field>
              <Field label="Quick looks" hint="Sets the colour, table and title look in one click.">
                <div className="flex gap-1.5 flex-wrap">
                  {THEMES.map((th) => (
                    <button key={th.id} type="button" onClick={() => commit({ ...t, style: { ...t.style, ...th.style } as any })} className="px-2 py-1 rounded-lg text-[11px] font-bold border border-slate-300 bg-white hover:border-blue-400 flex items-center gap-1.5">
                      <span className="w-2.5 h-2.5 rounded-full" style={{ background: th.style.accent }} /> {th.label}
                    </button>
                  ))}
                </div>
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Font">
                  <select className={inputCls} value={t.style.fontFamily} onChange={(e) => commit({ ...t, style: { ...t.style, fontFamily: e.target.value as any } })}>
                    {FONT_FAMILIES.map((f) => <option key={f} value={f}>{f === 'sans' ? 'Sans-serif' : f === 'serif' ? 'Serif' : 'Typewriter'}</option>)}
                  </select>
                </Field>
                <Field label="Dates">
                  <select className={inputCls} value={t.style.dateFormat} onChange={(e) => commit({ ...t, style: { ...t.style, dateFormat: e.target.value as any } })}>
                    {DATE_FORMATS.map((f) => <option key={f} value={f}>{DATE_FORMAT_LABELS[f]}</option>)}
                  </select>
                </Field>
                <Field label="Tables">
                  <select className={inputCls} value={t.style.tableStyle} onChange={(e) => commit({ ...t, style: { ...t.style, tableStyle: e.target.value as any } })}>
                    {TABLE_STYLES.map((f) => <option key={f} value={f}>{f[0].toUpperCase() + f.slice(1)}</option>)}
                  </select>
                </Field>
                <Field label="Title">
                  <select className={inputCls} value={t.style.headerStyle} onChange={(e) => commit({ ...t, style: { ...t.style, headerStyle: e.target.value as any } })}>
                    {HEADER_STYLES.map((f) => <option key={f} value={f}>{f === 'plain' ? 'Plain' : f === 'accent' ? 'Coloured band' : 'Dark band'}</option>)}
                  </select>
                </Field>
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={t.style.rounded} onChange={(e) => commit({ ...t, style: { ...t.style, rounded: e.target.checked } })} /> Rounded corners</label>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Green from (%)"><input type="number" min={1} max={100} className={inputCls} value={t.style.good} onChange={(e) => { const good = Math.min(100, Math.max(1, Math.trunc(Number(e.target.value)) || 1)); commit({ ...t, style: { ...t.style, good, warn: Math.min(t.style.warn, good - 1) } }, 'good'); }} /></Field>
                <Field label="Amber from (%)" hint="Below this is red."><input type="number" min={0} max={99} className={inputCls} value={t.style.warn} onChange={(e) => commit({ ...t, style: { ...t.style, warn: Math.min(t.style.good - 1, Math.max(0, Math.trunc(Number(e.target.value)) || 0)) } }, 'warn')} /></Field>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Text size">
                  <select className={inputCls} value={t.style.fontSize} onChange={(e) => commit({ ...t, style: { ...t.style, fontSize: e.target.value as any } })}>
                    {FONT_SIZES.map((f) => <option key={f} value={f}>{f[0].toUpperCase() + f.slice(1)}</option>)}
                  </select>
                </Field>
                <Field label="Width">
                  <select className={inputCls} value={t.style.width} onChange={(e) => commit({ ...t, style: { ...t.style, width: Number(e.target.value) as any } })}>
                    {WIDTHS.map((w) => <option key={w} value={w}>{w}px</option>)}
                  </select>
                </Field>
              </div>
              <Field label="Name line above the title" hint="e.g. your company name"><input className={inputCls} maxLength={80} value={t.style.brand} onChange={(e) => commit({ ...t, style: { ...t.style, brand: e.target.value } }, 'brand')} /></Field>
              <Field label="Description"><input className={inputCls} maxLength={300} value={t.description} onChange={(e) => commit({ ...t, description: e.target.value }, 'description')} /></Field>
            </Card>

            <Card title="Variables" subtitle="Use these in titles, text and the subject.">
              <div className="space-y-1">
                {EMAIL_VARIABLES.map((v) => (
                  <div key={v.key} className="text-[11px] text-slate-600"><code className="bg-slate-100 rounded px-1 font-bold">{`{${v.key}}`}</code> {v.label}</div>
                ))}
              </div>
            </Card>
          </div>
        </div>
        <DragOverlay>
          {dragging && <div className="bg-white border border-blue-400 rounded-lg px-3 py-2 text-xs font-bold shadow-lg">{BLOCK_CATALOG[dragging].label}</div>}
        </DragOverlay>
      </DndContext>

      {showPreview && <PreviewModal title={t.name || 'Template'} template={t} scope={defaultScope()} period={defaultPeriod()} staff={staff} onClose={() => setShowPreview(false)} />}
    </div>
  );
};
