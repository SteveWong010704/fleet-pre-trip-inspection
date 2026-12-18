/**
 * Teltonika AVL data over TCP (Codec 8 and Codec 8 Extended), as sent by the FTC921 and FMx trackers.
 *
 * A connection starts with the IMEI (2-byte length + ASCII digits); the server answers 0x01 to accept
 * or 0x00 to refuse. After that the tracker sends AVL packets:
 *
 *   00000000 | data length (4) | codec id (1) | record count (1) | records ... | record count (1) | CRC-16/IBM (4)
 *
 * The server answers each good packet with the record count as a 4-byte number. Until it does, the
 * tracker keeps the records in its memory and sends them again, so nothing is lost while we are down.
 *
 * Only pure functions here: no sockets, no storage.
 */

export const CODEC_8 = 0x08;
export const CODEC_8E = 0x8e;

/** Largest AVL packet we accept. Trackers send at most a few kB; anything bigger is not a tracker. */
export const MAX_PACKET_BYTES = 64 * 1024;

export interface AvlRecord {
  /** UTC milliseconds */
  timestamp: number;
  /** 0 low, 1 high, 2 panic */
  priority: number;
  lng: number;
  lat: number;
  /** metres */
  altitude: number;
  /** degrees from north */
  angle: number;
  satellites: number;
  /** km/h */
  speed: number;
  /** IO element that caused this record, 0 = periodic */
  eventIoId: number;
  /** IO id → value. Values beyond 2^53 are decimal strings, variable-length (8E) values are hex strings. */
  io: Record<string, number | string>;
}

export interface AvlPacket {
  codec: number;
  records: AvlRecord[];
}

/** CRC-16/IBM (poly 0xA001 reflected, init 0), as Teltonika computes it over codec id … second record count */
export function crc16Ibm(buf: Buffer, start = 0, end = buf.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    crc ^= buf[i];
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

export type ImeiResult =
  | { status: 'need-more' }
  | { status: 'invalid' }
  | { status: 'ok'; imei: string; bytes: number };

/** The first message of a connection: 2-byte length then the IMEI as ASCII digits */
export function parseImei(buf: Buffer): ImeiResult {
  if (buf.length < 2) return { status: 'need-more' };
  const len = buf.readUInt16BE(0);
  if (len < 14 || len > 17) return { status: 'invalid' };
  if (buf.length < 2 + len) return { status: 'need-more' };
  const imei = buf.toString('ascii', 2, 2 + len);
  if (!/^\d+$/.test(imei)) return { status: 'invalid' };
  return { status: 'ok', imei, bytes: 2 + len };
}

export type PacketResult =
  | { status: 'need-more' }
  /** The stream is not Teltonika AVL data (or is damaged beyond recovery): close the connection */
  | { status: 'invalid'; reason: string; bytes?: number }
  /** A whole packet arrived but its CRC or content is wrong: drop it, do not acknowledge, the tracker resends */
  | { status: 'bad-packet'; reason: string; bytes: number }
  | { status: 'ok'; packet: AvlPacket; bytes: number };

/** Reads one AVL packet from the start of buf */
export function parsePacket(buf: Buffer): PacketResult {
  if (buf.length < 8) return { status: 'need-more' };
  if (buf.readUInt32BE(0) !== 0) return { status: 'invalid', reason: 'missing 00000000 preamble' };
  const dataLength = buf.readUInt32BE(4);
  if (dataLength < 3 || dataLength > MAX_PACKET_BYTES) return { status: 'invalid', reason: `data length ${dataLength}` };
  const total = 8 + dataLength + 4;
  if (buf.length < total) return { status: 'need-more' };

  const crcWanted = buf.readUInt32BE(8 + dataLength);
  const crcGot = crc16Ibm(buf, 8, 8 + dataLength);
  if (crcWanted !== crcGot) return { status: 'bad-packet', reason: `CRC ${crcGot.toString(16)} != ${crcWanted.toString(16)}`, bytes: total };

  try {
    const packet = decodeData(buf.subarray(8, 8 + dataLength));
    return { status: 'ok', packet, bytes: total };
  } catch (err) {
    return { status: 'bad-packet', reason: (err as Error).message, bytes: total };
  }
}

/** Bounds-checked reader over the data field */
class Reader {
  pos = 0;
  constructor(private readonly buf: Buffer) {}
  private need(n: number) {
    if (this.pos + n > this.buf.length) throw new Error(`record data ends early at byte ${this.pos}`);
  }
  u8() { this.need(1); return this.buf.readUInt8(this.pos++); }
  u16() { this.need(2); const v = this.buf.readUInt16BE(this.pos); this.pos += 2; return v; }
  i16() { this.need(2); const v = this.buf.readInt16BE(this.pos); this.pos += 2; return v; }
  i32() { this.need(4); const v = this.buf.readInt32BE(this.pos); this.pos += 4; return v; }
  u32() { this.need(4); const v = this.buf.readUInt32BE(this.pos); this.pos += 4; return v; }
  u64() { this.need(8); const v = this.buf.readBigUInt64BE(this.pos); this.pos += 8; return v; }
  bytes(n: number) { this.need(n); const v = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return v; }
  get done() { return this.pos === this.buf.length; }
}

function u64Value(v: bigint): number | string {
  return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v.toString();
}

/** Decodes the data field (codec id … second record count) */
export function decodeData(data: Buffer): AvlPacket {
  const r = new Reader(data);
  const codec = r.u8();
  if (codec !== CODEC_8 && codec !== CODEC_8E) throw new Error(`codec 0x${codec.toString(16)} is not supported`);
  const ext = codec === CODEC_8E;
  const id = () => (ext ? r.u16() : r.u8());
  const count = () => (ext ? r.u16() : r.u8());

  const n = r.u8();
  const records: AvlRecord[] = [];
  for (let i = 0; i < n; i++) {
    const timestamp = Number(r.u64());
    const priority = r.u8();
    const lng = r.i32() / 1e7;
    const lat = r.i32() / 1e7;
    const altitude = r.i16();
    const angle = r.u16();
    const satellites = r.u8();
    const speed = r.u16();
    const eventIoId = id();
    count(); // total IO count, repeated in the groups below
    const io: Record<string, number | string> = {};
    for (let k = count(); k > 0; k--) { const key = id(); io[key] = r.u8(); }
    for (let k = count(); k > 0; k--) { const key = id(); io[key] = r.u16(); }
    for (let k = count(); k > 0; k--) { const key = id(); io[key] = r.u32(); }
    for (let k = count(); k > 0; k--) { const key = id(); io[key] = u64Value(r.u64()); }
    if (ext) {
      for (let k = r.u16(); k > 0; k--) {
        const key = r.u16();
        io[key] = r.bytes(r.u16()).toString('hex');
      }
    }
    records.push({ timestamp, priority, lng, lat, altitude, angle, satellites, speed, eventIoId, io });
  }
  const n2 = r.u8();
  if (n2 !== n) throw new Error(`record counts differ (${n} / ${n2})`);
  if (!r.done) throw new Error('extra bytes after the records');
  return { codec, records };
}

/** The 4-byte answer to a good packet: how many records we stored */
export function ackFor(recordCount: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(recordCount);
  return b;
}

// ───────────── encoding (for the simulator and the tests) ─────────────

function ioWidth(v: number | string): 1 | 2 | 4 | 8 {
  if (typeof v === 'string') return 8;
  if (v >= 0 && v <= 0xff) return 1;
  if (v >= 0 && v <= 0xffff) return 2;
  if (v >= 0 && v <= 0xffffffff) return 4;
  return 8;
}

/** Builds a whole AVL packet (preamble, length, data, CRC) */
export function encodePacket(records: AvlRecord[], codec: number = CODEC_8E): Buffer {
  const ext = codec === CODEC_8E;
  const parts: Buffer[] = [];
  const put = (size: number, write: (b: Buffer) => void) => { const b = Buffer.alloc(size); write(b); parts.push(b); };
  const id = (v: number) => (ext ? put(2, b => b.writeUInt16BE(v)) : put(1, b => b.writeUInt8(v)));

  put(1, b => b.writeUInt8(codec));
  put(1, b => b.writeUInt8(records.length));
  for (const rec of records) {
    put(8, b => b.writeBigUInt64BE(BigInt(rec.timestamp)));
    put(1, b => b.writeUInt8(rec.priority));
    put(4, b => b.writeInt32BE(Math.round(rec.lng * 1e7)));
    put(4, b => b.writeInt32BE(Math.round(rec.lat * 1e7)));
    put(2, b => b.writeInt16BE(rec.altitude));
    put(2, b => b.writeUInt16BE(rec.angle));
    put(1, b => b.writeUInt8(rec.satellites));
    put(2, b => b.writeUInt16BE(rec.speed));
    id(rec.eventIoId);
    const groups: Record<1 | 2 | 4 | 8, [number, number | string][]> = { 1: [], 2: [], 4: [], 8: [] };
    for (const [k, v] of Object.entries(rec.io)) groups[ioWidth(v)].push([Number(k), v]);
    id(Object.keys(rec.io).length);
    for (const w of [1, 2, 4, 8] as const) {
      id(groups[w].length);
      for (const [k, v] of groups[w]) {
        id(k);
        put(w, b => {
          if (w === 1) b.writeUInt8(v as number);
          else if (w === 2) b.writeUInt16BE(v as number);
          else if (w === 4) b.writeUInt32BE(v as number);
          else b.writeBigUInt64BE(BigInt(v));
        });
      }
    }
    if (ext) put(2, b => b.writeUInt16BE(0)); // no variable-length IO
  }
  put(1, b => b.writeUInt8(records.length));

  const data = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc16Ibm(data));
  return Buffer.concat([head, data, crc]);
}

export function encodeImei(imei: string): Buffer {
  const b = Buffer.alloc(2 + imei.length);
  b.writeUInt16BE(imei.length);
  b.write(imei, 2, 'ascii');
  return b;
}
