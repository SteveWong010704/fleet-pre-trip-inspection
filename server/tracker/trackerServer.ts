/**
 * TCP server that receives data straight from Teltonika trackers (FTC921 and FMx).
 *
 * Off unless TRACKER_PORT is set. Only trackers whose IMEI is listed in TRACKER_IMEIS are accepted:
 *   TRACKER_PORT=5027
 *   TRACKER_IMEIS=123456789012345:ABC1234,234567890123456:DEF5678   (IMEI, optionally ":" vehicle no)
 *
 * The port is open to the internet, so every connection is treated as hostile until its IMEI is known:
 * a short deadline for the IMEI, a size cap on packets, a cap on open connections, and idle timeouts.
 */
import net from 'net';
import { logger } from '../logger';
import { ackFor, parseImei, parsePacket, MAX_PACKET_BYTES } from './codec';
import { defaultTrackerStore, type TrackerStore } from './trackerStore';

export interface TrackerServerOptions {
  port: number;
  host?: string;
  /** IMEI → vehicle no ('' when not linked to a vehicle yet) */
  allowed: Map<string, string>;
  store: TrackerStore;
  /** ms to send the IMEI after connecting */
  imeiTimeoutMs?: number;
  /** ms without any data before the connection is closed (trackers reconnect by themselves) */
  idleTimeoutMs?: number;
  maxConnections?: number;
  /** Called after each stored packet (tests, live view later) */
  onRecords?: (imei: string, vehicleNo: string, count: number) => void;
}

export interface TrackerServer {
  port: number;
  close(): Promise<void>;
}

/** "imei:vehicle,imei" → Map. Invalid entries are skipped with a warning. */
export function parseAllowedImeis(value: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of (value || '').split(/[,;\s]+/)) {
    if (!part) continue;
    const [imei, vehicle = ''] = part.split(':');
    if (/^\d{14,17}$/.test(imei)) out.set(imei, vehicle.trim().toUpperCase());
    else logger.warn('TRACKER', `Ignoring TRACKER_IMEIS entry that is not an IMEI: ${part.slice(0, 20)}`);
  }
  return out;
}

/** Refusals are logged at most once a minute per address, so a scanner cannot flood the log */
const lastRefusalLog = new Map<string, number>();
function logRefusal(addr: string, msg: string) {
  const now = Date.now();
  if ((lastRefusalLog.get(addr) || 0) > now - 60_000) return;
  if (lastRefusalLog.size > 1000) lastRefusalLog.clear();
  lastRefusalLog.set(addr, now);
  logger.warn('TRACKER', `${addr}: ${msg}`);
}

export function startTrackerServer(opts: TrackerServerOptions): Promise<TrackerServer> {
  const imeiTimeoutMs = opts.imeiTimeoutMs ?? 30_000;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 15 * 60_000;

  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const addr = `${socket.remoteAddress}:${socket.remotePort}`;
    let imei = '';
    let vehicleNo = '';
    let buf: Buffer = Buffer.alloc(0);
    let busy = false; // a packet is being stored; more data waits in buf

    socket.setNoDelay(true);
    socket.setTimeout(imeiTimeoutMs);
    socket.on('timeout', () => socket.destroy());
    socket.on('error', () => {}); // resets from mobile networks are normal

    const pump = async () => {
      if (busy) return;
      busy = true;
      try {
        while (!socket.destroyed) {
          if (!imei) {
            const r = parseImei(buf);
            if (r.status === 'need-more') return;
            if (r.status === 'invalid') {
              logRefusal(addr, 'not a tracker (bad IMEI message)');
              return void socket.destroy();
            }
            const vehicle = opts.allowed.get(r.imei);
            if (vehicle === undefined) {
              logRefusal(addr, `unknown IMEI ...${r.imei.slice(-4)} refused`);
              socket.end(Buffer.from([0x00]));
              return;
            }
            imei = r.imei;
            vehicleNo = vehicle;
            buf = buf.subarray(r.bytes);
            socket.setTimeout(idleTimeoutMs);
            socket.write(Buffer.from([0x01]));
            logger.info('TRACKER', `${vehicleNo || imei} connected from ${socket.remoteAddress}`);
            continue;
          }

          const r = parsePacket(buf);
          if (r.status === 'need-more') return;
          if (r.status === 'invalid') {
            logger.warn('TRACKER', `${vehicleNo || imei}: closing, ${r.reason}`);
            return void socket.destroy();
          }
          buf = buf.subarray(r.bytes);
          if (r.status === 'bad-packet') {
            // No acknowledgement: the tracker keeps the records and sends them again
            logger.warn('TRACKER', `${vehicleNo || imei}: packet dropped, ${r.reason}`);
            continue;
          }
          try {
            await opts.store.save(imei, vehicleNo, r.packet.records);
          } catch (err) {
            // Not acknowledged, so not lost: the tracker resends after reconnecting
            logger.error('TRACKER', `${vehicleNo || imei}: could not store ${r.packet.records.length} records, closing:`, err);
            return void socket.destroy();
          }
          if (socket.destroyed) return;
          socket.write(ackFor(r.packet.records.length));
          opts.onRecords?.(imei, vehicleNo, r.packet.records.length);
        }
      } finally {
        busy = false;
      }
    };

    socket.on('data', chunk => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      // Reads the IMEI straight away (no await before it), so the cap below knows who this is
      pump().catch(err => { logger.error('TRACKER', 'Unexpected error:', err); socket.destroy(); });
      // Cap what an unidentified or misbehaving client can make us hold in memory
      if (!socket.destroyed && buf.length > (imei ? MAX_PACKET_BYTES * 2 : 64)) {
        logRefusal(addr, 'too much data, closing');
        socket.destroy();
      }
    });
  });

  server.maxConnections = opts.maxConnections ?? 500;

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host ?? '0.0.0.0', () => {
      server.off('error', reject);
      server.on('error', err => logger.error('TRACKER', 'Server error:', err));
      const port = (server.address() as net.AddressInfo).port;
      resolve({
        port,
        close: () => new Promise<void>(res => {
          server.close(() => res());
          // close() waits for open connections; trackers keep theirs open
          for (const s of sockets) s.destroy();
        }),
      });
    });
  });
}

/** Starts the tracker server from the environment, or does nothing when TRACKER_PORT is not set */
export async function startTrackerServerFromEnv(): Promise<TrackerServer | null> {
  const port = parseInt(process.env.TRACKER_PORT || '', 10);
  if (!port) return null;
  const allowed = parseAllowedImeis(process.env.TRACKER_IMEIS);
  if (!allowed.size) {
    logger.warn('TRACKER', 'TRACKER_PORT is set but TRACKER_IMEIS is empty: tracker server not started');
    return null;
  }
  try {
    const store = defaultTrackerStore();
    const srv = await startTrackerServer({ port, host: process.env.TRACKER_HOST, allowed, store });
    logger.info('TRACKER', `Listening for trackers on TCP port ${srv.port} (${allowed.size} allowed, storing in ${store.kind})`);
    return srv;
  } catch (err) {
    logger.error('TRACKER', `Could not listen on TCP port ${port}:`, err);
    return null;
  }
}
