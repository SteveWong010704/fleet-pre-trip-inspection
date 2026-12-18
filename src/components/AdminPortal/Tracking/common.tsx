import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { fetchAddress } from '../../../lib/trackingApi';
import { klDate, klTime, LIVE_STATE_LABEL, type LiveState } from '../../../lib/trackingModel';
import { stateColor } from './MapView';

export const shiftDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const todayKL = () => klDate(Date.now());

/** "14:05" today, "17/12 14:05" another day */
export function when(ms: number | null | undefined, withSeconds = false): string {
  if (!ms) return '—';
  const t = withSeconds ? klTime(ms) : klTime(ms).slice(0, 5);
  const d = klDate(ms);
  return d === todayKL() ? t : `${d.slice(8, 10)}/${d.slice(5, 7)} ${t}`;
}

export function ago(ms: number | null | undefined, now = Date.now()): string {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m ago`;
  return `${Math.floor(s / 86400)} days ago`;
}

export function StateBadge({ state }: { state: LiveState }) {
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold" style={{ background: `${stateColor(state)}22`, color: stateColor(state) === '#cbd5e1' ? '#64748b' : stateColor(state) }}>
      <span className="w-2 h-2 rounded-full" style={{ background: stateColor(state) }} />{LIVE_STATE_LABEL[state]}
    </span>
  );
}

export function Stat({ label, value, sub, tone = 'slate' }: { label: string; value: React.ReactNode; sub?: React.ReactNode; tone?: 'slate' | 'green' | 'amber' | 'red' | 'blue' }) {
  const tones = { slate: 'text-slate-900', green: 'text-emerald-600', amber: 'text-amber-600', red: 'text-red-600', blue: 'text-blue-600' };
  return (
    <div className="bg-white rounded-xl border border-slate-200 px-3 py-2.5 min-w-0">
      <div className="text-[10px] uppercase tracking-wide font-bold text-slate-400 truncate">{label}</div>
      <div className={`text-lg font-black leading-tight ${tones[tone]}`}>{value}</div>
      {sub && <div className="text-[11px] text-slate-500 truncate">{sub}</div>}
    </div>
  );
}

/** Street address from OpenStreetMap, loaded when shown */
export function Address({ lat, lng, className = '' }: { lat: number; lng: number; className?: string }) {
  const [text, setText] = useState('');
  useEffect(() => {
    let live = true;
    setText('');
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // the server looks addresses up one a second; ask again a few times while it is busy
    const ask = () => fetchAddress(lat, lng).then((a) => {
      if (!live) return;
      if (a) setText(a);
      else if (++tries < 4) timer = setTimeout(ask, 4000 * tries);
    });
    if (lat || lng) ask();
    return () => { live = false; clearTimeout(timer); };
  }, [lat, lng]);
  return <span className={className} title={`${lat.toFixed(5)}, ${lng.toFixed(5)}`}>{text || `${lat.toFixed(5)}, ${lng.toFixed(5)}`}</span>;
}

export function exportSheets(fileName: string, sheets: { name: string; rows: (string | number | null)[][] }[]) {
  const wb = XLSX.utils.book_new();
  for (const s of sheets) {
    const ws = XLSX.utils.aoa_to_sheet(s.rows);
    ws['!cols'] = (s.rows[0] || []).map((h) => ({ wch: Math.max(10, String(h ?? '').length + 2) }));
    XLSX.utils.book_append_sheet(wb, ws, s.name.slice(0, 31));
  }
  XLSX.writeFile(wb, fileName);
}

export const inputCls = 'px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-500';
export const btnCls = 'px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer transition disabled:opacity-50';

export function googleMapsLink(lat: number, lng: number) {
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=17/${lat}/${lng}`;
}
