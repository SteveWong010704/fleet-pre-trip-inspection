import React, { useEffect, useState } from 'react';
import { Printer, Paperclip, Trash2, CheckCircle2, Circle, XCircle, ArrowRight } from 'lucide-react';
import { mApi, dt, d, rm, readFileForUpload, type JobView } from '../../../lib/maintenanceApi';
import { STEP_KIND_LABELS, ON_FAIL_LABELS, missingApprovals, type StepRun, type Signature } from '../../../lib/maintenanceModel';
import { useMaint } from './context';
import { Modal, Card, Btn, Notice, StatusBadge, Pill, Field, inputCls, Table, useAction } from './ui';
import { SlotPicker } from './BookingView';
import { printJob } from './printJob';

export function JobDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { can, myRoles, setup, openHistory, openInspection } = useMaint();
  const [job, setJob] = useState<JobView | null>(null);
  const { run, busy, error, setError } = useAction();
  const [ok, setOk] = useState('');

  useEffect(() => { mApi.job(id).then(setJob).catch((e) => setError(e.message)); }, [id]);
  const act = async (fn: () => Promise<JobView>, done?: string) => {
    const j = await run(fn);
    if (j) { setJob(j); setOk(done || ''); }
    return j;
  };

  if (!job) return <Modal title="Job" onClose={onClose} wide>{error ? <Notice>{error}</Notice> : 'Loading…'}</Modal>;
  const open = ['pending_approval', 'approved', 'booked', 'in_progress'].includes(job.status);
  const tech = can('maintenance') || can('maintenance_tech');
  const manage = can('maintenance');
  const working = job.status === 'in_progress';
  const roleName = (rid: string) => setup.approverRoles.find((r) => r.id === rid)?.name || rid;
  const jobSignable = job.status === 'pending_approval' && missingApprovals(job.approvalRoles, job.approvals).some((r) => myRoles.includes(r));

  return (
    <Modal wide onClose={onClose}
      title={<div className="flex flex-wrap items-center gap-2">{job.no} · {job.plate} <StatusBadge status={job.status} label={job.statusLabel} />{job.emergency && <Pill tone="rose">Breakdown</Pill>}</div>}>
      <div className="space-y-4">
        {error && <Notice onClose={() => setError('')}>{error}</Notice>}
        {ok && <Notice kind="ok" onClose={() => setOk('')}>{ok}</Notice>}
        {job.waitingFor && <div className="flex items-center gap-2 text-sm font-bold text-blue-800 bg-blue-50 border border-blue-200 rounded-xl px-3 py-2"><ArrowRight className="w-4 h-4" />Next: {job.waitingFor}</div>}
        {job.closedReason && <Notice kind="info">{job.closedReason}</Notice>}

        {/* 1. Vehicle and request */}
        <div className="grid md:grid-cols-3 gap-4">
          <Card title="Vehicle" actions={<Btn kind="ghost" onClick={() => openHistory(job.plate)}>History</Btn>}>
            <dl className="text-sm grid grid-cols-2 gap-y-1">
              <dt className="text-slate-500">Plate</dt><dd className="font-bold">{job.plate}</dd>
              <dt className="text-slate-500">Model</dt><dd>{job.model || '-'}</dd>
              <dt className="text-slate-500">Depot / region</dt><dd>{job.depot}{job.region ? ` / ${job.region}` : ''}</dd>
              <dt className="text-slate-500">Route</dt><dd>{job.route || '-'}</dd>
              <dt className="text-slate-500">Odometer</dt><dd>{job.odometerKm != null ? `${job.odometerKm.toLocaleString()} km` : '-'}</dd>
            </dl>
          </Card>
          <Card title="Request" className="md:col-span-2">
            <div className="text-sm space-y-1">
              <div><b>{job.jobTypeName}</b> · priority {job.priority} · by {job.requestedByName} on {dt(job.createdAt)}</div>
              <div className="whitespace-pre-wrap bg-slate-50 rounded-lg p-2">{job.problem}</div>
              {job.issues.length > 0 && <div className="flex flex-wrap gap-1">{job.issues.map((i) => <span key={i.id} className="inline-flex items-center gap-1"><Pill tone={i.status === 'resolved' ? 'emerald' : 'rose'}>{i.id} {i.item}</Pill>{i.inspectionId && openInspection && <button className="text-xs text-blue-700 hover:underline cursor-pointer" onClick={() => openInspection({ id: i.inspectionId!, plate: i.plate })}>Inspection audit →</button>}</span>)}</div>}
              {job.issues.flatMap((i) => i.photos).length > 0 && (
                <div className="flex flex-wrap gap-1 pt-1">{job.issues.flatMap((i) => i.photos).slice(0, 8).map((p) => <a key={p} href={p} target="_blank" rel="noreferrer"><img src={p} alt="" className="w-14 h-14 object-cover rounded" /></a>)}</div>
              )}
            </div>
          </Card>
        </div>

        {/* 2. Approval */}
        {job.approvalRoles.length > 0 && (
          <Card title="Approval">
            <Signatures required={job.approvalRoles} signatures={job.approvals} roleName={roleName} />
            {jobSignable && <SignBox busy={busy} onSign={(decision, note) => act(() => mApi.sign(job.id, decision, note), decision === 'approved' ? 'Approved' : 'Rejected')} />}
          </Card>
        )}

        {/* 3. Booking and check-in */}
        {open && job.status !== 'in_progress' && (
          <Card title={`Outlet: ${job.outletName}`}>
            {job.booking
              ? <div className="flex flex-wrap items-center gap-3 text-sm"><span>Booked <b>{job.booking.start.replace('T', ' ')}</b> to {job.booking.end.slice(11)}</span>
                  {manage && <Btn kind="secondary" busy={busy} onClick={() => act(() => mApi.cancelBooking(job.id), 'Booking cancelled')}>Cancel booking</Btn>}</div>
              : manage ? <BookBox outletId={job.outletId} busy={busy} onBook={(start) => act(() => mApi.book(job.id, start), 'Booked')} /> : <div className="text-sm text-slate-500">Not booked yet</div>}
            {tech && (job.status === 'approved' || job.status === 'booked' || (job.status === 'pending_approval' && job.emergency)) && (
              <div className="mt-3 pt-3 border-t border-slate-100 flex items-center gap-3">
                <Btn kind="success" busy={busy} onClick={() => act(() => mApi.checkIn(job.id), 'Checked in. The lorry shows as Grounded until the job is completed.')}>Lorry arrived: check in</Btn>
                <span className="text-xs text-slate-500">Walk-in without a booking is fine.</span>
              </div>
            )}
          </Card>
        )}

        {/* 4. Steps */}
        {(working || job.status === 'completed') && (
          <Card title="Steps">
            <div className="space-y-2">
              {job.steps.map((s, i) => (
                <StepRow key={s.id} job={job} step={s} index={i} canWork={tech && working} canSign={s.kind === 'approval' && missingApprovals(s.approverRoles || [], s.signatures).some((r) => myRoles.includes(r))}
                  roleName={roleName} busy={busy} act={act} />
              ))}
            </div>
          </Card>
        )}

        {/* 5. Technician: diagnosis and work */}
        {(working || job.status === 'completed') && <WorkCard job={job} canEdit={tech && working} busy={busy} act={act} />}

        {/* 6. Parts and costs */}
        {(working || job.status === 'completed' || job.parts.length > 0 || job.costs.length > 0) && <PartsCard job={job} canEdit={tech && working} canCost={tech && open} busy={busy} act={act} />}

        {/* 7. Files */}
        <FilesCard job={job} canAdd={tech && open} busy={busy} act={act} />

        {/* 8. Finish */}
        <div className="flex flex-wrap items-center gap-2 justify-end">
          <Btn kind="secondary" onClick={() => printJob(job, setup)}><Printer className="w-4 h-4" />Print form</Btn>
          {manage && open && <CancelBox busy={busy} onCancel={(reason) => act(() => mApi.cancel(job.id, reason), 'Job cancelled')} />}
          {tech && working && <CompleteBox job={job} busy={busy} onComplete={(body) => act(() => mApi.complete(job.id, body), 'Completed. The lorry is Pending Inspection: it is Ready after a driver check passes.')} />}
        </div>

        <Card title="Job log">
          <ul className="text-xs space-y-1 max-h-56 overflow-y-auto">
            {[...job.events].reverse().map((e, i) => <li key={i}><span className="text-slate-400">{dt(e.at)}</span> · <b>{e.action}</b>{e.detail ? `: ${e.detail}` : ''} <span className="text-slate-400">({e.by})</span></li>)}
          </ul>
        </Card>
      </div>
    </Modal>
  );
}

type Act = (fn: () => Promise<JobView>, done?: string) => Promise<JobView | undefined>;

function Signatures({ required, signatures, roleName }: { required: string[]; signatures: Signature[]; roleName: (id: string) => string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {required.map((r) => {
        const s = [...signatures].reverse().find((x) => x.role === r);
        return (
          <div key={r} className={`rounded-xl border px-3 py-2 text-xs ${s?.decision === 'approved' ? 'border-emerald-300 bg-emerald-50' : s?.decision === 'rejected' ? 'border-rose-300 bg-rose-50' : 'border-slate-200 bg-slate-50'}`}>
            <div className="font-bold">{roleName(r)}</div>
            {s ? <div>{s.decision === 'approved' ? 'Approved' : 'Rejected'} by {s.byName}{s.delegate ? ' (delegate)' : ''}<div className="text-slate-500">{dt(s.at)}{s.note ? ` · ${s.note}` : ''}</div></div> : <div className="text-slate-500">Waiting</div>}
          </div>
        );
      })}
    </div>
  );
}

function SignBox({ busy, onSign }: { busy: boolean; onSign: (d: 'approved' | 'rejected', note: string) => void }) {
  const [note, setNote] = useState('');
  return (
    <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap items-end gap-2">
      <Field label="Note (needed to reject)" className="flex-1 min-w-56"><input value={note} onChange={(e) => setNote(e.target.value)} className={inputCls} /></Field>
      <Btn kind="success" busy={busy} onClick={() => onSign('approved', note)}>Approve</Btn>
      <Btn kind="danger" busy={busy} disabled={!note.trim()} onClick={() => onSign('rejected', note)}>Reject</Btn>
    </div>
  );
}

function BookBox({ outletId, busy, onBook }: { outletId: string; busy: boolean; onBook: (start: string) => void }) {
  const [start, setStart] = useState('');
  return (
    <div className="space-y-2">
      <SlotPicker outletId={outletId} onPick={setStart} picked={start} />
      <div className="flex items-center gap-2"><Btn busy={busy} disabled={!start} onClick={() => onBook(start)}>Book {start.replace('T', ' ')}</Btn></div>
    </div>
  );
}

function StepRow({ job, step, index, canWork, canSign, roleName, busy, act }: { job: JobView; step: StepRun; index: number; canWork: boolean; canSign: boolean; roleName: (id: string) => string; busy: boolean; act: Act }) {
  const { setup } = useMaint();
  const [notes, setNotes] = useState(step.notes || '');
  const [checked, setChecked] = useState<string[]>(step.checked || []);
  useEffect(() => { setNotes(step.notes || ''); setChecked(step.checked || []); }, [step.notes, step.checked, step.status]);
  const active = step.status === 'active';
  const vendor = setup.vendors.find((v) => v.id === step.vendorId)?.name;
  const where = step.kind === 'move' ? (vendor || setup.outlets.find((o) => o.id === step.destination)?.name || step.destination || 'HQ') : '';
  const Icon = step.status === 'done' ? (step.result === 'Fail' ? XCircle : CheckCircle2) : Circle;
  const complete = (result?: 'Pass' | 'Fail') => act(() => mApi.completeStep(job.id, step.id, { notes, checked, result }), `${step.name}: done${result ? ` (${result})` : ''}`);
  const upload = async (file: File) => {
    const dataBase64 = await readFileForUpload(file);
    await act(() => mApi.attach(job.id, { stepId: step.id, name: file.name, dataBase64 }), 'File added');
  };

  return (
    <div className={`rounded-xl border p-3 ${active ? 'border-blue-400 bg-blue-50/40' : 'border-slate-200'}`}>
      <div className="flex items-start gap-2">
        <Icon className={`w-5 h-5 mt-0.5 shrink-0 ${step.status === 'done' ? (step.result === 'Fail' ? 'text-rose-500' : 'text-emerald-500') : active ? 'text-blue-500' : 'text-slate-300'}`} />
        <div className="flex-1">
          <div className="text-sm font-bold">{index + 1}. {step.name} {vendor && step.kind === 'vendor' && <Pill tone="violet">{vendor}</Pill>} {where && <Pill tone="blue">→ {where}</Pill>} {step.rounds > 1 && <Pill tone="amber">Round {step.rounds}</Pill>}</div>
          <div className="text-[11px] text-slate-500">{STEP_KIND_LABELS[step.kind]}{step.hasResult ? ` · Pass / Fail · if Fail: ${ON_FAIL_LABELS[step.onFail || 'continue']}` : ''}{step.hint ? ` · ${step.hint}` : ''}</div>
          {step.status === 'done' && <div className="text-xs text-slate-600 mt-1">{step.result ? <b>{step.result}</b> : 'Done'} by {step.doneBy} · {dt(step.doneAt)}{step.notes ? ` · ${step.notes}` : ''}{step.checked?.length ? ` · ✓ ${step.checked.join(', ')}` : ''}</div>}
          {step.kind === 'approval' && <div className="mt-2"><Signatures required={step.approverRoles || []} signatures={step.signatures} roleName={roleName} /></div>}
          {step.attachments.length > 0 && <div className="flex flex-wrap gap-2 mt-1">{step.attachments.map((a) => <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className="text-xs text-blue-700 underline">{a.name}</a>)}</div>}

          {active && canWork && step.kind !== 'approval' && (
            <div className="mt-2 space-y-2">
              {(step.checklist || []).length > 0 && (
                <div className="grid sm:grid-cols-2 gap-1">
                  {step.checklist!.map((c) => (
                    <label key={c} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checked.includes(c)} onChange={(e) => setChecked(e.target.checked ? [...checked, c] : checked.filter((x) => x !== c))} />{c}</label>
                  ))}
                </div>
              )}
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className={inputCls} placeholder={step.hasResult ? 'Notes (what failed, if Fail)' : 'Notes'} />
              <div className="flex flex-wrap items-center gap-2">
                {step.hasResult ? <>
                  <Btn kind="success" busy={busy} onClick={() => complete('Pass')}>Pass</Btn>
                  <Btn kind="danger" busy={busy} onClick={() => complete('Fail')}>Fail</Btn>
                </> : <Btn busy={busy} onClick={() => complete()}>{step.kind === 'move' ? 'Lorry dropped off: done' : 'Step done'}</Btn>}
                <Btn kind="ghost" busy={busy} onClick={() => act(() => mApi.updateStep(job.id, step.id, { notes, checked }), 'Saved')}>Save notes</Btn>
                <label className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 cursor-pointer px-2 py-2 rounded-xl hover:bg-slate-100"><Paperclip className="w-4 h-4" />Add file
                  <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ''; }} />
                </label>
              </div>
            </div>
          )}
          {active && canSign && <SignBox busy={busy} onSign={(decision, note) => act(() => mApi.sign(job.id, decision, note), decision === 'approved' ? 'Signed' : 'Rejected')} />}
        </div>
      </div>
    </div>
  );
}

function WorkCard({ job, canEdit, busy, act }: { job: JobView; canEdit: boolean; busy: boolean; act: Act }) {
  const [f, setF] = useState({ technician: job.technician, diagnosis: job.diagnosis, workPerformed: job.workPerformed, workshopRequired: job.workshopRequired, workshopDetails: job.workshopDetails, odometerKm: job.odometerKm ?? '' as number | '' });
  useEffect(() => { setF({ technician: job.technician, diagnosis: job.diagnosis, workPerformed: job.workPerformed, workshopRequired: job.workshopRequired, workshopDetails: job.workshopDetails, odometerKm: job.odometerKm ?? '' }); }, [job.id, job.status]);
  return (
    <Card title="Technician" actions={canEdit && <Btn kind="secondary" busy={busy} onClick={() => act(() => mApi.updateJob(job.id, f), 'Saved')}>Save</Btn>}>
      <div className="grid md:grid-cols-2 gap-3">
        <Field label="Technician"><input disabled={!canEdit} value={f.technician} onChange={(e) => setF({ ...f, technician: e.target.value })} className={inputCls} /></Field>
        <Field label="Odometer (km)"><input disabled={!canEdit} type="number" value={f.odometerKm} onChange={(e) => setF({ ...f, odometerKm: e.target.value === '' ? '' : Number(e.target.value) })} className={inputCls} /></Field>
        <Field label="Diagnosis / findings"><textarea disabled={!canEdit} rows={3} value={f.diagnosis} onChange={(e) => setF({ ...f, diagnosis: e.target.value })} className={inputCls} /></Field>
        <Field label="Work performed"><textarea disabled={!canEdit} rows={3} value={f.workPerformed} onChange={(e) => setF({ ...f, workPerformed: e.target.value })} className={inputCls} /></Field>
        <label className="flex items-center gap-2 text-sm"><input disabled={!canEdit} type="checkbox" checked={f.workshopRequired} onChange={(e) => setF({ ...f, workshopRequired: e.target.checked })} />Outside workshop needed</label>
        {f.workshopRequired && <Field label="Workshop name / details"><input disabled={!canEdit} value={f.workshopDetails} onChange={(e) => setF({ ...f, workshopDetails: e.target.value })} className={inputCls} /></Field>}
      </div>
    </Card>
  );
}

function PartsCard({ job, canEdit, canCost, busy, act }: { job: JobView; canEdit: boolean; canCost: boolean; busy: boolean; act: Act }) {
  const { setup } = useMaint();
  const parts = setup.parts.filter((p) => p.active);
  const [partId, setPartId] = useState('');
  const [qty, setQty] = useState('');
  const [cost, setCost] = useState({ kind: 'vendor', vendorId: '', description: '', amount: '' });
  const part = parts.find((p) => p.id === partId);
  return (
    <Card title="Parts, materials and costs">
      <Table head={['Code', 'Part / material', 'Qty', 'Unit cost', 'Amount', '']} empty="No parts used"
        rows={job.parts.map((p) => [p.code, p.name, `${p.qty} ${p.unit}`, rm(p.unitCost), rm(p.qty * p.unitCost),
          canEdit ? <button className="text-rose-600 cursor-pointer" aria-label="Remove" onClick={() => act(() => mApi.removePart(job.id, p.id), 'Part removed and put back in stock')}><Trash2 className="w-4 h-4" /></button> : ''])} />
      {canEdit && (
        <div className="flex flex-wrap items-end gap-2 mt-2">
          <Field label="Part (from stock)" className="min-w-64">
            <select value={partId} onChange={(e) => setPartId(e.target.value)} className={inputCls}>
              <option value="">Choose…</option>
              {setup.partCategories.map((c) => (
                <optgroup key={c} label={c}>{parts.filter((p) => p.category === c).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name} ({p.unit})</option>)}</optgroup>
              ))}
              <optgroup label="Other">{parts.filter((p) => !setup.partCategories.includes(p.category)).map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name} ({p.unit})</option>)}</optgroup>
            </select>
          </Field>
          <Field label={`Qty${part ? ` (${part.unit})` : ''}`}><input type="number" step="0.1" min="0" value={qty} onChange={(e) => setQty(e.target.value)} className={`${inputCls} w-24`} /></Field>
          <Btn busy={busy} disabled={!partId || !(Number(qty) > 0)} onClick={async () => { if (await act(() => mApi.addPart(job.id, { partId, qty: Number(qty) }), 'Part added and taken from stock')) { setPartId(''); setQty(''); } }}>Add part</Btn>
        </div>
      )}
      <div className="mt-4">
        <Table head={['Cost', 'Description', 'Amount', '']} empty="No labour or vendor costs"
          rows={job.costs.map((c) => [c.kind === 'vendor' ? `Vendor${c.vendorId ? `: ${setup.vendors.find((v) => v.id === c.vendorId)?.name || c.vendorId}` : ''}` : c.kind === 'labour' ? 'Labour' : 'Other', c.description, rm(c.amount),
            canCost ? <button className="text-rose-600 cursor-pointer" aria-label="Remove" onClick={() => act(() => mApi.removeCost(job.id, c.id), 'Cost removed')}><Trash2 className="w-4 h-4" /></button> : ''])} />
        {canCost && (
          <div className="flex flex-wrap items-end gap-2 mt-2">
            <Field label="Kind"><select value={cost.kind} onChange={(e) => setCost({ ...cost, kind: e.target.value })} className={inputCls}><option value="vendor">Vendor</option><option value="labour">Labour</option><option value="other">Other</option></select></Field>
            {cost.kind === 'vendor' && <Field label="Vendor"><select value={cost.vendorId} onChange={(e) => setCost({ ...cost, vendorId: e.target.value })} className={inputCls}><option value="">-</option>{setup.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>}
            <Field label="Description" className="flex-1 min-w-48"><input value={cost.description} onChange={(e) => setCost({ ...cost, description: e.target.value })} className={inputCls} placeholder="e.g. 2 tyres + alignment" /></Field>
            <Field label="Amount (RM)"><input type="number" step="0.01" min="0" value={cost.amount} onChange={(e) => setCost({ ...cost, amount: e.target.value })} className={`${inputCls} w-28`} /></Field>
            <Btn busy={busy} disabled={!cost.description || cost.amount === ''} onClick={async () => { if (await act(() => mApi.addCost(job.id, { ...cost, amount: Number(cost.amount) }), 'Cost added')) setCost({ ...cost, description: '', amount: '' }); }}>Add cost</Btn>
          </div>
        )}
      </div>
      <div className="mt-3 text-right text-sm">Parts {rm(job.cost.parts)} · Labour {rm(job.cost.labour)} · Vendor {rm(job.cost.vendor)} · Other {rm(job.cost.other)} · <b>Total {rm(job.cost.total)}</b></div>
    </Card>
  );
}

function FilesCard({ job, canAdd, busy, act }: { job: JobView; canAdd: boolean; busy: boolean; act: Act }) {
  const [kind, setKind] = useState('photo');
  const all = [...job.attachments, ...job.steps.flatMap((s) => s.attachments.map((a) => ({ ...a, name: `${s.name}: ${a.name}` })))];
  return (
    <Card title="Files: photos, quotations, reports, invoices" actions={canAdd && <>
      <select value={kind} onChange={(e) => setKind(e.target.value)} className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs"><option value="photo">Photo</option><option value="quotation">Quotation</option><option value="report">Report</option><option value="invoice">Invoice</option><option value="other">Other</option></select>
      <label className={`inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold bg-white border border-slate-300 hover:bg-slate-50 cursor-pointer ${busy ? 'opacity-50' : ''}`}><Paperclip className="w-4 h-4" />Add file
        <input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (!f) return; const dataBase64 = await readFileForUpload(f); act(() => mApi.attach(job.id, { name: f.name, dataBase64, kind }), 'File added'); }} />
      </label></>}>
      {all.length === 0 ? <div className="text-sm text-slate-400">No files</div> : (
        <div className="flex flex-wrap gap-3">
          {all.map((a) => /\.pdf$/i.test(a.url)
            ? <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className="text-xs px-3 py-2 rounded-lg border border-slate-200 hover:bg-slate-50">📄 {a.name}<div className="text-slate-400">{a.kind} · {d(a.at)}</div></a>
            : <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className="text-xs"><img src={a.url} alt={a.name} className="w-24 h-24 object-cover rounded-lg border" /><div className="w-24 truncate">{a.name}</div></a>)}
        </div>
      )}
    </Card>
  );
}

function CompleteBox({ job, busy, onComplete }: { job: JobView; busy: boolean; onComplete: (body: any) => void }) {
  const [openBox, setOpen] = useState(false);
  const [f, setF] = useState({ nextServiceDate: job.nextServiceDate, nextServiceKm: job.nextServiceKm ?? '' as number | '', nextPuspakomDate: job.nextPuspakomDate });
  const stepsLeft = job.steps.filter((s) => s.status !== 'done' && s.status !== 'skipped').length;
  if (!openBox) return <Btn kind="success" disabled={stepsLeft > 0} title={stepsLeft ? 'Finish every step first' : ''} onClick={() => setOpen(true)}>Complete job{stepsLeft ? ` (${stepsLeft} steps left)` : ''}</Btn>;
  return (
    <Modal title={`Complete ${job.no}`} onClose={() => setOpen(false)}
      footer={<><Btn kind="secondary" onClick={() => setOpen(false)}>Back</Btn><Btn kind="success" busy={busy} onClick={() => onComplete({ ...f, nextServiceKm: f.nextServiceKm === '' ? null : f.nextServiceKm })}>Complete</Btn></>}>
      <div className="space-y-3 text-sm">
        <p>The lorry goes back to <b>Pending Inspection</b>. It becomes Ready after a driver's check passes. Defects in this job are marked fixed.</p>
        {(job.category === 'scheduled' || job.category === 'preventive') && <div className="grid grid-cols-2 gap-3">
          <Field label="Next service date" hint="Empty = the default interval"><input type="date" value={f.nextServiceDate} onChange={(e) => setF({ ...f, nextServiceDate: e.target.value })} className={inputCls} /></Field>
          <Field label="Next service at (km)" hint="Empty = odometer + interval"><input type="number" value={f.nextServiceKm} onChange={(e) => setF({ ...f, nextServiceKm: e.target.value === '' ? '' : Number(e.target.value) })} className={inputCls} /></Field>
        </div>}
        {job.category === 'puspakom' && <Field label="Next Puspakom date" hint="Empty = the default interval"><input type="date" value={f.nextPuspakomDate} onChange={(e) => setF({ ...f, nextPuspakomDate: e.target.value })} className={inputCls} /></Field>}
        <div>Total cost: <b>{rm(job.cost.total)}</b></div>
      </div>
    </Modal>
  );
}

function CancelBox({ busy, onCancel }: { busy: boolean; onCancel: (reason: string) => void }) {
  const [openBox, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!openBox) return <Btn kind="secondary" onClick={() => setOpen(true)}>Cancel job</Btn>;
  return (
    <Modal title="Cancel job" onClose={() => setOpen(false)}
      footer={<><Btn kind="secondary" onClick={() => setOpen(false)}>Back</Btn><Btn kind="danger" busy={busy} disabled={!reason.trim()} onClick={() => onCancel(reason)}>Cancel job</Btn></>}>
      <p className="text-sm mb-3">Parts used go back to stock. Its defects go back to the Defects list.</p>
      <Field label="Reason"><input value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} /></Field>
    </Modal>
  );
}
