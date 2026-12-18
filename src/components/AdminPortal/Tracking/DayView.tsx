import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { ChevronLeft, ChevronRight, Download, Pause, Play } from 'lucide-react';
import { fetchDay, type DayData, type FleetData } from '../../../lib/trackingApi';
import { EVENT_LABEL, fmtDuration, ioLabel, ioValue, klTime, thinForMap, type TrackEvent } from '../../../lib/trackingModel';
import { MapView, dotIcon, escapeHtml, speedColor, truckIcon } from './MapView';
import { Address, btnCls, exportSheets, inputCls, shiftDay, Stat, todayKL, when } from './common';

const EVENT_COLOR: Record<string, string> = { critical: '#dc2626', warning: '#f59e0b', info: '#64748b' };

export function DayView({ fleet, focus, onFocus }: {
  fleet: FleetData;
  focus: { vehicle: string; date: string; t?: number };
  onFocus: (f: { vehicle: string; date: string; t?: number }) => void;
}) {
  const vehicle = focus.vehicle || fleet.vehicles[0]?.vehicleNo || '';
  const date = focus.date;
  const [data, setData] = useState<DayData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [tripSel, setTripSel] = useState<number | null>(null);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speedX, setSpeedX] = useState(30);
  const [layers, setLayers] = useState({ stops: true, events: true, speeding: true });
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const playMarker = useRef<L.Marker | null>(null);

  useEffect(() => {
    if (!vehicle) return;
    let live = true;
    setLoading(true);
    setError('');
    setTripSel(null);
    setPlaying(false);
    fetchDay(vehicle, date)
      .then((d) => { if (!live) return; setData(d); setCursor(focus.t ? Math.max(0, d.points.findIndex((p) => p.t >= focus.t!)) : 0); })
      .catch((e) => live && setError(e.message))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [vehicle, date, focus.t]);

  const fixed = useMemo(() => (data?.points || []).filter((p) => !(p.lat === 0 && p.lng === 0)), [data]);
  const shown = useMemo(() => {
    if (!data || tripSel === null) return fixed;
    const tr = data.analysis.trips[tripSel];
    return tr ? fixed.filter((p) => p.t >= tr.start && p.t <= tr.end) : fixed;
  }, [data, fixed, tripSel]);

  // draw the track
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !data) return;
    layerRef.current?.remove();
    const g = L.layerGroup().addTo(map);
    layerRef.current = g;
    const limit = fleet.settings.speedLimit;
    const pts = thinForMap(shown);
    // one polyline per colour run (speed-coloured track)
    let run: L.LatLngExpression[] = [];
    let col = '';
    const flush = () => { if (run.length > 1) L.polyline(run, { color: col, weight: 5, opacity: 0.9 }).addTo(g); };
    for (const p of pts) {
      const c = speedColor(p.spd, limit);
      if (c !== col) { flush(); run = run.length ? [run[run.length - 1]] : []; col = c; }
      run.push([p.lat, p.lng]);
    }
    flush();
    const inRange = (t: number) => !shown.length || (t >= shown[0].t && t <= shown[shown.length - 1].t);
    if (layers.stops) {
      data.analysis.parkings.filter((s) => inRange(s.start) || inRange(s.end)).forEach((s, i) => {
        L.marker([s.lat, s.lng], { icon: dotIcon('#2563eb', 'P', 20) }).addTo(g)
          .bindPopup(`<b>Parked ${i + 1}</b><br>${when(s.start)} – ${when(s.end)} (${fmtDuration((s.end - s.start) / 1000)})${s.place ? `<br>${escapeHtml(s.place)}` : ''}${s.engineOnSec > 60 ? `<br>Engine on ${fmtDuration(s.engineOnSec)}` : ''}`);
      });
      data.analysis.idling.filter((s) => inRange(s.start)).forEach((s) => {
        L.marker([s.lat, s.lng], { icon: dotIcon('#f59e0b', 'I', 16) }).addTo(g).bindPopup(`<b>Idling</b><br>${when(s.start)} – ${when(s.end)} (${fmtDuration((s.end - s.start) / 1000)})`);
      });
    }
    if (layers.events) {
      data.analysis.events.filter((e) => inRange(e.t) && e.kind !== 'speeding' && e.kind !== 'place_enter' && e.kind !== 'place_exit').forEach((e) => {
        L.marker([e.lat, e.lng], { icon: dotIcon(EVENT_COLOR[e.severity], '!', 18) }).addTo(g)
          .bindPopup(`<b>${EVENT_LABEL[e.kind]}</b><br>${when(e.t, true)} · ${e.speed} km/h${e.detail ? `<br>${escapeHtml(e.detail)}` : ''}`);
      });
    }
    if (layers.speeding) {
      data.analysis.speeding.filter((s) => inRange(s.start)).forEach((s) => {
        L.marker([s.lat, s.lng], { icon: dotIcon('#dc2626', 'S', 18) }).addTo(g).bindPopup(`<b>Speeding</b><br>${when(s.start, true)} · max ${s.max} km/h<br>${fmtDuration((s.end - s.start) / 1000)} over ${limit} km/h`);
      });
    }
    if (pts.length) {
      L.marker([pts[0].lat, pts[0].lng], { icon: dotIcon('#16a34a', 'A', 22) }).addTo(g).bindTooltip(`Start ${klTime(pts[0].t)}`);
      const z = pts[pts.length - 1];
      L.marker([z.lat, z.lng], { icon: dotIcon('#0f172a', 'B', 22) }).addTo(g).bindTooltip(`End ${klTime(z.t)}`);
      map.fitBounds(L.latLngBounds(pts.map((p) => [p.lat, p.lng] as [number, number])).pad(0.1));
    }
    playMarker.current = null;
  }, [data, shown, layers, fleet.settings.speedLimit]);

  // playback
  useEffect(() => {
    if (!playing || !shown.length) return;
    const timer = setInterval(() => {
      setCursor((c) => {
        const base = Math.max(c, data?.points.indexOf(shown[0]) ?? 0);
        const all = data!.points;
        const cur = all[Math.min(base, all.length - 1)];
        // jump forward speedX seconds of real time every 100 ms
        let n = base;
        while (n < all.length - 1 && all[n + 1].t <= cur.t + speedX * 100) n++;
        if (n === base) n++;
        if (n >= all.length - 1 || all[n].t > shown[shown.length - 1].t) { setPlaying(false); return Math.min(n, all.length - 1); }
        return n;
      });
    }, 100);
    return () => clearInterval(timer);
  }, [playing, shown, speedX, data]);

  const curPoint = data?.points[Math.min(cursor, (data?.points.length || 1) - 1)];
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !curPoint || (curPoint.lat === 0 && curPoint.lng === 0) || !layerRef.current) return;
    const icon = truckIcon(`${klTime(curPoint.t).slice(0, 5)} · ${curPoint.spd} km/h`, curPoint.spd >= 3 ? 'moving' : curPoint.io[239] === 1 ? 'idling' : 'parked', curPoint.ang, true);
    if (!playMarker.current) playMarker.current = L.marker([curPoint.lat, curPoint.lng], { icon, zIndexOffset: 2000 }).addTo(layerRef.current);
    else { playMarker.current.setLatLng([curPoint.lat, curPoint.lng]); playMarker.current.setIcon(icon); }
    if (playing && !map.getBounds().pad(-0.15).contains([curPoint.lat, curPoint.lng])) map.panTo([curPoint.lat, curPoint.lng]);
  }, [curPoint, playing]);

  const a = data?.analysis;
  const exportDay = () => {
    if (!data || !a) return;
    exportSheets(`Tracking_${data.vehicleNo}_${data.date}.xlsx`, [
      { name: 'Trips', rows: [['#', 'Start', 'End', 'Duration', 'From', 'To', 'Km', 'Max km/h', 'Avg km/h', 'Idling'],
        ...a.trips.map((t, i) => [i + 1, klTime(t.start), klTime(t.end), fmtDuration((t.end - t.start) / 1000), t.fromPlace || `${t.startLat.toFixed(5)}, ${t.startLng.toFixed(5)}`, t.toPlace || `${t.endLat.toFixed(5)}, ${t.endLng.toFixed(5)}`, t.km, t.maxSpeed, t.avgSpeed, fmtDuration(t.idleSec)])] },
      { name: 'Parkings', rows: [['Start', 'End', 'Duration', 'Place', 'Lat', 'Lng', 'Engine on'], ...a.parkings.map((s) => [klTime(s.start), klTime(s.end), fmtDuration((s.end - s.start) / 1000), s.place || '', s.lat, s.lng, fmtDuration(s.engineOnSec)])] },
      { name: 'Events', rows: [['Time', 'Event', 'Detail', 'Speed', 'Lat', 'Lng'], ...a.events.map((e) => [klTime(e.t), EVENT_LABEL[e.kind], e.detail || '', e.speed, e.lat, e.lng])] },
      { name: 'Track', rows: [['Time', 'Lat', 'Lng', 'Speed', 'Heading', 'Satellites', 'Ignition', 'Ext. V', 'Odometer km'], ...data.points.map((p) => [klTime(p.t), p.lat, p.lng, p.spd, p.ang, p.sat, p.io[239] ?? '', typeof p.io[66] === 'number' ? (p.io[66] as number) / 1000 : '', typeof p.io[16] === 'number' ? (p.io[16] as number) / 1000 : ''])] },
    ]);
  };

  return (
    <div className="space-y-3">
      <div className="bg-white rounded-2xl border border-slate-200 p-3 flex flex-wrap items-center gap-2">
        <select value={vehicle} onChange={(e) => onFocus({ vehicle: e.target.value, date })} className={inputCls}>
          {fleet.vehicles.map((v) => <option key={v.vehicleNo} value={v.vehicleNo}>{v.vehicleNo}{v.route ? ` · ${v.route}` : ''}</option>)}
        </select>
        <button onClick={() => onFocus({ vehicle, date: shiftDay(date, -1) })} className={`${btnCls} border border-slate-200`}><ChevronLeft className="w-4 h-4" /></button>
        <input type="date" value={date} max={todayKL()} onChange={(e) => e.target.value && onFocus({ vehicle, date: e.target.value })} className={inputCls} />
        <button onClick={() => onFocus({ vehicle, date: shiftDay(date, 1) })} disabled={date >= todayKL()} className={`${btnCls} border border-slate-200`}><ChevronRight className="w-4 h-4" /></button>
        <div className="flex gap-3 text-xs text-slate-600 ml-2">
          {(['stops', 'events', 'speeding'] as const).map((k) => (
            <label key={k} className="flex items-center gap-1 cursor-pointer"><input type="checkbox" checked={layers[k]} onChange={(e) => setLayers({ ...layers, [k]: e.target.checked })} />{k === 'stops' ? 'Stops & idling' : k === 'events' ? 'Events' : 'Speeding'}</label>
          ))}
        </div>
        <div className="flex-1" />
        <div className="hidden md:flex items-center gap-2 text-[11px] text-slate-500">
          <span className="w-4 h-1.5 rounded bg-[#16a34a]" />normal<span className="w-4 h-1.5 rounded bg-[#f59e0b]" />near limit<span className="w-4 h-1.5 rounded bg-[#dc2626]" />over {fleet.settings.speedLimit}
        </div>
        <button onClick={exportDay} disabled={!a} className={`${btnCls} bg-emerald-600 text-white hover:bg-emerald-700`}><Download className="w-4 h-4" />Excel</button>
      </div>

      {error && <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>}

      {a && (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2">
          <Stat label="Mileage" value={`${a.km.toFixed(1)} km`} sub={a.kmSource === 'odometer' ? `odometer ${a.odoStartKm} → ${a.odoEndKm}` : a.kmSource === 'gps' ? 'from GPS' : ''} tone="blue" />
          <Stat label="Driving" value={fmtDuration(a.drivingSec)} sub={`${a.trips.length} trips`} />
          <Stat label="Engine hours" value={fmtDuration(a.engineSec)} sub={a.firstIgnition ? `first on ${klTime(a.firstIgnition).slice(0, 5)}` : ''} />
          <Stat label="Idling" value={fmtDuration(a.idleSec)} tone={a.idleSec > 3600 ? 'amber' : 'slate'} sub={`${a.idling.length} times`} />
          <Stat label="Max / avg speed" value={`${a.maxSpeed} / ${a.avgSpeed}`} sub="km/h" tone={a.maxSpeed > fleet.settings.speedLimit ? 'red' : 'slate'} />
          <Stat label="Eco score" value={`${a.ecoScore}/10`} sub={`${a.harsh.brake} brake · ${a.harsh.accel} accel · ${a.harsh.corner} corner`} tone={a.ecoScore >= 8 ? 'green' : a.ecoScore >= 5 ? 'amber' : 'red'} />
          <Stat label="Pre-trip" value={data?.inspectedAt ? klTime(data.inspectedAt).slice(0, 5) : 'None'} sub={a.firstDeparture ? `left ${klTime(a.firstDeparture).slice(0, 5)}` : 'did not drive'}
            tone={!data?.inspectedAt ? (a.firstDeparture ? 'red' : 'slate') : a.firstDeparture && data.inspectedAt > a.firstDeparture + 600_000 ? 'amber' : 'green'} />
          <Stat label="Fuel (estimate)" value={a.fuelLitres === null ? '—' : `${a.fuelLitres} L`} sub={a.fuelLitres === null ? 'set rate in Settings' : `${a.points} records`} />
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_380px] gap-3">
        <div className="space-y-2">
          <MapView className="h-[60vh] min-h-[300px]" onReady={(m) => { mapRef.current = m; return () => { mapRef.current = null; layerRef.current = null; playMarker.current = null; }; }} />
          {data && data.points.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 p-3 flex items-center gap-3">
              <button onClick={() => setPlaying(!playing)} className="w-9 h-9 rounded-full bg-blue-600 text-white flex items-center justify-center cursor-pointer">{playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}</button>
              <input type="range" min={0} max={data.points.length - 1} value={Math.min(cursor, data.points.length - 1)} onChange={(e) => { setCursor(Number(e.target.value)); }} className="flex-1" />
              <div className="text-xs font-mono w-36 text-right">{curPoint ? `${klTime(curPoint.t)} · ${curPoint.spd} km/h` : ''}</div>
              <select value={speedX} onChange={(e) => setSpeedX(Number(e.target.value))} className={`${inputCls} py-1`}>
                {[10, 30, 60, 120, 300].map((x) => <option key={x} value={x}>{x}×</option>)}
              </select>
            </div>
          )}
          {curPoint && <PointDetails p={curPoint} />}
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 max-h-[75vh] overflow-y-auto">
          {loading && <div className="p-4 text-sm text-slate-400">Loading…</div>}
          {a && !loading && !a.points && <div className="p-4 text-sm text-slate-500">No data for this day.</div>}
          {a && !loading && a.points > 0 && <Timeline data={data!} tripSel={tripSel} onTrip={(i) => setTripSel(tripSel === i ? null : i)} onSeek={(t) => { const i = data!.points.findIndex((p) => p.t >= t); if (i >= 0) setCursor(i); }} />}
        </div>
      </div>
    </div>
  );
}

function PointDetails({ p }: { p: DayData['points'][number] }) {
  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-3 text-xs">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-600">
        <span className="font-bold text-slate-900">{klTime(p.t)}</span>
        <span>{p.spd} km/h · {p.ang}°</span>
        <span>{p.sat} satellites</span>
        <Address lat={p.lat} lng={p.lng} className="text-slate-500" />
      </div>
      <div className="flex flex-wrap gap-1.5 mt-2">
        {Object.entries(p.io).sort(([x], [y]) => Number(x) - Number(y)).map(([k, v]) => (
          <span key={k} className="px-2 py-0.5 rounded-md bg-slate-50 border border-slate-100"><span className="text-slate-400">{ioLabel(k)}:</span> {ioValue(k, v)}</span>
        ))}
      </div>
    </div>
  );
}

type Row = { t: number; kind: 'trip' | 'park' | 'event'; i?: number; node: React.ReactNode };

function Timeline({ data, tripSel, onTrip, onSeek }: { data: DayData; tripSel: number | null; onTrip: (i: number) => void; onSeek: (t: number) => void }) {
  const a = data.analysis;
  const rows: Row[] = [];
  a.trips.forEach((t, i) => rows.push({ t: t.start, kind: 'trip', i, node: (
    <div>
      <div className="flex justify-between"><span className="font-black text-slate-900">Trip {i + 1}</span><span className="font-bold text-blue-700">{t.km.toFixed(1)} km</span></div>
      <div className="text-slate-500">{klTime(t.start).slice(0, 5)} – {klTime(t.end).slice(0, 5)} · {fmtDuration((t.end - t.start) / 1000)} · max {t.maxSpeed} km/h{t.idleSec > 60 ? ` · idle ${fmtDuration(t.idleSec)}` : ''}</div>
      <div className="text-slate-500 truncate">{t.fromPlace || <Address lat={t.startLat} lng={t.startLng} />} → {t.toPlace || <Address lat={t.endLat} lng={t.endLng} />}</div>
    </div>
  ) }));
  a.parkings.forEach((s) => rows.push({ t: s.start, kind: 'park', node: (
    <div>
      <div className="flex justify-between"><span className="font-bold text-blue-700">Parked</span><span className="text-slate-500">{fmtDuration((s.end - s.start) / 1000)}</span></div>
      <div className="text-slate-500">{klTime(s.start).slice(0, 5)} – {klTime(s.end).slice(0, 5)}{s.engineOnSec > 60 ? ` · engine on ${fmtDuration(s.engineOnSec)}` : ''}</div>
      <div className="text-slate-500 truncate">{s.place || <Address lat={s.lat} lng={s.lng} />}</div>
    </div>
  ) }));
  a.events.filter((e: TrackEvent) => e.kind !== 'place_exit').forEach((e) => rows.push({ t: e.t, kind: 'event', node: (
    <div className="flex justify-between gap-2">
      <span className={`font-bold ${e.severity === 'critical' ? 'text-red-600' : e.severity === 'warning' ? 'text-amber-600' : 'text-slate-600'}`}>{EVENT_LABEL[e.kind]}{e.detail ? ` · ${e.detail}` : ''}</span>
      <span className="text-slate-400 shrink-0">{klTime(e.t).slice(0, 5)}</span>
    </div>
  ) }));
  rows.sort((x, y) => x.t - y.t || (x.kind === 'event' ? 1 : -1));
  if (data.inspectedAt) rows.push({ t: data.inspectedAt, kind: 'event', node: <div className="font-bold text-emerald-700">Pre-trip inspection done · {klTime(data.inspectedAt).slice(0, 5)}</div> });
  rows.sort((x, y) => x.t - y.t);
  return (
    <div className="divide-y divide-slate-50 text-xs">
      {rows.map((r, k) => (
        <button key={k} onClick={() => (r.kind === 'trip' ? onTrip(r.i!) : onSeek(r.t))}
          className={`w-full text-left px-3 py-2 cursor-pointer ${r.kind === 'trip' && tripSel === r.i ? 'bg-blue-50' : 'hover:bg-slate-50'} ${r.kind === 'event' ? 'pl-6' : ''}`}>
          {r.node}
        </button>
      ))}
    </div>
  );
}
