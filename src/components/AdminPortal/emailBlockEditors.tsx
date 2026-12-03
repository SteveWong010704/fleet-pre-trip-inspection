/**
 * The two "fine tuning" panels of the template builder: the filters of a block (which drivers,
 * trucks, routes, days and depots it counts) and its format (spacing, colours, table look, column
 * names and order). Both only change props on the block; nothing here can inject markup.
 */
import React, { useEffect, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import {
  ALIGNS,
  BG_COLORS,
  COLORS,
  PADDINGS,
  SORTS,
  TABLE_STYLES,
  type BlockFilters,
  type BlockFormat,
  type BlockType,
  type ColumnDef,
  type EmailBlock,
} from '../../lib/emailTemplateModel';
import { Chip, Field, inputCls } from './emailReportParts';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** What a filter applies to, per block type */
const FILTER_KIND: Partial<Record<BlockType, { drivers?: boolean; trucks?: boolean; depots?: boolean; days?: boolean; missed?: boolean; defect?: boolean; sort?: boolean }>> = {
  kpi: { drivers: true, trucks: true, days: true },
  depotTable: { drivers: true, depots: true, days: true, sort: true },
  depotChart: { drivers: true, depots: true, days: true, sort: true },
  depotRanking: { drivers: true, depots: true, days: true },
  missingDrivers: { drivers: true, depots: true, days: true, missed: true, sort: true },
  repeatMisses: { drivers: true, days: true, missed: true },
  trend: { drivers: true, days: true },
  groundedVehicles: { trucks: true, days: true, defect: true },
  uninspectedVehicles: { trucks: true },
};

const SORT_LABELS: Record<(typeof SORTS)[number], string> = { default: 'Normal order', worst: 'Worst first', best: 'Best first', name: 'By name' };

/** A comma separated list in a text box (kept as typed until you leave the box) */
const ListInput: React.FC<{ value: string[] | undefined; onChange: (v: string[]) => void; placeholder: string }> = ({ value, onChange, placeholder }) => {
  const joined = (value || []).join(', ');
  const [text, setText] = useState(joined);
  useEffect(() => setText(joined), [joined]);
  const commit = () => onChange(text.split(',').map((t) => t.trim()).filter(Boolean));
  return <input className={inputCls} value={text} placeholder={placeholder} maxLength={200} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />;
};

export const FilterEditor: React.FC<{ block: EmailBlock; onChange: (f: BlockFilters | undefined) => void }> = ({ block, onChange }) => {
  const kind = FILTER_KIND[block.type];
  if (!kind) return null;
  const f = block.filters || {};
  const set = (patch: Partial<BlockFilters>) => {
    const next: Record<string, any> = { ...f, ...patch };
    for (const k of Object.keys(next)) {
      const v = next[k];
      if (v === undefined || v === 0 || v === '' || v === 'default' || (Array.isArray(v) && v.length === 0)) delete next[k];
    }
    onChange(Object.keys(next).length ? (next as BlockFilters) : undefined);
  };
  const days = f.weekdays || [];
  const rate = (key: 'maxRate' | 'minRate', label: string) => (
    <Field label={label} hint="0 = off">
      <input type="number" min={0} max={100} className={inputCls} value={f[key] ?? 0} onChange={(e) => set({ [key]: Math.min(100, Math.max(0, Math.trunc(Number(e.target.value)) || 0)) })} />
    </Field>
  );
  return (
    <div className="border-t border-slate-100 pt-3 space-y-2.5">
      <div className="text-[11px] font-bold text-slate-700 flex items-center justify-between">
        Filters
        {block.filters && <button type="button" className="text-[10px] font-bold text-blue-600 hover:underline" onClick={() => onChange(undefined)}>Clear</button>}
      </div>
      {kind.drivers && (
        <Field label="Only these designations" hint="e.g. DRIVER, SALESMAN. Empty = everybody.">
          <ListInput value={f.designations} onChange={(designations) => set({ designations })} placeholder="DRIVER, SALESMAN" />
        </Field>
      )}
      {kind.trucks && (
        <>
          <Field label="Only these truck types">
            <div className="flex gap-1.5 flex-wrap">
              {['Feeder', 'Small Truck'].map((c) => {
                const on = (f.truckCategories || []).includes(c);
                return <Chip key={c} on={on} onClick={() => set({ truckCategories: on ? (f.truckCategories || []).filter((x) => x !== c) : [...(f.truckCategories || []), c] })}>{c}</Chip>;
              })}
            </div>
          </Field>
          <Field label="Only these routes" hint="Route codes, e.g. BL01, BL02. Empty = all routes.">
            <ListInput value={f.routes} onChange={(routes) => set({ routes })} placeholder="BL01, BL02" />
          </Field>
        </>
      )}
      {kind.days && (
        <Field label="Only these days of the week" hint="None ticked = every working day.">
          <div className="flex gap-1 flex-wrap">
            {DAYS.map((d, i) => {
              const on = days.includes(i);
              return <Chip key={d} on={on} onClick={() => set({ weekdays: on ? days.filter((x) => x !== i) : [...days, i].sort() })}>{d}</Chip>;
            })}
          </div>
        </Field>
      )}
      {kind.depots && (
        <div className="grid grid-cols-2 gap-2">
          {rate('maxRate', 'Depots at or below %')}
          {rate('minRate', 'Depots at or above %')}
        </div>
      )}
      {kind.missed && (
        <Field label="Missed at least (working days)" hint="0 = off">
          <input type="number" min={0} max={31} className={inputCls} value={f.minMissedDays ?? 0} onChange={(e) => set({ minMissedDays: Math.min(31, Math.max(0, Math.trunc(Number(e.target.value)) || 0)) })} />
        </Field>
      )}
      {kind.defect && (
        <Field label="Defect contains" hint="e.g. brake. Empty = all.">
          <input className={inputCls} maxLength={60} value={f.defectText || ''} onChange={(e) => set({ defectText: e.target.value })} />
        </Field>
      )}
      {kind.sort && (
        <Field label="Order">
          <select className={inputCls} value={f.sort || 'default'} onChange={(e) => set({ sort: e.target.value as any })}>
            {SORTS.map((s) => <option key={s} value={s}>{SORT_LABELS[s]}</option>)}
          </select>
        </Field>
      )}
    </div>
  );
};

const swatch = (c: string, on: boolean, onClick: () => void, label: string) => (
  <button key={c} type="button" onClick={onClick} aria-label={label} aria-pressed={on} className={`w-5 h-5 rounded-full border-2 ${on ? 'border-slate-900' : 'border-white ring-1 ring-slate-300'}`} style={{ background: c }} />
);

const TABLE_LABELS: Record<(typeof TABLE_STYLES)[number], string> = { grid: 'Grid', striped: 'Striped', compact: 'Compact', plain: 'Plain' };
const HAS_TABLE: BlockType[] = ['depotTable', 'depotRanking', 'missingDrivers', 'repeatMisses', 'groundedVehicles', 'uninspectedVehicles'];

export const FormatEditor: React.FC<{
  block: EmailBlock;
  defs?: ColumnDef[];
  columnKey?: 'columns' | 'metrics';
  onFormat: (f: BlockFormat | undefined) => void;
  onProps: (patch: Record<string, any>, key: string) => void;
}> = ({ block, defs, columnKey, onFormat, onProps }) => {
  const f = block.format || {};
  const set = (patch: Partial<BlockFormat>) => {
    const next: Record<string, any> = { ...f, ...patch };
    for (const k of Object.keys(next)) {
      const v = next[k];
      if (v === undefined || v === false || v === '' || (k === 'align' && v === 'left') || (k === 'padding' && v === 'none')) delete next[k];
    }
    onFormat(Object.keys(next).length ? (next as BlockFormat) : undefined);
  };
  const textual = block.type === 'header' || block.type === 'text' || block.type === 'footer';
  const list: string[] = (columnKey && block.props[columnKey]) || [];
  const labels = f.labels || {};
  const move = (i: number, dir: -1 | 1) => {
    const next = [...list];
    const j = i + dir;
    if (j < 0 || j >= next.length || !columnKey) return;
    [next[i], next[j]] = [next[j], next[i]];
    onProps({ [columnKey]: next }, `${columnKey}-order`);
  };
  return (
    <div className="border-t border-slate-100 pt-3 space-y-2.5">
      <div className="text-[11px] font-bold text-slate-700 flex items-center justify-between">
        Format
        {block.format && <button type="button" className="text-[10px] font-bold text-blue-600 hover:underline" onClick={() => onFormat(undefined)}>Reset</button>}
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Field label="Align">
          <select className={inputCls} value={f.align || 'left'} onChange={(e) => set({ align: e.target.value as any })}>
            {ALIGNS.map((a) => <option key={a} value={a}>{a[0].toUpperCase() + a.slice(1)}</option>)}
          </select>
        </Field>
        <Field label="Space inside">
          <select className={inputCls} value={f.padding || 'none'} onChange={(e) => set({ padding: e.target.value as any })}>
            {PADDINGS.map((a) => <option key={a} value={a}>{a[0].toUpperCase() + a.slice(1)}</option>)}
          </select>
        </Field>
      </div>

      {textual && (
        <div className="flex items-center gap-3 flex-wrap">
          <label className="flex items-center gap-1.5 text-xs text-slate-700"><input type="checkbox" checked={Boolean(f.bold)} onChange={(e) => set({ bold: e.target.checked })} /> <b>Bold</b></label>
          <label className="flex items-center gap-1.5 text-xs text-slate-700"><input type="checkbox" checked={Boolean(f.italic)} onChange={(e) => set({ italic: e.target.checked })} /> <i>Italic</i></label>
        </div>
      )}
      {textual && (
        <Field label="Text colour">
          <div className="flex gap-1.5 flex-wrap">{COLORS.map((c) => swatch(c, (f.color || COLORS[0]) === c, () => set({ color: c === COLORS[0] ? undefined : c }), `Text colour ${c}`))}</div>
        </Field>
      )}
      <Field label="Background">
        <div className="flex gap-1.5 flex-wrap">{BG_COLORS.map((c) => swatch(c, (f.bg || BG_COLORS[0]) === c, () => set({ bg: c === BG_COLORS[0] ? undefined : c }), `Background ${c}`))}</div>
      </Field>
      <label className="flex items-center gap-2 text-xs text-slate-700"><input type="checkbox" checked={Boolean(f.rounded)} onChange={(e) => set({ rounded: e.target.checked })} /> Rounded corners on the background</label>

      {HAS_TABLE.includes(block.type) && (
        <Field label="Table look" hint="Empty = the template's look.">
          <select className={inputCls} value={f.tableStyle || ''} onChange={(e) => set({ tableStyle: (e.target.value || undefined) as any })}>
            <option value="">Same as the template</option>
            {TABLE_STYLES.map((s) => <option key={s} value={s}>{TABLE_LABELS[s]}</option>)}
          </select>
        </Field>
      )}

      {defs && columnKey && list.length > 0 && (
        <Field label="Column order and names" hint="Use the arrows to move a column. Type a new name to rename it; empty = the normal name.">
          <div className="space-y-1">
            {list.map((key, i) => {
              const def = defs.find((d) => d.key === key);
              if (!def) return null;
              return (
                <div key={key} className="flex items-center gap-1">
                  <button type="button" disabled={i === 0} onClick={() => move(i, -1)} className="p-1 rounded hover:bg-slate-100 disabled:opacity-30" aria-label={`Move ${def.label} left`}><ArrowLeft className="w-3 h-3 -rotate-90" /></button>
                  <button type="button" disabled={i === list.length - 1} onClick={() => move(i, 1)} className="p-1 rounded hover:bg-slate-100 disabled:opacity-30" aria-label={`Move ${def.label} right`}><ArrowRight className="w-3 h-3 -rotate-90" /></button>
                  <input
                    className={inputCls}
                    maxLength={40}
                    placeholder={def.label}
                    value={labels[key] || ''}
                    aria-label={`Name of column ${def.label}`}
                    onChange={(e) => {
                      const next = { ...labels, [key]: e.target.value };
                      if (!e.target.value) delete next[key];
                      set({ labels: Object.keys(next).length ? next : undefined });
                    }}
                  />
                </div>
              );
            })}
          </div>
        </Field>
      )}
    </div>
  );
};
