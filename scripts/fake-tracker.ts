/**
 * Pretends to be a Teltonika tracker, to try the tracker server without a real one.
 *
 *   npx tsx scripts/fake-tracker.ts [host] [port] [imei] [records]
 *
 * Sends the IMEI, waits for 0x01, then sends one Codec 8 Extended packet of a short drive
 * (ignition on, moving, one harsh brake) and prints the server's acknowledgement.
 */
import net from 'net';
import { encodeImei, encodePacket, type AvlRecord } from '../server/tracker/codec';

const [host = '127.0.0.1', portArg = '5027', imei = '350000000000001', countArg = '10'] = process.argv.slice(2);
const count = Math.max(1, Math.min(200, parseInt(countArg, 10) || 10));

const start = Date.now() - count * 5000;
const records: AvlRecord[] = Array.from({ length: count }, (_, i) => {
  const braking = i === count - 2;
  return {
    timestamp: start + i * 5000,
    priority: braking ? 1 : 0,
    lng: 101.70 + i * 0.0004,
    lat: 3.10 + i * 0.0002,
    altitude: 40,
    angle: 60,
    satellites: 11,
    speed: braking ? 20 : 40,
    eventIoId: braking ? 253 : 0,
    io: { 239: 1, 240: 1, 21: 4, 69: 1, 66: 13100, 67: 4100, 16: 1000 + i * 45, ...(braking ? { 253: 2 } : {}) },
  };
});

const sock = net.connect(Number(portArg), host);
let stage: 'imei' | 'ack' = 'imei';
sock.on('connect', () => sock.write(encodeImei(imei)));
sock.on('data', d => {
  if (stage === 'imei') {
    if (d[0] !== 1) { console.log('Server refused this IMEI'); return sock.destroy(); }
    console.log('IMEI accepted, sending', records.length, 'records');
    stage = 'ack';
    sock.write(encodePacket(records));
    if (d.length < 5) return;
    d = d.subarray(1);
  }
  console.log('Server acknowledged', d.readUInt32BE(0), 'records');
  sock.end();
});
sock.on('close', () => console.log('Connection closed'));
sock.on('error', e => { console.error('Error:', e.message); process.exitCode = 1; });
