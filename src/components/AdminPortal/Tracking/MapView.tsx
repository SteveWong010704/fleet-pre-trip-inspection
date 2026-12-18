import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

/**
 * A Leaflet map on free OpenStreetMap tiles. The parent draws on it through onReady(map).
 * Tiles: © OpenStreetMap contributors (the attribution must stay visible).
 */
export function MapView({ onReady, className = '', center = [3.0738, 101.5183], zoom = 10 }: {
  onReady: (map: L.Map) => void | (() => void);
  className?: string;
  center?: [number, number];
  zoom?: number;
}) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!el.current) return;
    const map = L.map(el.current, { center, zoom, zoomControl: true, preferCanvas: true });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    }).addTo(map);
    const cleanup = onReady(map);
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      if (typeof cleanup === 'function') cleanup();
      map.remove();
    };
    // the map is created once; the parent updates layers itself
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={el} className={`z-0 rounded-2xl overflow-hidden border border-slate-200 ${className}`} />;
}

const STATE_COLOR: Record<string, string> = { moving: '#16a34a', idling: '#f59e0b', parked: '#2563eb', offline: '#94a3b8', no_data: '#cbd5e1' };
export const stateColor = (s: string) => STATE_COLOR[s] || '#64748b';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Truck marker: an arrow pointing where it drives (a dot when stopped) with the plate under it */
export function truckIcon(label: string, state: string, angle: number, selected = false): L.DivIcon {
  const c = stateColor(state);
  const shape = state === 'moving'
    ? `<svg width="30" height="30" viewBox="0 0 30 30" style="transform:rotate(${angle}deg)"><circle cx="15" cy="15" r="13" fill="white" stroke="${c}" stroke-width="3"/><path d="M15 6 L21 21 L15 17 L9 21 Z" fill="${c}"/></svg>`
    : `<svg width="30" height="30" viewBox="0 0 30 30"><circle cx="15" cy="15" r="11" fill="${c}" stroke="white" stroke-width="3"/><circle cx="15" cy="15" r="4" fill="white"/></svg>`;
  return L.divIcon({
    className: '',
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    html: `<div style="position:relative;width:30px;height:30px;${selected ? 'filter:drop-shadow(0 0 6px #2563eb)' : ''}">${shape}<div style="position:absolute;top:30px;left:50%;transform:translateX(-50%);white-space:nowrap;background:${selected ? '#1e3a8a' : 'rgba(15,23,42,.85)'};color:white;font:700 10px/1 system-ui;padding:3px 5px;border-radius:6px">${esc(label)}</div></div>`,
  });
}

/** Small round marker for events, stops and trip ends */
export function dotIcon(color: string, text = '', size = 18): L.DivIcon {
  return L.divIcon({
    className: '',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:2px solid white;box-shadow:0 1px 3px rgba(0,0,0,.4);color:white;font:800 ${Math.round(size * 0.55)}px/${size - 4}px system-ui;text-align:center">${esc(text)}</div>`,
  });
}

/** Colour of a track line by speed */
export function speedColor(kmh: number, limit: number): string {
  if (kmh > limit) return '#dc2626';
  if (kmh > limit * 0.75) return '#f59e0b';
  if (kmh >= 3) return '#16a34a';
  return '#64748b';
}

export { esc as escapeHtml };
