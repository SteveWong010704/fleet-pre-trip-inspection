import type { JobView } from '../../../lib/maintenanceApi';
import type { MaintenanceSetup } from '../../../lib/maintenanceModel';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
const day = (iso?: string) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00+08:00` : iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' }) : '');
const money = (n: number) => n.toFixed(2);
const box = (on: boolean) => (on ? '☑' : '☐');

/** The job laid out like the paper Truck Service / Repair Request Form (sections 1 to 8), for printing or saving as PDF */
export function printJob(job: JobView, setup: MaintenanceSetup) {
  const roleName = (id: string) => setup.approverRoles.find((r) => r.id === id)?.name || id;
  const approvals = [...job.approvals, ...job.steps.flatMap((s) => s.signatures)].filter((s) => s.decision === 'approved');
  const checkedBy = job.steps.filter((s) => s.doneBy).slice(-1)[0];
  const partRows = job.parts.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.code)} ${esc(p.name)}</td><td>${p.qty} ${esc(p.unit)}</td><td class="r">${money(p.unitCost)}</td><td class="r">${money(p.qty * p.unitCost)}</td><td>${esc(p.remarks)}</td></tr>`);
  while (partRows.length < 5) partRows.push(`<tr><td>${partRows.length + 1}</td><td></td><td></td><td></td><td></td><td></td></tr>`);
  const costRows = job.costs.map((c) => `<tr><td>${esc(c.kind)}</td><td>${esc(c.description)}</td><td class="r">${money(c.amount)}</td></tr>`).join('');
  const steps = job.steps.map((s, i) => `<tr><td>${i + 1}</td><td>${esc(s.name)}</td><td>${s.status === 'done' ? (s.result || 'Done') : esc(s.status)}</td><td>${esc(s.doneBy || '')} ${day(s.doneAt)}</td><td>${esc(s.notes || '')}${s.checked?.length ? ` ✓ ${esc(s.checked.join(', '))}` : ''}</td></tr>`).join('');
  const quoteAttached = [...job.attachments, ...job.steps.flatMap((s) => s.attachments)].some((a) => a.kind === 'quotation');

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(job.no)} ${esc(job.plate)}</title><style>
    body{font-family:Arial,sans-serif;font-size:12px;color:#111;margin:24px}
    h1{font-size:16px;margin:0}h2{font-size:13px;margin:14px 0 6px;border-bottom:1px solid #999;padding-bottom:2px}
    table{width:100%;border-collapse:collapse}td,th{border:1px solid #999;padding:4px;vertical-align:top;text-align:left}
    .grid td{border:none;padding:2px 6px 2px 0}.r{text-align:right}.muted{color:#666}.sig{height:28px}
    @media print{button{display:none}}
  </style></head><body>
  <div style="display:flex;justify-content:space-between;align-items:flex-start">
    <div><h1>Maintenance Department</h1><div>Truck Service / Repair Request Form</div></div>
    <div class="r"><b>${esc(job.no)}</b><div>Date: ${day(job.createdAt)}</div><div>Requested by: ${esc(job.requestedByName)}</div></div>
  </div>
  <h2>1. Truck Details</h2>
  <table class="grid"><tr><td>License Plate No.: <b>${esc(job.plate)}</b></td><td>Branch: ${esc(job.depot)}</td></tr>
  <tr><td>Truck Model: ${esc(job.model)}</td><td>Area: ${esc(job.route || job.region)}</td></tr>
  <tr><td>Odometer Reading: ${job.odometerKm != null ? job.odometerKm.toLocaleString() : ''} KM</td><td></td></tr></table>
  <h2>2. Service / Repair Request</h2>
  <div>Purpose of Request: ${box(job.category === 'scheduled')} Routine Service &nbsp; ${box(job.category === 'preventive')} Preventive Maintenance &nbsp; ${box(job.category === 'repair')} Repair &nbsp; ${box(job.emergency)} Breakdown &nbsp; ${box(job.category === 'puspakom')} Pre Puspakom Inspection &nbsp; ${box(job.category === 'other')} Other: ${job.category === 'other' ? esc(job.jobTypeName) : ''}</div>
  <div style="margin-top:6px">Reported Problem / Service Required:<div style="white-space:pre-wrap;border:1px solid #999;padding:6px;min-height:36px">${esc(job.problem)}</div></div>
  <h2>3. Initial Inspection / Diagnosis</h2>
  <div>Technician Name: ${esc(job.technician)}</div>
  <div>Findings / Diagnosis:<div style="white-space:pre-wrap;border:1px solid #999;padding:6px;min-height:30px">${esc(job.diagnosis)}</div></div>
  <div style="margin-top:6px">Required Parts / Materials:</div>
  <table><tr><th>No.</th><th>Parts / Materials</th><th>Qty</th><th class="r">Unit (RM)</th><th class="r">Amount (RM)</th><th>Remarks</th></tr>${partRows.join('')}</table>
  <h2>4. Work Performed</h2>
  <div style="white-space:pre-wrap;border:1px solid #999;padding:6px;min-height:30px">${esc(job.workPerformed)}</div>
  <div style="margin-top:4px">Workshop Required: ${box(!job.workshopRequired)} No &nbsp; ${box(job.workshopRequired)} Yes - Details: ${esc(job.workshopDetails)}</div>
  ${steps ? `<div style="margin-top:6px">Steps:</div><table><tr><th>#</th><th>Step</th><th>Result</th><th>By</th><th>Notes</th></tr>${steps}</table>` : ''}
  <h2>5. Cost / Purchase Details</h2>
  ${costRows ? `<table><tr><th>Kind</th><th>Description</th><th class="r">Amount (RM)</th></tr>${costRows}</table>` : ''}
  <div style="margin-top:4px">Parts RM ${money(job.cost.parts)} · Labour RM ${money(job.cost.labour)} · Vendor RM ${money(job.cost.vendor)} · Other RM ${money(job.cost.other)} · <b>Total RM ${money(job.cost.total)}</b></div>
  <div>${box(quoteAttached)} Workshop Quotation Attached</div>
  <h2>7. Approval &amp; Acknowledgement</h2>
  <table><tr><th>Requested By</th><th>Checked / Inspected By</th>${approvals.map((a) => `<th>Approved By (${esc(roleName(a.role))})</th>`).join('') || '<th>Approved By</th>'}</tr>
  <tr><td>Name: ${esc(job.requestedByName)}<div>Date: ${day(job.createdAt)}</div></td><td>Name: ${esc(checkedBy?.doneBy || job.technician)}<div>Date: ${day(checkedBy?.doneAt)}</div></td>
  ${approvals.map((a) => `<td>Name: ${esc(a.byName)}${a.delegate ? ' (delegate)' : ''}<div>Date: ${day(a.at)}</div><div class="muted">Signed in the system</div></td>`).join('') || `<td>${job.approvalRoles.length ? 'Waiting' : 'Not needed'}</td>`}</tr></table>
  <h2>8. Completion Status</h2>
  <table class="grid"><tr><td>Date Completed: ${day(job.completedAt)}</td><td>Next Service Due: ${day(job.nextServiceDate)}</td><td>Next Service Mileage: ${job.nextServiceKm != null ? job.nextServiceKm.toLocaleString() : ''} KM</td></tr>
  ${job.nextPuspakomDate ? `<tr><td colspan="3">Next Puspakom: ${day(job.nextPuspakomDate)}</td></tr>` : ''}</table>
  <div style="margin-top:6px">Remarks: ${esc(job.closedReason || '')}</div>
  <p class="muted" style="margin-top:16px">Printed ${new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kuala_Lumpur' })} · status ${esc(job.statusLabel)}</p>
  <button>Print / Save as PDF</button>
  </body></html>`;
  const w = window.open('', '_blank');
  if (!w) { alert('Allow pop-ups to print the form'); return; }
  w.document.open();
  w.document.write(html);
  w.document.close();
  w.document.querySelector('button')!.onclick = () => w.print();
  setTimeout(() => w.print(), 300);
}
