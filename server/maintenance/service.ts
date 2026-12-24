/**
 * Maintenance service: setup (outlets, vendors, job types, approvers, parts), defects (issues),
 * work orders (jobs), outlet booking, inventory, lorry movements and per-lorry history.
 * Kept in data/maintenance.json (written atomically, included in the daily backup).
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DATA_DIR, UPLOADS_DIR } from '../paths';
import {
  getVehicleByPlate, getInspections, getDepots, addAuditLog, updateVehicle,
  setMaintenanceHoldProvider, getDriverByLogin, getVehicles, insertDemoInspections,
} from '../storage';
import { getRbacUsers } from '../rbacService';
import { isPublicHoliday, sendSystemMail } from '../emailReportService';
import { malaysiaNow } from '../malaysiaTime';
import type { InspectionRecord } from '../../src/types';
import { knownOdometer } from '../../src/lib/readings';
import { truckKey } from '../../src/lib/truckStatusModel';
import {
  emptyData, defaultSetup, plateKey, idKey, startSteps, finishStep, activeStepIndex, allStepsDone,
  missingApprovals, isRejected, rolesOfUser, slotsFor, bookingEnd, fits, stockLevels, stockOf, averageCost,
  jobCost, dueFor, addMonths, addDaysStr, daysBetween, OPEN_JOB_STATUSES, JOB_STATUS_LABELS, PRIORITIES,
  cleanOutlet, cleanVendor, cleanApproverRole, cleanJobType, cleanPart, cleanSettings,
  type MaintenanceData, type Issue, type Job, type JobType, type Signature, type StepRun, type StockMovement,
  type CustodyEvent, type Attachment, type PartLine, type CostLine, type Priority, type Slot, type DueItem,
  type VehicleSchedule, type MovementKind,
} from '../../src/lib/maintenanceModel';

const FILE = path.join(DATA_DIR, 'maintenance.json');
const TMP = `${FILE}.tmp`;
const BAK = `${FILE}.bak`;
export const MAINTENANCE_FILE = FILE;

let data: MaintenanceData = emptyData();
let loaded = false;

export interface Actor { username: string; name: string }

export class MaintenanceError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
const fail = (msg: string, status = 400): never => { throw new MaintenanceError(msg, status); };

// ---------------------------------------------------------------- persistence

function load() {
  if (loaded) return;
  loaded = true;
  for (const f of [FILE, BAK]) {
    try {
      if (!fs.existsSync(f)) continue;
      const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
      const base = emptyData();
      data = { ...base, ...raw, settings: { ...base.settings, ...(raw.settings || {}) }, counters: { ...base.counters, ...(raw.counters || {}) } };
      return;
    } catch (err) {
      console.error(`[Maintenance] Could not read ${f}:`, err);
    }
  }
  data = emptyData();
  if (process.env.FPTI_SERVERLESS === '1') seedPreview();
  save();
}

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const json = JSON.stringify(data, null, 1);
  fs.writeFileSync(TMP, json);
  if (fs.existsSync(FILE)) {
    try { fs.copyFileSync(FILE, BAK); } catch {}
  }
  fs.renameSync(TMP, FILE);
}

/** Tests only: start from a clean slate */
export function resetMaintenanceForTests() {
  data = emptyData();
  loaded = true;
  save();
}

export function initMaintenance() {
  load();
  setMaintenanceHoldProvider({ held: isHeld, releasedAt });
}

const nowIso = () => new Date().toISOString();
const today = () => malaysiaNow().date;
const rid = (p: string) => `${p}-${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

function audit(eventType: string, details: string, actor: Actor, severity: 'info' | 'warning' | 'success' = 'info') {
  try { addAuditLog({ eventType, operator: `${actor.username} (${actor.name})`, ip: '', details, severity }); } catch {}
}

// ---------------------------------------------------------------- lookups

function depotRegion(depot: string): string {
  try {
    const d = (getDepots() as any[]).find((x) => String(x.code || x.id).toUpperCase() === depot.toUpperCase());
    return d?.regionId ? String(d.regionId).toUpperCase() : '';
  } catch { return ''; }
}

function vehicleInfo(plate: string) {
  const v = getVehicleByPlate(plate);
  if (!v) fail(`Lorry ${plate} is not in the Vehicles Catalog`, 404);
  const depot = String(v!.branch || '').toUpperCase();
  return { v: v!, depot, region: String(v!.region || depotRegion(depot) || '').toUpperCase(), route: String(v!.assignedRoute || v!.area || '') };
}

/** The highest reading of the truck itself and of its newest inspection that has one */
function latestOdometer(plate: string): number | null {
  const fromInspection = getInspections({ vehicleNo: plate })
    .find((i) => truckKey(i.vehicleNo) === truckKey(plate) && knownOdometer(i.odometer) !== null);
  const best = Math.max(knownOdometer(getVehicleByPlate(plate)?.currentOdometer) ?? 0, knownOdometer(fromInspection?.odometer) ?? 0);
  return best > 0 ? best : null;
}

function staffName(username: string): string {
  const u = getRbacUsers().find((x) => x.username.toLowerCase() === username.toLowerCase());
  return u?.name || username;
}

/** Depots a staff user may see ('ALL' = every depot) */
function depotsOf(username: string): string[] | 'ALL' {
  const u = getRbacUsers().find((x) => x.username.toLowerCase() === username.toLowerCase());
  const raw = String(u?.assignedDepot || 'ALL').toUpperCase();
  if (!u || raw === 'ALL' || u.role === 'Global Admin') return 'ALL';
  return raw.split(/[,\s]+/).filter(Boolean);
}
const canSeeDepot = (scope: string[] | 'ALL', depot: string) => scope === 'ALL' || scope.includes(depot.toUpperCase());

const outletOf = (id: string) => data.outlets.find((o) => o.id === id);
const jobTypeOf = (id: string) => data.jobTypes.find((t) => t.id === id);
const partOf = (id: string) => data.parts.find((p) => p.id === id);
const vendorName = (id?: string) => (id ? data.vendors.find((v) => v.id === id)?.name || id : '');

function locationName(loc: string): string {
  if (loc === 'HQ') return 'HQ';
  return outletOf(loc)?.name || data.vendors.find((v) => v.id === loc)?.name || loc;
}

// ---------------------------------------------------------------- hold (vehicle status)

/** Held = checked in, or out with a vendor: shows as Grounded until the job is completed */
export function isHeld(plate: string): boolean {
  load();
  const p = plateKey(plate);
  return data.jobs.some((j) => j.plate === p && j.status === 'in_progress');
}

/** When the lorry last left maintenance (completed or cancelled after check-in) */
export function releasedAt(plate: string): string | undefined {
  load();
  const p = plateKey(plate);
  let last: string | undefined;
  for (const j of data.jobs) if (j.plate === p && j.releasedAt && (!last || j.releasedAt > last)) last = j.releasedAt;
  return last;
}

// ---------------------------------------------------------------- setup CRUD

export function getSetup() {
  load();
  const { outlets, vendors, jobTypes, approverRoles, parts, partCategories, settings } = data;
  return { outlets, vendors, jobTypes, approverRoles, parts, partCategories, settings };
}

type SetupKind = 'outlets' | 'vendors' | 'jobTypes' | 'approverRoles' | 'parts';
const CLEANERS: Record<SetupKind, (x: any) => any> = {
  outlets: cleanOutlet, vendors: cleanVendor, jobTypes: cleanJobType, approverRoles: cleanApproverRole, parts: cleanPart,
};

export function upsertSetup(kind: SetupKind, input: any, actor: Actor, isNew: boolean) {
  load();
  const clean = CLEANERS[kind](input);
  const list = data[kind] as any[];
  const idx = list.findIndex((x) => x.id === clean.id);
  if (isNew && idx >= 0) fail(`"${clean.id}" already exists`);
  if (!isNew && idx < 0) fail('Not found', 404);
  if (kind === 'parts' && list.some((p) => p.code === clean.code && p.id !== clean.id)) fail(`Part code ${clean.code} is already used`);
  if (kind === 'jobTypes') {
    for (const r of clean.approvalRoles) if (!data.approverRoles.some((a) => a.id === r)) fail(`Unknown approver role "${r}"`);
    for (const s of clean.steps) {
      for (const r of s.approverRoles || []) if (!data.approverRoles.some((a) => a.id === r)) fail(`Step "${s.name}": unknown approver role "${r}"`);
      if (s.vendorId && !data.vendors.some((v) => v.id === s.vendorId)) fail(`Step "${s.name}": unknown vendor "${s.vendorId}"`);
    }
  }
  if (idx >= 0) list[idx] = clean; else list.push(clean);
  save();
  audit('MAINT_SETUP', `${isNew ? 'Added' : 'Changed'} ${kind} "${clean.name || clean.id}"`, actor);
  return clean;
}

export function deleteSetup(kind: SetupKind, id: string, actor: Actor) {
  load();
  const list = data[kind] as any[];
  const item = list.find((x) => x.id === id);
  if (!item) fail('Not found', 404);
  const open = data.jobs.filter((j) => OPEN_JOB_STATUSES.includes(j.status));
  if (kind === 'outlets' && open.some((j) => j.outletId === id)) fail('Open jobs use this outlet. Finish or move them first, or set the outlet inactive.');
  if (kind === 'vendors' && data.jobTypes.some((t) => t.steps.some((s) => s.vendorId === id))) fail('A job type step uses this vendor. Change the step first, or set the vendor inactive.');
  if (kind === 'approverRoles' && data.jobTypes.some((t) => t.approvalRoles.includes(id) || t.steps.some((s) => s.approverRoles?.includes(id)))) fail('A job type needs this approver role. Change the job type first.');
  if (kind === 'parts' && data.movements.some((m) => m.partId === id)) fail('This part has stock records. Set it inactive instead.');
  if (kind === 'jobTypes' && open.some((j) => j.jobTypeId === id)) fail('Open jobs use this job type. Set it inactive instead.');
  data[kind] = list.filter((x) => x.id !== id) as any;
  save();
  audit('MAINT_SETUP', `Deleted ${kind} "${item.name || id}"`, actor, 'warning');
  return true;
}

export function updateSettings(input: any, actor: Actor) {
  load();
  data.settings = cleanSettings(input, data.settings);
  if (Array.isArray(input?.partCategories)) {
    data.partCategories = [...new Set(input.partCategories.map((c: unknown) => String(c).trim()).filter(Boolean))].slice(0, 50) as string[];
  }
  save();
  audit('MAINT_SETUP', 'Changed maintenance settings', actor);
  return getSetup();
}

/** Put back the built-in job types (steps, approval rules); keeps everything else */
export function restoreDefaultJobTypes(actor: Actor) {
  load();
  const defs = defaultSetup();
  for (const v of defs.vendors) if (!data.vendors.some((x) => x.id === v.id)) data.vendors.push(v);
  for (const r of defs.approverRoles) if (!data.approverRoles.some((x) => x.id === r.id)) data.approverRoles.push(r);
  for (const t of defs.jobTypes) {
    const i = data.jobTypes.findIndex((x) => x.id === t.id);
    if (i >= 0) data.jobTypes[i] = t; else data.jobTypes.push(t);
  }
  save();
  audit('MAINT_SETUP', 'Restored the built-in job types', actor, 'warning');
  return getSetup();
}

// ---------------------------------------------------------------- issues (defects)

/** Called after every inspection: each failed item becomes an open issue (once per inspection item) */
export function issuesFromInspection(record: InspectionRecord) {
  load();
  if (record.overallResult !== 'Fail') return [];
  const plate = plateKey(record.vehicleNo);
  const v = getVehicleByPlate(plate);
  const depot = String(v?.branch || record.vehicleBranch || '').toUpperCase();
  const created: Issue[] = [];
  for (const item of record.items || []) {
    if (item.status !== 'Fail') continue;
    if (data.issues.some((x) => x.inspectionId === record.id && x.itemId === item.id)) continue;
    // The same item still open on this lorry: add the new report to it instead of a duplicate
    const open = data.issues.find((x) => x.plate === plate && x.itemId === item.id && (x.status === 'open' || x.status === 'in_job'));
    const photos = [...new Set([...(item.photos || []), ...(item.photoUrl ? [item.photoUrl] : []),
      ...(record.photos || []).filter((p) => p.itemId === item.id && p.isDefect).map((p) => p.url)])];
    if (open) {
      open.note = [open.note, `${record.formattedDate}: ${item.defectNote || ''}`].filter(Boolean).join('\n');
      open.photos = [...new Set([...open.photos, ...photos])];
      open.tags = [...new Set([...open.tags, ...(item.defectTags || [])])];
      continue;
    }
    data.counters.issue += 1;
    const issue: Issue = {
      id: `ISS-${String(data.counters.issue).padStart(5, '0')}`,
      plate, depot, region: String(v?.region || depotRegion(depot) || '').toUpperCase(),
      source: 'inspection', inspectionId: record.id, itemId: item.id,
      item: item.title, category: item.category, note: item.defectNote || '', tags: item.defectTags || [], photos,
      reportedBy: `${record.driverName} (${record.driverId})`, reportedAt: record.timestamp, status: 'open',
    };
    data.issues.unshift(issue);
    created.push(issue);
  }
  save();
  return created;
}

export function createManualIssue(input: any, actor: Actor) {
  load();
  const plate = plateKey(input?.plate);
  const { depot, region } = vehicleInfo(plate);
  const item = String(input?.item || '').trim().slice(0, 120);
  if (!item) fail('What is wrong? Write the item.');
  data.counters.issue += 1;
  const issue: Issue = {
    id: `ISS-${String(data.counters.issue).padStart(5, '0')}`, plate, depot, region, source: 'manual',
    item, note: String(input?.note || '').slice(0, 2000), tags: [], photos: Array.isArray(input?.photos) ? input.photos.slice(0, 20) : [],
    reportedBy: `${actor.name} (${actor.username})`, reportedAt: nowIso(), status: 'open',
  };
  data.issues.unshift(issue);
  save();
  audit('MAINT_ISSUE', `Reported ${issue.id} on ${plate}: ${item}`, actor);
  return issue;
}

export function listIssues(viewer: string, filters: { status?: string; plate?: string } = {}) {
  load();
  const scope = depotsOf(viewer);
  return data.issues.filter((i) => canSeeDepot(scope, i.depot)
    && (!filters.status || filters.status === 'all' || i.status === filters.status)
    && (!filters.plate || i.plate === plateKey(filters.plate)));
}

export function markNoRepair(ids: string[], reason: string, actor: Actor) {
  load();
  const why = String(reason || '').trim();
  if (!why) fail('Write why no repair is needed');
  const changed: string[] = [];
  for (const id of ids) {
    const i = data.issues.find((x) => x.id === id);
    if (!i || i.status !== 'open') continue;
    i.status = 'no_repair';
    i.resolution = why.slice(0, 500);
    i.resolvedBy = `${actor.name} (${actor.username})`;
    i.resolvedAt = nowIso();
    changed.push(id);
  }
  save();
  if (changed.length) audit('MAINT_ISSUE', `No repair needed: ${changed.join(', ')} (${why})`, actor);
  return changed;
}

export function reopenIssue(id: string, actor: Actor) {
  load();
  const i = data.issues.find((x) => x.id === id);
  if (!i) fail('Not found', 404);
  if (i!.status !== 'no_repair') fail('Only an issue marked "no repair" can be reopened');
  i!.status = 'open';
  i!.resolution = undefined;
  save();
  audit('MAINT_ISSUE', `Reopened ${id}`, actor);
  return i;
}

// ---------------------------------------------------------------- jobs

function event(job: Job, actor: Actor, action: string, detail?: string) {
  job.events.push({ at: nowIso(), by: `${actor.name} (${actor.username})`, action, ...(detail ? { detail } : {}) });
}

function findJob(id: string): Job {
  load();
  const j = data.jobs.find((x) => x.id === id || x.no === id);
  if (!j) fail('Job not found', 404);
  return j!;
}

export function listJobs(viewer: string, filters: { status?: string; plate?: string; outletId?: string } = {}) {
  load();
  const scope = depotsOf(viewer);
  return data.jobs
    .filter((j) => canSeeDepot(scope, j.depot)
      && (!filters.plate || j.plate === plateKey(filters.plate))
      && (!filters.outletId || j.outletId === filters.outletId)
      && (!filters.status || filters.status === 'all' || (filters.status === 'open' ? OPEN_JOB_STATUSES.includes(j.status) : j.status === filters.status)))
    .map(withExtras);
}

export function getJob(id: string, viewer: string) {
  const j = findJob(id);
  if (!canSeeDepot(depotsOf(viewer), j.depot)) fail('This job belongs to a depot you are not assigned to', 403);
  return withExtras(j);
}

/** What the screens need on top of the stored job */
function withExtras(j: Job) {
  const ai = activeStepIndex(j.steps);
  return {
    ...j,
    cost: jobCost(j),
    statusLabel: JOB_STATUS_LABELS[j.status],
    activeStep: ai,
    waitingFor: waitingFor(j),
    issues: data.issues.filter((i) => j.issueIds.includes(i.id)),
    outletName: outletOf(j.outletId)?.name || j.outletId,
  };
}

/** Who has to act next, in words */
function waitingFor(j: Job): string {
  if (j.status === 'pending_approval') {
    const roles = missingApprovals(j.approvalRoles, j.approvals);
    return `Approval: ${roles.map(roleName).join(' + ')}`;
  }
  if (j.status === 'approved') return 'Booking an outlet slot';
  if (j.status === 'booked') return 'Lorry to arrive at the outlet (check-in)';
  if (j.status === 'in_progress') {
    const s = j.steps[activeStepIndex(j.steps)];
    if (!s) return 'Completing the job';
    if (s.kind === 'approval') return `Sign-off: ${missingApprovals(s.approverRoles || [], s.signatures).map(roleName).join(' + ')}`;
    if (s.kind === 'vendor') return `${vendorName(s.vendorId)}: ${s.name}`;
    if (s.kind === 'move') return `Lorry move: ${s.name}`;
    return `Technician: ${s.name}`;
  }
  return '';
}
const roleName = (id: string) => data.approverRoles.find((r) => r.id === id)?.name || id;

export function createJob(input: any, actor: Actor) {
  load();
  const plate = plateKey(input?.plate);
  const { v, depot, region, route } = vehicleInfo(plate);
  const type = jobTypeOf(String(input?.jobTypeId || ''));
  if (!type || !type.active) fail('Choose a job type');
  const outletId = String(input?.outletId || data.outlets.find((o) => o.active)?.id || '');
  if (!outletOf(outletId)) fail('Choose an outlet');
  const issueIds: string[] = Array.isArray(input?.issueIds) ? input.issueIds.map(String) : [];
  for (const id of issueIds) {
    const i = data.issues.find((x) => x.id === id);
    if (!i) fail(`Issue ${id} not found`);
    if (i!.plate !== plate) fail(`Issue ${id} is on another lorry`);
    if (i!.status !== 'open') fail(`Issue ${id} is already ${i!.status === 'in_job' ? 'in a job' : 'closed'}`);
  }
  const problem = String(input?.problem || '').trim().slice(0, 4000)
    || issueIds.map((id) => { const i = data.issues.find((x) => x.id === id)!; return `${i.item}${i.note ? `: ${i.note}` : ''}`; }).join('\n');
  if (!problem) fail('Write the problem or the service needed');
  const priority: Priority = (PRIORITIES as readonly string[]).includes(input?.priority) ? input.priority : 'normal';
  data.counters.job += 1;
  const year = today().slice(0, 4);
  const job: Job = {
    id: rid('JOB'),
    no: `WO-${year}-${String(data.counters.job).padStart(4, '0')}`,
    plate, depot, region, route, model: String(v.model || ''), odometerKm: latestOdometer(plate),
    jobTypeId: type!.id, jobTypeName: type!.name, category: type!.category, priority, problem, issueIds,
    outletId, booking: null, status: type!.approvalRoles.length ? 'pending_approval' : 'approved',
    emergency: Boolean(input?.emergency) && data.settings.allowEmergencyStart,
    approvalRoles: [...type!.approvalRoles], approvals: [], steps: startSteps(type!.steps),
    technician: '', diagnosis: '', workPerformed: '', workshopRequired: false, workshopDetails: '',
    parts: [], costs: [], attachments: [], nextServiceDate: '', nextServiceKm: null, nextPuspakomDate: '',
    requestedBy: actor.username, requestedByName: actor.name, createdAt: nowIso(), events: [],
  };
  event(job, actor, 'Created', `${type!.name}${issueIds.length ? ` for ${issueIds.join(', ')}` : ''}`);
  for (const id of issueIds) {
    const i = data.issues.find((x) => x.id === id)!;
    i.status = 'in_job';
    i.jobId = job.id;
  }
  data.jobs.unshift(job);
  save();
  audit('MAINT_JOB', `Created ${job.no} (${type!.name}) for ${plate}`, actor);
  if (job.status === 'pending_approval') notifyApprovers(job, job.approvalRoles, 'approve this job');
  return withExtras(job);
}

/** Fields the requester or technician can change while the job is open */
export function updateJob(id: string, input: any, actor: Actor) {
  const job = findJob(id);
  if (!OPEN_JOB_STATUSES.includes(job.status)) fail('This job is closed');
  const text = (v: unknown, max = 4000) => String(v ?? '').slice(0, max);
  const changes: string[] = [];
  const set = <K extends keyof Job>(k: K, v: Job[K]) => { if (job[k] !== v) { (job as any)[k] = v; changes.push(String(k)); } };
  if (input.problem !== undefined) set('problem', text(input.problem));
  if (input.priority !== undefined && (PRIORITIES as readonly string[]).includes(input.priority)) set('priority', input.priority);
  if (input.technician !== undefined) set('technician', text(input.technician, 80));
  if (input.diagnosis !== undefined) set('diagnosis', text(input.diagnosis));
  if (input.workPerformed !== undefined) set('workPerformed', text(input.workPerformed));
  if (input.workshopRequired !== undefined) set('workshopRequired', Boolean(input.workshopRequired));
  if (input.workshopDetails !== undefined) set('workshopDetails', text(input.workshopDetails, 500));
  if (input.odometerKm !== undefined) set('odometerKm', input.odometerKm === null || input.odometerKm === '' ? null : Math.max(0, Math.round(Number(input.odometerKm) || 0)));
  if (input.nextServiceDate !== undefined) set('nextServiceDate', /^\d{4}-\d{2}-\d{2}$/.test(input.nextServiceDate) ? input.nextServiceDate : '');
  if (input.nextServiceKm !== undefined) set('nextServiceKm', input.nextServiceKm === null || input.nextServiceKm === '' ? null : Math.max(0, Math.round(Number(input.nextServiceKm) || 0)));
  if (input.nextPuspakomDate !== undefined) set('nextPuspakomDate', /^\d{4}-\d{2}-\d{2}$/.test(input.nextPuspakomDate) ? input.nextPuspakomDate : '');
  if (input.outletId !== undefined && input.outletId !== job.outletId) {
    if (!outletOf(input.outletId)) fail('Unknown outlet');
    if (job.booking) fail('Cancel the booking before changing the outlet');
    set('outletId', input.outletId);
  }
  if (changes.length) {
    event(job, actor, 'Updated', changes.join(', '));
    save();
  }
  return withExtras(job);
}

/** Approve or reject: the whole job (status pending_approval) or the active sign-off step */
export function signJob(id: string, decision: 'approved' | 'rejected', note: string, actor: Actor) {
  const job = findJob(id);
  const mine = rolesOfUser(data.approverRoles, actor.username, today());
  if (decision === 'rejected' && !String(note || '').trim()) fail('Write why it is rejected');
  let target: { required: string[]; signatures: Signature[] } | null = null;
  let onStep: StepRun | null = null;
  if (job.status === 'pending_approval') target = { required: job.approvalRoles, signatures: job.approvals };
  else if (job.status === 'in_progress') {
    const s = job.steps[activeStepIndex(job.steps)];
    if (s?.kind === 'approval') { target = { required: s.approverRoles || [], signatures: s.signatures }; onStep = s; }
  }
  if (!target) fail('Nothing to sign on this job now');
  const open = missingApprovals(target!.required, target!.signatures);
  const role = mine.find((m) => open.includes(m.roleId));
  if (!role) fail(`You cannot sign this. Waiting for: ${open.map(roleName).join(', ') || 'nobody'}`, 403);
  const sig: Signature = { role: role!.roleId, by: actor.username, byName: actor.name, at: nowIso(), decision, ...(note ? { note: String(note).slice(0, 500) } : {}), ...(role!.delegate ? { delegate: true } : {}) };
  target!.signatures.push(sig);
  event(job, actor, decision === 'approved' ? 'Approved' : 'Rejected', `${roleName(role!.roleId)}${role!.delegate ? ' (delegate)' : ''}${onStep ? ` · ${onStep.name}` : ''}${note ? `: ${note}` : ''}`);

  if (decision === 'rejected') {
    if (onStep) {
      // A rejected sign-off stops the job here; it can be cancelled or the step signed again later
      onStep.notes = [onStep.notes, `Rejected by ${roleName(role!.roleId)}: ${note}`].filter(Boolean).join('\n');
      onStep.signatures = onStep.signatures.filter((s) => s.decision === 'approved');
    } else {
      job.status = 'rejected';
      job.closedReason = `Rejected by ${roleName(role!.roleId)}: ${note}`;
      releaseIssues(job);
    }
  } else if (missingApprovals(target!.required, target!.signatures).length === 0) {
    if (onStep) {
      job.steps = finishStep(job.steps, undefined, actor.username, nowIso());
      afterStepAdvance(job);
    } else job.status = job.booking ? 'booked' : 'approved';
  } else {
    notifyApprovers(job, missingApprovals(target!.required, target!.signatures), onStep ? `sign "${onStep.name}"` : 'approve this job');
  }
  save();
  audit('MAINT_APPROVAL', `${job.no}: ${decision} by ${actor.username} as ${roleName(role!.roleId)}`, actor, decision === 'approved' ? 'success' : 'warning');
  return withExtras(job);
}

function releaseIssues(job: Job) {
  for (const id of job.issueIds) {
    const i = data.issues.find((x) => x.id === id);
    if (i && i.status === 'in_job') { i.status = 'open'; i.jobId = undefined; }
  }
}

// ---------------------------------------------------------------- booking

const bookingsAt = (outletId: string, exceptJob?: string) =>
  data.jobs.filter((j) => j.outletId === outletId && j.booking && j.id !== exceptJob && (j.status === 'booked' || j.status === 'approved' || j.status === 'pending_approval' || j.status === 'in_progress'))
    .map((j) => j.booking!);

export function outletSlots(outletId: string, date: string): { slots: Slot[]; bookings: { jobNo: string; plate: string; start: string; end: string; status: string; jobType: string }[] } {
  load();
  const o = outletOf(outletId);
  if (!o) fail('Unknown outlet', 404);
  const slots = slotsFor(o!, date, bookingsAt(outletId), isPublicHoliday);
  const bookings = data.jobs.filter((j) => j.outletId === outletId && j.booking && j.booking.start.slice(0, 10) === date && j.status !== 'cancelled' && j.status !== 'rejected')
    .map((j) => ({ jobNo: j.no, plate: j.plate, start: j.booking!.start, end: j.booking!.end, status: JOB_STATUS_LABELS[j.status], jobType: j.jobTypeName }));
  return { slots, bookings };
}

export function bookJob(id: string, start: string, actor: Actor) {
  const job = findJob(id);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start)) fail('Choose a slot');
  if (!['pending_approval', 'approved', 'booked'].includes(job.status)) fail('This job cannot be booked now');
  if (start.slice(0, 10) < today()) fail('That day has passed');
  const o = outletOf(job.outletId)!;
  const type = jobTypeOf(job.jobTypeId);
  const end = bookingEnd(o, start, type?.defaultMinutes || 120);
  // Checked and written in one go: Node runs one request at a time, so two people can never
  // take the last bay together
  if (!fits(o, start, end, bookingsAt(job.outletId, job.id), isPublicHoliday)) fail('That slot is full now. Pick another one.', 409);
  job.booking = { start, end };
  if (job.status === 'approved') job.status = 'booked';
  event(job, actor, 'Booked', `${o.name} ${start.replace('T', ' ')} to ${end.slice(11)}`);
  save();
  return withExtras(job);
}

export function cancelBooking(id: string, actor: Actor) {
  const job = findJob(id);
  if (!job.booking) fail('This job has no booking');
  if (job.status === 'in_progress') fail('The lorry is already checked in');
  job.booking = null;
  if (job.status === 'booked') job.status = 'approved';
  event(job, actor, 'Booking cancelled');
  save();
  return withExtras(job);
}

/** Lorry arrives: the job starts and the lorry shows as Grounded until the job is completed */
export function checkIn(id: string, actor: Actor) {
  const job = findJob(id);
  const early = job.status === 'pending_approval' && job.emergency;
  if (job.status !== 'booked' && job.status !== 'approved' && !early) {
    fail(job.status === 'pending_approval' ? 'Waiting for approval: it can start once approved' : 'This job cannot start now');
  }
  job.status = 'in_progress';
  job.checkedInAt = nowIso();
  if (!job.technician) job.technician = actor.name;
  if (job.steps[0] && !job.steps[0].startedAt) job.steps[0].startedAt = job.checkedInAt;
  event(job, actor, 'Checked in', early ? 'Emergency start before approval' : outletOf(job.outletId)?.name);
  try { updateVehicle(job.plate, { currentStatus: 'Grounded' }); } catch {}
  save();
  audit('MAINT_JOB', `${job.no}: ${job.plate} checked in at ${outletOf(job.outletId)?.name}`, actor);
  return withExtras(job);
}

// ---------------------------------------------------------------- steps

export function updateStep(id: string, stepId: string, input: any, actor: Actor) {
  const job = findJob(id);
  if (job.status !== 'in_progress') fail('Check the lorry in first');
  const i = job.steps.findIndex((s) => s.id === stepId);
  if (i < 0) fail('Step not found', 404);
  const s = job.steps[i];
  if (s.status !== 'active') fail('Only the current step can be changed');
  if (input.notes !== undefined) s.notes = String(input.notes).slice(0, 4000);
  if (Array.isArray(input.checked)) s.checked = input.checked.map(String).filter((c: string) => (s.checklist || []).includes(c));
  save();
  return withExtras(job);
}

export function completeStep(id: string, stepId: string, input: any, actor: Actor) {
  const job = findJob(id);
  if (job.status !== 'in_progress') fail('Check the lorry in first');
  const s = job.steps[activeStepIndex(job.steps)];
  if (!s || s.id !== stepId) fail('This is not the current step');
  if (s.kind === 'approval') fail('A sign-off step is completed by the people who sign');
  if (input?.notes !== undefined) s.notes = String(input.notes).slice(0, 4000);
  if (Array.isArray(input?.checked)) s.checked = input.checked.map(String).filter((c: string) => (s.checklist || []).includes(c));
  const result = input?.result === 'Pass' || input?.result === 'Fail' ? input.result : undefined;
  if (s.hasResult && !result) fail('Choose Pass or Fail');
  if (s.hasResult && result === 'Fail' && !String(s.notes || '').trim()) fail('Write what failed');
  // A default item (like wheel alignment) left unticked needs a reason
  const skippedDefaults = (s.defaultChecked || []).filter((c) => !(s.checked || []).includes(c));
  if (skippedDefaults.length && !String(s.notes || '').trim()) fail(`"${skippedDefaults.join('", "')}" is not ticked: write why in the notes`);
  if (s.kind === 'move') recordCustody({ plate: job.plate, action: 'dropoff', location: s.vendorId || s.destination || 'HQ', jobId: job.id, note: s.name }, actor);
  job.steps = finishStep(job.steps, result, actor.username, nowIso());
  event(job, actor, 'Step done', `${s.name}${result ? `: ${result}` : ''}${result === 'Fail' ? ` (${s.onFail === 'restart' ? 'back to step 1' : 'do it again'})` : ''}`);
  afterStepAdvance(job);
  save();
  return withExtras(job);
}

function afterStepAdvance(job: Job) {
  const next = job.steps[activeStepIndex(job.steps)];
  if (next?.kind === 'approval') notifyApprovers(job, next.approverRoles || [], `sign "${next.name}"`);
}

export function addAttachment(id: string, stepId: string | null, file: { name: string; dataBase64: string; kind?: string }, actor: Actor) {
  const job = findJob(id);
  const url = saveUpload(job.no, file.name, file.dataBase64);
  const kind = (['photo', 'quotation', 'report', 'invoice', 'other'] as const).includes(file.kind as any) ? (file.kind as Attachment['kind']) : (/\.pdf$/i.test(url) ? 'report' : 'photo');
  const att: Attachment = { url, name: String(file.name || 'file').slice(0, 120), kind, at: nowIso(), by: actor.username };
  if (stepId) {
    const s = job.steps.find((x) => x.id === stepId);
    if (!s) fail('Step not found', 404);
    s!.attachments.push(att);
  } else job.attachments.push(att);
  event(job, actor, 'File added', att.name);
  save();
  return withExtras(job);
}

const UPLOAD_TYPES: Record<string, { ext: string; sig: (b: Buffer) => boolean }> = {
  'image/jpeg': { ext: 'jpg', sig: (b) => b[0] === 0xff && b[1] === 0xd8 },
  'image/png': { ext: 'png', sig: (b) => b[0] === 0x89 && b[1] === 0x50 },
  'image/webp': { ext: 'webp', sig: (b) => b.slice(8, 12).toString() === 'WEBP' },
  'application/pdf': { ext: 'pdf', sig: (b) => b.slice(0, 4).toString() === '%PDF' },
};

function saveUpload(jobNo: string, name: string, dataBase64: string): string {
  const m = /^data:([a-z/+-]+);base64,(.+)$/i.exec(String(dataBase64 || ''));
  if (!m) fail('The file could not be read');
  const type = UPLOAD_TYPES[m![1].toLowerCase()];
  if (!type) fail('Only photos (JPG, PNG, WEBP) and PDF files can be added');
  const buf = Buffer.from(m![2], 'base64');
  if (buf.length > 15 * 1024 * 1024) fail('The file is larger than 15 MB');
  if (!type!.sig(buf)) fail('The file is not what its type says');
  const safe = String(name || 'file').replace(/\.[a-z0-9]+$/i, '').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 40) || 'file';
  const dir = path.join(UPLOADS_DIR, 'maintenance', jobNo);
  fs.mkdirSync(dir, { recursive: true });
  const file = `${Date.now()}_${safe}.${type!.ext}`;
  fs.writeFileSync(path.join(dir, file), buf);
  return `/uploads/maintenance/${jobNo}/${file}`;
}

// ---------------------------------------------------------------- parts and costs

export function addPartLine(id: string, input: any, actor: Actor) {
  const job = findJob(id);
  if (job.status !== 'in_progress') fail('Parts are added while the job is in progress');
  const part = partOf(String(input?.partId || ''));
  if (!part) fail('Choose a part');
  const qty = Math.round(Number(input?.qty) * 100) / 100;
  if (!(qty > 0)) fail('Quantity must be more than 0');
  const levels = stockLevels(data.movements);
  const have = stockOf(levels, job.outletId, part!.id);
  if (have < qty && !input?.allowNegative) fail(`Only ${have} ${part!.unit} of ${part!.name} in stock at ${outletOf(job.outletId)?.name}. Do a stock-in first.`, 409);
  const unitCost = averageCost(data.movements, job.outletId, part!.id, part!.unitCost);
  const line: PartLine = { id: rid('PL'), partId: part!.id, code: part!.code, name: part!.name, unit: part!.unit, qty, unitCost, outletId: job.outletId, remarks: String(input?.remarks || '').slice(0, 200), by: actor.username, at: nowIso() };
  job.parts.push(line);
  data.movements.push({ id: rid('MV'), at: line.at, by: actor.username, partId: part!.id, outletId: job.outletId, qty: -qty, kind: 'issue', unitCost, jobId: job.id, ref: job.no, note: job.plate });
  event(job, actor, 'Part used', `${qty} ${part!.unit} ${part!.name}`);
  save();
  return withExtras(job);
}

export function removePartLine(id: string, lineId: string, actor: Actor) {
  const job = findJob(id);
  if (job.status !== 'in_progress') fail('The job is not in progress');
  const line = job.parts.find((p) => p.id === lineId);
  if (!line) fail('Not found', 404);
  job.parts = job.parts.filter((p) => p.id !== lineId);
  data.movements.push({ id: rid('MV'), at: nowIso(), by: actor.username, partId: line!.partId, outletId: line!.outletId, qty: line!.qty, kind: 'return', unitCost: line!.unitCost, jobId: job.id, ref: job.no, note: 'Removed from job' });
  event(job, actor, 'Part removed', `${line!.qty} ${line!.unit} ${line!.name} (back to stock)`);
  save();
  return withExtras(job);
}

export function addCostLine(id: string, input: any, actor: Actor) {
  const job = findJob(id);
  if (!OPEN_JOB_STATUSES.includes(job.status)) fail('This job is closed');
  const amount = Math.round(Number(input?.amount) * 100) / 100;
  if (!(amount >= 0)) fail('Amount must be a number');
  const description = String(input?.description || '').trim().slice(0, 200);
  if (!description) fail('Write what the cost is for');
  const kind: CostLine['kind'] = ['labour', 'vendor', 'other'].includes(input?.kind) ? input.kind : 'other';
  const line: CostLine = { id: rid('CL'), kind, vendorId: input?.vendorId ? String(input.vendorId) : undefined, description, amount, by: actor.username, at: nowIso() };
  job.costs.push(line);
  event(job, actor, 'Cost added', `${description}: RM ${amount.toFixed(2)}`);
  save();
  return withExtras(job);
}

export function removeCostLine(id: string, lineId: string, actor: Actor) {
  const job = findJob(id);
  if (!OPEN_JOB_STATUSES.includes(job.status)) fail('This job is closed');
  const line = job.costs.find((c) => c.id === lineId);
  if (!line) fail('Not found', 404);
  job.costs = job.costs.filter((c) => c.id !== lineId);
  event(job, actor, 'Cost removed', line!.description);
  save();
  return withExtras(job);
}

// ---------------------------------------------------------------- finish

export function completeJob(id: string, input: any, actor: Actor) {
  const job = findJob(id);
  if (job.status !== 'in_progress') fail('The job is not in progress');
  if (!allStepsDone(job.steps)) fail('Finish every step first');
  if (missingApprovals(job.approvalRoles, job.approvals).length) fail('The job is not approved yet');
  if (input && typeof input === 'object') updateJob(id, input, actor);
  if (!job.workPerformed.trim() && job.category !== 'puspakom') fail('Write the work performed');
  const type = jobTypeOf(job.jobTypeId);
  const s = data.settings;
  const done = today();
  job.status = 'completed';
  job.completedAt = nowIso();
  job.releasedAt = job.completedAt;
  // Next service / Puspakom: what the technician wrote, else the default interval
  if (type?.setsNextService || job.category === 'scheduled') {
    if (!job.nextServiceDate && s.serviceIntervalMonths > 0) job.nextServiceDate = addMonths(done, s.serviceIntervalMonths);
    if (job.nextServiceKm == null && job.odometerKm != null && s.serviceIntervalKm > 0) job.nextServiceKm = job.odometerKm + s.serviceIntervalKm;
  }
  if ((type?.setsPuspakom || job.category === 'puspakom') && !job.nextPuspakomDate) job.nextPuspakomDate = addMonths(done, s.puspakomIntervalMonths);
  const sch = scheduleOf(job.plate);
  if (job.nextServiceDate) sch.nextServiceDate = job.nextServiceDate;
  if (job.nextServiceKm != null) sch.nextServiceKm = job.nextServiceKm;
  if (job.nextPuspakomDate) sch.puspakomDue = job.nextPuspakomDate;
  for (const iid of job.issueIds) {
    const i = data.issues.find((x) => x.id === iid);
    if (i) { i.status = 'resolved'; i.resolution = `Fixed in ${job.no}`; i.resolvedBy = `${actor.name} (${actor.username})`; i.resolvedAt = job.completedAt; }
  }
  event(job, actor, 'Completed', `Total RM ${jobCost(job).total.toFixed(2)}`);
  save();
  // Released: Pending Inspection until a driver's check passes (then Ready, as always)
  try { updateVehicle(job.plate, { currentStatus: 'Pending Inspection' }); } catch {}
  audit('MAINT_JOB', `${job.no} completed for ${job.plate}`, actor, 'success');
  return withExtras(job);
}

export function cancelJob(id: string, reason: string, actor: Actor) {
  const job = findJob(id);
  if (!OPEN_JOB_STATUSES.includes(job.status)) fail('This job is already closed');
  if (!String(reason || '').trim()) fail('Write why the job is cancelled');
  // Parts go back to stock
  for (const p of job.parts) {
    data.movements.push({ id: rid('MV'), at: nowIso(), by: actor.username, partId: p.partId, outletId: p.outletId, qty: p.qty, kind: 'return', unitCost: p.unitCost, jobId: job.id, ref: job.no, note: 'Job cancelled' });
  }
  const wasHeld = job.status === 'in_progress';
  job.status = 'cancelled';
  job.closedReason = String(reason).slice(0, 500);
  if (wasHeld) job.releasedAt = nowIso();
  releaseIssues(job);
  event(job, actor, 'Cancelled', reason);
  save();
  if (wasHeld) { try { updateVehicle(job.plate, { currentStatus: 'Pending Inspection' }); } catch {} }
  audit('MAINT_JOB', `${job.no} cancelled: ${reason}`, actor, 'warning');
  return withExtras(job);
}

// ---------------------------------------------------------------- notifications

function notifyApprovers(job: Job, roles: string[], what: string) {
  if (!data.settings.emailApprovers) return;
  const users = getRbacUsers();
  const date = today();
  const emails = new Set<string>();
  for (const r of roles) {
    const role = data.approverRoles.find((x) => x.id === r);
    if (!role) continue;
    const people = [...role.members, ...(role.delegate && role.delegate.from <= date && date <= role.delegate.to ? [role.delegate.username] : [])];
    for (const p of people) {
      const u = users.find((x) => x.username.toLowerCase() === p.toLowerCase() && x.active);
      if (u?.email) emails.add(u.email);
    }
  }
  if (!emails.size) return;
  const cost = jobCost(job);
  const html = `<p>Please ${what}:</p><table cellpadding="4" style="font-family:Arial,sans-serif;font-size:14px">`
    + `<tr><td><b>Job</b></td><td>${esc(job.no)} · ${esc(job.jobTypeName)}</td></tr>`
    + `<tr><td><b>Lorry</b></td><td>${esc(job.plate)} (${esc(job.depot)})</td></tr>`
    + `<tr><td><b>Problem</b></td><td>${esc(job.problem).replace(/\n/g, '<br>')}</td></tr>`
    + (cost.total ? `<tr><td><b>Cost so far</b></td><td>RM ${cost.total.toFixed(2)}</td></tr>` : '')
    + `</table><p>Open the admin portal, Maintenance tab, to sign.</p>`;
  for (const to of emails) {
    sendSystemMail({ to, subject: `[Maintenance] ${job.no} ${job.plate}: please ${what}`, html }).catch((err) => console.warn('[Maintenance] approver email failed:', err?.message));
  }
}
const esc = (s: string) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** Jobs and steps this user can sign right now */
export function myApprovals(actor: Actor) {
  load();
  const mine = rolesOfUser(data.approverRoles, actor.username, today()).map((r) => r.roleId);
  if (!mine.length) return [];
  return data.jobs.filter((j) => {
    if (j.status === 'pending_approval') return missingApprovals(j.approvalRoles, j.approvals).some((r) => mine.includes(r));
    if (j.status === 'in_progress') {
      const s = j.steps[activeStepIndex(j.steps)];
      return s?.kind === 'approval' && missingApprovals(s.approverRoles || [], s.signatures).some((r) => mine.includes(r));
    }
    return false;
  }).map(withExtras);
}

export function myApproverRoles(username: string) {
  load();
  return rolesOfUser(data.approverRoles, username, today());
}

// ---------------------------------------------------------------- inventory

export function inventory(outletId?: string) {
  load();
  const levels = stockLevels(data.movements);
  const outlets = data.outlets.filter((o) => !outletId || o.id === outletId);
  const rows = [];
  for (const p of data.parts) {
    for (const o of outlets) {
      const qty = stockOf(levels, o.id, p.id);
      const avg = averageCost(data.movements, o.id, p.id, p.unitCost);
      rows.push({ partId: p.id, code: p.code, name: p.name, category: p.category, unit: p.unit, outletId: o.id, outletName: o.name, qty, avgCost: avg, value: Math.round(qty * avg * 100) / 100, minStock: p.minStock, low: p.active && qty < p.minStock, active: p.active });
    }
  }
  return rows;
}

export function listMovements(filters: { partId?: string; outletId?: string; limit?: number } = {}) {
  load();
  return data.movements.filter((m) => (!filters.partId || m.partId === filters.partId) && (!filters.outletId || m.outletId === filters.outletId))
    .slice(-Math.min(5000, filters.limit || 1000)).reverse()
    .map((m) => ({ ...m, partName: partOf(m.partId)?.name || m.partId, unit: partOf(m.partId)?.unit || '', outletName: outletOf(m.outletId)?.name || m.outletId, vendorName: vendorName(m.vendorId) }));
}

function moveStock(input: { partId: string; outletId: string; qty: number; kind: MovementKind; unitCost?: number; vendorId?: string; ref?: string; note?: string }, actor: Actor): StockMovement {
  const part = partOf(input.partId);
  if (!part) fail('Unknown part');
  if (!outletOf(input.outletId)) fail('Unknown outlet');
  const mv: StockMovement = {
    id: rid('MV'), at: nowIso(), by: actor.username, partId: part!.id, outletId: input.outletId,
    qty: Math.round(input.qty * 100) / 100, kind: input.kind,
    unitCost: Math.round((input.unitCost ?? averageCost(data.movements, input.outletId, part!.id, part!.unitCost)) * 100) / 100,
    ...(input.vendorId ? { vendorId: input.vendorId } : {}), ...(input.ref ? { ref: String(input.ref).slice(0, 80) } : {}), ...(input.note ? { note: String(input.note).slice(0, 300) } : {}),
  };
  data.movements.push(mv);
  return mv;
}

export function stockIn(input: any, actor: Actor) {
  load();
  const qty = Number(input?.qty);
  if (!(qty > 0)) fail('Quantity must be more than 0');
  const unitCost = Number(input?.unitCost);
  if (!(unitCost >= 0)) fail('Unit cost must be 0 or more');
  const mv = moveStock({ partId: input.partId, outletId: input.outletId, qty, kind: 'in', unitCost, vendorId: input.vendorId, ref: input.ref, note: input.note }, actor);
  if (unitCost > 0) { const p = partOf(mv.partId)!; p.unitCost = unitCost; }
  save();
  audit('MAINT_STOCK', `Stock in ${qty} ${partOf(mv.partId)!.unit} ${partOf(mv.partId)!.name} at ${outletOf(mv.outletId)!.name}`, actor);
  return mv;
}

export function transferStock(input: any, actor: Actor) {
  load();
  const qty = Number(input?.qty);
  if (!(qty > 0)) fail('Quantity must be more than 0');
  if (input?.fromOutletId === input?.toOutletId) fail('Choose two different outlets');
  const have = stockOf(stockLevels(data.movements), input.fromOutletId, input.partId);
  if (have < qty) fail(`Only ${have} in stock at the sending outlet`, 409);
  const cost = averageCost(data.movements, input.fromOutletId, input.partId, partOf(input.partId)?.unitCost || 0);
  const ref = `TR-${Date.now().toString(36).toUpperCase()}`;
  moveStock({ partId: input.partId, outletId: input.fromOutletId, qty: -qty, kind: 'transfer_out', unitCost: cost, ref, note: `To ${outletOf(input.toOutletId)?.name}` }, actor);
  moveStock({ partId: input.partId, outletId: input.toOutletId, qty, kind: 'transfer_in', unitCost: cost, ref, note: `From ${outletOf(input.fromOutletId)?.name}` }, actor);
  save();
  audit('MAINT_STOCK', `Transfer ${qty} ${partOf(input.partId)?.name}: ${input.fromOutletId} -> ${input.toOutletId}`, actor);
  return { ref };
}

/** Stock take: the counted quantity becomes the stock (the difference is recorded with a reason) */
export function stockTake(input: any, actor: Actor) {
  load();
  const counted = Number(input?.counted);
  if (!(counted >= 0)) fail('Counted quantity must be 0 or more');
  const have = stockOf(stockLevels(data.movements), input.outletId, input.partId);
  const diff = Math.round((counted - have) * 100) / 100;
  if (diff === 0) return { diff: 0 };
  if (!String(input?.note || '').trim()) fail('Write the reason for the difference');
  moveStock({ partId: input.partId, outletId: input.outletId, qty: diff, kind: 'adjust', note: input.note }, actor);
  save();
  audit('MAINT_STOCK', `Stock take ${partOf(input.partId)?.name} at ${input.outletId}: ${have} -> ${counted}`, actor, 'warning');
  return { diff };
}

/** Parts list import (Excel rows): adds or updates parts, and sets opening stock where given */
export function importParts(rows: any[], outletId: string, actor: Actor) {
  load();
  if (!Array.isArray(rows) || rows.length === 0) fail('The file has no rows');
  if (rows.length > 5000) fail('At most 5000 rows at a time');
  if (outletId && !outletOf(outletId)) fail('Unknown outlet');
  const pick = (r: any, ...keys: string[]) => {
    for (const k of Object.keys(r)) if (keys.includes(k.trim().toLowerCase())) return r[k];
    return undefined;
  };
  let added = 0, updated = 0, opening = 0;
  const errors: string[] = [];
  const levels = stockLevels(data.movements);
  rows.forEach((r, n) => {
    try {
      const part = cleanPart({
        code: pick(r, 'code', 'part code', 'part no', 'part number'),
        name: pick(r, 'name', 'part name', 'description', 'parts / materials'),
        category: pick(r, 'category'), unit: pick(r, 'unit', 'uom'),
        unitCost: pick(r, 'unit cost', 'unitcost', 'cost', 'price', 'unit price'),
        minStock: pick(r, 'min stock', 'minstock', 'minimum', 'reorder level'),
      });
      const existing = data.parts.find((p) => p.code === part.code);
      if (existing) { Object.assign(existing, { ...part, id: existing.id }); updated++; } else { data.parts.push(part); added++; }
      const id = existing?.id || part.id;
      const qty = Number(pick(r, 'opening qty', 'opening', 'qty', 'quantity', 'stock'));
      if (outletId && Number.isFinite(qty) && qty > 0) {
        if (stockOf(levels, outletId, id) !== 0) throw new Error('already has stock at this outlet (use stock take)');
        moveStock({ partId: id, outletId, qty, kind: 'opening', unitCost: part.unitCost, ref: 'Import' }, actor);
        opening++;
      }
    } catch (err: any) {
      errors.push(`Row ${n + 2}: ${err.message}`);
    }
  });
  save();
  audit('MAINT_STOCK', `Parts import: ${added} added, ${updated} updated, ${opening} opening stock`, actor);
  return { added, updated, opening, errors: errors.slice(0, 50) };
}

// ---------------------------------------------------------------- lorry movements

export function recordCustody(input: { plate: string; action: 'pickup' | 'dropoff'; location: string; jobId?: string; note?: string }, actor: Actor): CustodyEvent {
  load();
  const plate = plateKey(input.plate);
  if (!getVehicleByPlate(plate)) fail(`Lorry ${plate} is not in the Vehicles Catalog`, 404);
  if (input.action !== 'pickup' && input.action !== 'dropoff') fail('Pick up or drop off?');
  const location = String(input.location || '').trim().toUpperCase() === 'HQ' ? 'HQ' : String(input.location || '').trim();
  if (!location) fail('Where?');
  if (location !== 'HQ' && !outletOf(location) && !data.vendors.some((v) => v.id === location)) fail('Unknown place');
  const jobId = input.jobId || data.jobs.find((j) => j.plate === plate && j.status === 'in_progress')?.id;
  const ev: CustodyEvent = { id: rid('MOV'), plate, at: nowIso(), by: actor.username, byName: actor.name, action: input.action, location, locationName: locationName(location), ...(jobId ? { jobId } : {}), ...(input.note ? { note: String(input.note).slice(0, 300) } : {}) };
  data.custody.push(ev);
  if (jobId) {
    const job = data.jobs.find((j) => j.id === jobId);
    if (job) event(job, actor, input.action === 'pickup' ? 'Lorry picked up' : 'Lorry dropped off', ev.locationName);
  }
  save();
  return ev;
}

/** For the spare feeder in the driver app */
export function custodyPlaces() {
  load();
  return [
    { id: 'HQ', name: 'HQ' },
    ...data.outlets.filter((o) => o.active).map((o) => ({ id: o.id, name: o.name })),
    ...data.vendors.filter((v) => v.active).map((v) => ({ id: v.id, name: v.name })),
  ];
}

export function driverCustody(driverId: string, input: any) {
  const d = getDriverByLogin(driverId);
  if (!d) fail('Driver not found', 404);
  if (!/SPARE\s*FEEDER/i.test(String(d!.designation || ''))) fail('Only a spare feeder can record lorry moves', 403);
  return recordCustody({ plate: input?.plate, action: input?.action, location: input?.location, note: input?.note }, { username: `driver:${d!.loginId}`, name: d!.name });
}

/** Where every lorry is now (its last move), for lorries that are away */
export function whereIsEveryLorry() {
  load();
  const last = new Map<string, CustodyEvent>();
  for (const e of data.custody) last.set(e.plate, e);
  return [...last.values()].filter((e) => !(e.action === 'dropoff' && e.location === 'HQ'));
}

// ---------------------------------------------------------------- schedules and due list

function scheduleOf(plate: string): VehicleSchedule {
  let s = data.schedules.find((x) => x.plate === plate);
  if (!s) { s = { plate, nextServiceKm: null, nextServiceDate: '', puspakomDue: '' }; data.schedules.push(s); }
  return s;
}

export function setSchedule(plateIn: string, input: any, actor: Actor) {
  load();
  const plate = plateKey(plateIn);
  vehicleInfo(plate);
  const s = scheduleOf(plate);
  if (input.nextServiceKm !== undefined) s.nextServiceKm = input.nextServiceKm === null || input.nextServiceKm === '' ? null : Math.max(0, Math.round(Number(input.nextServiceKm) || 0));
  if (input.nextServiceDate !== undefined) s.nextServiceDate = /^\d{4}-\d{2}-\d{2}$/.test(input.nextServiceDate) ? input.nextServiceDate : '';
  if (input.puspakomDue !== undefined) s.puspakomDue = /^\d{4}-\d{2}-\d{2}$/.test(input.puspakomDue) ? input.puspakomDue : '';
  save();
  audit('MAINT_SCHEDULE', `Due dates for ${plate}: service ${s.nextServiceDate || '-'} / ${s.nextServiceKm ?? '-'} km, Puspakom ${s.puspakomDue || '-'}`, actor);
  return s;
}

export function dueList(viewer: string): (DueItem & { depot: string; openJob: string })[] {
  load();
  const scope = depotsOf(viewer);
  const out: (DueItem & { depot: string; openJob: string })[] = [];
  for (const s of data.schedules) {
    const v = getVehicleByPlate(s.plate);
    const depot = String(v?.branch || '').toUpperCase();
    if (!v || !canSeeDepot(scope, depot)) continue;
    for (const d of dueFor(s, latestOdometer(s.plate), today(), data.settings)) {
      const open = data.jobs.find((j) => j.plate === s.plate && OPEN_JOB_STATUSES.includes(j.status) && (d.kind === 'puspakom' ? j.category === 'puspakom' : j.category === 'scheduled'));
      out.push({ ...d, depot, openJob: open?.no || '' });
    }
  }
  return out.sort((a, b) => Number(b.overdue) - Number(a.overdue) || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999));
}

// ---------------------------------------------------------------- history and reports

export function vehicleHistory(plateIn: string, viewer: string) {
  load();
  const plate = plateKey(plateIn);
  const { v, depot, region, route } = vehicleInfo(plate);
  if (!canSeeDepot(depotsOf(viewer), depot)) fail('This lorry belongs to a depot you are not assigned to', 403);
  const inspections = getInspections({ vehicleNo: plate }).slice(0, 400).map((i) => ({
    id: i.id, at: i.timestamp, driver: i.driverName, result: i.overallResult, odometer: Number(i.odometer) || null, defects: i.defectCount, summary: i.defectSummary || '',
  }));
  const jobs = data.jobs.filter((j) => j.plate === plate).map(withExtras);
  const issues = data.issues.filter((i) => i.plate === plate);
  const moves = data.custody.filter((c) => c.plate === plate).slice().reverse();
  const totals = { parts: 0, labour: 0, vendor: 0, other: 0, total: 0 };
  const byCategory: Record<string, number> = {};
  for (const j of jobs) {
    if (j.status !== 'completed') continue;
    const c = j.cost;
    for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] = Math.round((totals[k] + c[k]) * 100) / 100;
    for (const p of j.parts) {
      const cat = partOf(p.partId)?.category || 'Other';
      byCategory[cat] = Math.round(((byCategory[cat] || 0) + p.qty * p.unitCost) * 100) / 100;
    }
  }
  // Days off the road: from check-in to completion of each job
  const downtimeDays = jobs.filter((j) => j.checkedInAt).reduce((n, j) => n + Math.max(0, daysBetween(j.checkedInAt!.slice(0, 10), (j.completedAt || nowIso()).slice(0, 10))), 0);
  const odometer = inspections.filter((i) => i.odometer).map((i) => ({ at: i.at.slice(0, 10), km: i.odometer! })).reverse();
  const schedule = data.schedules.find((s) => s.plate === plate) || null;
  const tyres = jobs.filter((j) => j.steps.some((s) => (s.checked || []).includes('Tyres changed')) || j.parts.some((p) => (partOf(p.partId)?.category || '') === 'Tyre'))
    .map((j) => ({ jobNo: j.no, at: j.completedAt || j.createdAt, parts: j.parts.filter((p) => partOf(p.partId)?.category === 'Tyre').map((p) => `${p.qty} ${p.name}`).join(', '), vendor: j.costs.filter((c) => c.kind === 'vendor').map((c) => c.description).join(', ') }));
  return {
    vehicle: { plate, model: v.model, brand: v.brand, depot, region, route, category: v.truckCategory, status: isHeld(plate) ? 'In maintenance' : v.currentStatus, odometer: latestOdometer(plate) },
    schedule, due: schedule ? dueFor(schedule, latestOdometer(plate), today(), data.settings) : [],
    totals, byCategory, downtimeDays, jobs, issues, inspections, moves, odometer, tyres,
  };
}

export function costReport(viewer: string, from: string, to: string) {
  load();
  const scope = depotsOf(viewer);
  const jobs = data.jobs.filter((j) => j.status === 'completed' && canSeeDepot(scope, j.depot) && (!from || (j.completedAt || '') >= from) && (!to || (j.completedAt || '').slice(0, 10) <= to));
  const byVehicle = new Map<string, { plate: string; depot: string; region: string; jobs: number; total: number; parts: number; labour: number; vendor: number; downtimeDays: number }>();
  const byDepot = new Map<string, { depot: string; region: string; jobs: number; total: number }>();
  const byType = new Map<string, { type: string; jobs: number; total: number }>();
  for (const j of jobs) {
    const c = jobCost(j);
    const days = j.checkedInAt ? Math.max(0, daysBetween(j.checkedInAt.slice(0, 10), (j.completedAt || '').slice(0, 10))) : 0;
    const v = byVehicle.get(j.plate) || { plate: j.plate, depot: j.depot, region: j.region, jobs: 0, total: 0, parts: 0, labour: 0, vendor: 0, downtimeDays: 0 };
    v.jobs++; v.total += c.total; v.parts += c.parts; v.labour += c.labour; v.vendor += c.vendor; v.downtimeDays += days;
    byVehicle.set(j.plate, v);
    const d = byDepot.get(j.depot) || { depot: j.depot, region: j.region, jobs: 0, total: 0 };
    d.jobs++; d.total += c.total; byDepot.set(j.depot, d);
    const t = byType.get(j.jobTypeName) || { type: j.jobTypeName, jobs: 0, total: 0 };
    t.jobs++; t.total += c.total; byType.set(j.jobTypeName, t);
  }
  const r2 = <T extends Record<string, any>>(o: T) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v])) as T;
  return {
    jobs: jobs.length,
    total: Math.round(jobs.reduce((n, j) => n + jobCost(j).total, 0) * 100) / 100,
    byVehicle: [...byVehicle.values()].map(r2).sort((a, b) => b.total - a.total),
    byDepot: [...byDepot.values()].map(r2).sort((a, b) => b.total - a.total),
    byType: [...byType.values()].map(r2).sort((a, b) => b.total - a.total),
    // The same defect coming back on a lorry
    repeatIssues: repeatIssues(scope),
  };
}

function repeatIssues(scope: string[] | 'ALL') {
  const count = new Map<string, { plate: string; item: string; times: number; last: string }>();
  for (const i of data.issues) {
    if (!canSeeDepot(scope, i.depot)) continue;
    const k = `${i.plate}|${i.item}`;
    const c = count.get(k) || { plate: i.plate, item: i.item, times: 0, last: '' };
    c.times++;
    if (i.reportedAt > c.last) c.last = i.reportedAt;
    count.set(k, c);
  }
  return [...count.values()].filter((c) => c.times >= 2).sort((a, b) => b.times - a.times).slice(0, 100);
}

/** Lorries for the job form: plate, depot, model (only depots the viewer may see) */
export function lorries(viewer: string) {
  const scope = depotsOf(viewer);
  return getVehicles().filter((v) => canSeeDepot(scope, String(v.branch || ''))).map((v) => ({ plate: v.vehicleNo, depot: v.branch, model: v.model, route: v.assignedRoute || v.area, held: isHeld(v.vehicleNo) }));
}

export function overview(viewer: string) {
  load();
  const scope = depotsOf(viewer);
  const jobs = data.jobs.filter((j) => canSeeDepot(scope, j.depot));
  const count = (s: string) => jobs.filter((j) => j.status === s).length;
  return {
    openIssues: data.issues.filter((i) => i.status === 'open' && canSeeDepot(scope, i.depot)).length,
    pendingApproval: count('pending_approval'),
    toBook: count('approved'),
    booked: count('booked'),
    inProgress: count('in_progress'),
    lowStock: inventory().filter((r) => r.low).length,
    due: dueList(viewer).length,
  };
}

// ---------------------------------------------------------------- preview demo data

function seedPreview() {
  data.approverRoles.forEach((r) => { if (!r.members.includes('steve')) r.members.push('steve'); });
  const t = new Date().toISOString();
  for (const p of data.parts) {
    data.movements.push({ id: rid('MV'), at: t, by: 'seed', partId: p.id, outletId: 'CENTRAL', qty: p.unit === 'L' ? 200 : 30, kind: 'opening', unitCost: p.unit === 'L' ? 18 : 25, ref: 'Demo' });
    p.unitCost = p.unit === 'L' ? 18 : 25;
  }
  seedPreviewDefects();
}

/**
 * Preview only: 12 made-up failed driver inspections (15 failed checkpoints, 3 lorries with two),
 * turned into defects the same way a real inspection is. Each defect links to its inspection in
 * Inspection Audit, with a placeholder photo marked DEMO.
 */
const DEMO_FAILS: { lorry: number; cp: string; title: string; category: string; note: string; tags: string[] }[] = [
  { lorry: 0, cp: 'lights_indicators', title: 'Lights & Indicators', category: 'Lights', note: 'Left head lamp not working', tags: ['Not working'] },
  { lorry: 0, cp: 'brake_system', title: 'Brake System & Fluid', category: 'Brakes', note: 'Brake pedal soft, need to press deep', tags: ['Soft pedal'] },
  { lorry: 1, cp: 'tires_wheels', title: 'Tires & Wheels', category: 'Tyres', note: 'Front right tyre tread low, wire showing', tags: ['Worn'] },
  { lorry: 2, cp: 'lights_indicators', title: 'Lights & Indicators', category: 'Lights', note: 'Rear left signal lamp blinking fast', tags: ['Not working'] },
  { lorry: 2, cp: 'body_passenger_doors', title: 'Cargo & Body', category: 'Body', note: 'Right side mirror glass cracked', tags: ['Cracked'] },
  { lorry: 3, cp: 'fluids_powertrain', title: 'Engine Oil & Powertrain', category: 'Engine', note: 'Oil level below minimum on dipstick', tags: ['Low'] },
  { lorry: 4, cp: 'dashboard_warnings', title: 'Dashboard & Meter', category: 'Dashboard', note: 'Engine warning light stays on after start', tags: ['Warning light'] },
  { lorry: 5, cp: 'steering_handling', title: 'Steering & Handling', category: 'Steering', note: 'Steering pulls to the left at speed', tags: ['Pulling'] },
  { lorry: 6, cp: 'emergency_equipment', title: 'Emergency Equipment (APAD)', category: 'Safety', note: 'Fire extinguisher gauge in the red', tags: ['Expired'] },
  { lorry: 7, cp: 'radiator_coolant', title: 'Radiator & Coolant', category: 'Engine', note: 'Coolant leaking under the lorry, small puddle', tags: ['Leak'] },
  { lorry: 7, cp: 'lights_indicators', title: 'Lights & Indicators', category: 'Lights', note: 'Both brake lamps dim', tags: ['Dim'] },
  { lorry: 8, cp: 'body_passenger_doors', title: 'Cargo & Body', category: 'Body', note: 'Rear box door lock hard to close', tags: ['Damaged'] },
  { lorry: 9, cp: 'emergency_equipment', title: 'Emergency Equipment (APAD)', category: 'Safety', note: 'Safety triangle missing', tags: ['Missing'] },
  { lorry: 10, cp: 'diesel_fuel_cap', title: 'Diesel Fuel Cap & Tank', category: 'Fuel', note: 'Fuel cap does not lock', tags: ['Damaged'] },
  { lorry: 11, cp: 'tires_wheels', title: 'Tires & Wheels', category: 'Tyres', note: 'Rear left outer tyre has a bulge on the side wall', tags: ['Bulge'] },
];
const DEMO_CHECKPOINTS: [string, number, string][] = [
  ['tires_wheels', 1, 'Tires & Wheels'], ['brake_system', 2, 'Brake System & Fluid'], ['lights_indicators', 3, 'Lights & Indicators'],
  ['steering_handling', 4, 'Steering & Handling'], ['radiator_coolant', 5, 'Radiator & Coolant'], ['dashboard_warnings', 6, 'Dashboard & Meter'],
  ['emergency_equipment', 7, 'Emergency Equipment (APAD)'], ['body_passenger_doors', 8, 'Cargo & Body'], ['diesel_fuel_cap', 9, 'Diesel Fuel Cap & Tank'],
  ['fluids_powertrain', 10, 'Engine Oil & Powertrain'],
];

const xmlText = (t: string) => t.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]!));

/** A grey placeholder picture with the plate and the driver's note, clearly marked DEMO */
function demoPhoto(file: string, plate: string, title: string, note: string): string {
  const dir = path.join(UPLOADS_DIR, 'demo');
  fs.mkdirSync(dir, { recursive: true });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
<rect width="800" height="600" fill="#334155"/><rect x="20" y="20" width="760" height="560" fill="none" stroke="#94a3b8" stroke-width="4" stroke-dasharray="16 10"/>
<text x="400" y="200" fill="#fbbf24" font-family="Arial" font-size="56" font-weight="bold" text-anchor="middle">DEMO PHOTO</text>
<text x="400" y="290" fill="#ffffff" font-family="Arial" font-size="44" font-weight="bold" text-anchor="middle">${xmlText(plate)}</text>
<text x="400" y="360" fill="#e2e8f0" font-family="Arial" font-size="32" text-anchor="middle">${xmlText(title)}</text>
<text x="400" y="420" fill="#cbd5e1" font-family="Arial" font-size="24" text-anchor="middle">${xmlText(note.slice(0, 60))}</text>
</svg>`;
  fs.writeFileSync(path.join(dir, file), svg);
  return `/uploads/demo/${file}`;
}

function seedPreviewDefects() {
  const vehicles = getVehicles();
  if (vehicles.length === 0) return;
  const lorries = [...new Set(DEMO_FAILS.map((f) => f.lorry))];
  const now = Date.now();
  const records: InspectionRecord[] = [];
  lorries.forEach((n, k) => {
    const v = vehicles[n % vehicles.length];
    const plate = plateKey(v.vehicleNo);
    // Made-up drivers only: never a real person's name, even in the preview
    const letter = String.fromCharCode(65 + k);
    // Spread over the last 3 days, never today (so today's checks still work as normal)
    const when = new Date(now - (24 + (lorries.length - k) * 4) * 3600_000);
    const ymd = when.toISOString().slice(0, 10).replace(/-/g, '');
    const id = `INSP-${ymd}-9${String(k + 1).padStart(3, '0')}`;
    const fails = DEMO_FAILS.filter((f) => f.lorry === n);
    const photos: InspectionRecord['photos'] = [];
    const items = DEMO_CHECKPOINTS.map(([cp, code, title]) => {
      const f = fails.find((x) => x.cp === cp);
      if (!f) return { id: cp, code, category: title, title, subtext: '', status: 'Pass' as const };
      const url = demoPhoto(`${id}_${cp}.svg`, plate, title, f.note);
      photos.push({ url, itemId: cp, itemTitle: title, isDefect: true, caption: f.note, timestamp: when.toISOString() });
      return { id: cp, code, category: f.category, title, subtext: '', status: 'Fail' as const, defectNote: f.note, defectTags: f.tags, photos: [url] };
    });
    records.push({
      id, timestamp: when.toISOString(),
      formattedDate: new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(when),
      driverId: `DEMO${String(k + 1).padStart(2, '0')}`, driverName: `Demo Driver ${letter}`,
      driverDesignation: 'FEEDER', driverDepot: String(v.branch || ''),
      vehicleNo: v.vehicleNo, vehicleBrand: v.brand || '', vehicleModel: v.model || '', vehicleBranch: String(v.branch || ''),
      route: v.assignedRoute || '', odometer: 120000 + k * 7311, fuelLevel: 60, healthDeclaration: true,
      overallResult: 'Fail', items, defectCount: fails.length, defectSummary: fails.map((f) => `${f.title}: ${f.note}`).join('; '),
      primaryPhotoUrl: photos[0]?.url, photoCount: photos.length, photos,
    } as InspectionRecord);
  });
  insertDemoInspections(records);
  for (const r of records) issuesFromInspection(r);
}

/** For the routes: the current date in Malaysia */
export const maintenanceToday = today;
export { addDaysStr };
