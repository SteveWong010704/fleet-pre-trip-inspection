import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { AlertTriangle, ClipboardX, Crosshair, ExternalLink, Gauge, History, Search } from 'lucide-react';
import type { FleetData, FleetRow } from '../../../lib/trackingApi';
import { fmtDuration, ioLabel, ioValue, PLACE_TYPES, type LiveState } from '../../../lib/trackingModel';
import { MapView, truckIcon, escapeHtml, stateColor } from './MapView';
import { Address, ago, googleMapsLink, inputCls, StateBadge, Stat } from './common';

const STATES: LiveState[] = ['moving', 'idling', 'parked', 'offline', 'no_data'];

export function LiveView({ fleet, onOpenDay }: { fleet: FleetData; onOpenDay: (vehicle: string) => void }) {
  const [selected, setSelected] = useState<string>('');
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<LiveState | ''>('');
  const [depotFilter, setDepotFilter] = useState('');
  const [follow, setFollow] = useState(false);
  const mapRef = useRef<L.Map | null>(null);
  const markersRef = useRef(new Map<string, L.Marker>());
  const placesLayer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef(false);
  const lastJump = useRef('');

  const depots = useMemo(() => [...new Set(fleet.vehicles.map((v) => v.depot).filter(Boolean))].sort(), [fleet.vehicles]);
  const rows = useMemo(() => {
    const q = search.trim().toUpperCase();
    return fleet.vehicles.filter((v) =>
      (!stateFilter || v.state === stateFilter) && (!depotFilter || v.depot === depotFilter) &&
      (!q || `${v.vehicleNo} ${v.route} ${v.depot} ${v.model} ${v.place}`.toUpperCase().includes(q)));
  }, [fleet.vehicles, search, stateFilter, depotFilter]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const v of fleet.vehicles) c[v.state] = (c[v.state] || 0) + 1;
    return c;
  }, [fleet.vehicles]);
  const groups = useMemo(() => {
    const m = new Map<string, FleetRow[]>();
    for (const r of rows) {
      const k = r.depot || 'No depot';
      m.set(k, [...(m.get(k) || []), r]);
    }
    return [...m];
  }, [rows]);
  const sel = fleet.vehicles.find((v) => v.vehicleNo === selected) || null;

  // markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const seen = new Set<string>();
    for (const v of rows) {
      if (!v.last || (v.last.lat === 0 && v.last.lng === 0)) continue;
      seen.add(v.vehicleNo);
      const pos: L.LatLngExpression = [v.last.lat, v.last.lng];
      const icon = truckIcon(v.vehicleNo, v.state, v.last.ang, v.vehicleNo === selected);
      let m = markersRef.current.get(v.vehicleNo);
      if (!m) {
        m = L.marker(pos, { icon, riseOnHover: true }).addTo(map);
        const plate = v.vehicleNo;
        m.on('click', () => setSelected(plate));
        markersRef.current.set(v.vehicleNo, m);
      } else {
        m.setLatLng(pos);
        m.setIcon(icon);
      }
      m.setZIndexOffset(v.vehicleNo === selected ? 1000 : 0);
      m.bindTooltip(`<b>${escapeHtml(v.vehicleNo)}</b> · ${v.last.spd} km/h<br>${escapeHtml(v.route || v.depot)}`, { direction: 'top', offset: [0, -14] });
    }
    for (const [k, m] of markersRef.current) if (!seen.has(k)) { m.remove(); markersRef.current.delete(k); }
    if (!fitted.current && seen.size) {
      const pts = rows.filter((v) => v.last && seen.has(v.vehicleNo)).map((v) => [v.last!.lat, v.last!.lng] as [number, number]);
      if (pts.length === 1) map.setView(pts[0], 14);
      else map.fitBounds(L.latLngBounds(pts).pad(0.2), { maxZoom: 15 });
      fitted.current = true;
    }
  }, [rows, selected]);

  // follow / jump to the selected truck
  useEffect(() => {
    if (sel?.last && mapRef.current && (follow || sel.vehicleNo !== lastJump.current)) {
      mapRef.current.setView([sel.last.lat, sel.last.lng], Math.max(mapRef.current.getZoom(), 14), { animate: true });
      lastJump.current = sel.vehicleNo;
    }
  });

  // places (geofences)
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    placesLayer.current?.remove();
    const layer = L.layerGroup();
    for (const p of fleet.settings.places) {
      const color = PLACE_TYPES.find((t) => t.id === p.type)?.color || '#64748b';
      L.circle([p.lat, p.lng], { radius: p.radius, color, weight: 1.5, fillOpacity: 0.08 })
        .bindTooltip(`${escapeHtml(p.name)}${p.depot ? ` (${escapeHtml(p.depot)})` : ''}`).addTo(layer);
    }
    layer.addTo(map);
    placesLayer.current = layer;
  }, [fleet.settings.places]);

  const totals = useMemo(() => fleet.vehicles.reduce((s, v) => ({ km: s.km + v.today.km, alarms: s.alarms + v.today.alarms, noInsp: s.noInsp + (v.droveWithoutInspection ? 1 : 0), harsh: s.harsh + v.today.harsh + v.today.speeding }), { km: 0, alarms: 0, noInsp: 0, harsh: 0 }), [fleet.vehicles]);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2">
        {STATES.map((s) => (
          <button key={s} onClick={() => setStateFilter(stateFilter === s ? '' : s)} className={`text-left rounded-xl border px-3 py-2 cursor-pointer transition ${stateFilter === s ? 'border-blue-500 ring-2 ring-blue-200 bg-blue-50' : 'border-slate-200 bg-white hover:bg-slate-50'}`}>
            <div className="flex items-center gap-1.5 text-[10px] uppercase font-bold text-slate-400"><span className="w-2 h-2 rounded-full" style={{ background: stateColor(s) }} />{s.replace('_', ' ')}</div>
            <div className="text-lg font-black text-slate-900">{counts[s] || 0}</div>
          </button>
        ))}
        <Stat label="Km today (fleet)" value={totals.km.toFixed(1)} tone="blue" />
        <Stat label="Drove w/o pre-trip" value={totals.noInsp} tone={totals.noInsp ? 'red' : 'green'} sub={`${totals.alarms} alarms · ${totals.harsh} driving events`} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-3">
        <div className="bg-white rounded-2xl border border-slate-200 flex flex-col max-h-[70vh] min-h-[300px]">
          <div className="p-2.5 border-b border-slate-100 space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-slate-400" />
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Plate, route, place…" className={`${inputCls} w-full pl-8`} />
            </div>
            {depots.length > 1 && (
              <select value={depotFilter} onChange={(e) => setDepotFilter(e.target.value)} className={`${inputCls} w-full`}>
                <option value="">All depots</option>
                {depots.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
            )}
          </div>
          <div className="overflow-y-auto flex-1">
            {groups.map(([depot, list]) => (
              <div key={depot}>
                <div className="sticky top-0 bg-slate-50 px-3 py-1 text-[10px] font-black uppercase tracking-wider text-slate-500 border-y border-slate-100">{depot} · {list.length}</div>
                {list.map((v) => (
                  <button key={v.vehicleNo} onClick={() => setSelected(v.vehicleNo === selected ? '' : v.vehicleNo)}
                    className={`w-full text-left px-3 py-2 border-b border-slate-50 cursor-pointer ${v.vehicleNo === selected ? 'bg-blue-50' : 'hover:bg-slate-50'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black text-sm text-slate-900">{v.vehicleNo}</span>
                      <StateBadge state={v.state} />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 mt-0.5">
                      <span className="truncate">{[v.route, v.place || v.offRoad].filter(Boolean).join(' · ') || '—'}</span>
                      <span className="shrink-0">{v.last ? `${v.last.spd} km/h · ${ago(v.last.t, fleet.now)}` : ''}</span>
                    </div>
                    <div className="flex gap-1 mt-1 flex-wrap">
                      {v.droveWithoutInspection && <span className="text-[10px] font-bold px-1.5 rounded bg-red-100 text-red-700">Drove without pre-trip</span>}
                      {!v.inspectedToday && !v.droveWithoutInspection && !v.offRoad && <span className="text-[10px] font-bold px-1.5 rounded bg-slate-100 text-slate-500">No pre-trip yet</span>}
                      {v.today.alarms > 0 && <span className="text-[10px] font-bold px-1.5 rounded bg-red-600 text-white">{v.today.alarms} alarm</span>}
                      {v.today.km > 0 && <span className="text-[10px] font-bold px-1.5 rounded bg-blue-50 text-blue-700">{v.today.km.toFixed(1)} km today</span>}
                    </div>
                  </button>
                ))}
              </div>
            ))}
            {!rows.length && <div className="p-4 text-sm text-slate-400">No trucks match.</div>}
          </div>
        </div>

        <div className="relative">
          <MapView className="h-[70vh] min-h-[300px]" onReady={(m) => { mapRef.current = m; return () => { mapRef.current = null; markersRef.current.clear(); }; }} />
          {sel && <Details v={sel} now={fleet.now} follow={follow} onFollow={setFollow} onClose={() => setSelected('')} onOpenDay={() => onOpenDay(sel.vehicleNo)} />}
        </div>
      </div>
    </div>
  );
}

function Details({ v, now, follow, onFollow, onClose, onOpenDay }: { v: FleetRow; now: number; follow: boolean; onFollow: (b: boolean) => void; onClose: () => void; onOpenDay: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const io = v.last ? Object.entries(v.last.io).sort(([a], [b]) => Number(a) - Number(b)) : [];
  const main = ['239', '240', '66', '67', '21', '69', '16', '200'];
  return (
    <div className="absolute top-3 right-3 z-[500] w-[330px] max-w-[calc(100%-24px)] max-h-[calc(100%-24px)] overflow-y-auto bg-white/95 backdrop-blur rounded-2xl shadow-xl border border-slate-200">
      <div className="p-3 border-b border-slate-100 flex items-start justify-between gap-2">
        <div>
          <div className="text-lg font-black text-slate-900">{v.vehicleNo}</div>
          <div className="text-[11px] text-slate-500">{[v.depot, v.route, v.model, v.category].filter(Boolean).join(' · ')}</div>
        </div>
        <button onClick={onClose} className="text-slate-400 hover:text-slate-700 text-lg leading-none cursor-pointer">×</button>
      </div>
      <div className="p-3 space-y-3 text-sm">
        <div className="flex items-center justify-between"><StateBadge state={v.state} /><span className="text-xs text-slate-500">{v.last ? `last data ${ago(v.last.t, now)}` : 'no data'}</span></div>
        {v.last && (
          <div className="text-xs text-slate-600 flex gap-1.5"><Crosshair className="w-3.5 h-3.5 mt-0.5 shrink-0" /><Address lat={v.last.lat} lng={v.last.lng} /></div>
        )}
        {v.droveWithoutInspection && <div className="p-2 rounded-lg bg-red-50 text-red-700 text-xs font-bold flex gap-1.5"><ClipboardX className="w-4 h-4" />Drove today before a pre-trip inspection</div>}
        {v.offRoad && <div className="p-2 rounded-lg bg-amber-50 text-amber-800 text-xs font-bold">Truck status today: {v.offRoad}</div>}
        <div className="grid grid-cols-3 gap-1.5">
          <Stat label="Speed" value={v.last ? v.last.spd : '—'} sub="km/h" />
          <Stat label="Km today" value={v.today.km.toFixed(1)} sub={`${v.today.trips} trips`} />
          <Stat label="Eco" value={v.today.ecoScore} sub="of 10" tone={v.today.ecoScore >= 8 ? 'green' : v.today.ecoScore >= 5 ? 'amber' : 'red'} />
          <Stat label="Driving" value={fmtDuration(v.today.drivingSec)} />
          <Stat label="Engine" value={fmtDuration(v.today.engineSec)} />
          <Stat label="Idling" value={fmtDuration(v.today.idleSec)} tone={v.today.idleSec > 3600 ? 'amber' : 'slate'} />
        </div>
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          <span className={`px-2 py-0.5 rounded-full font-bold ${v.inspectedToday ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{v.inspectedToday ? 'Pre-trip done today' : 'No pre-trip today'}</span>
          {v.today.maxSpeed > 0 && <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-bold flex items-center gap-1"><Gauge className="w-3 h-3" />max {v.today.maxSpeed} km/h</span>}
          {v.today.harsh + v.today.speeding > 0 && <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-bold flex items-center gap-1"><AlertTriangle className="w-3 h-3" />{v.today.harsh} harsh · {v.today.speeding} speeding</span>}
        </div>
        <div className="flex gap-1.5">
          <button onClick={onOpenDay} className="flex-1 px-3 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer hover:bg-blue-700"><History className="w-4 h-4" />Today's trips</button>
          <button onClick={() => onFollow(!follow)} className={`px-3 py-2 rounded-xl text-xs font-bold cursor-pointer border ${follow ? 'bg-blue-50 border-blue-300 text-blue-700' : 'border-slate-200 text-slate-600'}`}>{follow ? 'Following' : 'Follow'}</button>
          {v.last && <a href={googleMapsLink(v.last.lat, v.last.lng)} target="_blank" rel="noopener noreferrer" className="px-3 py-2 rounded-xl border border-slate-200 text-slate-600 text-xs font-bold flex items-center gap-1"><ExternalLink className="w-3.5 h-3.5" />OSM</a>}
        </div>
        {v.last && (
          <div>
            <div className="text-[10px] uppercase font-black text-slate-400 mb-1">Sensors</div>
            <table className="w-full text-xs">
              <tbody>
                <tr className="border-b border-slate-50"><td className="py-1 text-slate-500">Position</td><td className="py-1 text-right font-mono">{v.last.lat.toFixed(5)}, {v.last.lng.toFixed(5)}</td></tr>
                <tr className="border-b border-slate-50"><td className="py-1 text-slate-500">Heading · altitude</td><td className="py-1 text-right">{v.last.ang}° · {v.last.alt} m</td></tr>
                <tr className="border-b border-slate-50"><td className="py-1 text-slate-500">Satellites</td><td className="py-1 text-right">{v.last.sat}</td></tr>
                {io.filter(([k]) => showAll || main.includes(k)).map(([k, val]) => (
                  <tr key={k} className="border-b border-slate-50"><td className="py-1 text-slate-500">{ioLabel(k)}</td><td className="py-1 text-right">{ioValue(k, val)}</td></tr>
                ))}
              </tbody>
            </table>
            {io.length > main.length && <button onClick={() => setShowAll(!showAll)} className="mt-1 text-[11px] font-bold text-blue-600 cursor-pointer">{showAll ? 'Show fewer' : `Show all ${io.length} values`}</button>}
          </div>
        )}
      </div>
    </div>
  );
}
