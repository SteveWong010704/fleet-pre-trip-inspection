import React, { useEffect, useMemo, useState } from 'react';
import { mApi, type Lorry } from '../../../lib/maintenanceApi';
import { JOB_CATEGORY_LABELS, PRIORITIES, type Issue } from '../../../lib/maintenanceModel';
import { useMaint } from './context';
import { Modal, Field, inputCls, Btn, Notice, useAction, Pill } from './ui';

/** New job: lorry, job type, outlet, priority, the problem (prefilled from the chosen defects) */
export function CreateJobModal({ plate: initialPlate = '', issues = [], jobTypeId: initialType = '', problem: initialProblem = '', onClose, onCreated }: {
  plate?: string; issues?: Issue[]; jobTypeId?: string; problem?: string; onClose: () => void; onCreated: (id: string) => void;
}) {
  const { setup } = useMaint();
  const [lorries, setLorries] = useState<Lorry[]>([]);
  const [plate, setPlate] = useState(initialPlate);
  const types = setup.jobTypes.filter((t) => t.active);
  const [jobTypeId, setJobTypeId] = useState(initialType || (issues.length ? types.find((t) => t.category === 'repair')?.id : '') || types[0]?.id || '');
  const [outletId, setOutletId] = useState(setup.outlets.find((o) => o.active)?.id || '');
  const [priority, setPriority] = useState('normal');
  const [emergency, setEmergency] = useState(false);
  const [problem, setProblem] = useState(initialProblem || issues.map((i) => `${i.item}${i.note ? `: ${i.note}` : ''}`).join('\n'));
  const { run, busy, error } = useAction();

  useEffect(() => { mApi.lorries().then(setLorries).catch(() => {}); }, []);
  const type = types.find((t) => t.id === jobTypeId);
  const lorry = lorries.find((l) => l.plate === plate.toUpperCase().replace(/\s+/g, ''));
  const roleNames = (ids: string[]) => ids.map((id) => setup.approverRoles.find((r) => r.id === id)?.name || id).join(' + ');
  const outlets = useMemo(() => setup.outlets.filter((o) => o.active), [setup.outlets]);

  const submit = () => run(async () => {
    const job = await mApi.createJob({ plate, jobTypeId, outletId, priority, problem, issueIds: issues.map((i) => i.id), emergency });
    onCreated(job.id);
  });

  return (
    <Modal title="New job" onClose={onClose} footer={<><Btn kind="secondary" onClick={onClose}>Cancel</Btn><Btn busy={busy} onClick={submit} disabled={!plate || !jobTypeId || !outletId}>Create job</Btn></>}>
      <div className="space-y-3">
        {error && <Notice>{error}</Notice>}
        <Field label="Lorry" hint={lorry ? `${lorry.depot} · ${lorry.model || ''} · route ${lorry.route || '-'}${lorry.held ? ' · already in maintenance' : ''}` : 'Type or pick the plate'}>
          <input list="maint-lorries" value={plate} onChange={(e) => setPlate(e.target.value.toUpperCase())} disabled={issues.length > 0} className={inputCls} placeholder="e.g. VFH2715" />
          <datalist id="maint-lorries">{lorries.map((l) => <option key={l.plate} value={l.plate}>{l.depot} {l.model}</option>)}</datalist>
        </Field>
        {issues.length > 0 && (
          <div className="text-xs text-slate-600">Defects in this job: {issues.map((i) => <Pill key={i.id} tone="rose">{i.id} {i.item}</Pill>)}</div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Job type">
            <select value={jobTypeId} onChange={(e) => setJobTypeId(e.target.value)} className={inputCls}>
              {types.map((t) => <option key={t.id} value={t.id}>{t.name} ({JOB_CATEGORY_LABELS[t.category]})</option>)}
            </select>
          </Field>
          <Field label="Outlet">
            <select value={outletId} onChange={(e) => setOutletId(e.target.value)} className={inputCls}>
              {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </Field>
        </div>
        {type && (
          <div className="text-xs rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1">
            <div><b>Approval:</b> {type.approvalRoles.length ? `${roleNames(type.approvalRoles)} must approve before work starts` : 'Not needed'}</div>
            <div><b>Steps:</b> {type.steps.map((s, i) => `${i + 1}. ${s.name}`).join('  ·  ')}</div>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Priority">
            <select value={priority} onChange={(e) => setPriority(e.target.value)} className={inputCls}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}
            </select>
          </Field>
          {setup.settings.allowEmergencyStart && type?.approvalRoles.length ? (
            <label className="flex items-center gap-2 text-sm mt-5"><input type="checkbox" checked={emergency} onChange={(e) => setEmergency(e.target.checked)} /> Breakdown: may start before approval</label>
          ) : <div />}
        </div>
        <Field label="Reported problem / service required">
          <textarea value={problem} onChange={(e) => setProblem(e.target.value)} rows={4} className={inputCls} />
        </Field>
      </div>
    </Modal>
  );
}
