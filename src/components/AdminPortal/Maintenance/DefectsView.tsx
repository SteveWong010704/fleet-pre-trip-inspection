import React, { useEffect, useMemo, useState } from 'react';
import { mApi, dt } from '../../../lib/maintenanceApi';
import type { Issue } from '../../../lib/maintenanceModel';
import { useMaint } from './context';
import { Card, Table, Btn, Notice, Pill, Modal, Field, inputCls, useAction } from './ui';
import { CreateJobModal } from './CreateJobModal';

const STATUS_TONE = { open: 'rose', in_job: 'blue', no_repair: 'slate', resolved: 'emerald' } as const;
const STATUS_LABEL = { open: 'New', in_job: 'In a job', no_repair: 'No repair', resolved: 'Fixed' } as const;

/** Triage: each failed inspection item lands here. Make a job, or close it with a reason. */
export function DefectsView() {
  const { version, changed, openJob, openHistory, openInspection } = useMaint();
  const [status, setStatus] = useState('open');
  const [issues, setIssues] = useState<Issue[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [jobFor, setJobFor] = useState<Issue[] | null>(null);
  const [noRepair, setNoRepair] = useState(false);
  const [report, setReport] = useState(false);

  useEffect(() => {
    mApi.issues(status).then((x) => { setIssues(x); setPicked([]); }).catch((e) => setError(e.message));
  }, [status, version]);

  const pickedIssues = issues.filter((i) => picked.includes(i.id));
  const samePlate = new Set(pickedIssues.map((i) => i.plate)).size === 1;
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const byPlate = useMemo(() => {
    const m = new Map<string, Issue[]>();
    for (const i of issues) m.set(i.plate, [...(m.get(i.plate) || []), i]);
    return m;
  }, [issues]);

  return (
    <div className="space-y-4">
      {error && <Notice onClose={() => setError('')}>{error}</Notice>}
      <Card title="Defects from inspections"
        actions={<>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs">
            <option value="open">New</option><option value="in_job">In a job</option><option value="no_repair">No repair</option><option value="resolved">Fixed</option><option value="all">All</option>
          </select>
          <Btn kind="secondary" onClick={() => setReport(true)}>Report a defect</Btn>
        </>}>
        {status === 'open' && (
          <div className="flex flex-wrap items-center gap-2 mb-3 text-xs">
            <span className="text-slate-500">{picked.length} picked</span>
            <Btn disabled={!picked.length || !samePlate} onClick={() => setJobFor(pickedIssues)} title={!samePlate ? 'Pick defects of one lorry' : ''}>Create job</Btn>
            <Btn kind="secondary" disabled={!picked.length} onClick={() => setNoRepair(true)}>No repair needed</Btn>
            {picked.length > 0 && !samePlate && <span className="text-amber-700">A job is for one lorry: pick defects of the same lorry.</span>}
          </div>
        )}
        <Table head={[status === 'open' ? '' : '', 'Lorry', 'Defect', 'Driver note', 'Photos', 'Reported', 'Status']} empty="No defects here"
          rows={issues.map((i) => [
            status === 'open' ? <input type="checkbox" checked={picked.includes(i.id)} onChange={() => toggle(i.id)} aria-label={`Pick ${i.id}`} /> : '',
            <><button className="font-bold text-blue-700 hover:underline cursor-pointer" onClick={() => openHistory(i.plate)}>{i.plate}</button><div className="text-xs text-slate-500">{i.depot}{(byPlate.get(i.plate)?.length || 0) > 1 ? ` · ${byPlate.get(i.plate)!.length} defects` : ''}</div></>,
            <><b>{i.item}</b><div className="text-xs text-slate-500">{i.id}{i.category ? ` · ${i.category}` : ''}</div>{i.tags.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{i.tags.map((t) => <Pill key={t}>{t}</Pill>)}</div>}</>,
            <span className="whitespace-pre-wrap text-xs">{i.note}{i.resolution ? <div className="text-slate-500 mt-1">→ {i.resolution}</div> : null}</span>,
            <div className="flex gap-1">{i.photos.slice(0, 3).map((p) => <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" className="w-10 h-10 object-cover rounded" /></a>)}</div>,
            <span className="text-xs">{dt(i.reportedAt)}<div className="text-slate-500">{i.reportedBy}</div>
              {i.source === 'inspection' && i.inspectionId
                ? (openInspection
                  ? <button className="block text-blue-700 hover:underline mt-1 cursor-pointer font-bold" onClick={() => openInspection({ id: i.inspectionId!, plate: i.plate })}>Inspection audit →</button>
                  : <div className="text-slate-400 mt-1" title="Needs access to Inspection Audit & Export">From a driver inspection</div>)
                : <div className="text-slate-400 mt-1">Reported by hand</div>}
            </span>,
            <>
              <Pill tone={STATUS_TONE[i.status]}>{STATUS_LABEL[i.status]}</Pill>
              {i.jobId && <button className="block text-xs text-blue-700 hover:underline mt-1 cursor-pointer" onClick={() => openJob(i.jobId!)}>Open job</button>}
              {i.status === 'no_repair' && <button className="block text-xs text-blue-700 hover:underline mt-1 cursor-pointer" onClick={() => mApi.reopenIssue(i.id).then(changed).catch((e) => setError(e.message))}>Reopen</button>}
            </>,
          ])} />
      </Card>
      {jobFor && <CreateJobModal issues={jobFor} plate={jobFor[0].plate} onClose={() => setJobFor(null)} onCreated={(id) => { setJobFor(null); changed(); openJob(id); }} />}
      {noRepair && <NoRepairModal ids={picked} onClose={() => setNoRepair(false)} onDone={() => { setNoRepair(false); changed(); }} />}
      {report && <ReportModal onClose={() => setReport(false)} onDone={() => { setReport(false); changed(); }} />}
    </div>
  );
}

function NoRepairModal({ ids, onClose, onDone }: { ids: string[]; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const { run, busy, error } = useAction();
  return (
    <Modal title={`No repair needed (${ids.length})`} onClose={onClose}
      footer={<><Btn kind="secondary" onClick={onClose}>Cancel</Btn><Btn busy={busy} disabled={!reason.trim()} onClick={() => run(async () => { await mApi.noRepair(ids, reason); onDone(); })}>Close defects</Btn></>}>
      {error && <Notice>{error}</Notice>}
      <Field label="Why no repair is needed" hint="Kept in the lorry's history">
        <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} className={inputCls} placeholder="e.g. Checked by technician: tyre pressure fine" />
      </Field>
    </Modal>
  );
}

function ReportModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [plate, setPlate] = useState('');
  const [item, setItem] = useState('');
  const [note, setNote] = useState('');
  const { run, busy, error } = useAction();
  return (
    <Modal title="Report a defect" onClose={onClose}
      footer={<><Btn kind="secondary" onClick={onClose}>Cancel</Btn><Btn busy={busy} disabled={!plate || !item} onClick={() => run(async () => { await mApi.reportIssue({ plate, item, note }); onDone(); })}>Save</Btn></>}>
      <div className="space-y-3">
        {error && <Notice>{error}</Notice>}
        <Field label="Lorry"><input value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} className={inputCls} placeholder="e.g. VFH2715" /></Field>
        <Field label="What is wrong"><input value={item} onChange={(e) => setItem(e.target.value)} className={inputCls} placeholder="e.g. Aircond not cold" /></Field>
        <Field label="Details"><textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} className={inputCls} /></Field>
      </div>
    </Modal>
  );
}
