import React, { useEffect, useState } from 'react';
import { Truck, CheckCircle2, Loader2 } from 'lucide-react';
import { driverCustodyPlaces, driverRecordMove } from '../../lib/maintenanceApi';

/**
 * Spare feeder: record picking a lorry up and dropping it off (HQ, SKS, Metromax, Puspakom…),
 * after scanning the lorry's QR. Shown only to the SPARE FEEDER designation.
 */
export function LorryMoveCard({ plate: scannedPlate }: { plate?: string }) {
  const [places, setPlaces] = useState<{ id: string; name: string }[]>([]);
  const [plate, setPlate] = useState(scannedPlate || '');
  const [location, setLocation] = useState('HQ');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => { driverCustodyPlaces().then(setPlaces).catch(() => setPlaces([{ id: 'HQ', name: 'HQ' }])); }, []);
  useEffect(() => { if (scannedPlate) setPlate(scannedPlate); }, [scannedPlate]);

  const save = async (action: 'pickup' | 'dropoff') => {
    setBusy(true);
    setMsg(null);
    try {
      const ev = await driverRecordMove({ plate, action, location });
      setMsg({ ok: true, text: `${ev.plate}: ${action === 'pickup' ? 'picked up at' : 'dropped off at'} ${ev.locationName}` });
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally { setBusy(false); }
  };

  return (
    <div className="bg-white border border-violet-200 rounded-2xl p-4 shadow-sm space-y-3">
      <div className="flex items-center gap-2 font-black text-violet-800"><Truck className="w-5 h-5" />Lorry move (spare feeder)</div>
      <p className="text-xs text-slate-500">Scan the lorry's QR, then press Pick up when you take it and Drop off when you leave it.</p>
      <input value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase().replace(/\s+/g, ''))} placeholder="Lorry plate" className="w-full px-3 py-3 rounded-xl border border-slate-300 text-base font-bold" />
      <select value={location} onChange={(e) => setLocation(e.target.value)} className="w-full px-3 py-3 rounded-xl border border-slate-300 text-base">
        {places.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <div className="grid grid-cols-2 gap-2">
        <button disabled={!plate || busy} onClick={() => save('pickup')} className="py-3 rounded-xl bg-violet-600 text-white font-bold disabled:opacity-50 cursor-pointer">Pick up here</button>
        <button disabled={!plate || busy} onClick={() => save('dropoff')} className="py-3 rounded-xl bg-emerald-600 text-white font-bold disabled:opacity-50 cursor-pointer">Drop off here</button>
      </div>
      {busy && <div className="flex items-center gap-2 text-sm text-slate-500"><Loader2 className="w-4 h-4 animate-spin" />Saving…</div>}
      {msg && <div className={`flex items-center gap-2 text-sm rounded-xl px-3 py-2 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-rose-50 text-rose-800'}`}>{msg.ok && <CheckCircle2 className="w-4 h-4" />}{msg.text}</div>}
    </div>
  );
}
