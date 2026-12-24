/**
 * Where a photo or an inspection was made.
 *
 * Browsers only give a page the location over a secure (https) connection. Until December 2026 the
 * app filled in one fixed point, the Balakong depot, whenever the phone gave none, so a truck in
 * Penang could show "Balakong". That point is treated as "not known" everywhere, also in the
 * records that already have it.
 */
export interface Position {
  lat: number;
  lng: number;
  accuracy?: number;
  address?: string;
}

const FILLED_IN = { lat: 3.0319, lng: 101.7482 };

export const NO_POSITION = 'Location not available';

/** The position when it is a real one, otherwise undefined. */
export function knownPosition(value: any): Position | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const lat = typeof value.lat === 'string' && value.lat.trim() ? Number(value.lat) : value.lat;
  const lng = typeof value.lng === 'string' && value.lng.trim() ? Number(value.lng) : value.lng;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return undefined;
  if (lat === FILLED_IN.lat && lng === FILLED_IN.lng) return undefined;
  const accuracy = Number(value.accuracy);
  const address = typeof value.address === 'string' ? value.address.trim().slice(0, 300) : '';
  return {
    lat,
    lng,
    ...(value.accuracy != null && Number.isFinite(accuracy) && accuracy >= 0 ? { accuracy } : {}),
    ...(address ? { address } : {}),
  };
}

/** "3.12345, 101.12345" for tables and exports, '' when not known */
export function positionText(value: any): string {
  const p = knownPosition(value);
  return p ? `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}` : '';
}

export function mapLink(value: any): string | null {
  const p = knownPosition(value);
  return p ? `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}` : null;
}
