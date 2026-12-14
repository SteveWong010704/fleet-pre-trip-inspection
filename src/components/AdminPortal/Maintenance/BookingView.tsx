import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { mApi, todayKL, type JobView } from '../../../lib/maintenanceApi';
import { addDaysStr, type Slot } from '../../../lib/maintenanceModel';
import { useMaint } from './context';
import { Card, Btn, Notice, Table, Pill, StatusBadge } from './ui';

type DayData = Awaited<ReturnType<typeof mApi.slots>>;
const dayName = (date: string) => new Date(`${date}T00:00:00+08:00`).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'short', day: '2-digit', month: 'short' });

/** Real-time free bays per slot; refreshes every 20 seconds */
export function SlotPicker({ outletId, onPick, picked, busyStart }: { outletId: string; onPick?: (start: string) => void; picked?: string; busyStart?: string }) {
  const [date, setDate] = useState(todayKL());
  const [data, setData] = useState<DayData | null>(null);
  const [error, setError] = useState('');
  const { version } = useMaint();

  useEffect(() => {
    let alive = true;
    const load = () => mApi.slots(outletId, date).then((x) => { if (alive) { setData(x); setError(''); } }).catch((e) => alive && setError(e.message));
    load();
    const t = setInterval(load, 20_000);
    return () => { alive = false; clearInterval(t); };
  }, [outletId, date, version, busyStart]);

  const past = (s: Slot) => s.start < `${todayKL()}T${new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit' })}`;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <button className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer disabled:opacity-30" disabled={date <= todayKL()} onClick={() => setDate(addDaysStr(date, -1))} aria-label="Previous day"><ChevronLeft className="w-4 h-4" /></button>
        <input type="date" value={date} min={todayKL()} onChange={(e) => e.target.value && setDate(e.target.value)} className="px-2 py-1 rounded-lg border border-slate-300 text-sm" />
        <button className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer" onClick={() => setDate(addDaysStr(date, 1))} aria-label="Next day"><ChevronRight className="w-4 h-4" /></button>
        <span className="text-sm font-bold text-slate-700">{dayName(date)}</span>
        <span className="ml-auto text-[11px] text-slate-400">Live · updates every 20 s</span>
      </div>
      {error && <Notice>{error}</Notice>}
      {data && data.slots.length === 0 && <div className="text-sm text-slate-500 py-4">Closed on this day.</div>}
      <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
        {data?.slots.map((s) => {
          const full = s.free <= 0;
          const old = past(s);
          const isPicked = picked === s.start;
          return (
            <button key={s.start} disabled={!onPick || full || old} onClick={() => onPick?.(s.start)}
              className={`rounded-xl border px-2 py-2 text-left transition ${isPicked ? 'border-blue-600 bg-blue-600 text-white' : full ? 'border-slate-200 bg-slate-100 text-slate-400' : old ? 'border-slate-200 bg-white text-slate-300' : 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 cursor-pointer'} disabled:cursor-not-allowed`}>
              <div className="text-sm font-black">{s.start.slice(11)}</div>
              <div className="text-[11px]">{full ? 'Full' : `${s.free} of ${s.capacity} bays free`}</div>
            </button>
          );
        })}
      </div>
      {data && data.bookings.length > 0 && (
        <div className="text-xs text-slate-600 pt-1">
          <b>Booked this day:</b> {data.bookings.map((b) => `${b.start.slice(11)}–${b.end.slice(11)} ${b.plate} (${b.jobType})`).join(' · ')}
        </div>
      )}
    </div>
  );
}

/** Outlet board: choose an outlet, see free bays live, and book the jobs waiting for a slot */
export function BookingView() {
  const { setup, version, changed, openJob, can } = useMaint();
  const outlets = setup.outlets.filter((o) => o.active);
  const [outletId, setOutletId] = useState(outlets[0]?.id || '');
  const [toBook, setToBook] = useState<JobView[]>([]);
  const [booked, setBooked] = useState<JobView[]>([]);
  const [jobId, setJobId] = useState('');
  const [start, setStart] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!outletId) return;
    Promise.all([mApi.jobs('approved', '', outletId), mApi.jobs('pending_approval', '', outletId), mApi.jobs('booked', '', outletId)])
      .then(([a, p, b]) => { setToBook([...a, ...p.filter((j) => !j.booking)]); setBooked(b.sort((x, y) => x.booking!.start.localeCompare(y.booking!.start))); })
      .catch((e) => setMsg({ kind: 'error', text: e.message }));
  }, [outletId, version]);

  const outlet = outlets.find((o) => o.id === outletId);
  const book = async () => {
    setBusy(true);
    try {
      const j = await mApi.book(jobId, start);
      setMsg({ kind: 'ok', text: `${j.no} (${j.plate}) booked ${start.replace('T', ' ')} to ${j.booking!.end.slice(11)}` });
      setJobId(''); setStart(''); changed();
    } catch (e: any) { setMsg({ kind: 'error', text: e.message }); changed(); } finally { setBusy(false); }
  };

  if (!outlets.length) return <Notice kind="info">No active outlet. Add one in Setup.</Notice>;
  return (
    <div className="space-y-4">
      <Card title="Outlet booking" actions={
        <select value={outletId} onChange={(e) => { setOutletId(e.target.value); setStart(''); }} className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs">
          {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>}>
        {outlet && <div className="text-xs text-slate-500 mb-3">{outlet.bays} bays · {outlet.open}–{outlet.close}{outlet.breakStart ? ` · break ${outlet.breakStart}–${outlet.breakEnd}` : ''} · {outlet.slotMinutes}-minute slots</div>}
        {msg && <div className="mb-3"><Notice kind={msg.kind} onClose={() => setMsg(null)}>{msg.text}</Notice></div>}
        {can('maintenance') && (
          <div className="flex flex-wrap items-end gap-2 mb-4 p-3 rounded-xl bg-slate-50 border border-slate-200">
            <label className="text-xs font-bold text-slate-600">Job to book
              <select value={jobId} onChange={(e) => setJobId(e.target.value)} className="block mt-1 px-2 py-1.5 rounded-lg border border-slate-300 text-sm min-w-64">
                <option value="">Choose a job…</option>
                {toBook.map((j) => <option key={j.id} value={j.id}>{j.no} · {j.plate} · {j.jobTypeName}{j.status === 'pending_approval' ? ' (waiting approval)' : ''}</option>)}
              </select>
            </label>
            <div className="text-sm">{start ? <>Slot: <b>{start.replace('T', ' ')}</b></> : <span className="text-slate-400">Pick a green slot below</span>}</div>
            <Btn busy={busy} disabled={!jobId || !start} onClick={book}>Book</Btn>
          </div>
        )}
        <SlotPicker outletId={outletId} onPick={can('maintenance') ? setStart : undefined} picked={start} busyStart={msg?.text} />
      </Card>
      <Card title={`Booked at ${outlet?.name || ''} (${booked.length})`}>
        <Table head={['When', 'Job', 'Lorry', 'Type', 'Status', '']} empty="No bookings"
          rows={booked.map((j) => [
            <b>{j.booking!.start.replace('T', ' ')}<span className="text-slate-400"> – {j.booking!.end.slice(11)}</span></b>,
            j.no, j.plate, j.jobTypeName, <StatusBadge status={j.status} label={j.statusLabel} />,
            <Btn kind="secondary" onClick={() => openJob(j.id)}>Open</Btn>,
          ])} />
        {toBook.some((j) => j.status === 'pending_approval') && <div className="mt-2"><Pill tone="amber">A job waiting for approval can be booked; it starts only once approved.</Pill></div>}
      </Card>
    </div>
  );
}
