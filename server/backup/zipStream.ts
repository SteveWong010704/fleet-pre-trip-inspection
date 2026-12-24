// Builds a ZIP archive from files on disk, one file at a time.
//
// The old way loaded a whole day of photos (hundreds of MB) in one go, and nobody could use the
// system while that ran. Here only one file is in memory, every read is asynchronous, and the
// archive goes straight to a file or to a download. Photos are stored as they are (a JPEG does
// not get smaller), text files are compressed.
import fs from 'fs';
import zlib from 'zlib';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';

export interface ZipSource {
  /** Path inside the archive, with "/" between folders */
  name: string;
  /** File on disk */
  file: string;
}

const TEXT_FILE = /\.(json|csv|txt|log|xml|html|svg)$/i;
const SLICE = 1024 * 1024;
// The classic ZIP format stops here; one day of inspections is far below it
const MAX_BYTES = 0xffff_ffff;
const MAX_ENTRIES = 0xffff;

let crcTable: Uint32Array | null = null;
/** Same result as zlib.crc32, for Node versions that do not have it yet */
export function crc32Fallback(data: Buffer, start = 0): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = ~start >>> 0;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}
const nativeCrc32 = (zlib as unknown as { crc32?: (data: Buffer, value?: number) => number }).crc32;
const crc32 = nativeCrc32 ? (data: Buffer, start = 0) => nativeCrc32(data, start) : crc32Fallback;

const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

async function crcOf(data: Buffer): Promise<number> {
  let crc = 0;
  for (let at = 0; at < data.length; at += SLICE) {
    if (at > 0) await pause();
    crc = crc32(data.subarray(at, at + SLICE), crc);
  }
  return crc >>> 0;
}

const deflate = (data: Buffer) =>
  new Promise<Buffer>((resolve, reject) => zlib.deflateRaw(data, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out))));

function dosDateTime(d: Date): { time: number; date: number } {
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** The archive as a sequence of buffers. A file that disappeared in the meantime is left out. */
export async function* zipChunks(sources: ZipSource[]): AsyncGenerator<Buffer> {
  const central: Buffer[] = [];
  let offset = 0;

  for (const { name, file } of sources) {
    let raw: Buffer;
    let modified: Date;
    try {
      raw = await fs.promises.readFile(file);
      modified = (await fs.promises.stat(file)).mtime;
    } catch {
      continue;
    }
    const crc = await crcOf(raw);
    const packed = TEXT_FILE.test(name) && raw.length > 256 ? await deflate(raw) : null;
    const compressed = packed !== null && packed.length < raw.length;
    const body = compressed ? packed! : raw;
    const fileName = Buffer.from(name.replace(/\\/g, '/'), 'utf-8');
    const { time, date } = dosDateTime(modified);

    if (offset + body.length > MAX_BYTES || central.length >= MAX_ENTRIES) {
      throw new Error('This backup is too large for one ZIP file; use the backup folder instead');
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // names are UTF-8
    local.writeUInt16LE(compressed ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(fileName.length, 26);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(compressed ? 8 : 0, 10);
    entry.writeUInt16LE(time, 12);
    entry.writeUInt16LE(date, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(fileName.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([entry, fileName]));

    yield Buffer.concat([local, fileName]);
    if (body.length > 0) yield body;
    offset += local.length + fileName.length + body.length;
  }

  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  if (directory.length > 0) yield directory;
  yield end;
}

/** Sends the archive to a download (or any other writable stream), at the reader's speed. */
export function pipeZip(sources: ZipSource[], target: NodeJS.WritableStream): Promise<void> {
  return pipeline(Readable.from(zipChunks(sources), { objectMode: false }), target);
}

/** Writes the archive next to its final name first, so a crash never leaves a half-written ZIP. */
export async function writeZip(sources: ZipSource[], file: string): Promise<void> {
  const tmp = `${file}.tmp`;
  try {
    await pipeZip(sources, fs.createWriteStream(tmp));
    await fs.promises.rename(tmp, file);
  } catch (err) {
    await fs.promises.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}
