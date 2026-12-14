import React, { useEffect, useState } from 'react';
import { mApi, d, type Overview, type DueRow, type JobView } from '../../../lib/maintenanceApi';
import { useMaint } from './context';
import { Card, Stat, Table, StatusBadge, Notice, Pill, Btn } from './ui';
import { CreateJobModal } from './CreateJobModal';

export function OverviewView() {
  const { go, openJob, openHistory, version, changed, myRoles, can, setup } = useMaint();
  const [o, setO] = useState<Overview | null>(null);
  const [mine, setMine] = useState<JobView[]>([]);
  const [due, setDue] = useState<DueRow[]>([]);
  const [error, setError] = useState('');
  const [newJob, setNewJob] = useState<{ plate: string; type: string; problem: string } | null>(null);

  useEffect(() => {
    Promise.all([mApi.overview(), mApi.approvals(), mApi.due()])
      .then(([a, b, c]) => { setO(a); setMine(b); setDue(c); })
      .catch((e) => setError(e.message));
  }, [version]);

  const typeFor = (kind: DueRow['kind']) => setup.jobTypes.find((t) => t.active && (kind === 'puspakom' ? t.category === 'puspakom' : t.category === 'scheduled'))?.id || '';

  return (
    <div className="space-y-4">
      {error && <Notice>{error}</Notice>}
      {o && (
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
          <Stat label="New defects" value={o.openIssues} tone={o.openIssues ? 'rose' : 'slate'} onClick={can('maintenance') ? () => go('defects') : undefined} />
          <Stat label="Waiting approval" value={o.pendingApproval} tone={o.pendingApproval ? 'amber' : 'slate'} onClick={() => go('jobs')} />
          <Stat label="To book" value={o.toBook} tone="blue" onClick={() => go('jobs')} />
          <Stat label="Booked" value={o.booked} tone="indigo" onClick={() => go('booking')} />
          <Stat label="In workshop" value={o.inProgress} tone="blue" onClick={() => go('jobs')} />
          <Stat label="Due / overdue" value={o.due} tone={o.due ? 'amber' : 'slate'} />
          <Stat label="Low stock" value={o.lowStock} tone={o.lowStock ? 'rose' : 'slate'} onClick={() => go('inventory')} />
        </div>
      )}

      {myRoles.length > 0 && (
        <Card title={`Waiting for your signature (${mine.length})`}>
          <Table head={['Job', 'Lorry', 'Type', 'Waiting for', 'Status', '']} empty="Nothing to sign"
            rows={mine.map((j) => [
              <b>{j.no}</b>, j.plate, j.jobTypeName, j.waitingFor, <StatusBadge status={j.status} label={j.statusLabel} />,
              <Btn kind="primary" onClick={() => openJob(j.id)}>Open</Btn>,
            ])} />
        </Card>
      )}

      <Card title={`Service and Puspakom due (${due.length})`}>
        <Table head={['Lorry', 'Depot', 'What', 'Due', 'Left', 'Job', '']} empty="Nothing due in the reminder window. Due dates are set when a service or Puspakom job is completed, or in Lorry history."
          rows={due.map((r) => [
            <button className="font-bold text-blue-700 hover:underline cursor-pointer" onClick={() => openHistory(r.plate)}>{r.plate}</button>,
            r.depot,
            r.kind === 'puspakom' ? 'Puspakom' : 'Service',
            <>{r.dueDate ? d(r.dueDate) : ''}{r.dueKm != null ? <div className="text-xs text-slate-500">{r.dueKm.toLocaleString()} km</div> : null}</>,
            r.overdue ? <Pill tone="rose">Overdue</Pill> : <span className="text-xs">{[r.daysLeft != null ? `${r.daysLeft} days` : '', r.kmLeft != null ? `${r.kmLeft.toLocaleString()} km` : ''].filter(Boolean).join(' / ')}</span>,
            r.openJob || '',
            !r.openJob && can('maintenance') ? <Btn kind="secondary" onClick={() => setNewJob({ plate: r.plate, type: typeFor(r.kind), problem: r.kind === 'puspakom' ? 'Puspakom inspection due' : 'Scheduled service due' })}>Create job</Btn> : '',
          ])} />
      </Card>
      {newJob && <CreateJobModal plate={newJob.plate} jobTypeId={newJob.type} problem={newJob.problem} onClose={() => setNewJob(null)} onCreated={(id) => { setNewJob(null); changed(); openJob(id); }} />}
    </div>
  );
}
