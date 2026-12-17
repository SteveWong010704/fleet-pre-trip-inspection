import React, { useEffect, useState } from 'react';
import { ClipboardCheck, RefreshCw, X } from 'lucide-react';
import { DRIVER_DESIGNATIONS } from '../../lib/driverRules';
import { DEFAULT_DAILY_LIMITS, MAX_PER_DAY, dailyLimitProblems, type DailyLimitRules } from '../../lib/dailyLimits';
import { fetchInspectionLimits, saveInspectionLimits } from '../../lib/truckStatusApi';

/** Setup: how many inspections each driver position may do per day */
export const InspectionLimits: React.FC<{ onClose: () => void; onSaved: (message: string) => void }> = ({ onClose, onSaved }) => {
  const [rules, setRules] = useState<DailyLimitRules | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => { fetchInspectionLimits().then(setRules).catch((e) => setError(e.message)); }, []);

  const set = (d: string, change: Partial<DailyLimitRules[string]>) =>
    setRules((r) => (r ? { ...r, [d]: { ...r[d], ...change } } : r));

  const save = async () => {
    if (!rules) return;
    const problems = dailyLimitProblems(rules);
    if (problems.length) { setError(problems.join(' ')); return; }
    setSaving(true);
    setError('');
    try {
      await saveInspectionLimits(rules);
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
