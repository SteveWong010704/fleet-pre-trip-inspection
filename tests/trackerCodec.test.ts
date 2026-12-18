import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ackFor, crc16Ibm, decodeData, encodeImei, encodePacket, parseImei, parsePacket, CODEC_8, CODEC_8E, type AvlRecord,
} from '../server/tracker/codec';
import { parseAllowedImeis, startTrackerServer } from '../server/tracker/trackerServer';
import { fileTrackerStore, type TrackerStore } from '../server/tracker/trackerStore';

// Fake IMEIs: never a real tracker's
const IMEI = '350000000000001';
const OTHER = '350000000000002';

// The Codec 8 example from Teltonika's protocol documentation (one record, no GPS fix)
const DOC_CODEC8 = '000000000000003608010000016B40D8EA30010000000000000000000000000000000105021503010101425E0F01F10000601A014E0000000000000000010000C7CF';

const rec = (over: Partial<AvlRecord> = {}): AvlRecord => ({
  timestamp: Date.UTC(2026, 11, 18, 4, 0, 0), priority: 0, lng: 101.7123456, lat: 3.1234567, altitude: 45,
  angle: 270, satellites: 12, speed: 42, eventIoId: 0,
  io: { 239: 1, 240: 1, 21: 4, 69: 1, 66: 12750, 67: 4100, 16: 2712, 13266: 3 }, ...over,
});

test('decodes the Codec 8 example from the Teltonika documentation', () => {
  const r = parsePacket(Buffer.from(DOC_CODEC8, 'hex'));
  assert.equal(r.status, 'ok');
  if (r.status !== 'ok') return;
  assert.equal(r.bytes, DOC_CODEC8.length / 2);
  assert.equal(r.packet.codec, CODEC_8);
  const [a] = r.packet.records;
  assert.equal(a.timestamp, 0x16b40d8ea30);
  assert.equal(a.priority, 1);
  assert.equal(a.eventIoId, 1);
  assert.deepEqual(a.io, { 21: 3, 1: 1, 66: 0x5e0f, 241: 0x601a, 78: 0 });
});

test('Codec 8 Extended round trip keeps every field, 2-byte IO ids included', () => {
  const recs = [rec(), rec({ timestamp: rec().timestamp + 5000, lat: -3.5, lng: -101.25, altitude: -10, eventIoId: 253, priority: 1, io: { 253: 2, 16: 2_900_000_000 } })];
  const pkt = encodePacket(recs, CODEC_8E);
  const r = parsePacket(pkt);
  assert.equal(r.status, 'ok');
  if (r.status !== 'ok') return;
  assert.equal(r.packet.codec, CODEC_8E);
  assert.deepEqual(r.packet.records, recs);
});

test('8-byte IO values above 2^53 come back as exact decimal strings', () => {
  const big = '18446744073709551615';
  const r = parsePacket(encodePacket([rec({ io: { 78: big } })]));
  assert.ok(r.status === 'ok' && r.packet.records[0].io[78] === big);
});

test('a packet split across many TCP chunks waits for the rest', () => {
  const pkt = encodePacket([rec()]);
  for (let cut = 0; cut < pkt.length; cut++) assert.equal(parsePacket(pkt.subarray(0, cut)).status, 'need-more');
  assert.equal(parsePacket(pkt).status, 'ok');
});

test('a damaged packet is dropped (not acknowledged), garbage closes the connection', () => {
  const pkt = Buffer.from(encodePacket([rec()]));
  pkt[20] ^= 0xff;
  const r = parsePacket(pkt);
  assert.equal(r.status, 'bad-packet');
  assert.equal(parsePacket(Buffer.from('GET / HTTP/1.1\r\n\r\n')).status, 'invalid');
  const huge = Buffer.alloc(8); huge.writeUInt32BE(10_000_000, 4);
  assert.equal(parsePacket(huge).status, 'invalid');
  assert.throws(() => decodeData(Buffer.from([0x0c, 0x01])), /not supported/);
});

test('CRC-16/IBM and IMEI framing', () => {
  assert.equal(crc16Ibm(Buffer.from('123456789')), 0xbb3d);
  assert.deepEqual(parseImei(encodeImei(IMEI)), { status: 'ok', imei: IMEI, bytes: 17 });
  assert.equal(parseImei(encodeImei(IMEI).subarray(0, 10)).status, 'need-more');
  assert.equal(parseImei(Buffer.from('GET / HTTP/1.1')).status, 'invalid');
  assert.equal(parseImei(encodeImei('35000000000000x')).status, 'invalid');
  assert.deepEqual(ackFor(3), Buffer.from([0, 0, 0, 3]));
});

test('TRACKER_IMEIS: IMEI with optional vehicle, junk skipped', () => {
  const m = parseAllowedImeis(`${IMEI}:abc1234, ${OTHER} ;not-an-imei,12`);
  assert.deepEqual([...m], [[IMEI, 'ABC1234'], [OTHER, '']]);
});

// ───────────── the TCP server ─────────────

/** A tiny tracker: connects, and collects everything the server sends back */
function client(port: number) {
  const sock = net.connect(port, '127.0.0.1');
  let got = Buffer.alloc(0);
  let closed = false;
  sock.on('data', d => { got = Buffer.concat([got, d]); });
  sock.on('close', () => { closed = true; });
  sock.on('error', () => {});
  const until = async (cond: () => boolean, what: string) => {
    const end = Date.now() + 3000;
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise(r => setTimeout(r, 10));
    }
  };
  return {
    sock,
    get got() { return got; },
    get closed() { return closed; },
    waitBytes: (n: number) => until(() => got.length >= n, `${n} bytes`),
    waitClosed: () => until(() => closed, 'close'),
  };
}

async function withServer(fn: (port: number, dir: string, stored: () => any[]) => Promise<void>, store?: TrackerStore) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tracker-test-'));
  const srv = await startTrackerServer({
    port: 0, host: '127.0.0.1', allowed: new Map([[IMEI, 'TEST123']]), store: store || fileTrackerStore(dir), imeiTimeoutMs: 500,
  });
  const stored = () => {
    const d = path.join(dir, IMEI);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).flatMap(f => fs.readFileSync(path.join(d, f), 'utf8').trim().split('\n').map(l => JSON.parse(l)));
  };
  try { await fn(srv.port, dir, stored); } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('server: known tracker is accepted, records stored then acknowledged', () => withServer(async (port, _dir, stored) => {
  const c = client(port);
  c.sock.write(encodeImei(IMEI));
  await c.waitBytes(1);
  assert.equal(c.got[0], 0x01);

  const pkt = encodePacket([rec(), rec({ timestamp: rec().timestamp + 1000 })]);
  // sent in two pieces, like a slow mobile connection
  c.sock.write(pkt.subarray(0, 30));
  await new Promise(r => setTimeout(r, 30));
  c.sock.write(pkt.subarray(30));
  await c.waitBytes(5);
  assert.deepEqual(c.got.subarray(1, 5), ackFor(2));

  const rows = stored();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].vehicleNo, 'TEST123');
  assert.equal(rows[0].io['239'], 1);
  c.sock.destroy();
}));

test('server: two packets in one TCP chunk get two acknowledgements', () => withServer(async (port, _dir, stored) => {
  const c = client(port);
  c.sock.write(Buffer.concat([encodeImei(IMEI), encodePacket([rec()]), encodePacket([rec({ timestamp: 1 }), rec({ timestamp: 2 }), rec({ timestamp: 3 })])]));
  await c.waitBytes(9);
  assert.deepEqual(c.got, Buffer.concat([Buffer.from([1]), ackFor(1), ackFor(3)]));
  assert.equal(stored().length, 4);
  c.sock.destroy();
}));

test('server: unknown IMEI is refused with 0x00 and disconnected, nothing stored', () => withServer(async (port, dir) => {
  const c = client(port);
  c.sock.write(encodeImei(OTHER));
  await c.waitClosed();
  assert.deepEqual(c.got, Buffer.from([0x00]));
  assert.equal(fs.existsSync(path.join(dir, OTHER)), false);
}));

test('server: non-tracker traffic and silent connections are dropped', () => withServer(async port => {
  const web = client(port);
  web.sock.write('GET / HTTP/1.1\r\nHost: x\r\n\r\n');
  await web.waitClosed();
  assert.equal(web.got.length, 0);

  const silent = client(port);
  await silent.waitClosed(); // imeiTimeoutMs = 500
  assert.equal(silent.got.length, 0);
}));

test('server: damaged packet is not acknowledged; the resend is', () => withServer(async (port, _dir, stored) => {
  const c = client(port);
  c.sock.write(encodeImei(IMEI));
  await c.waitBytes(1);
  const bad = Buffer.from(encodePacket([rec()]));
  bad[25] ^= 0x55;
  c.sock.write(bad);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(c.got.length, 1);
  c.sock.write(encodePacket([rec()]));
  await c.waitBytes(5);
  assert.deepEqual(c.got.subarray(1), ackFor(1));
  assert.equal(stored().length, 1);
  c.sock.destroy();
}));

test('server: when storing fails nothing is acknowledged and the connection closes (tracker keeps the data)', async () => {
  const failing: TrackerStore = { kind: 'file', save: async () => { throw new Error('database down'); } };
  await withServer(async port => {
    const c = client(port);
    c.sock.write(encodeImei(IMEI));
    await c.waitBytes(1);
    c.sock.write(encodePacket([rec()]));
    await c.waitClosed();
    assert.deepEqual(c.got, Buffer.from([0x01]));
  }, failing);
});

test('FOMS server starts the tracker server from TRACKER_PORT / TRACKER_IMEIS and stores what the fake tracker sends', async () => {
  const { startServer } = await import('./helpers/server');
  const free = await new Promise<number>(res => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
  const srv = await startServer({ TRACKER_PORT: String(free), TRACKER_HOST: '127.0.0.1', TRACKER_IMEIS: `${IMEI}:TEST123` });
  try {
    const { spawnSync } = await import('node:child_process');
    const out = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/fake-tracker.ts', '127.0.0.1', String(free), IMEI, '12'], { encoding: 'utf8', timeout: 30_000 });
    assert.match(out.stdout, /IMEI accepted, sending 12 records/);
    assert.match(out.stdout, /Server acknowledged 12 records/);
    const refused = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/fake-tracker.ts', '127.0.0.1', String(free), OTHER], { encoding: 'utf8', timeout: 30_000 });
    assert.match(refused.stdout, /Server refused this IMEI/);
  } finally { await srv.stop(); }
});
