import React, { useEffect, useState } from 'react';
import { mApi, dt, rm, type JobView } from '../../../lib/maintenanceApi';
import { useMaint } from './context';
import { Card, Table, Btn, Notice, StatusBadge, Pill } from './ui';
import { CreateJobModal } from './CreateJobModal';

const COLUMNS: { id: string; label: string }[] = [
  { id: 'open', label: 'Open' },
  { id: 'pending_approval', label: 'Waiting approval' },
  { id: 'approved', label: 'To book' },
  { id: 'booked', label: 'Booked' },
  { id: 'in_progress', label: 'In progress' },
  { id: 'completed', label: 'Completed' },
  { id: 'rejected', label: 'Rejected' },
  { id: 'cancelled', label: 'Cancelled' },
  { id: 'all', label: 'All' },
];
const PRIORITY_TONE = { low: 'slate', normal: 'slate', high: 'amber', urgent: 'rose' } as const;

export function JobsView() {
  const { version, changed, openJob, openHistory, can } = useMaint();
  const [status, setStatus] = useState('open');
  const [plate, setPlate] = useState('');
  const [jobs, setJobs] = useState<JobView[]>([]);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => mApi.jobs(status, plate.trim()).then(setJobs).catch((e) => setError(e.message)), 200);
    return () => clearTimeout(t);
  }, [status, plate, version]);

  return (
    <div className="space-y-4">
      {error && <Notice onClose={() => setError('')}>{error}</Notice>}
      <Card title="Jobs (work orders)"
        actions={<>
          <input value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} placeholder="Lorry plate" className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs w-32" />
          {can('maintenance') && <Btn onClick={() => setCreating(true)}>New job</Btn>}
        </>}>
        <div className="flex flex-wrap gap-1 mb-3">
          {COLUMNS.map((c) => (
            <button key={c.id} onClick={() => setStatus(c.id)} className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${status === c.id ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>{c.label}</button>
          ))}
        </div>
        <Table head={['Job', 'Lorry', 'Type', 'Booking', 'Next', 'Cost', 'Status']} empty="No jobs"
          rows={jobs.map((j) => [
            <button className="text-left cursor-pointer" onClick={() => openJob(j.id)}>
              <b className="text-blue-700 hover:underline">{j.no}</b>
              <div className="text-xs text-slate-500">{dt(j.createdAt)}</div>
              {j.priority !== 'normal' && <Pill tone={PRIORITY_TONE[j.priority]}>{j.priority}</Pill>}
              {j.emergency && <Pill tone="rose">Breakdown</Pill>}
            </button>,
            <><button className="font-bold hover:underline cursor-pointer" onClick={() => openHistory(j.plate)}>{j.plate}</button><div className="text-xs text-slate-500">{j.depot} · {j.model}</div></>,
            <>{j.jobTypeName}<div className="text-xs text-slate-500 line-clamp-2 max-w-xs">{j.problem}</div></>,
            j.booking ? <span className="text-xs">{j.outletName}<div>{j.booking.start.replace('T', ' ')}</div></span> : <span className="text-xs text-slate-400">{j.outletName}</span>,
            <span className="text-xs">{j.waitingFor}</span>,
            j.cost.total ? rm(j.cost.total) : '',
            <StatusBadge status={j.status} label={j.statusLabel} />,
          ])} />
      </Card>
      {creating && <CreateJobModal onClose={() => setCreating(false)} onCreated={(id) => { setCreating(false); changed(); openJob(id); }} />}
    </div>
  );
}
