import React, { useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { fetchMessages, type FleetData } from '../../../lib/trackingApi';
import { ioLabel, ioValue, klDate, klTime, type TrackPoint } from '../../../lib/trackingModel';
import { btnCls, exportSheets, inputCls, todayKL } from './common';

/** Every record the tracker sent, with all its values (like the tracking platform's "Messages") */
export function MessagesView({ fleet }: { fleet: FleetData }) {
  const [vehicle, setVehicle] = useState(fleet.vehicles[0]?.vehicleNo || '');
  const [day, setDay] = useState(todayKL());
  const [points, setPoints] = useState<TrackPoint[]>([]);
  const [total, setTotal] = useState(0);
  const [eventsOnly, setEventsOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = () => {
    if (!vehicle) return;
    setLoading(true);
    setError('');
    fetchMessages(vehicle, day, day).then((r) => { setPoints(r.points); setTotal(r.total); }).catch((e) => setError(e.message)).finally(() => setLoading(false));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, [vehicle, day]);

  const shown = useMemo(() => (eventsOnly ? points.filter((p) => p.ev !== 0) : points), [points, eventsOnly]);
  const ioIds = useMemo(() => [...new Set(shown.flatMap((p) => Object.keys(p.io)))].sort((a, b) => Number(a) - Number(b)), [shown]);

  const doExport = () => exportSheets(`Tracker_messages_${vehicle}_${day}.xlsx`, [{
    name: 'Messages',
    rows: [['Date', 'Time', 'Lat', 'Lng', 'Speed', 'Heading', 'Altitude', 'Satellites', 'Event IO', ...ioIds.map((id) => `${ioLabel(id)} (${id})`)],
      ...shown.map((p) => [klDate(p.t), klTime(p.t), p.lat, p.lng, p.spd, p.ang, p.alt, p.sat, p.ev || '', ...ioIds.map((id) => (p.io[id] ?? '') as string | number)])],
  }]);

  return (
    <div className="space-y-3">
      <div className="bg-white rounded-2xl border border-slate-200 p-3 flex flex-wrap items-center gap-2">
        <select value={vehicle} onChange={(e) => setVehicle(e.target.value)} className={inputCls}>
          {fleet.vehicles.map((v) => <option key={v.vehicleNo} value={v.vehicleNo}>{v.vehicleNo}</option>)}
        </select>
        <input type="date" value={day} max={todayKL()} onChange={(e) => e.target.value && setDay(e.target.value)} className={inputCls} />
        <button onClick={load} disabled={loading} className={`${btnCls} bg-blue-600 text-white`}><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Reload</button>
        <label className="flex items-center gap-1 text-xs text-slate-600 cursor-pointer"><input type="checkbox" checked={eventsOnly} onChange={(e) => setEventsOnly(e.target.checked)} />Event records only</label>
        <span className="text-xs text-slate-500">{total} records{total > points.length ? ` (latest ${points.length} shown)` : ''}</span>
        <div className="flex-1" />
        <button onClick={doExport} disabled={!shown.length} className={`${btnCls} bg-emerald-600 text-white`}><Download className="w-4 h-4" />Excel</button>
      </div>
      {error && <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-auto max-h-[70vh]">
        <table className="text-[11px] whitespace-nowrap">
          <thead className="bg-slate-50 text-slate-500 sticky top-0">
            <tr>
              {['Time', 'Position', 'Speed', 'Heading', 'Alt', 'Sat', 'Event'].map((h) => <th key={h} className="px-2 py-2 text-left font-black">{h}</th>)}
              {ioIds.map((id) => <th key={id} className="px-2 py-2 text-left font-black" title={`IO ${id}`}>{ioLabel(id)}</th>)}
            </tr>
          </thead>
          <tbody>
            {shown.slice(0, 2000).map((p, i) => (
              <tr key={i} className={`border-t border-slate-50 ${p.ev ? 'bg-amber-50/50' : ''}`}>
                <td className="px-2 py-1 font-mono">{klTime(p.t)}</td>
                <td className="px-2 py-1 font-mono">{p.lat.toFixed(5)}, {p.lng.toFixed(5)}</td>
                <td className="px-2 py-1">{p.spd}</td>
                <td className="px-2 py-1">{p.ang}</td>
                <td className="px-2 py-1">{p.alt}</td>
                <td className="px-2 py-1">{p.sat}</td>
                <td className="px-2 py-1">{p.ev ? ioLabel(p.ev) : ''}</td>
                {ioIds.map((id) => <td key={id} className="px-2 py-1">{p.io[id] === undefined ? '' : ioValue(id, p.io[id])}</td>)}
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-400">{loading ? 'Loading…' : 'No records on this day.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}
