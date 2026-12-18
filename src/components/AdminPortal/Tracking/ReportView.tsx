import React, { useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { fetchReport, type FleetData, type ReportRow } from '../../../lib/trackingApi';
import { fmtDuration, klTime } from '../../../lib/trackingModel';
import { btnCls, exportSheets, inputCls, shiftDay, Stat, todayKL } from './common';

type Group = 'vehicle' | 'day' | 'depot' | 'route';

/** Mileage, engine hours, idling, harsh driving and pre-trip timing, per truck / day / depot / route */
export function ReportView({ fleet, onOpenDay }: { fleet: FleetData; onOpenDay: (vehicle: string, date: string) => void }) {
  const [from, setFrom] = useState(shiftDay(todayKL(), -6));
  const [to, setTo] = useState(todayKL());
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [group, setGroup] = useState<Group>('vehicle');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = () => {
    setLoading(true);
    setError('');
    fetchReport(from, to).then((r) => setRows(r.rows)).catch((e) => setError(e.message)).finally(() => setLoading(false));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(load, []);

  const total = useMemo(() => sum(rows), [rows]);
  const grouped = useMemo(() => {
    const key = (r: ReportRow) => (group === 'vehicle' ? r.vehicleNo : group === 'day' ? r.date : group === 'depot' ? r.depot || '—' : r.route || '—');
    const m = new Map<string, ReportRow[]>();
    for (const r of rows) m.set(key(r), [...(m.get(key(r)) || []), r]);
    return [...m].map(([k, list]) => ({ key: k, ...sum(list) })).sort((a, b) => (group === 'day' ? b.key.localeCompare(a.key) : b.km - a.km));
  }, [rows, group]);

  const doExport = () => {
    const head = ['Date', 'Vehicle', 'Depot', 'Route', 'Km', 'Km source', 'Odometer start', 'Odometer end', 'Engine first on', 'First departure', 'Pre-trip at', 'Last arrival', 'Driving', 'Engine hours', 'Idling', 'Max km/h', 'Avg km/h', 'Trips', 'Parkings', 'Harsh accel', 'Harsh brake', 'Harsh corner', 'Speeding', 'Alarms', 'Eco score', 'Fuel L (est.)', 'Data gaps', 'Records'];
    const t = (ms: number | null) => (ms ? klTime(ms).slice(0, 5) : '');
    exportSheets(`Tracking_report_${from}_to_${to}.xlsx`, [
      { name: 'Per truck per day', rows: [head, ...rows.map((r) => [r.date, r.vehicleNo, r.depot, r.route, r.km, r.kmSource, r.odoStartKm, r.odoEndKm, t(r.firstIgnition), t(r.firstDeparture), t(r.inspectedAt), t(r.lastArrival), fmtDuration(r.drivingSec), fmtDuration(r.engineSec), fmtDuration(r.idleSec), r.maxSpeed, r.avgSpeed, r.trips, r.parkings, r.harshAccel, r.harshBrake, r.harshCorner, r.speeding, r.alarms, r.ecoScore, r.fuelLitres, r.dataGaps, r.points])] },
      { name: `By ${group}`, rows: [[group, 'Days', 'Km', 'Driving h', 'Engine h', 'Idling h', 'Max km/h', 'Harsh', 'Speeding', 'Alarms', 'Eco', 'Fuel L', 'Drove w/o pre-trip'], ...grouped.map((g) => [g.key, g.days, round(g.km), round(g.drivingSec / 3600), round(g.engineSec / 3600), round(g.idleSec / 3600), g.maxSpeed, g.harsh, g.speeding, g.alarms, g.eco, g.fuel === null ? '' : round(g.fuel), g.noInspection])] },
    ]);
  };

  return (
    <div className="space-y-3">
      <div className="bg-white rounded-2xl border border-slate-200 p-3 flex flex-wrap items-center gap-2">
        <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
        <span className="text-slate-400">to</span>
        <input type="date" value={to} min={from} max={todayKL()} onChange={(e) => setTo(e.target.value)} className={inputCls} />
        {[['Today', 0], ['7 days', 6], ['30 days', 29]].map(([l, n]) => (
          <button key={l} onClick={() => { setFrom(shiftDay(todayKL(), -(n as number))); setTo(todayKL()); }} className={`${btnCls} border border-slate-200 text-slate-600`}>{l}</button>
        ))}
        <button onClick={load} disabled={loading} className={`${btnCls} bg-blue-600 text-white`}><RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />Run report</button>
        <div className="flex-1" />
        <select value={group} onChange={(e) => setGroup(e.target.value as Group)} className={inputCls}>
          <option value="vehicle">By truck</option><option value="day">By day</option><option value="depot">By depot</option><option value="route">By route</option>
        </select>
        <button onClick={doExport} disabled={!rows.length} className={`${btnCls} bg-emerald-600 text-white`}><Download className="w-4 h-4" />Excel</button>
      </div>
      {error && <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}

      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2">
        <Stat label="Mileage" value={`${round(total.km)} km`} tone="blue" />
        <Stat label="Driving" value={fmtDuration(total.drivingSec)} />
        <Stat label="Engine hours" value={fmtDuration(total.engineSec)} />
        <Stat label="Idling" value={fmtDuration(total.idleSec)} sub={total.engineSec ? `${Math.round((total.idleSec / total.engineSec) * 100)}% of engine time` : ''} tone="amber" />
        <Stat label="Harsh driving" value={total.harsh} tone={total.harsh ? 'amber' : 'green'} />
        <Stat label="Speeding" value={total.speeding} tone={total.speeding ? 'red' : 'green'} />
        <Stat label="Alarms" value={total.alarms} tone={total.alarms ? 'red' : 'green'} />
        <Stat label="Drove w/o pre-trip" value={total.noInspection} sub="truck-days" tone={total.noInspection ? 'red' : 'green'} />
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase">
            <tr>{[group === 'vehicle' ? 'Truck' : group, 'Days', 'Km', 'Driving', 'Engine', 'Idling', 'Max', 'Harsh', 'Speeding', 'Alarms', 'Eco', 'Fuel (est.)', 'No pre-trip'].map((h) => <th key={h} className="px-3 py-2 text-left font-black">{h}</th>)}</tr>
          </thead>
          <tbody>
            {grouped.map((g) => (
              <tr key={g.key} className="border-t border-slate-50 hover:bg-slate-50">
                <td className="px-3 py-2 font-bold text-slate-900">{g.key}</td>
                <td className="px-3 py-2">{g.days}</td>
                <td className="px-3 py-2 font-bold text-blue-700">{round(g.km)}</td>
                <td className="px-3 py-2">{fmtDuration(g.drivingSec)}</td>
                <td className="px-3 py-2">{fmtDuration(g.engineSec)}</td>
                <td className="px-3 py-2">{fmtDuration(g.idleSec)}</td>
                <td className={`px-3 py-2 ${g.maxSpeed > fleet.settings.speedLimit ? 'text-red-600 font-bold' : ''}`}>{g.maxSpeed}</td>
                <td className="px-3 py-2">{g.harsh}</td>
                <td className="px-3 py-2">{g.speeding}</td>
                <td className={`px-3 py-2 ${g.alarms ? 'text-red-600 font-bold' : ''}`}>{g.alarms}</td>
                <td className="px-3 py-2">{g.eco}</td>
                <td className="px-3 py-2">{g.fuel === null ? '—' : `${round(g.fuel)} L`}</td>
                <td className={`px-3 py-2 ${g.noInspection ? 'text-red-600 font-bold' : ''}`}>{g.noInspection}</td>
              </tr>
            ))}
            {!grouped.length && <tr><td colSpan={13} className="px-3 py-6 text-center text-slate-400">{loading ? 'Loading…' : 'No tracking data in this period.'}</td></tr>}
          </tbody>
        </table>
      </div>

      {rows.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto">
          <div className="px-3 py-2 text-[10px] font-black uppercase text-slate-400">Per truck per day (click a row to open the day)</div>
          <table className="w-full text-xs">
            <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase">
              <tr>{['Date', 'Truck', 'Route', 'Km', 'Engine on', 'Left', 'Pre-trip', 'Back', 'Driving', 'Idling', 'Max', 'Eco', 'Alarms'].map((h) => <th key={h} className="px-3 py-2 text-left font-black">{h}</th>)}</tr>
            </thead>
            <tbody>
              {[...rows].sort((a, b) => b.date.localeCompare(a.date) || a.vehicleNo.localeCompare(b.vehicleNo)).map((r) => {
                const late = r.firstDeparture && (!r.inspectedAt || r.inspectedAt > r.firstDeparture + 600_000);
                return (
                  <tr key={`${r.date}${r.vehicleNo}`} onClick={() => onOpenDay(r.vehicleNo, r.date)} className="border-t border-slate-50 hover:bg-blue-50 cursor-pointer">
                    <td className="px-3 py-1.5">{r.date}</td>
                    <td className="px-3 py-1.5 font-bold">{r.vehicleNo}</td>
                    <td className="px-3 py-1.5">{r.route}</td>
                    <td className="px-3 py-1.5 font-bold text-blue-700">{r.km.toFixed(1)}</td>
                    <td className="px-3 py-1.5">{r.firstIgnition ? klTime(r.firstIgnition).slice(0, 5) : '—'}</td>
                    <td className="px-3 py-1.5">{r.firstDeparture ? klTime(r.firstDeparture).slice(0, 5) : '—'}</td>
                    <td className={`px-3 py-1.5 ${late ? 'text-red-600 font-bold' : 'text-emerald-700'}`}>{r.inspectedAt ? klTime(r.inspectedAt).slice(0, 5) : r.firstDeparture ? 'None' : '—'}</td>
                    <td className="px-3 py-1.5">{r.lastArrival ? klTime(r.lastArrival).slice(0, 5) : '—'}</td>
                    <td className="px-3 py-1.5">{fmtDuration(r.drivingSec)}</td>
                    <td className="px-3 py-1.5">{fmtDuration(r.idleSec)}</td>
                    <td className="px-3 py-1.5">{r.maxSpeed}</td>
                    <td className="px-3 py-1.5">{r.ecoScore}</td>
                    <td className={`px-3 py-1.5 ${r.alarms ? 'text-red-600 font-bold' : ''}`}>{r.alarms}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const round = (n: number) => Math.round(n * 10) / 10;

function sum(list: ReportRow[]) {
  const s = { days: list.length, km: 0, drivingSec: 0, engineSec: 0, idleSec: 0, maxSpeed: 0, harsh: 0, speeding: 0, alarms: 0, eco: 10, fuel: null as number | null, noInspection: 0 };
  let ecoKm = 0, ecoSum = 0;
  for (const r of list) {
    s.km += r.km; s.drivingSec += r.drivingSec; s.engineSec += r.engineSec; s.idleSec += r.idleSec;
    s.maxSpeed = Math.max(s.maxSpeed, r.maxSpeed);
    s.harsh += r.harshAccel + r.harshBrake + r.harshCorner; s.speeding += r.speeding; s.alarms += r.alarms;
    if (r.fuelLitres !== null) s.fuel = (s.fuel || 0) + r.fuelLitres;
    if (r.firstDeparture && (!r.inspectedAt || r.inspectedAt > r.firstDeparture + 600_000)) s.noInspection++;
    const w = Math.max(r.km, 1);
    ecoKm += w; ecoSum += r.ecoScore * w;
  }
  s.eco = ecoKm ? round(ecoSum / ecoKm) : 10;
  return s;
}
