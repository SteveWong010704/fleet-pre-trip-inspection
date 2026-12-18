/**
 * Reads stored tracker records back (SQL Server or the JSON-lines files) and keeps the latest
 * record of every tracker in memory for the live map.
 */
import fs from 'fs';
import path from 'path';
import sql from 'mssql';
import { DATA_DIR } from '../paths';
import { getMssqlPool, isMssqlConnected } from '../mssql';
import { logger } from '../logger';
import type { AvlRecord } from './codec';
import { parseAllowedImeis } from './trackerConfig';
import type { TrackPoint } from '../../src/lib/trackingModel';
import { demoLatest, demoPoints, demoTrackers, isTrackingDemo } from './trackingDemo';

const FILE_ROOT = () => path.join(DATA_DIR, 'tracker');
const klDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });

export interface TrackerLink { imei: string; vehicleNo: string }

/** Trackers allowed in .env (TRACKER_IMEIS), linked to their vehicle */
export function configuredTrackers(): TrackerLink[] {
  if (isTrackingDemo()) return demoTrackers();
  return [...parseAllowedImeis(process.env.TRACKER_IMEIS)].map(([imei, vehicleNo]) => ({ imei, vehicleNo }));
}

export function recordToPoint(r: AvlRecord): TrackPoint {
  return { t: r.timestamp, lat: r.lat, lng: r.lng, spd: r.speed, ang: r.angle, sat: r.satellites, alt: r.altitude, ev: r.eventIoId, io: r.io };
}

// ───────────── latest record per tracker ─────────────

const latest = new Map<string, { vehicleNo: string; point: TrackPoint; receivedAt: number }>();

/** Called by the TCP server after records are stored */
export function noteStoredRecords(imei: string, vehicleNo: string, records: AvlRecord[]): void {
  let newest: AvlRecord | undefined;
  for (const r of records) if (!newest || r.timestamp > newest.timestamp) newest = r;
  if (!newest) return;
  const cur = latest.get(imei);
  if (!cur || cur.point.t <= newest.timestamp) latest.set(imei, { vehicleNo, point: recordToPoint(newest), receivedAt: Date.now() });
}

let latestLoaded = false;

/** On start-up: the last record of every tracker from storage */
async function loadLatest(): Promise<void> {
  if (latestLoaded) return;
  if (isMssqlMode()) {
    const pool = getMssqlPool();
    if (!pool || !isMssqlConnected()) return; // try again on the next request
    try {
      const r = await pool.request().query(`
        IF OBJECT_ID('dbo.TrackerRecords', 'U') IS NOT NULL
        SELECT x.* FROM (
          SELECT *, ROW_NUMBER() OVER (PARTITION BY Imei ORDER BY RecordTime DESC) rn
          FROM dbo.TrackerRecords WHERE RecordTime > DATEADD(day, -60, SYSUTCDATETIME())
        ) x WHERE x.rn = 1`);
      for (const row of r.recordset || []) {
        const p = rowToPoint(row);
        const cur = latest.get(row.Imei);
        if (!cur || cur.point.t < p.t) latest.set(row.Imei, { vehicleNo: row.VehicleNo || '', point: p, receivedAt: new Date(row.ReceivedAt).getTime() });
      }
      latestLoaded = true;
    } catch (err) {
      logger.error('TRACKING', 'Could not load the latest tracker positions:', err);
    }
    return;
  }
  const root = FILE_ROOT();
  if (fs.existsSync(root)) {
    for (const imei of fs.readdirSync(root)) {
      const dir = path.join(root, imei);
      const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
      const last = files[files.length - 1];
      if (!last) continue;
      const rows = readJsonl(path.join(dir, last));
      const row = rows.sort((a, b) => a.timestamp - b.timestamp)[rows.length - 1];
      if (row) latest.set(imei, { vehicleNo: row.vehicleNo || '', point: recordToPoint(row), receivedAt: row.receivedAt || row.timestamp });
    }
  }
  latestLoaded = true;
}

export async function latestPositions(): Promise<Map<string, { vehicleNo: string; point: TrackPoint; receivedAt: number }>> {
  if (isTrackingDemo()) return demoLatest();
  await loadLatest();
  return latest;
}

// ───────────── history ─────────────

const isMssqlMode = () => process.env.DB_TYPE !== 'json';

function rowToPoint(row: any): TrackPoint {
  let io: Record<string, number | string> = {};
  try { io = JSON.parse(row.Io || '{}'); } catch {}
  return {
    t: new Date(row.RecordTime).getTime(), lat: row.Lat, lng: row.Lng, spd: row.Speed, ang: row.Angle,
    sat: row.Satellites, alt: row.Altitude, ev: row.EventIoId, io,
  };
}

function readJsonl(file: string): any[] {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch {
    return [];
  }
}

/** Hard cap so one request can not pull the whole table into memory */
const MAX_POINTS = 200_000;

/** Records of one tracker between from and to (UTC ms), oldest first */
export async function readPoints(imei: string, from: number, to: number): Promise<TrackPoint[]> {
  if (!/^\d{14,17}$/.test(imei)) return [];
  if (isTrackingDemo()) return demoPoints(imei, from, to);
  if (isMssqlMode()) {
    const pool = getMssqlPool();
    if (!pool || !isMssqlConnected()) throw new Error('SQL Server is not connected');
    const r = await pool.request()
      .input('imei', sql.VarChar(20), imei)
      .input('from', sql.DateTime2(3), new Date(from))
      .input('to', sql.DateTime2(3), new Date(to))
      .query(`
        IF OBJECT_ID('dbo.TrackerRecords', 'U') IS NOT NULL
        SELECT TOP ${MAX_POINTS} RecordTime, Lat, Lng, Speed, Angle, Satellites, Altitude, EventIoId, Io
        FROM dbo.TrackerRecords WHERE Imei = @imei AND RecordTime >= @from AND RecordTime < @to ORDER BY RecordTime`);
    return (r.recordset || []).map(rowToPoint);
  }
  const dir = path.join(FILE_ROOT(), imei);
  if (!fs.existsSync(dir)) return [];
  const out: TrackPoint[] = [];
  // the files are per Malaysia day: read the days the range touches
  for (let t = from - 86_400_000; t < to + 86_400_000; t += 86_400_000) {
    for (const row of readJsonl(path.join(dir, `${klDate.format(new Date(t))}.jsonl`))) {
      if (row.timestamp >= from && row.timestamp < to) out.push(recordToPoint(row));
    }
  }
  const seen = new Set<string>();
  return out.sort((a, b) => a.t - b.t).filter((p) => {
    const k = `${p.t}:${p.ev}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  }).slice(0, MAX_POINTS);
}
