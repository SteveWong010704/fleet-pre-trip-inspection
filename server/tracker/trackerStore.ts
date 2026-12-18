/**
 * Where decoded tracker records go.
 *
 * - SQL Server (DB_TYPE other than "json"): table dbo.TrackerRecords. A record the tracker sends twice
 *   (it resends when our acknowledgement was lost) is ignored by the unique index.
 * - JSON mode: one JSON line per record in data/tracker/<IMEI>/<date>.jsonl (Malaysia date).
 *
 * save() throws when the records could not be stored; the TCP server then does not acknowledge them
 * and the tracker sends them again later.
 */
import fs from 'fs';
import path from 'path';
import sql from 'mssql';
import { DATA_DIR } from '../paths';
import { getMssqlPool, isMssqlConnected } from '../mssql';
import type { AvlRecord } from './codec';

export interface TrackerStore {
  readonly kind: 'mssql' | 'file';
  save(imei: string, vehicleNo: string, records: AvlRecord[]): Promise<void>;
}

const klDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });

export function fileTrackerStore(root = path.join(DATA_DIR, 'tracker')): TrackerStore {
  return {
    kind: 'file',
    async save(imei, vehicleNo, records) {
      if (!/^\d{14,17}$/.test(imei)) throw new Error('bad IMEI');
      const receivedAt = Date.now();
      const byDay = new Map<string, string[]>();
      for (const r of records) {
        const day = klDate.format(new Date(r.timestamp));
        const line = JSON.stringify({ imei, vehicleNo, receivedAt, ...r });
        (byDay.get(day) || byDay.set(day, []).get(day)!).push(line);
      }
      const dir = path.join(root, imei);
      await fs.promises.mkdir(dir, { recursive: true });
      for (const [day, lines] of byDay) {
        await fs.promises.appendFile(path.join(dir, `${day}.jsonl`), lines.join('\n') + '\n', 'utf8');
      }
    },
  };
}

let tableReady = false;

async function ensureTable(pool: sql.ConnectionPool) {
  if (tableReady) return;
  await pool.request().query(`
    IF OBJECT_ID('dbo.TrackerRecords', 'U') IS NULL
    BEGIN
      CREATE TABLE dbo.TrackerRecords (
        Id BIGINT IDENTITY(1,1) NOT NULL PRIMARY KEY,
        Imei VARCHAR(20) NOT NULL,
        VehicleNo NVARCHAR(50) NULL,
        RecordTime DATETIME2(3) NOT NULL,   -- UTC, from the tracker
        ReceivedAt DATETIME2(3) NOT NULL,   -- UTC, when we got it
        Priority TINYINT NOT NULL,
        Lat FLOAT NOT NULL,
        Lng FLOAT NOT NULL,
        Altitude SMALLINT NOT NULL,
        Angle SMALLINT NOT NULL,
        Satellites TINYINT NOT NULL,
        Speed SMALLINT NOT NULL,            -- km/h
        EventIoId INT NOT NULL,
        Io NVARCHAR(MAX) NOT NULL           -- JSON: { "239": 1, "16": 2712, ... }
      );
      CREATE UNIQUE INDEX UX_TrackerRecords_Imei_Time_Event
        ON dbo.TrackerRecords (Imei, RecordTime, EventIoId) WITH (IGNORE_DUP_KEY = ON);
      CREATE INDEX IX_TrackerRecords_Vehicle_Time ON dbo.TrackerRecords (VehicleNo, RecordTime);
    END
  `);
  tableReady = true;
}

/** 14 parameters per row; SQL Server allows 2100 per request */
const ROWS_PER_INSERT = 120;

export function mssqlTrackerStore(): TrackerStore {
  return {
    kind: 'mssql',
    async save(imei, vehicleNo, records) {
      const pool = getMssqlPool();
      if (!pool || !isMssqlConnected()) throw new Error('SQL Server is not connected');
      await ensureTable(pool);
      const receivedAt = new Date();
      for (let start = 0; start < records.length; start += ROWS_PER_INSERT) {
        const chunk = records.slice(start, start + ROWS_PER_INSERT);
        const req = pool.request();
        req.input('imei', sql.VarChar(20), imei);
        req.input('veh', sql.NVarChar(50), vehicleNo || null);
        req.input('rcv', sql.DateTime2(3), receivedAt);
        const rows = chunk.map((r, i) => {
          req.input(`t${i}`, sql.DateTime2(3), new Date(r.timestamp));
          req.input(`p${i}`, sql.TinyInt, r.priority);
          req.input(`la${i}`, sql.Float, r.lat);
          req.input(`ln${i}`, sql.Float, r.lng);
          req.input(`al${i}`, sql.SmallInt, r.altitude);
          req.input(`an${i}`, sql.SmallInt, r.angle);
          req.input(`s${i}`, sql.TinyInt, r.satellites);
          req.input(`v${i}`, sql.SmallInt, r.speed);
          req.input(`e${i}`, sql.Int, r.eventIoId);
          req.input(`io${i}`, sql.NVarChar(sql.MAX), JSON.stringify(r.io));
          return `(@imei, @veh, @t${i}, @rcv, @p${i}, @la${i}, @ln${i}, @al${i}, @an${i}, @s${i}, @v${i}, @e${i}, @io${i})`;
        });
        await req.query(`
          INSERT INTO dbo.TrackerRecords (Imei, VehicleNo, RecordTime, ReceivedAt, Priority, Lat, Lng, Altitude, Angle, Satellites, Speed, EventIoId, Io)
          VALUES ${rows.join(',\n')}`);
      }
    },
  };
}

/** SQL Server in production, files in JSON mode (tests, the offline machine) */
export function defaultTrackerStore(): TrackerStore {
  return process.env.DB_TYPE === 'json' ? fileTrackerStore() : mssqlTrackerStore();
}
