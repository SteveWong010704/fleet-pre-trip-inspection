import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, AlertTriangle, BarChart3, Database, MapPin, Navigation, Radio, Settings2 } from 'lucide-react';
import type { AdminUser } from '../../../types';
import { fetchFleet, type FleetData } from '../../../lib/trackingApi';
import { klDate } from '../../../lib/trackingModel';
import { LiveView } from './LiveView';
import { DayView } from './DayView';
import { ReportView } from './ReportView';
import { EventsView } from './EventsView';
import { MessagesView } from './MessagesView';
import { PlacesView } from './PlacesView';

type View = 'live' | 'day' | 'report' | 'events' | 'messages' | 'places';

/** GPS Tracking tab: everything the tracking platform shows, tied to FOMS depots, routes and pre-trip inspections */
export function TrackingHub({ activeAdmin }: { activeAdmin: AdminUser }) {
  const [view, setView] = useState<View>('live');
  const [fleet, setFleet] = useState<FleetData | null>(null);
  const [error, setError] = useState('');
  const [focus, setFocus] = useState<{ vehicle: string; date: string; t?: number }>({ vehicle: '', date: klDate(Date.now()) });
  const canSetup = activeAdmin.role === 'Global Admin' || activeAdmin.username === 'steve' || Boolean(activeAdmin.permissions?.includes('tracking_setup'));

  const load = useCallback(async () => {
    try {
      setFleet(await fetchFleet());
      setError('');
    } catch (e: any) {
      setError(e.message || 'Could not load tracking data');
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, 15_000);
    return () => clearInterval(timer);
  }, [load]);

  const openDay = useCallback((vehicle: string, date?: string, t?: number) => {
    setFocus({ vehicle, date: date || klDate(Date.now()), t });
    setView('day');
  }, []);

  const tabs: { id: View; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'live', label: 'Live Map', icon: Radio },
    { id: 'day', label: 'Trips & Playback', icon: Navigation },
    { id: 'report', label: 'Reports', icon: BarChart3 },
    { id: 'events', label: 'Alerts & Events', icon: AlertTriangle },
    { id: 'messages', label: 'Raw Messages', icon: Database },
    { id: 'places', label: canSetup ? 'Places & Settings' : 'Places', icon: canSetup ? Settings2 : MapPin },
  ];

  const vehicles = fleet?.vehicles || [];
  const alarms = useMemo(() => vehicles.reduce((s, v) => s + v.today.alarms, 0), [vehicles]);

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-wrap items-center gap-3 justify-between">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center"><Activity className="w-5 h-5" /></div>
          <div>
            <h2 className="text-lg font-black text-slate-900">GPS Tracking</h2>
            <p className="text-xs text-slate-500">
              {fleet ? `${vehicles.length} truck${vehicles.length === 1 ? '' : 's'} with a tracker${fleet.untracked ? ` · ${fleet.untracked} without` : ''}` : 'Loading…'}
              {fleet?.demo && <span className="ml-2 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold">Demo data</span>}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {tabs.map((t) => (
            <button key={t.id} onClick={() => setView(t.id)}
              className={`px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer ${view === t.id ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:bg-slate-100'}`}>
              <t.icon className="w-4 h-4" />{t.label}
              {t.id === 'events' && alarms > 0 && <span className="ml-1 px-1.5 rounded-full bg-red-600 text-white text-[10px]">{alarms}</span>}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}
      {fleet && !vehicles.length && !error && (
        <div className="p-6 rounded-2xl bg-white border border-slate-200 text-sm text-slate-600">
          No tracker is linked to a truck you can see yet. Trackers are added on the server (TRACKER_IMEIS in .env), each with its truck's plate number.
        </div>
      )}

      {fleet && view === 'live' && <LiveView fleet={fleet} onOpenDay={openDay} />}
      {fleet && view === 'day' && <DayView fleet={fleet} focus={focus} onFocus={setFocus} />}
      {fleet && view === 'report' && <ReportView fleet={fleet} onOpenDay={openDay} />}
      {fleet && view === 'events' && <EventsView fleet={fleet} onOpenDay={openDay} />}
      {fleet && view === 'messages' && <MessagesView fleet={fleet} />}
      {fleet && view === 'places' && <PlacesView fleet={fleet} canEdit={canSetup} onSaved={load} />}
    </div>
  );
}
