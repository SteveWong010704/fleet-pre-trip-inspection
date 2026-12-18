import React, { useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { fetchEvents, type FleetData, type FleetEvent } from '../../../lib/trackingApi';
import { EVENT_LABEL, klDate, klTime, type EventKind } from '../../../lib/trackingModel';
import { Address, btnCls, exportSheets, inputCls, shiftDay, todayKL } from './common';

const SEV_STYLE = { critical: 'bg-red-100 text-red-700', warning: 'bg-amber-100 text-amber-800', info: 'bg-slate-100 text-slate-600' };

/** Every alarm and driving event of the fleet: crash, towing, jamming, unplug, power, harsh driving, speeding, geofence */
export function EventsView({ fleet, onOpenDay }: { fleet: FleetData; onOpenDay: (vehicle: string, date: string, t: number) => void }) {
  const [from, setFrom] = useState(shiftDay(todayKL(), -2));
  const [to, setTo] = useState(todayKL());
  const [places, setPlaces] = useState(false);
  const [events, setEvents] = useState<FleetEvent[]>([]);
  const [kind, setKind] = useState<EventKind | ''>('');
  const [vehicle, setVehicle] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = () => {
    setLoading(true);
    setError('');
    fetchEvents(from, to, places).then((r) => setEvents(r.events)).catch((e) => setError(e.message)).finally(() => setLoading(false));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [places]);

  const shown = useMemo(() => events.filter((e) => (!kind || e.kind === kind) && (!vehicle || e.vehicleNo === vehicle)), [events, kind, vehicle]);
  const counts = useMemo(() => {
    const c: Partial<Record<EventKind, number>> = {};
    for (const e of events) c[e.kind] = (c[e.kind] || 0) + 1;
    return c;
  }, [events]);

  return (
    <div className="space-y-3">
      <div className="bg-white rounded-2xl border border-slate-200 p-3 flex flex-wrap items-center gap-2">
        <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
        <span className="text-slate-400">to</span>
        <input type="date" value={to} min={from} max={todayKL()} onChange={(e) => setTo(e.target.value)} className={inputCls} />
        <button onClick={load} disabled={loading} className={`${btnCls} bg-blue-600 text-white`}><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Load</button>
        <select value={vehicle} onChange={(e) => setVehicle(e.target.value)} className={inputCls}>
          <option value="">All trucks</option>
          {fleet.vehicles.map((v) => <option key={v.vehicleNo} value={v.vehicleNo}>{v.vehicleNo}</option>)}
        </select>
        <label className="flex items-center gap-1 text-xs text-slate-600 cursor-pointer"><input type="checkbox" checked={places} onChange={(e) => setPlaces(e.target.checked)} />Include place enter / exit</label>
        <div className="flex-1" />
        <button disabled={!shown.length} onClick={() => exportSheets(`Tracking_events_${from}_to_${to}.xlsx`, [{ name: 'Events', rows: [['Date', 'Time', 'Truck', 'Depot', 'Event', 'Detail', 'Speed', 'Severity', 'Lat', 'Lng'], ...shown.map((e) => [klDate(e.t), klTime(e.t), e.vehicleNo, e.depot, EVENT_LABEL[e.kind], e.detail || '', e.speed, e.severity, e.lat, e.lng])] }])}
          className={`${btnCls} bg-emerald-600 text-white`}><Download className="w-4 h-4" />Excel</button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <button onClick={() => setKind('')} className={`${btnCls} ${!kind ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}>All · {events.length}</button>
        {(Object.keys(counts) as EventKind[]).map((k) => (
          <button key={k} onClick={() => setKind(kind === k ? '' : k)} className={`${btnCls} ${kind === k ? 'bg-slate-900 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}>{EVENT_LABEL[k]} · {counts[k]}</button>
        ))}
      </div>
      {error && <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase">
            <tr>{['When', 'Truck', 'Event', 'Detail', 'Speed', 'Where'].map((h) => <th key={h} className="px-3 py-2 text-left font-black">{h}</th>)}</tr>
          </thead>
          <tbody>
            {shown.slice(0, 1000).map((e, i) => (
              <tr key={i} onClick={() => onOpenDay(e.vehicleNo, klDate(e.t), e.t)} className="border-t border-slate-50 hover:bg-blue-50 cursor-pointer">
                <td className="px-3 py-1.5 whitespace-nowrap">{klDate(e.t).slice(5)} {klTime(e.t)}</td>
                <td className="px-3 py-1.5 font-bold">{e.vehicleNo}<span className="text-slate-400 font-normal"> {e.depot}</span></td>
                <td className="px-3 py-1.5"><span className={`px-2 py-0.5 rounded-full font-bold ${SEV_STYLE[e.severity]}`}>{EVENT_LABEL[e.kind]}</span></td>
                <td className="px-3 py-1.5 text-slate-600">{e.detail || ''}</td>
                <td className="px-3 py-1.5">{e.speed} km/h</td>
                <td className="px-3 py-1.5 text-slate-500 max-w-[320px] truncate">{i < 15 ? <Address lat={e.lat} lng={e.lng} /> : `${e.lat.toFixed(5)}, ${e.lng.toFixed(5)}`}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">{loading ? 'Loading…' : 'No events in this period.'}</td></tr>}
          </tbody>
        </table>
        {shown.length > 1000 && <div className="p-2 text-xs text-slate-400">Showing the latest 1000 of {shown.length}. Export to Excel for all.</div>}
      </div>
    </div>
  );
}
