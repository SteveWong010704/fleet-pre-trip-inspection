import React, { useEffect, useMemo, useState } from 'react';
import { X, RefreshCw, Wrench, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { fetchDriverRepairPreview, applyDriverRepairApi, type DriverRepairPlan } from '../../lib/api';
import { DRIVER_DESIGNATIONS } from '../../lib/driverRules';

const FIELD_LABEL: Record<string, string> = {
  designation: 'Designation',
  depotName: 'Depot Name',
  dateCreated: 'Date Created',
};

/**
 * Shows what is wrong in the stored driver data (route codes or job titles as depot names,
 * designations that are not designations, US-style dates) and fixes it only after the admin confirms.
 */
export const DriverDataRepair: React.FC<{ onClose: () => void; onDone: (message: string) => void }> = ({ onClose, onDone }) => {
  const [plan, setPlan] = useState<DriverRepairPlan | null>(null);
  const [replacement, setReplacement] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [fieldFilter, setFieldFilter] = useState<string>('ALL');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    fetchDriverRepairPreview(replacement || undefined)
      .then((p) => { if (!cancelled) setPlan(p); })
      .catch((e) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [replacement]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { designation: 0, depotName: 0, dateCreated: 0 };
    plan?.changes.forEach((x) => { c[x.field] = (c[x.field] || 0) + 1; });
    return c;
  }, [plan]);
  const driversAffected = useMemo(() => new Set(plan?.changes.map((c) => c.employeeId)).size, [plan]);
  const shown = useMemo(
    () => (plan?.changes || []).filter((c) => fieldFilter === 'ALL' || c.field === fieldFilter),
    [plan, fieldFilter],
  );

  const apply = async () => {
    if (!plan || plan.changes.length === 0) return;
    if (!window.confirm(`Change ${plan.changes.length} value(s) on ${driversAffected} driver(s)? This updates the live driver data.`)) return;
    setApplying(true);
    setError('');
    try {
      const res = await applyDriverRepairApi(replacement || undefined);
      onDone(`Driver data fixed: ${res.changes.length} value(s) on ${res.driversChanged ?? driversAffected} driver(s).`
        + (res.needsDesignation.length ? ` ${res.needsDesignation.length} designation(s) still need fixing.` : ''));
    } catch (e: any) {
      setError(e.message || 'Repair failed');
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92dvh] flex flex-col text-slate-800">
        <div className="flex items-start justify-between p-5 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2 font-bold text-slate-900"><Wrench className="w-4 h-4 text-blue-600" /> Check &amp; Fix Driver Data</div>
            <p className="text-xs text-slate-500 mt-1">
              Nothing is changed until you press <strong>Apply fixes</strong>. Depot Name is taken from the depot code,
              designations are cleaned (SUPERVISOR → SPV), and US-style dates become DD/MM/YYYY.
            </p>
          </div>
          <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"><X className="w-5 h-5" /></button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4">
          {error && <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold">{error}</div>}

          {loading && !plan ? (
            <div className="py-12 text-center text-xs text-slate-400"><RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-blue-600" />Checking driver data…</div>
          ) : plan && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <Stat label="Drivers to change" value={driversAffected} />
                <Stat label="Depot Name" value={counts.depotName} />
                <Stat label="Designation" value={counts.designation} />
                <Stat label="Date Created" value={counts.dateCreated} />
              </div>

              {(plan.needsDesignation.length > 0 || replacement) && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-2">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" />
                    {plan.needsDesignation.length > 0
                      ? `${plan.needsDesignation.length} driver(s) have a designation that is not a designation (for example a route code). The system can not know their real job.`
                      : 'The drivers with a wrong designation will be set as chosen below.'}
                  </div>
                  <label className="flex flex-wrap items-center gap-2">
                    <span>Set all of them to:</span>
                    <select
                      value={replacement}
                      onChange={(e) => setReplacement(e.target.value)}
                      className="bg-white border border-amber-300 rounded-lg px-2 py-1 font-semibold"
                    >
                      <option value="">Leave as is (fix one by one in Edit)</option>
                      {DRIVER_DESIGNATIONS.map((d) => <option key={d} value={d}>{d}</option>)}
                    </select>
                    {loading && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  </label>
                  {plan.needsDesignation.length > 0 && (
                    <div className="max-h-32 overflow-y-auto bg-white/60 rounded-lg border border-amber-200">
                      <table className="w-full text-[11px]">
                        <tbody>
                          {plan.needsDesignation.map((d) => (
                            <tr key={d.employeeId} className="border-b border-amber-100 last:border-0">
                              <td className="px-2 py-1 font-mono">{d.employeeId}</td>
                              <td className="px-2 py-1">{d.name}</td>
                              <td className="px-2 py-1">{d.depot}</td>
                              <td className="px-2 py-1 font-mono text-rose-700">{d.designation || '(empty)'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {plan.changes.length === 0 ? (
                <div className="p-6 text-center text-xs text-emerald-700 font-bold flex items-center justify-center gap-2">
                  <CheckCircle2 className="w-4 h-4" /> Nothing to fix.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="font-bold text-slate-600">Changes ({shown.length}):</span>
                    <select value={fieldFilter} onChange={(e) => setFieldFilter(e.target.value)} className="bg-slate-50 border border-slate-200 rounded-lg px-2 py-1">
                      <option value="ALL">All fields</option>
                      <option value="depotName">Depot Name</option>
                      <option value="designation">Designation</option>
                      <option value="dateCreated">Date Created</option>
                    </select>
                  </div>
                  <div className="overflow-x-auto max-h-[40dvh] rounded-xl border border-slate-200">
                    <table className="w-full text-left text-[11px]">
                      <thead className="bg-slate-50 text-slate-500 uppercase font-bold sticky top-0">
                        <tr>
                          <th className="px-3 py-2">Employee ID</th>
                          <th className="px-3 py-2">Name</th>
                          <th className="px-3 py-2">Field</th>
                          <th className="px-3 py-2">Now</th>
                          <th className="px-3 py-2">Will be</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {shown.slice(0, 500).map((c, i) => (
                          <tr key={`${c.employeeId}-${c.field}-${i}`}>
                            <td className="px-3 py-1.5 font-mono">{c.employeeId}</td>
                            <td className="px-3 py-1.5">{c.name}</td>
                            <td className="px-3 py-1.5">{FIELD_LABEL[c.field] || c.field}</td>
                            <td className="px-3 py-1.5 font-mono text-rose-700">{c.from || '(empty)'}</td>
                            <td className="px-3 py-1.5 font-mono text-emerald-700 font-bold">{c.to}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 p-4 border-t border-slate-100">
          <button onClick={onClose} className="px-4 py-2 text-xs font-bold rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">Close</button>
          <button
            onClick={apply}
            disabled={applying || loading || !plan || plan.changes.length === 0}
            className="px-4 py-2 text-xs font-bold rounded-xl bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 flex items-center gap-1.5 cursor-pointer"
          >
            {applying ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Wrench className="w-3.5 h-3.5" />}
            Apply fixes{plan && plan.changes.length ? ` (${plan.changes.length})` : ''}
          </button>
        </div>
      </div>
    </div>
  );
};

const Stat: React.FC<{ label: string; value: number }> = ({ label, value }) => (
  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
    <div className="text-[10px] font-bold text-slate-500 uppercase tracking-wider">{label}</div>
    <div className="text-lg font-bold font-mono text-slate-900">{value}</div>
  </div>
);
