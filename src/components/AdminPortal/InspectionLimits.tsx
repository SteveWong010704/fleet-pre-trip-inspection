import React, { useEffect, useState } from 'react';
import { ClipboardCheck, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { DRIVER_DESIGNATIONS } from '../../lib/driverRules';
import { DEFAULT_DAILY_LIMITS, MAX_PER_DAY, dailyLimitProblems, limitExceptionProblems, type DailyLimitException, type DailyLimitRules } from '../../lib/dailyLimits';
import { fetchDepots } from '../../lib/api';
import type { DepotItem } from '../../types';
import { fetchInspectionLimits, fetchLimitExceptions, saveInspectionLimits, saveLimitExceptions } from '../../lib/truckStatusApi';

/** Setup: how many inspections each driver position may do per day */
export const InspectionLimits: React.FC<{ onClose: () => void; onSaved: (message: string) => void }> = ({ onClose, onSaved }) => {
  const [rules, setRules] = useState<DailyLimitRules | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // Exceptions: a position in some depots gets its own limit (depots typed as text, e.g. "BL, KL")
  const [exceptions, setExceptions] = useState<(Omit<DailyLimitException, 'depots'> & { depots: string })[] | null>(null);
  const [depotList, setDepotList] = useState<DepotItem[]>([]);

  useEffect(() => {
    fetchInspectionLimits().then(setRules).catch((e) => setError(e.message));
    fetchLimitExceptions().then((list) => setExceptions(list.map((e) => ({ ...e, depots: e.depots.join(', ') })))).catch((e) => setError(e.message));
    fetchDepots().then(setDepotList).catch(() => {});
  }, []);

  const setEx = (i: number, change: Partial<NonNullable<typeof exceptions>[number]>) =>
    setExceptions((list) => (list ? list.map((e, k) => (k === i ? { ...e, ...change } : e)) : list));
  const addEx = () => setExceptions((list) => [...(list || []), {
    id: `EX-${Date.now().toString(36)}`, designation: 'ATS', depots: '', perDay: 2, recheck: false, from: '', to: '', note: '',
  }]);
  const exPayload = () => (exceptions || []).map((e) => ({ ...e, depots: e.depots.split(/[,;\s]+/).map((d) => d.trim().toUpperCase()).filter(Boolean) }));

  const set = (d: string, change: Partial<DailyLimitRules[string]>) =>
    setRules((r) => (r ? { ...r, [d]: { ...r[d], ...change } } : r));

  const save = async () => {
    if (!rules) return;
    const problems = [...dailyLimitProblems(rules), ...(exceptions ? limitExceptionProblems(exPayload()) : [])];
    if (problems.length) { setError(problems.join(' ')); return; }
    setSaving(true);
    setError('');
    try {
      await saveInspectionLimits(rules);
      if (exceptions) await saveLimitExceptions(exPayload());
      onSaved('Inspection limits saved. They apply from the next inspection.');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
      <div role="dialog" aria-label="Inspection Limits" className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-xl max-h-[92dvh] flex flex-col text-slate-800">
        <div className="flex items-start justify-between p-5 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2 font-bold text-slate-900"><ClipboardCheck className="w-4 h-4 text-blue-600" /> Inspection Limits</div>
            <p className="text-xs text-slate-500 mt-1">How many inspections one person may submit per day, for each position.</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-5 h-5" /></button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {error && <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">{error}</div>}
          {!rules ? (
            !error && <div className="py-12 text-center text-xs text-slate-400"><RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />Loading…</div>
          ) : (
            <>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] text-slate-500 border-b border-slate-200">
                    <th className="py-2 font-bold">Position</th>
                    <th className="py-2 font-bold">Inspections per day</th>
                    <th className="py-2 font-bold">Same truck again</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {DRIVER_DESIGNATIONS.map((d) => (
                    <tr key={d}>
                      <td className="py-2 font-semibold">{d}</td>
                      <td className="py-2">
                        <input
                          type="number" min={1} max={MAX_PER_DAY} step={1} aria-label={`${d} inspections per day`}
                          value={Number.isFinite(rules[d].perDay) ? rules[d].perDay : ''}
                          onChange={(e) => set(d, { perDay: e.target.value === '' ? NaN : Number(e.target.value) })}
                          className="w-20 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </td>
                      <td className="py-2">
                        <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
                          <input type="checkbox" checked={rules[d].recheck} onChange={(e) => set(d, { recheck: e.target.checked })} aria-label={`${d} same truck again`} />
                          Allowed
                        </label>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="text-xs text-slate-500">
                <strong>Same truck again</strong>: may inspect a truck that was already inspected today, by anyone.
                Without it every inspection must be for a different truck.
              </p>

              <div className="pt-2 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-bold text-slate-900">Exceptions for some depots</div>
                    <p className="text-xs text-slate-500">A position in the depots listed gets this limit instead of the one above. Dates are optional: leave them empty for no end.</p>
                  </div>
                  <button onClick={addEx} disabled={!exceptions} className="shrink-0 px-3 py-2 rounded-xl text-xs font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 flex items-center gap-1 cursor-pointer disabled:opacity-50"><Plus className="w-3.5 h-3.5" />Add</button>
                </div>
                <datalist id="limit-depots">{depotList.map((d) => <option key={d.code} value={d.code}>{d.name}</option>)}</datalist>
                <div className="space-y-2 mt-3">
                  {exceptions?.length === 0 && <div className="text-xs text-slate-400">No exceptions.</div>}
                  {exceptions?.map((e, i) => (
                    <div key={e.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <select value={e.designation} onChange={(ev) => setEx(i, { designation: ev.target.value })} aria-label={`Exception ${i + 1} position`} className="bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-bold">
                          {DRIVER_DESIGNATIONS.map((d) => <option key={d} value={d}>{d}</option>)}
                        </select>
                        <span className="text-xs text-slate-500">in</span>
                        <input list="limit-depots" value={e.depots} onChange={(ev) => setEx(i, { depots: ev.target.value.toUpperCase() })} placeholder="Depots, e.g. BL, KL" aria-label={`Exception ${i + 1} depots`} className="flex-1 min-w-[120px] bg-white border border-slate-200 rounded-lg px-2 py-1.5 text-xs font-mono" />
                        <button onClick={() => setExceptions((list) => list!.filter((_, k) => k !== i))} aria-label={`Remove exception ${i + 1}`} className="p-1.5 text-rose-500 hover:bg-rose-50 rounded-lg cursor-pointer"><Trash2 className="w-4 h-4" /></button>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                        <input type="number" min={1} max={MAX_PER_DAY} step={1} value={Number.isFinite(e.perDay) ? e.perDay : ''} onChange={(ev) => setEx(i, { perDay: ev.target.value === '' ? NaN : Number(ev.target.value) })} aria-label={`Exception ${i + 1} inspections per day`} className="w-16 bg-white border border-slate-200 rounded-lg px-2 py-1.5 font-mono" />
                        <span>per day</span>
                        <label className="inline-flex items-center gap-1 cursor-pointer ml-2"><input type="checkbox" checked={e.recheck} onChange={(ev) => setEx(i, { recheck: ev.target.checked })} />Same truck again</label>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                        <span>From</span>
                        <input type="date" value={e.from} onChange={(ev) => setEx(i, { from: ev.target.value })} aria-label={`Exception ${i + 1} start date`} className="bg-white border border-slate-200 rounded-lg px-2 py-1" />
                        <span>to</span>
                        <input type="date" value={e.to} min={e.from || undefined} onChange={(ev) => setEx(i, { to: ev.target.value })} aria-label={`Exception ${i + 1} end date`} className="bg-white border border-slate-200 rounded-lg px-2 py-1" />
                        <input value={e.note} maxLength={120} onChange={(ev) => setEx(i, { note: ev.target.value })} placeholder="Reason (optional)" aria-label={`Exception ${i + 1} reason`} className="flex-1 min-w-[120px] bg-white border border-slate-200 rounded-lg px-2 py-1" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>
        <div className="p-4 border-t border-slate-100 flex items-center justify-between gap-2">
          <button onClick={() => setRules({ ...DEFAULT_DAILY_LIMITS })} disabled={!rules || saving} className="text-xs font-bold text-slate-500 hover:text-slate-800 px-2 py-2 cursor-pointer disabled:opacity-50">Use default numbers</button>
          <div className="flex gap-2">
            <button onClick={onClose} className="px-4 py-2.5 rounded-xl text-xs font-bold border border-slate-200 text-slate-700 hover:bg-slate-50 cursor-pointer">Cancel</button>
            <button onClick={save} disabled={!rules || saving} className="px-4 py-2.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white cursor-pointer disabled:opacity-50">{saving ? 'Saving…' : 'Save Limits'}</button>
          </div>
        </div>
      </div>
    </div>
  );
};
