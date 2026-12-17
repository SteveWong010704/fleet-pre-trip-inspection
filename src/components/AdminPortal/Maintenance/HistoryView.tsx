import React, { useEffect, useState } from 'react';
import { mApi, rm, dt, d, type History, type Lorry } from '../../../lib/maintenanceApi';
import { useMaint } from './context';
import { Card, Table, Btn, Notice, Pill, StatusBadge, Stat, Field, inputCls, useAction } from './ui';

/** Everything about one lorry: jobs, defects, inspections, moves, costs, due dates */
export function HistoryView({ initialPlate }: { initialPlate: string }) {
  const { openJob, version, can, openInspection } = useMaint();
  const [lorries, setLorries] = useState<Lorry[]>([]);
  const [plate, setPlate] = useState(initialPlate);
  const [h, setH] = useState<History | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'jobs' | 'defects' | 'inspections' | 'moves'>('jobs');

  useEffect(() => { mApi.lorries().then(setLorries).catch(() => {}); }, []);
  useEffect(() => { if (initialPlate) setPlate(initialPlate); }, [initialPlate]);
  useEffect(() => {
    const p = plate.trim();
    if (!p || (lorries.length && !lorries.some((l) => l.plate === p))) { setH(null); return; }
    mApi.history(p).then((x) => { setH(x); setError(''); }).catch((e) => { setH(null); setError(e.message); });
  }, [plate, version, lorries]);

  return (
    <div className="space-y-4">
      <Card title="Lorry history">
        <input list="hist-lorries" value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase().replace(/\s+/g, ''))} placeholder="Type or pick a plate" className={`${inputCls} max-w-xs`} />
        <datalist id="hist-lorries">{lorries.map((l) => <option key={l.plate} value={l.plate}>{l.depot} {l.model}</option>)}</datalist>
        {error && <div className="mt-2"><Notice>{error}</Notice></div>}
      </Card>
      {h && <>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-3">
          <Stat label={`${h.vehicle.depot}${h.vehicle.region ? ` · ${h.vehicle.region}` : ''} · ${h.vehicle.model || ''}`} value={h.vehicle.plate} />
          <Stat label="Status" value={<span className="text-base">{h.vehicle.status}</span>} tone={h.vehicle.status === 'Ready' ? 'emerald' : 'amber'} />
          <Stat label="Odometer" value={h.vehicle.odometer != null ? `${h.vehicle.odometer.toLocaleString()}` : '-'} />
          <Stat label="Maintenance cost" value={rm(h.totals.total)} tone="blue" />
          <Stat label="Days in workshop" value={h.downtimeDays} />
          <Stat label="Jobs" value={h.jobs.length} />
        </div>
        <div className="grid md:grid-cols-3 gap-4">
          <ScheduleCard h={h} canEdit={can('maintenance')} />
          <Card title="Cost by part category">
            {Object.keys(h.byCategory).length === 0 ? <div className="text-sm text-slate-400">No parts yet</div> :
              <ul className="text-sm space-y-1">{Object.entries(h.byCategory).sort((a, b) => b[1] - a[1]).map(([c, v]) => <li key={c} className="flex justify-between"><span>{c}</span><b>{rm(v)}</b></li>)}</ul>}
            <div className="text-xs text-slate-500 mt-2">Parts {rm(h.totals.parts)} · Labour {rm(h.totals.labour)} · Vendor {rm(h.totals.vendor)}</div>
          </Card>
          <Card title="Tyres">
            {h.tyres.length === 0 ? <div className="text-sm text-slate-400">No tyre changes recorded</div> :
              <ul className="text-sm space-y-1">{h.tyres.map((t) => <li key={t.jobNo}><b>{d(t.at)}</b> · {t.jobNo}<div className="text-xs text-slate-500">{[t.parts, t.vendor].filter(Boolean).join(' · ')}</div></li>)}</ul>}
          </Card>
        </div>
        <Card>
          <div className="flex gap-1 mb-3">
            {(['jobs', 'defects', 'inspections', 'moves'] as const).map((t) => <button key={t} onClick={() => setTab(t)} className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${tab === t ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600'}`}>
              {{ jobs: `Jobs (${h.jobs.length})`, defects: `Defects (${h.issues.length})`, inspections: `Inspections (${h.inspections.length})`, moves: `Lorry moves (${h.moves.length})` }[t]}</button>)}
          </div>
          {tab === 'jobs' && <Table head={['Job', 'Type', 'Work', 'Odometer', 'Cost', 'Status']} empty="No jobs yet"
            rows={h.jobs.map((j) => [<button className="font-bold text-blue-700 hover:underline cursor-pointer" onClick={() => openJob(j.id)}>{j.no}<div className="text-xs text-slate-500 font-normal">{d(j.completedAt || j.createdAt)}</div></button>,
              j.jobTypeName, <span className="text-xs line-clamp-3 max-w-md">{j.workPerformed || j.problem}</span>, j.odometerKm != null ? j.odometerKm.toLocaleString() : '', rm(j.cost.total), <StatusBadge status={j.status} label={j.statusLabel} />])} />}
          {tab === 'defects' && <Table head={['Reported', 'Defect', 'Note', 'Status']} empty="No defects"
            rows={h.issues.map((i) => [<span className="text-xs">{dt(i.reportedAt)}</span>, <b>{i.item}</b>, <span className="text-xs">{i.note}{i.resolution ? ` → ${i.resolution}` : ''}</span>, <Pill tone={i.status === 'resolved' ? 'emerald' : i.status === 'open' ? 'rose' : 'slate'}>{i.status}</Pill>])} />}
          {tab === 'inspections' && <Table head={['When', 'Driver', 'Result', 'Odometer', 'Defects']} empty="No inspections"
            rows={h.inspections.map((i) => [<span className="text-xs">{dt(i.at)}</span>, i.driver, <Pill tone={i.result === 'Pass' ? 'emerald' : 'rose'}>{i.result}</Pill>, i.odometer?.toLocaleString() || '', <span className="text-xs">{i.summary}{openInspection && <button className="block text-blue-700 hover:underline mt-1 cursor-pointer font-bold" onClick={() => openInspection({ id: i.id, plate: h.vehicle.plate })}>Inspection audit →</button>}</span>])} />}
          {tab === 'moves' && <Table head={['When', 'Move', 'Place', 'By', 'Note']} empty="No lorry moves"
            rows={h.moves.map((m) => [<span className="text-xs">{dt(m.at)}</span>, m.action === 'pickup' ? 'Picked up' : 'Dropped off', m.locationName, m.byName, m.note || ''])} />}
        </Card>
      </>}
    </div>
  );
}

function ScheduleCard({ h, canEdit }: { h: History; canEdit: boolean }) {
  const { changed } = useMaint();
  const s = h.schedule;
  const [f, setF] = useState({ nextServiceDate: s?.nextServiceDate || '', nextServiceKm: s?.nextServiceKm ?? '' as number | '', puspakomDue: s?.puspakomDue || '' });
  const [edit, setEdit] = useState(false);
  const { run, busy, error } = useAction();
  useEffect(() => { setF({ nextServiceDate: s?.nextServiceDate || '', nextServiceKm: s?.nextServiceKm ?? '', puspakomDue: s?.puspakomDue || '' }); }, [h.vehicle.plate, s?.nextServiceDate, s?.nextServiceKm, s?.puspakomDue]);
  return (
    <Card title="What is due" actions={canEdit && !edit && <Btn kind="ghost" onClick={() => setEdit(true)}>Edit</Btn>}>
      {error && <Notice>{error}</Notice>}
      {!edit ? (
        <ul className="text-sm space-y-1">
          <li>Next service: <b>{s?.nextServiceDate ? d(s.nextServiceDate) : '-'}</b>{s?.nextServiceKm != null ? ` or ${s.nextServiceKm.toLocaleString()} km` : ''}</li>
          <li>Puspakom: <b>{s?.puspakomDue ? d(s.puspakomDue) : '-'}</b></li>
          {h.due.map((x) => <li key={x.kind}><Pill tone={x.overdue ? 'rose' : 'amber'}>{x.kind === 'puspakom' ? 'Puspakom' : 'Service'} {x.overdue ? 'overdue' : 'due soon'}</Pill></li>)}
        </ul>
      ) : (
        <div className="space-y-2">
          <Field label="Next service date"><input type="date" value={f.nextServiceDate} onChange={(e) => setF({ ...f, nextServiceDate: e.target.value })} className={inputCls} /></Field>
          <Field label="Next service at (km)"><input type="number" value={f.nextServiceKm} onChange={(e) => setF({ ...f, nextServiceKm: e.target.value === '' ? '' : Number(e.target.value) })} className={inputCls} /></Field>
          <Field label="Puspakom due"><input type="date" value={f.puspakomDue} onChange={(e) => setF({ ...f, puspakomDue: e.target.value })} className={inputCls} /></Field>
          <div className="flex gap-2"><Btn busy={busy} onClick={() => run(async () => { await mApi.setSchedule(h.vehicle.plate, { ...f, nextServiceKm: f.nextServiceKm === '' ? null : f.nextServiceKm }); setEdit(false); changed(); })}>Save</Btn><Btn kind="secondary" onClick={() => setEdit(false)}>Cancel</Btn></div>
        </div>
      )}
    </Card>
  );
}
