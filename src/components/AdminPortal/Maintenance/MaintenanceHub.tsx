import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { MaintCtx, type MaintCtxValue as Ctx, type Sub, type InspectionRef } from './context';
import { LayoutDashboard, AlertTriangle, ClipboardList, CalendarDays, Boxes, History as HistoryIcon, BarChart3, Settings2, RefreshCw } from 'lucide-react';
import type { AdminUser } from '../../../types';
import type { MaintenanceSetup } from '../../../lib/maintenanceModel';
export { useMaint } from './context';
import { mApi } from '../../../lib/maintenanceApi';
import { Notice } from './ui';
import { OverviewView } from './OverviewView';
import { DefectsView } from './DefectsView';
import { JobsView } from './JobsView';
import { JobDetail } from './JobDetail';
import { BookingView } from './BookingView';
import { InventoryView } from './InventoryView';
import { HistoryView } from './HistoryView';
import { ReportsView } from './ReportsView';
import { SetupView } from './SetupView';

export function MaintenanceHub({ activeAdmin, onOpenInspection }: { activeAdmin: AdminUser; onOpenInspection?: (ref: InspectionRef) => void }) {
  const [setup, setSetup] = useState<MaintenanceSetup | null>(null);
  const [myRoles, setMyRoles] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [sub, setSub] = useState<Sub>('overview');
  const [jobId, setJobId] = useState<string | null>(null);
  const [historyPlate, setHistoryPlate] = useState('');
  const [version, setVersion] = useState(0);

  const isAll = activeAdmin.role === 'Global Admin' || activeAdmin.username === 'steve';
  const perms = activeAdmin.permissions || [];
  const can = useCallback((f: string) => isAll || perms.includes(f), [isAll, perms]) as Ctx['can'];

  const reloadSetup = useCallback(async () => {
    try {
      const [s, me] = await Promise.all([mApi.setup(), mApi.me()]);
      setSetup(s);
      setMyRoles(me.approverRoles.map((r) => r.roleId));
      setError('');
    } catch (e: any) { setError(e.message); }
  }, []);
  useEffect(() => { reloadSetup(); }, [reloadSetup]);

  const tabs = useMemo(() => {
    const view = can('maintenance') || can('maintenance_tech') || can('maintenance_setup') || can('inventory');
    const list: { id: Sub; label: string; icon: React.ComponentType<{ className?: string }>; show: boolean }[] = [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard, show: view },
      { id: 'defects', label: 'Defects', icon: AlertTriangle, show: can('maintenance') },
      { id: 'jobs', label: 'Jobs', icon: ClipboardList, show: view },
      { id: 'booking', label: 'Outlet booking', icon: CalendarDays, show: can('maintenance') || can('maintenance_tech') },
      { id: 'inventory', label: 'Inventory', icon: Boxes, show: view },
      { id: 'history', label: 'Lorry history', icon: HistoryIcon, show: view },
      { id: 'reports', label: 'Reports', icon: BarChart3, show: can('maintenance') },
      { id: 'setup', label: 'Setup', icon: Settings2, show: can('maintenance_setup') },
    ];
    return list.filter((t) => t.show);
  }, [can]);

  const ctx: Ctx | null = setup ? {
    setup, reloadSetup, can, myRoles, user: activeAdmin,
    openJob: (id) => setJobId(id),
    openHistory: (plate) => { setHistoryPlate(plate); setSub('history'); setJobId(null); },
    openInspection: onOpenInspection,
    go: setSub, version, changed: () => setVersion((v) => v + 1),
  } : null;

  if (error && !setup) return <Notice>{error}</Notice>;
  if (!ctx) return <div className="text-sm text-slate-500 p-6">Loading maintenance…</div>;

  return (
    <MaintCtx.Provider value={ctx}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-1.5 bg-white border border-slate-200 rounded-2xl p-1.5 shadow-sm">
          {tabs.map((t) => (
            <button key={t.id} onClick={() => setSub(t.id)}
              className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer ${sub === t.id ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
              <t.icon className="w-4 h-4" />{t.label}
            </button>
          ))}
          <button onClick={() => { reloadSetup(); ctx.changed(); }} className="ml-auto p-2 rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer" title="Refresh" aria-label="Refresh"><RefreshCw className="w-4 h-4" /></button>
        </div>
        {sub === 'overview' && <OverviewView />}
        {sub === 'defects' && <DefectsView />}
        {sub === 'jobs' && <JobsView />}
        {sub === 'booking' && <BookingView />}
        {sub === 'inventory' && <InventoryView />}
        {sub === 'history' && <HistoryView initialPlate={historyPlate} />}
        {sub === 'reports' && <ReportsView />}
        {sub === 'setup' && <SetupView />}
        {jobId && <JobDetail id={jobId} onClose={() => { setJobId(null); ctx.changed(); }} />}
      </div>
    </MaintCtx.Provider>
  );
}
