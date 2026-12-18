import React, { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import { MapPin, Save, Trash2 } from 'lucide-react';
import { saveSettings, type FleetData } from '../../../lib/trackingApi';
import { PLACE_TYPES, type Place, type PlaceType, type TrackingSettings } from '../../../lib/trackingModel';
import { MapView, escapeHtml } from './MapView';
import { btnCls, inputCls } from './common';

/**
 * Places (geofences): depots, HQ, Puspakom, workshops, outlets. Trips, stops and alerts show
 * the place name, and entering / leaving one is an event. Plus speed limit and fuel rates.
 */
export function PlacesView({ fleet, canEdit, onSaved }: { fleet: FleetData; canEdit: boolean; onSaved: () => void }) {
  const [s, setS] = useState<TrackingSettings>(fleet.settings);
  const [sel, setSel] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const dirty = JSON.stringify(s) !== JSON.stringify(fleet.settings);
  const depots = useMemo(() => [...new Set(fleet.vehicles.map((v) => v.depot).filter(Boolean))].sort(), [fleet.vehicles]);
  const canEditRef = useRef(canEdit);
  canEditRef.current = canEdit;

  const update = (id: string, patch: Partial<Place>) => setS((cur) => ({ ...cur, places: cur.places.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    layerRef.current?.remove();
    const g = L.layerGroup().addTo(map);
    layerRef.current = g;
    for (const p of s.places) {
      const color = PLACE_TYPES.find((t) => t.id === p.type)?.color || '#64748b';
      const c = L.circle([p.lat, p.lng], { radius: p.radius, color, weight: p.id === sel ? 3 : 1.5, fillOpacity: p.id === sel ? 0.2 : 0.08 }).addTo(g);
      c.bindTooltip(escapeHtml(p.name), { permanent: s.places.length < 40, direction: 'top' });
      c.on('click', (e) => { L.DomEvent.stopPropagation(e); setSel(p.id); });
      if (p.id === sel && canEdit) {
        const m = L.marker([p.lat, p.lng], { draggable: true }).addTo(g);
        m.on('dragend', () => { const ll = m.getLatLng(); update(p.id, { lat: Math.round(ll.lat * 1e6) / 1e6, lng: Math.round(ll.lng * 1e6) / 1e6 }); });
      }
    }
    // show the trucks too, to help place depots
    for (const v of fleet.vehicles) if (v.last) L.circleMarker([v.last.lat, v.last.lng], { radius: 4, color: '#0f172a', weight: 1, fillOpacity: 0.8 }).bindTooltip(v.vehicleNo).addTo(g);
  }, [s.places, sel, canEdit, fleet.vehicles]);

  const onReady = (map: L.Map) => {
    mapRef.current = map;
    if (s.places.length) map.fitBounds(L.latLngBounds(s.places.map((p) => [p.lat, p.lng] as [number, number])).pad(0.3), { maxZoom: 15 });
    map.on('click', (e: L.LeafletMouseEvent) => {
      if (!canEditRef.current) return;
      const id = `PL-${Date.now().toString(36)}`;
      setS((cur) => ({ ...cur, places: [...cur.places, { id, name: `New place ${cur.places.length + 1}`, type: 'customer', depot: '', lat: Math.round(e.latlng.lat * 1e6) / 1e6, lng: Math.round(e.latlng.lng * 1e6) / 1e6, radius: 150 }] }));
      setSel(id);
    });
    return () => { mapRef.current = null; layerRef.current = null; };
  };

  const save = async () => {
    setSaving(true);
    setMsg('');
    try {
      const saved = await saveSettings(s);
      setS(saved);
      setMsg('Saved.');
      onSaved();
    } catch (e: any) {
      setMsg(e.message);
    } finally {
      setSaving(false);
    }
  };

  const selected = s.places.find((p) => p.id === sel);

  return (
    <div className="space-y-3">
      <div className="bg-white rounded-2xl border border-slate-200 p-3 flex flex-wrap items-center gap-3 text-sm">
        <MapPin className="w-4 h-4 text-blue-600" />
        <span className="text-slate-600">{canEdit ? 'Click the map to add a place. Click a circle to edit it; drag its pin to move it.' : 'Places set up by the admin.'}</span>
        <div className="flex-1" />
        {msg && <span className={`text-xs font-bold ${msg === 'Saved.' ? 'text-emerald-600' : 'text-red-600'}`}>{msg}</span>}
        {canEdit && <button onClick={save} disabled={!dirty || saving} className={`${btnCls} bg-blue-600 text-white`}><Save className="w-4 h-4" />{saving ? 'Saving…' : 'Save changes'}</button>}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-[1fr_380px] gap-3">
        <MapView className="h-[65vh] min-h-[300px]" onReady={onReady} />
        <div className="space-y-3">
          {selected && (
            <div className="bg-white rounded-2xl border border-blue-200 p-3 space-y-2 text-sm">
              <div className="text-[10px] uppercase font-black text-slate-400">Place</div>
              <input disabled={!canEdit} value={selected.name} maxLength={80} onChange={(e) => update(selected.id, { name: e.target.value })} className={`${inputCls} w-full`} />
              <div className="grid grid-cols-2 gap-2">
                <select disabled={!canEdit} value={selected.type} onChange={(e) => update(selected.id, { type: e.target.value as PlaceType })} className={inputCls}>
                  {PLACE_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                </select>
                <select disabled={!canEdit} value={selected.depot} onChange={(e) => update(selected.id, { depot: e.target.value })} className={inputCls}>
                  <option value="">No depot</option>
                  {depots.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
              <label className="block text-xs text-slate-500">Radius: <b>{selected.radius} m</b>
                <input disabled={!canEdit} type="range" min={30} max={2000} step={10} value={selected.radius} onChange={(e) => update(selected.id, { radius: Number(e.target.value) })} className="w-full" />
              </label>
              <div className="text-[11px] text-slate-400 font-mono">{selected.lat}, {selected.lng}</div>
              {canEdit && <button onClick={() => { setS({ ...s, places: s.places.filter((p) => p.id !== selected.id) }); setSel(''); }} className={`${btnCls} text-red-600 border border-red-200`}><Trash2 className="w-4 h-4" />Remove place</button>}
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200 max-h-[30vh] overflow-y-auto">
            <div className="px-3 py-2 text-[10px] uppercase font-black text-slate-400 sticky top-0 bg-white">{s.places.length} places</div>
            {s.places.map((p) => (
              <button key={p.id} onClick={() => { setSel(p.id); mapRef.current?.setView([p.lat, p.lng], 16); }} className={`w-full text-left px-3 py-1.5 text-xs border-t border-slate-50 flex items-center gap-2 cursor-pointer ${p.id === sel ? 'bg-blue-50' : 'hover:bg-slate-50'}`}>
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: PLACE_TYPES.find((t) => t.id === p.type)?.color }} />
                <span className="font-bold text-slate-800 truncate">{p.name}</span>
                <span className="text-slate-400 ml-auto shrink-0">{p.depot} · {p.radius} m</span>
              </button>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2 text-xs">
            <div className="text-[10px] uppercase font-black text-slate-400">Rules</div>
            {([
              ['speedLimit', 'Speed limit (km/h)'],
              ['speedingMinSec', 'Speeding counts after (seconds)'],
              ['minParkingSec', 'A stop this long ends a trip (seconds)'],
              ['minIdleSec', 'Idling counts after (seconds)'],
              ['offlineAfterMin', 'Offline after no data for (minutes)'],
            ] as const).map(([k, label]) => (
              <label key={k} className="flex items-center justify-between gap-2">
                <span className="text-slate-600">{label}</span>
                <input disabled={!canEdit} type="number" value={s[k]} onChange={(e) => setS({ ...s, [k]: Number(e.target.value) })} className={`${inputCls} w-24 py-1`} />
              </label>
            ))}
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-3 space-y-2 text-xs">
            <div className="text-[10px] uppercase font-black text-slate-400">Fuel estimate per truck</div>
            <p className="text-slate-500">Litres per 100 km and per hour of idling. Leave 0 to hide.</p>
            {fleet.vehicles.map((v) => {
              const r = s.fuel[v.vehicleNo] || { per100km: 0, idlePerHour: 0 };
              const set = (patch: Partial<typeof r>) => setS({ ...s, fuel: { ...s.fuel, [v.vehicleNo]: { ...r, ...patch } } });
              return (
                <div key={v.vehicleNo} className="flex items-center gap-2">
                  <span className="font-bold w-24 truncate">{v.vehicleNo}</span>
                  <input disabled={!canEdit} type="number" step="0.1" min={0} value={r.per100km} onChange={(e) => set({ per100km: Number(e.target.value) })} className={`${inputCls} w-20 py-1`} title="L / 100 km" />
                  <span className="text-slate-400">L/100km</span>
                  <input disabled={!canEdit} type="number" step="0.1" min={0} value={r.idlePerHour} onChange={(e) => set({ idlePerHour: Number(e.target.value) })} className={`${inputCls} w-16 py-1`} title="L / hour idling" />
                  <span className="text-slate-400">L/h idle</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
