import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, History, Pencil, RefreshCw, Search, Trash2, Truck, X } from 'lucide-react';
import { OFF_ROAD_LABELS, OFF_ROAD_STATUSES, shiftDay, type OffRoadStatus, type TruckStatusEntry, type TruckStatusRow } from '../../lib/truckStatusModel';
import { deleteTruckStatus, fetchTruckStatus, markTrucksOut, returnTrucks, updateTruckStatus, type TruckStatusList } from '../../lib/truckStatusApi';

const dmy = (d: string) => d.split('-').reverse().join('/');
const daysOut = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
const inputCls = 'w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';
const selectCls = inputCls.replace('w-full ', '');
const btn = 'px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap';
const TONE: Record<OffRoadStatus, string> = { PUSPAKOM: 'bg-violet-100 text-violet-800', WORKSHOP: 'bg-amber-100 text-amber-900', PARKED: 'bg-sky-100 text-sky-900' };

const StatusChip: React.FC<{ status?: OffRoadStatus }> = ({ status }) => (
  <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${status ? TONE[status] : 'bg-emerald-50 text-emerald-800'}`}>
    {status ? OFF_ROAD_LABELS[status] : 'On the road'}
  </span>
);

const Hint: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="text-[11px] text-amber-800 font-semibold mt-1 flex items-center gap-1"><AlertTriangle className="w-3 h-3 shrink-0" />{children}</div>
);

type Dialog =
  | { kind: 'out'; plates: string[]; status: OffRoadStatus }
  | { kind: 'return'; plates: string[]; minDate: string }
  | { kind: 'edit'; entry: TruckStatusEntry };

/** Logistics admin: which trucks are at Puspakom, in the workshop or parked in HQ, so they are not counted as "not done" */
export const TruckStatus: React.FC = () => {
  const [data, setData] = useState<TruckStatusList | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [view, setView] = useState<'trucks' | 'history'>('trucks');
  const [search, setSearch] = useState('');
  const [depot, setDepot] = useState('ALL');
  const [status, setStatus] = useState<'ALL' | 'ROAD' | OffRoadStatus>('ALL');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await fetchTruckStatus());
      setError('');
    } catch (e: any) {
      setError(e.message);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const trucks = useMemo(() => data?.trucks || [], [data]);
  const depots = useMemo(() => Array.from(new Set(trucks.map((t) => t.depot).filter(Boolean))).sort(), [trucks]);
  const depotOf = useMemo(() => new Map(trucks.map((t) => [t.plate, t.depot] as [string, string])), [trucks]);
  const q = search.replace(/\s+/g, '').toUpperCase();
  const matches = (plate: string, d: string, route = '') => (depot === 'ALL' || d === depot) && (!q || plate.includes(q) || route.includes(q));
  const inDepot = trucks.filter((t) => depot === 'ALL' || t.depot === depot);
  const count = (s?: OffRoadStatus) => inDepot.filter((t) => t.current?.status === s).length;
  const shown = trucks.filter((t) => matches(t.plate, t.depot, t.route)
    && (status === 'ALL' || (status === 'ROAD' ? !t.current : t.current?.status === status)));
  const history = (data?.history || []).filter((e) => matches(e.plate, depotOf.get(e.plate) || '') && (status === 'ALL' || e.status === status));

  // Only trucks still on screen: a filter must never leave a hidden truck selected
  const chosen = shown.filter((t) => picked.has(t.plate));
  const toggle = (plate: string) => setPicked((p) => { const n = new Set(p); if (n.has(plate)) n.delete(plate); else n.add(plate); return n; });
  const allShown = shown.length > 0 && chosen.length === shown.length;

  const openReturn = (rows: TruckStatusRow[]) =>
    setDialog({ kind: 'return', plates: rows.map((r) => r.plate), minDate: rows.map((r) => r.current!.from).sort()[rows.length - 1] });

  const done = async (text: string) => {
    setDialog(null);
    setPicked(new Set());
    setMessage(text);
    await load();
  };

  const remove = async (e: TruckStatusEntry) => {
    if (!window.confirm(`Delete this record? ${e.plate} will count as available on those days again.`)) return;
    try { await deleteTruckStatus(e.id); await done(`${e.plate}: record deleted.`); } catch (err: any) { setError(err.message); }
  };

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2"><Truck className="w-5 h-5 text-blue-600" /> Truck Status</h2>
            <p className="text-xs text-slate-500 mt-1 max-w-2xl">
              Mark the trucks that are at Puspakom, in the workshop or parked in HQ. On those days they are left out of the completion rate and are not
              reported as &quot;not done&quot;. If the route is inspected anyway, it still counts as done.
            </p>
          </div>
          <button onClick={load} className={`${btn} border-slate-200 text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 self-start`}><RefreshCw className="w-3.5 h-3.5" /> Refresh</button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5">
          {([['ROAD', 'On the road', count(undefined)], ...OFF_ROAD_STATUSES.map((s) => [s, OFF_ROAD_LABELS[s], count(s)] as const)] as const).map(([key, label, n]) => (
            <button key={key} onClick={() => { setView('trucks'); setStatus(status === key ? 'ALL' : key); }}
              className={`text-left rounded-xl border p-3.5 cursor-pointer transition ${status === key ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-slate-50 hover:border-slate-300'}`}>
              <div className="text-[11px] font-bold text-slate-500">{label}</div>
              <div className="text-xl font-bold font-mono text-slate-900">{n}</div>
            </button>
          ))}
        </div>
      </div>

      {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">{error}</div>}
      {message && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold flex justify-between">
          <span>{message}</span><button aria-label="Close message" onClick={() => setMessage('')} className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
        <div className="p-4 flex flex-wrap items-center gap-2 border-b border-slate-100">
          <div className="flex bg-slate-100 p-1 rounded-xl text-xs font-bold">
            <button onClick={() => setView('trucks')} className={`px-3 py-1.5 rounded-lg cursor-pointer ${view === 'trucks' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600'}`}>Trucks</button>
            <button onClick={() => setView('history')} className={`px-3 py-1.5 rounded-lg cursor-pointer flex items-center gap-1.5 ${view === 'history' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-600'}`}><History className="w-3.5 h-3.5" /> History</button>
          </div>
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search plate or route" aria-label="Search plate or route" className={`${inputCls} !pl-9`} />
          </div>
          <select value={depot} onChange={(e) => setDepot(e.target.value)} aria-label="Depot" className={selectCls}>
            <option value="ALL">All depots</option>
            {depots.map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
          <select value={status} onChange={(e) => setStatus(e.target.value as typeof status)} aria-label="Status" className={selectCls}>
            <option value="ALL">All statuses</option>
            <option value="ROAD">On the road</option>
            {OFF_ROAD_STATUSES.map((s) => <option key={s} value={s}>{OFF_ROAD_LABELS[s]}</option>)}
          </select>
        </div>

        {view === 'trucks' && chosen.length > 0 && (
          <div className="px-4 py-3 bg-blue-50 border-b border-blue-100 flex flex-wrap items-center gap-2 text-xs">
            <strong className="text-blue-900">{chosen.length} selected</strong>
            {OFF_ROAD_STATUSES.map((s) => (
              <button key={s} onClick={() => setDialog({ kind: 'out', plates: chosen.map((c) => c.plate), status: s })} className={`${btn} bg-white border-slate-300 text-slate-800 hover:bg-slate-50`}>{OFF_ROAD_LABELS[s]}</button>
            ))}
            <button disabled={!chosen.every((c) => c.current)} onClick={() => openReturn(chosen)} className={`${btn} bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700`}
              title={chosen.every((c) => c.current) ? undefined : 'Some of the selected trucks are already on the road'}>Back on the road</button>
            <button onClick={() => setPicked(new Set())} className="text-slate-500 font-bold px-2 cursor-pointer">Clear</button>
          </div>
        )}

        <div className="overflow-x-auto">
          {!data ? (
            !error && <div className="py-14 text-center text-xs text-slate-400"><RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />Loading trucks…</div>
          ) : view === 'trucks' ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 border-b border-slate-200">
                  <th className="py-2.5 px-4 w-8"><input type="checkbox" aria-label="Select all shown" checked={allShown}
                    onChange={() => setPicked(allShown ? new Set() : new Set(shown.map((t) => t.plate)))} /></th>
                  <th className="py-2.5 px-2">Truck</th><th className="py-2.5 px-2">Depot</th><th className="py-2.5 px-2">Route</th>
                  <th className="py-2.5 px-2">Status</th><th className="py-2.5 px-2">Since</th><th className="py-2.5 px-2">Note</th><th className="py-2.5 px-4 text-right">Change to</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {shown.map((t) => (
                  <tr key={t.plate} className={picked.has(t.plate) ? 'bg-blue-50/50' : 'hover:bg-slate-50'}>
                    <td className="py-2.5 px-4"><input type="checkbox" aria-label={`Select ${t.plate}`} checked={picked.has(t.plate)} onChange={() => toggle(t.plate)} /></td>
                    <td className="py-2.5 px-2"><div className="font-mono font-bold">{t.plate}</div><div className="text-[11px] text-slate-500">{t.model}</div></td>
                    <td className="py-2.5 px-2">{t.depot}</td>
                    <td className="py-2.5 px-2 font-mono">{t.route || '–'}</td>
                    <td className="py-2.5 px-2">
                      <StatusChip status={t.current?.status} />
                      {t.current && t.inspectedToday && <Hint>Inspected today. Is it back?</Hint>}
                      {!t.current && t.inMaintenance && <Hint>Checked in on a Maintenance job</Hint>}
                      {t.upcoming && <div className="text-[11px] text-slate-500 mt-1">{OFF_ROAD_LABELS[t.upcoming.status]} from {dmy(t.upcoming.from)}</div>}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      {t.current ? <>{dmy(t.current.from)}<div className="text-[11px] text-slate-500">day {daysOut(t.current.from, data.today)}{t.current.to ? `, until ${dmy(t.current.to)}` : ''}</div></> : '–'}
                    </td>
                    <td className="py-2.5 px-2 text-slate-600 max-w-[220px] break-words">{t.current?.note}</td>
                    <td className="py-2.5 px-4">
                      <div className="flex justify-end gap-1.5">
                        {OFF_ROAD_STATUSES.filter((s) => s !== t.current?.status).map((s) => (
                          <button key={s} onClick={() => setDialog({ kind: 'out', plates: [t.plate], status: s })} className={`${btn} bg-white border-slate-200 text-slate-700 hover:bg-slate-100`}>{OFF_ROAD_LABELS[s]}</button>
                        ))}
                        {t.current && <button onClick={() => openReturn([t])} className={`${btn} bg-emerald-600 border-emerald-600 text-white hover:bg-emerald-700`}>Back on the road</button>}
                      </div>
                    </td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={8} className="py-12 text-center text-xs text-slate-400">No trucks match these filters.</td></tr>}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] text-slate-500 border-b border-slate-200">
                  <th className="py-2.5 px-4">Truck</th><th className="py-2.5 px-2">Depot</th><th className="py-2.5 px-2">Status</th><th className="py-2.5 px-2">First day out</th>
                  <th className="py-2.5 px-2">Last day out</th><th className="py-2.5 px-2">Note</th><th className="py-2.5 px-2">Recorded by</th><th className="py-2.5 px-4" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {history.map((e) => (
                  <tr key={e.id} className="hover:bg-slate-50">
                    <td className="py-2.5 px-4 font-mono font-bold">{e.plate}</td>
                    <td className="py-2.5 px-2">{depotOf.get(e.plate)}</td>
                    <td className="py-2.5 px-2"><StatusChip status={e.status} /></td>
                    <td className="py-2.5 px-2 whitespace-nowrap">{dmy(e.from)}</td>
                    <td className="py-2.5 px-2 whitespace-nowrap">{e.to ? dmy(e.to) : <span className="text-slate-500">Not back yet</span>}</td>
                    <td className="py-2.5 px-2 text-slate-600 max-w-[240px] break-words">{e.note}</td>
                    <td className="py-2.5 px-2 text-slate-600">{e.updatedBy || e.createdBy}</td>
                    <td className="py-2.5 px-4">
                      <div className="flex justify-end gap-1.5">
                        <button aria-label={`Edit record of ${e.plate}`} onClick={() => setDialog({ kind: 'edit', entry: e })} className={`${btn} border-slate-200 text-slate-600 hover:bg-slate-100`}><Pencil className="w-3.5 h-3.5" /></button>
                        <button aria-label={`Delete record of ${e.plate}`} onClick={() => remove(e)} className={`${btn} border-slate-200 text-rose-600 hover:bg-rose-50`}><Trash2 className="w-3.5 h-3.5" /></button>
                      </div>
                    </td>
                  </tr>
                ))}
                {history.length === 0 && <tr><td colSpan={8} className="py-12 text-center text-xs text-slate-400">No records yet.</td></tr>}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {dialog && data && <StatusDialog dialog={dialog} today={data.today} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
};

const StatusDialog: React.FC<{ dialog: Dialog; today: string; onClose: () => void; onDone: (message: string) => Promise<void> }> = ({ dialog, today, onClose, onDone }) => {
  const entry = dialog.kind === 'edit' ? dialog.entry : null;
  const plates = dialog.kind === 'edit' ? [dialog.entry.plate] : dialog.plates;
  const [status, setStatus] = useState<OffRoadStatus>(dialog.kind === 'out' ? dialog.status : entry?.status || 'PUSPAKOM');
  const [from, setFrom] = useState(entry?.from || today);
  const [to, setTo] = useState(entry?.to || '');
  const [note, setNote] = useState(entry?.note || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const isReturn = dialog.kind === 'return';

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setBusy(true);
    setError('');
    const who = plates.length === 1 ? plates[0] : `${plates.length} trucks`;
    try {
      if (dialog.kind === 'return') await returnTrucks({ plates, from });
      else if (dialog.kind === 'edit') await updateTruckStatus(dialog.entry.id, { status, from, to, note });
      else await markTrucksOut({ plates, status, from, to, note });
      await onDone(isReturn ? `${who}: back on the road from ${dmy(from)}.` : `${who}: ${OFF_ROAD_LABELS[status]} saved.`);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };

  const title = isReturn ? 'Back on the road' : entry ? 'Edit record' : OFF_ROAD_LABELS[status];
  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
      <form onSubmit={submit} role="dialog" aria-label={title} className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-5 space-y-4 max-h-[92dvh] overflow-y-auto">
        <div className="flex items-start justify-between">
          <div>
            <div className="font-bold text-slate-900">{title}</div>
            <div className="text-xs text-slate-500 font-mono mt-1 break-words">{plates.join(', ')}</div>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-5 h-5" /></button>
        </div>
        {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">{error}</div>}
        {dialog.kind === 'return' ? (
          <label className="block text-xs font-bold text-slate-700 space-y-1">
            <span>First day back</span>
            <input type="date" required value={from} min={dialog.minDate} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
            <span className="block font-normal text-slate-500">From this day the truck must be inspected again. Back in the afternoon? Choose tomorrow.</span>
          </label>
        ) : (
          <>
            <label className="block text-xs font-bold text-slate-700 space-y-1">
              <span>Status</span>
              <select value={status} onChange={(e) => setStatus(e.target.value as OffRoadStatus)} className={inputCls}>
                {OFF_ROAD_STATUSES.map((s) => <option key={s} value={s}>{OFF_ROAD_LABELS[s]}</option>)}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-bold text-slate-700 space-y-1">
                <span>First day out</span>
                <input type="date" required value={from} min={shiftDay(today, -366)} max={shiftDay(today, 90)} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
              </label>
              <label className="block text-xs font-bold text-slate-700 space-y-1">
                <span>Last day out (optional)</span>
                <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={inputCls} />
              </label>
            </div>
            <p className="text-xs text-slate-500">Leave the last day empty when you do not know it yet, and press Back on the road when the truck returns. Marked late? Choose the real first day: past reports are corrected too.</p>
            <label className="block text-xs font-bold text-slate-700 space-y-1">
              <span>Note (optional)</span>
              <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} className={inputCls} />
            </label>
          </>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-4 py-2.5 rounded-xl text-xs font-bold border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer">Cancel</button>
          <button type="submit" disabled={busy} className="px-4 py-2.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white cursor-pointer disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
};
