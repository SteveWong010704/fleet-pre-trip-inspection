import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { mApi, rm, dt, type StockRow, type MovementRow } from '../../../lib/maintenanceApi';
import { MOVEMENT_LABELS } from '../../../lib/maintenanceModel';
import { useMaint } from './context';
import { Card, Table, Btn, Notice, Pill, Modal, Field, inputCls, useAction } from './ui';

type Dialog = null | { kind: 'in' | 'transfer' | 'take'; row?: StockRow } | { kind: 'import' };

export function InventoryView() {
  const { setup, version, changed, can } = useMaint();
  const outlets = setup.outlets;
  const [outletId, setOutletId] = useState(outlets.find((o) => o.active)?.id || '');
  const [rows, setRows] = useState<StockRow[]>([]);
  const [moves, setMoves] = useState<MovementRow[]>([]);
  const [search, setSearch] = useState('');
  const [onlyLow, setOnlyLow] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState('');
  const stock = can('inventory');

  useEffect(() => {
    Promise.all([mApi.inventory(outletId), mApi.movements(outletId)]).then(([r, m]) => { setRows(r); setMoves(m.slice(0, 200)); }).catch((e) => setError(e.message));
  }, [outletId, version]);

  const shown = useMemo(() => rows.filter((r) => (!onlyLow || r.low) && (!search || `${r.code} ${r.name} ${r.category}`.toLowerCase().includes(search.toLowerCase()))), [rows, search, onlyLow]);
  const value = rows.reduce((n, r) => n + r.value, 0);

  const exportXlsx = () => {
    const ws = XLSX.utils.json_to_sheet(rows.map((r) => ({ Outlet: r.outletName, Code: r.code, Name: r.name, Category: r.category, Unit: r.unit, Qty: r.qty, 'Avg cost (RM)': r.avgCost, 'Value (RM)': r.value, 'Min stock': r.minStock, Low: r.low ? 'YES' : '' })));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Stock');
    XLSX.writeFile(wb, `Stock_${outletId}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  return (
    <div className="space-y-4">
      {error && <Notice onClose={() => setError('')}>{error}</Notice>}
      <Card title={`Stock · ${rm(value)}`} actions={<>
        <select value={outletId} onChange={(e) => setOutletId(e.target.value)} className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs">{outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search part" className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs w-36" />
        <label className="text-xs flex items-center gap-1"><input type="checkbox" checked={onlyLow} onChange={(e) => setOnlyLow(e.target.checked)} />Low only</label>
        <Btn kind="secondary" onClick={exportXlsx}>Excel</Btn>
        {stock && <><Btn onClick={() => setDialog({ kind: 'in' })}>Stock in</Btn><Btn kind="secondary" onClick={() => setDialog({ kind: 'transfer' })}>Transfer</Btn><Btn kind="secondary" onClick={() => setDialog({ kind: 'import' })}>Import parts</Btn></>}
      </>}>
        <Table head={['Code', 'Part', 'Category', 'In stock', 'Avg cost', 'Value', 'Min', '']} empty="No parts. Add them in Setup › Parts, or import an Excel list."
          rows={shown.map((r) => [
            r.code, <>{r.name}{!r.active && <Pill>inactive</Pill>}</>, r.category,
            <b className={r.low ? 'text-rose-600' : ''}>{r.qty} {r.unit}</b>, rm(r.avgCost), rm(r.value),
            <>{r.minStock}{r.low && <Pill tone="rose">Low</Pill>}</>,
            stock ? <div className="flex gap-1"><Btn kind="ghost" onClick={() => setDialog({ kind: 'in', row: r })}>In</Btn><Btn kind="ghost" onClick={() => setDialog({ kind: 'take', row: r })}>Count</Btn></div> : '',
          ])} />
      </Card>
      <Card title="Stock movements (latest 200)">
        <Table head={['When', 'Part', 'Movement', 'Qty', 'Cost', 'Ref', 'By']} empty="No movements"
          rows={moves.map((m) => [<span className="text-xs">{dt(m.at)}</span>, m.partName, MOVEMENT_LABELS[m.kind], <b className={m.qty < 0 ? 'text-rose-600' : 'text-emerald-700'}>{m.qty > 0 ? '+' : ''}{m.qty} {m.unit}</b>, rm(m.unitCost),
            <span className="text-xs">{[m.ref, m.vendorName, m.note].filter(Boolean).join(' · ')}</span>, <span className="text-xs">{m.by}</span>])} />
      </Card>
      {dialog?.kind === 'import' && <ImportModal outletId={outletId} onClose={() => setDialog(null)} onDone={() => { setDialog(null); changed(); }} />}
      {dialog && dialog.kind !== 'import' && <MoveModal kind={dialog.kind} row={dialog.row} outletId={outletId} onClose={() => setDialog(null)} onDone={() => { setDialog(null); changed(); }} />}
    </div>
  );
}

function MoveModal({ kind, row, outletId, onClose, onDone }: { kind: 'in' | 'transfer' | 'take'; row?: StockRow; outletId: string; onClose: () => void; onDone: () => void }) {
  const { setup } = useMaint();
  const [partId, setPartId] = useState(row?.partId || '');
  const [qty, setQty] = useState(kind === 'take' && row ? String(row.qty) : '');
  const [unitCost, setUnitCost] = useState(row ? String(row.avgCost || '') : '');
  const [vendorId, setVendorId] = useState('');
  const [ref, setRef] = useState('');
  const [note, setNote] = useState('');
  const [to, setTo] = useState(setup.outlets.find((o) => o.id !== outletId)?.id || '');
  const { run, busy, error } = useAction();
  const title = kind === 'in' ? 'Stock in (purchase received)' : kind === 'transfer' ? 'Transfer to another outlet' : `Stock take: ${row?.name}`;
  const save = () => run(async () => {
    if (kind === 'in') await mApi.stockIn({ partId, outletId, qty: Number(qty), unitCost: Number(unitCost), vendorId, ref, note });
    else if (kind === 'transfer') await mApi.transfer({ partId, fromOutletId: outletId, toOutletId: to, qty: Number(qty) });
    else await mApi.stockTake({ partId, outletId, counted: Number(qty), note });
    onDone();
  });
  return (
    <Modal title={title} onClose={onClose} footer={<><Btn kind="secondary" onClick={onClose}>Cancel</Btn><Btn busy={busy} disabled={!partId || qty === ''} onClick={save}>Save</Btn></>}>
      <div className="space-y-3">
        {error && <Notice>{error}</Notice>}
        <Field label="Outlet"><input disabled value={setup.outlets.find((o) => o.id === outletId)?.name || ''} className={inputCls} /></Field>
        {kind !== 'take' && <Field label="Part"><select value={partId} onChange={(e) => setPartId(e.target.value)} className={inputCls}><option value="">Choose…</option>{setup.parts.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name} ({p.unit})</option>)}</select></Field>}
        {kind === 'transfer' && <Field label="To outlet"><select value={to} onChange={(e) => setTo(e.target.value)} className={inputCls}>{setup.outlets.filter((o) => o.id !== outletId).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></Field>}
        <Field label={kind === 'take' ? `Counted quantity (system: ${row?.qty} ${row?.unit})` : 'Quantity'}><input type="number" step="0.1" min="0" value={qty} onChange={(e) => setQty(e.target.value)} className={inputCls} /></Field>
        {kind === 'in' && <>
          <Field label="Unit cost (RM)"><input type="number" step="0.01" min="0" value={unitCost} onChange={(e) => setUnitCost(e.target.value)} className={inputCls} /></Field>
          <Field label="Supplier"><select value={vendorId} onChange={(e) => setVendorId(e.target.value)} className={inputCls}><option value="">-</option>{setup.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
          <Field label="Invoice / DO no."><input value={ref} onChange={(e) => setRef(e.target.value)} className={inputCls} /></Field>
        </>}
        {kind !== 'transfer' && <Field label={kind === 'take' ? 'Reason for a difference' : 'Note'}><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>}
      </div>
    </Modal>
  );
}

function ImportModal({ outletId, onClose, onDone }: { outletId: string; onClose: () => void; onDone: () => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [result, setResult] = useState<{ added: number; updated: number; opening: number; errors: string[] } | null>(null);
  const { run, busy, error, setError } = useAction();
  const read = async (f: File) => {
    try {
      const wb = XLSX.read(await f.arrayBuffer());
      setRows(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' }));
    } catch { setError('Could not read the file'); }
  };
  const template = () => {
    const ws = XLSX.utils.json_to_sheet([{ Code: 'OIL-15W40', Name: 'Engine oil 15W-40', Category: 'Lubricant', Unit: 'L', 'Unit cost': 0, 'Min stock': 40, 'Opening qty': 0 }]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Parts');
    XLSX.writeFile(wb, 'Parts_import_template.xlsx');
  };
  return (
    <Modal title="Import parts list" onClose={onClose} footer={result ? <Btn onClick={onDone}>Done</Btn> : <><Btn kind="secondary" onClick={onClose}>Cancel</Btn><Btn busy={busy} disabled={!rows.length} onClick={() => run(async () => setResult(await mApi.importParts(rows, outletId)))}>Import {rows.length} rows</Btn></>}>
      <div className="space-y-3 text-sm">
        {error && <Notice>{error}</Notice>}
        <p>Columns: <b>Code, Name, Category, Unit, Unit cost, Min stock, Opening qty</b>. An existing code is updated. Opening qty is set only where the outlet has no stock of that part yet.</p>
        <Btn kind="secondary" onClick={template}>Download template</Btn>
        <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) read(f); }} />
        {result && <Notice kind={result.errors.length ? 'info' : 'ok'}>{result.added} added, {result.updated} updated, {result.opening} opening stock.{result.errors.length > 0 && <ul className="list-disc ml-4 mt-1">{result.errors.map((x) => <li key={x}>{x}</li>)}</ul>}</Notice>}
      </div>
    </Modal>
  );
}
