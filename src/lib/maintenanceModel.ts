/**
 * Maintenance: work orders, service outlets, vendors, approvals, inventory.
 * Shared by the server and the admin portal. Pure functions only (no I/O), so they are tested
 * directly and both sides agree on the rules.
 */

// ---------------------------------------------------------------- setup (all editable)

export const JOB_CATEGORIES = ['scheduled', 'preventive', 'repair', 'puspakom', 'other'] as const;
export type JobCategory = (typeof JOB_CATEGORIES)[number];
export const JOB_CATEGORY_LABELS: Record<JobCategory, string> = {
  scheduled: 'Scheduled maintenance',
  preventive: 'Preventive',
  repair: 'Repair',
  puspakom: 'Pre-Puspakom',
  other: 'Other',
};

export const STEP_KINDS = ['inhouse', 'vendor', 'move', 'approval', 'checklist'] as const;
export type StepKind = (typeof STEP_KINDS)[number];
export const STEP_KIND_LABELS: Record<StepKind, string> = {
  inhouse: 'Work by our technician',
  vendor: 'Done by a vendor',
  move: 'Lorry moves',
  approval: 'Sign-off',
  checklist: 'Checklist',
};

/** What happens when a step's result is Fail */
export const ON_FAIL = ['restart', 'stay', 'continue'] as const;
export type OnFail = (typeof ON_FAIL)[number];
export const ON_FAIL_LABELS: Record<OnFail, string> = {
  restart: 'Fix, then start again from step 1',
  stay: 'Fix, then do this step again',
  continue: 'Note it and carry on',
};

export interface StepDef {
  id: string;
  name: string;
  kind: StepKind;
  /** Vendor doing the step (kind 'vendor'), or where the lorry goes (kind 'move') */
  vendorId?: string;
  /** Where the lorry goes when it is not a vendor: an outlet id, or 'HQ' */
  destination?: string;
  /** Approver roles that must ALL sign (kind 'approval') */
  approverRoles?: string[];
  /** The step has a Pass / Fail result */
  hasResult?: boolean;
  onFail?: OnFail;
  /** Items to tick (kind 'checklist') */
  checklist?: string[];
  /** Ticked by default, e.g. "Wheel alignment" */
  defaultChecked?: string[];
  /** Short help shown to the person doing the step */
  hint?: string;
}

export interface JobType {
  id: string;
  name: string;
  category: JobCategory;
  /** Approver roles that must ALL approve before the job can be booked. Empty = no approval. */
  approvalRoles: string[];
  /** Outlet time the job takes, for booking */
  defaultMinutes: number;
  steps: StepDef[];
  /** Sets the next service due (KM / date) when completed */
  setsNextService?: boolean;
  /** Sets the next Puspakom due date when completed */
  setsPuspakom?: boolean;
  active: boolean;
}

export interface Outlet {
  id: string;
  name: string;
  regionId: string;
  address?: string;
  /** Lorries that can be worked on at the same time */
  bays: number;
  open: string; // HH:MM
  close: string; // HH:MM
  breakStart?: string;
  breakEnd?: string;
  slotMinutes: number;
  /** 0 = Sunday ... 6 = Saturday */
  closedWeekdays: number[];
  /** Dates (YYYY-MM-DD) the outlet is closed, e.g. public holidays */
  closedDates: string[];
  active: boolean;
}

export const VENDOR_KINDS = ['inspection', 'workshop', 'tyre', 'authority', 'supplier', 'other'] as const;
export type VendorKind = (typeof VENDOR_KINDS)[number];
export interface Vendor {
  id: string;
  name: string;
  kind: VendorKind;
  contact?: string;
  phone?: string;
  email?: string;
  address?: string;
  active: boolean;
}

export interface ApproverRole {
  id: string;
  name: string;
  /** Staff usernames who sign for this role */
  members: string[];
  /** Someone else signs for this role between two dates (both included) */
  delegate?: { username: string; from: string; to: string } | null;
}

export interface Part {
  id: string;
  code: string;
  name: string;
  category: string;
  unit: string; // L, pcs, set
  unitCost: number;
  /** Warn when stock at an outlet falls below this */
  minStock: number;
  active: boolean;
}

export interface MaintenanceSettings {
  puspakomIntervalMonths: number;
  puspakomRemindDays: number;
  serviceIntervalKm: number;
  serviceIntervalMonths: number;
  serviceRemindKm: number;
  serviceRemindDays: number;
  /** Approvers can be notified by email */
  emailApprovers: boolean;
  /** A breakdown may start before approval; the approval is still required to close it */
  allowEmergencyStart: boolean;
}

export interface MaintenanceSetup {
  outlets: Outlet[];
  vendors: Vendor[];
  jobTypes: JobType[];
  approverRoles: ApproverRole[];
  parts: Part[];
  partCategories: string[];
  settings: MaintenanceSettings;
}

// ---------------------------------------------------------------- records

export type IssueStatus = 'open' | 'in_job' | 'no_repair' | 'resolved';
export interface Issue {
  id: string;
  plate: string;
  depot: string;
  region: string;
  source: 'inspection' | 'manual';
  inspectionId?: string;
  itemId?: string;
  item: string;
  category?: string;
  note: string;
  tags: string[];
  photos: string[];
  reportedBy: string;
  reportedAt: string;
  status: IssueStatus;
  jobId?: string;
  resolution?: string;
  resolvedBy?: string;
  resolvedAt?: string;
}

export const JOB_STATUSES = ['pending_approval', 'approved', 'booked', 'in_progress', 'completed', 'rejected', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];
export const JOB_STATUS_LABELS: Record<JobStatus, string> = {
  pending_approval: 'Waiting for approval',
  approved: 'Approved, not booked',
  booked: 'Booked',
  in_progress: 'In progress',
  completed: 'Completed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
};
export const OPEN_JOB_STATUSES: JobStatus[] = ['pending_approval', 'approved', 'booked', 'in_progress'];

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface Signature {
  role: string;
  by: string;
  byName: string;
  at: string;
  decision: 'approved' | 'rejected';
  note?: string;
  /** Signed as the role's delegate */
  delegate?: boolean;
}

export interface Attachment {
  url: string;
  name: string;
  kind: 'photo' | 'quotation' | 'report' | 'invoice' | 'other';
  at: string;
  by: string;
}

export type StepStatus = 'waiting' | 'active' | 'done' | 'skipped';
export interface StepRun extends StepDef {
  status: StepStatus;
  result?: 'Pass' | 'Fail';
  notes?: string;
  checked?: string[];
  signatures: Signature[];
  attachments: Attachment[];
  startedAt?: string;
  doneAt?: string;
  doneBy?: string;
  /** How many times this step was done (a Fail that restarts counts again) */
  rounds: number;
}

export interface PartLine {
  id: string;
  partId: string;
  code: string;
  name: string;
  unit: string;
  qty: number;
  unitCost: number;
  outletId: string;
  remarks?: string;
  by: string;
  at: string;
}
export interface CostLine {
  id: string;
  kind: 'labour' | 'vendor' | 'other';
  vendorId?: string;
  description: string;
  amount: number;
  by: string;
  at: string;
}

export interface JobEvent { at: string; by: string; action: string; detail?: string }

export interface Job {
  id: string;
  no: string;
  plate: string;
  depot: string;
  region: string;
  route: string;
  model: string;
  odometerKm: number | null;
  jobTypeId: string;
  jobTypeName: string;
  category: JobCategory;
  priority: Priority;
  problem: string;
  issueIds: string[];
  outletId: string;
  booking: { start: string; end: string } | null;
  status: JobStatus;
  emergency: boolean;
  approvalRoles: string[];
  approvals: Signature[];
  steps: StepRun[];
  technician: string;
  diagnosis: string;
  workPerformed: string;
  workshopRequired: boolean;
  workshopDetails: string;
  parts: PartLine[];
  costs: CostLine[];
  attachments: Attachment[];
  nextServiceDate: string;
  nextServiceKm: number | null;
  nextPuspakomDate: string;
  requestedBy: string;
  requestedByName: string;
  createdAt: string;
  checkedInAt?: string;
  completedAt?: string;
  /** The lorry left maintenance (completed, or cancelled after check-in): today's earlier inspection no longer counts */
  releasedAt?: string;
  closedReason?: string;
  events: JobEvent[];
}

export const MOVEMENT_KINDS = ['opening', 'in', 'issue', 'return', 'transfer_out', 'transfer_in', 'adjust'] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];
export const MOVEMENT_LABELS: Record<MovementKind, string> = {
  opening: 'Opening stock',
  in: 'Stock in',
  issue: 'Used on job',
  return: 'Returned from job',
  transfer_out: 'Transfer out',
  transfer_in: 'Transfer in',
  adjust: 'Stock-take adjustment',
};
export interface StockMovement {
  id: string;
  at: string;
  by: string;
  partId: string;
  outletId: string;
  /** + into stock, - out of stock */
  qty: number;
  kind: MovementKind;
  unitCost: number;
  jobId?: string;
  vendorId?: string;
  ref?: string;
  note?: string;
}

export interface CustodyEvent {
  id: string;
  plate: string;
  at: string;
  by: string;
  byName: string;
  action: 'pickup' | 'dropoff';
  /** 'HQ', an outlet id or a vendor id */
  location: string;
  locationName: string;
  jobId?: string;
  note?: string;
}

/** Per lorry: what is due next */
export interface VehicleSchedule {
  plate: string;
  nextServiceKm: number | null;
  nextServiceDate: string;
  puspakomDue: string;
}

export interface MaintenanceData extends MaintenanceSetup {
  issues: Issue[];
  jobs: Job[];
  movements: StockMovement[];
  custody: CustodyEvent[];
  schedules: VehicleSchedule[];
  counters: { job: number; issue: number; seq: number };
}

// ---------------------------------------------------------------- defaults

const step = (id: string, name: string, kind: StepKind, extra: Partial<StepDef> = {}): StepDef => ({ id, name, kind, ...extra });

export const DEFAULT_PUSPAKOM_CHECKLIST = [
  'Head lamps (high / low)', 'Signal lamps', 'Brake lamps', 'Reverse lamp and buzzer', 'Number plate lamp',
  'Horn', 'Wipers and washer', 'Mirrors', 'Windscreen (no crack)', 'Seat belts',
  'Tyres and spare tyre', 'Wheel nuts', 'Exhaust (no smoke, no leak)', 'Oil / fluid leaks', 'Reflective tape and plates',
  'Fire extinguisher', 'Speed limiter sticker', 'Body and chassis (no rust holes)',
];

export function defaultSetup(): MaintenanceSetup {
  return {
    outlets: [{
      id: 'CENTRAL', name: 'Central workshop (HQ)', regionId: 'CENTRAL', address: '', bays: 3,
      open: '08:00', close: '17:00', breakStart: '13:00', breakEnd: '14:00', slotMinutes: 60,
      closedWeekdays: [0], closedDates: [], active: true,
    }],
    vendors: [
      { id: 'SKS', name: 'SKS', kind: 'inspection', active: true },
      { id: 'METROMAX', name: 'Metromax', kind: 'tyre', active: true },
      { id: 'PUSPAKOM', name: 'Puspakom', kind: 'authority', active: true },
    ],
    approverRoles: [
      { id: 'coo', name: 'COO', members: [], delegate: null },
      { id: 'engineer_head', name: 'Engineer Head', members: [], delegate: null },
    ],
    jobTypes: [
      {
        id: 'scheduled', name: 'Scheduled maintenance', category: 'scheduled', approvalRoles: [], defaultMinutes: 120, setsNextService: true, active: true,
        steps: [step('service', 'Service: oil, filters, fluids', 'inhouse', { hint: 'Key in every part and litre used.' })],
      },
      {
        id: 'preventive', name: 'Preventive replacement', category: 'preventive', approvalRoles: ['coo'], defaultMinutes: 240, active: true,
        steps: [step('replace', 'Replace worn parts', 'inhouse', { hint: 'e.g. lower arm, bushes, brake lining.' })],
      },
      {
        id: 'repair', name: 'Repair', category: 'repair', approvalRoles: ['coo'], defaultMinutes: 180, active: true,
        steps: [step('repair', 'Diagnose and repair', 'inhouse')],
      },
      {
        id: 'puspakom', name: 'Pre-Puspakom', category: 'puspakom', approvalRoles: [], defaultMinutes: 120, setsPuspakom: true, active: true,
        steps: [
          step('precheck', 'HQ pre-check list', 'checklist', { checklist: DEFAULT_PUSPAKOM_CHECKLIST, hint: 'Fix the small items we can (bulbs, wipers). Untick nothing you did not check.' }),
          step('sks', 'SKS second check', 'vendor', { vendorId: 'SKS', hasResult: true, onFail: 'restart', hint: 'Upload the SKS report. Fail: fix the items, then start again from step 1.' }),
          step('sks_return', 'SKS sends the lorry back to HQ', 'move', { destination: 'HQ' }),
          step('to_metromax', 'Spare feeder drives to Metromax', 'move', { vendorId: 'METROMAX' }),
          step('metromax_check', 'Metromax tyre check and quote', 'vendor', { vendorId: 'METROMAX', hint: 'Upload the quote. Write which tyres need changing.' }),
          step('signoff', 'Engineer Head and COO sign', 'approval', { approverRoles: ['engineer_head', 'coo'] }),
          step('tyres', 'Tyres and wheel alignment', 'vendor', { vendorId: 'METROMAX', checklist: ['Tyres changed', 'Wheel alignment'], defaultChecked: ['Wheel alignment'], hint: 'Alignment is almost always needed: untick it only with a reason.' }),
          step('back_hq', 'Back to HQ', 'move', { destination: 'HQ' }),
          step('puspakom', 'Puspakom inspection (next day)', 'vendor', { vendorId: 'PUSPAKOM', hasResult: true, onFail: 'stay', hint: 'Fail: fix what Puspakom wrote, then book Puspakom again.' }),
        ],
      },
    ],
    parts: [
      { id: 'P-OIL-ENGINE', code: 'OIL-ENG', name: 'Engine oil', category: 'Oil', unit: 'L', unitCost: 0, minStock: 40, active: true },
      { id: 'P-OIL-GEAR', code: 'OIL-GEAR', name: 'Gearbox oil', category: 'Oil', unit: 'L', unitCost: 0, minStock: 20, active: true },
      { id: 'P-FLT-OIL', code: 'FLT-OIL', name: 'Oil filter', category: 'Filter', unit: 'pcs', unitCost: 0, minStock: 5, active: true },
      { id: 'P-FLT-FUEL', code: 'FLT-FUEL', name: 'Fuel filter', category: 'Filter', unit: 'pcs', unitCost: 0, minStock: 5, active: true },
      { id: 'P-BULB-H4', code: 'BULB-H4', name: 'Head lamp bulb H4', category: 'Bulb', unit: 'pcs', unitCost: 0, minStock: 10, active: true },
    ],
    partCategories: ['Oil', 'Filter', 'Tyre', 'Bulb', 'Battery', 'Brake', 'Suspension', 'Electrical', 'Body', 'Other'],
    settings: {
      puspakomIntervalMonths: 6, puspakomRemindDays: 30,
      serviceIntervalKm: 10000, serviceIntervalMonths: 3, serviceRemindKm: 1000, serviceRemindDays: 14,
      emailApprovers: true, allowEmergencyStart: false,
    },
  };
}

export function emptyData(): MaintenanceData {
  return { ...defaultSetup(), issues: [], jobs: [], movements: [], custody: [], schedules: [], counters: { job: 0, issue: 0, seq: 0 } };
}

// ---------------------------------------------------------------- helpers

export const plateKey = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase();
export const idKey = (v: unknown) => String(v ?? '').trim().toUpperCase().replace(/[^A-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const minutesOf = (hhmm: string) => (TIME_RE.test(hhmm) ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5)) : NaN);
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** YYYY-MM-DD plus n months (day clamped to the month's last day) */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}
export function addDaysStr(date: string, days: number): string {
  const t = new Date(`${date}T00:00:00Z`).getTime() + days * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}
export const daysBetween = (a: string, b: string) => Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86400000);

// ---------------------------------------------------------------- approvals

/** Approver role ids this user may sign for on `date` (members, or the delegate in the window) */
export function rolesOfUser(roles: ApproverRole[], username: string, date: string): { roleId: string; delegate: boolean }[] {
  const u = username.toLowerCase();
  const out: { roleId: string; delegate: boolean }[] = [];
  for (const r of roles) {
    if (r.members.some((m) => m.toLowerCase() === u)) out.push({ roleId: r.id, delegate: false });
    else if (r.delegate && r.delegate.username.toLowerCase() === u && r.delegate.from <= date && date <= r.delegate.to) out.push({ roleId: r.id, delegate: true });
  }
  return out;
}

/** Roles still to approve, given the signatures so far (a rejection stops everything) */
export function missingApprovals(required: string[], signatures: Signature[]): string[] {
  return required.filter((role) => !signatures.some((s) => s.role === role && s.decision === 'approved'));
}
export const isRejected = (signatures: Signature[]) => signatures.some((s) => s.decision === 'rejected');

// ---------------------------------------------------------------- steps

export function startSteps(defs: StepDef[]): StepRun[] {
  return defs.map((d, i) => ({
    ...d,
    status: i === 0 ? 'active' : 'waiting',
    checked: d.defaultChecked ? [...d.defaultChecked] : [],
    signatures: [],
    attachments: [],
    rounds: 0,
  }));
}

export const activeStepIndex = (steps: StepRun[]) => steps.findIndex((s) => s.status === 'active');

/**
 * Finishes the active step and moves on. Fail with onFail 'restart' goes back to step 1,
 * 'stay' keeps the step active for another round. Returns the new steps (input unchanged).
 */
export function finishStep(steps: StepRun[], result: 'Pass' | 'Fail' | undefined, by: string, at: string): StepRun[] {
  const next = steps.map((s) => ({ ...s }));
  const i = activeStepIndex(next);
  if (i < 0) return next;
  const cur = next[i];
  cur.rounds += 1;
  cur.result = cur.hasResult ? result : undefined;
  cur.doneAt = at;
  cur.doneBy = by;
  if (cur.hasResult && result === 'Fail' && cur.onFail === 'restart') {
    // Every step from the first is done again
    for (let k = 0; k < next.length; k++) {
      next[k].status = k === 0 ? 'active' : 'waiting';
      if (k > 0 && k !== i) next[k].signatures = [];
    }
    next[0].startedAt = at;
    return next;
  }
  if (cur.hasResult && result === 'Fail' && cur.onFail === 'stay') {
    cur.status = 'active';
    return next;
  }
  cur.status = 'done';
  if (i + 1 < next.length) {
    next[i + 1].status = 'active';
    next[i + 1].startedAt = at;
  }
  return next;
}

export const allStepsDone = (steps: StepRun[]) => steps.length > 0 && steps.every((s) => s.status === 'done' || s.status === 'skipped');

// ---------------------------------------------------------------- booking

export interface Slot { start: string; end: string; free: number; capacity: number }

/** Is the outlet open on this date (YYYY-MM-DD)? */
export function outletOpenOn(outlet: Outlet, date: string, isHoliday: (d: string) => boolean = () => false): boolean {
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  return outlet.active && !outlet.closedWeekdays.includes(dow) && !outlet.closedDates.includes(date) && !isHoliday(date);
}

/** Booking times are local Malaysia time written as YYYY-MM-DDTHH:MM (no zone) */
export const slotKey = (date: string, minutes: number) => `${date}T${hhmm(minutes)}`;

/**
 * The outlet's slots on a date with how many bays are free. A booking blocks every slot it
 * overlaps. The lunch break has no slots.
 */
export function slotsFor(outlet: Outlet, date: string, bookings: { start: string; end: string }[], isHoliday?: (d: string) => boolean): Slot[] {
  if (!outletOpenOn(outlet, date, isHoliday)) return [];
  const open = minutesOf(outlet.open);
  const close = minutesOf(outlet.close);
  const step = Math.max(15, outlet.slotMinutes || 60);
  const bs = outlet.breakStart ? minutesOf(outlet.breakStart) : NaN;
  const be = outlet.breakEnd ? minutesOf(outlet.breakEnd) : NaN;
  if (!Number.isFinite(open) || !Number.isFinite(close)) return [];
  const slots: Slot[] = [];
  for (let m = open; m + step <= close; m += step) {
    if (Number.isFinite(bs) && Number.isFinite(be) && m < be && m + step > bs) continue;
    const start = slotKey(date, m);
    const end = slotKey(date, m + step);
    const used = bookings.filter((b) => b.start < end && b.end > start).length;
    slots.push({ start, end, capacity: outlet.bays, free: Math.max(0, outlet.bays - used) });
  }
  return slots;
}

/** End time of a booking that starts at `start` and takes `minutes` of open time (skips the break) */
export function bookingEnd(outlet: Outlet, start: string, minutes: number): string {
  const date = start.slice(0, 10);
  let m = minutesOf(start.slice(11, 16));
  let left = Math.max(outlet.slotMinutes || 60, minutes);
  const close = minutesOf(outlet.close);
  const bs = outlet.breakStart ? minutesOf(outlet.breakStart) : NaN;
  const be = outlet.breakEnd ? minutesOf(outlet.breakEnd) : NaN;
  while (left > 0 && m < close) {
    if (Number.isFinite(bs) && Number.isFinite(be) && m >= bs && m < be) { m = be; continue; }
    const limit = Number.isFinite(bs) && m < bs ? Math.min(bs, close) : close;
    const take = Math.min(left, limit - m);
    m += take;
    left -= take;
  }
  return slotKey(date, Math.min(m, close));
}

/** Can a booking from start to end fit (every overlapped slot has a free bay)? */
export function fits(outlet: Outlet, start: string, end: string, bookings: { start: string; end: string }[], isHoliday?: (d: string) => boolean): boolean {
  const slots = slotsFor(outlet, start.slice(0, 10), bookings, isHoliday).filter((s) => s.start < end && s.end > start);
  return slots.length > 0 && slots[0].start <= start && slots.every((s) => s.free > 0);
}

// ---------------------------------------------------------------- stock

export function stockLevels(movements: StockMovement[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const mv of movements) {
    const k = `${mv.outletId}|${mv.partId}`;
    m.set(k, round2((m.get(k) || 0) + mv.qty));
  }
  return m;
}
export const stockOf = (levels: Map<string, number>, outletId: string, partId: string) => levels.get(`${outletId}|${partId}`) || 0;

/** Weighted average cost of what came into stock at the outlet (0 when nothing did) */
export function averageCost(movements: StockMovement[], outletId: string, partId: string, fallback: number): number {
  let qty = 0;
  let value = 0;
  for (const mv of movements) {
    if (mv.outletId !== outletId || mv.partId !== partId || mv.qty <= 0 || !(mv.kind === 'in' || mv.kind === 'opening' || mv.kind === 'transfer_in')) continue;
    qty += mv.qty;
    value += mv.qty * mv.unitCost;
  }
  return qty > 0 ? round2(value / qty) : fallback;
}

// ---------------------------------------------------------------- money

export function jobCost(job: Pick<Job, 'parts' | 'costs'>): { parts: number; labour: number; vendor: number; other: number; total: number } {
  const parts = round2(job.parts.reduce((n, p) => n + p.qty * p.unitCost, 0));
  const sum = (k: CostLine['kind']) => round2(job.costs.filter((c) => c.kind === k).reduce((n, c) => n + c.amount, 0));
  const labour = sum('labour');
  const vendor = sum('vendor');
  const other = sum('other');
  return { parts, labour, vendor, other, total: round2(parts + labour + vendor + other) };
}

// ---------------------------------------------------------------- due

export interface DueItem {
  plate: string;
  kind: 'service' | 'puspakom';
  dueDate: string;
  dueKm: number | null;
  currentKm: number | null;
  daysLeft: number | null;
  kmLeft: number | null;
  overdue: boolean;
}

/** What is due soon (or overdue) for one lorry: service by KM or date (whichever first), Puspakom by date */
export function dueFor(s: VehicleSchedule, currentKm: number | null, today: string, settings: MaintenanceSettings): DueItem[] {
  const out: DueItem[] = [];
  const daysLeft = (d: string) => (d ? daysBetween(today, d) : null);
  const svcDays = daysLeft(s.nextServiceDate);
  const kmLeft = s.nextServiceKm != null && currentKm != null ? s.nextServiceKm - currentKm : null;
  if ((svcDays != null && svcDays <= settings.serviceRemindDays) || (kmLeft != null && kmLeft <= settings.serviceRemindKm)) {
    out.push({ plate: s.plate, kind: 'service', dueDate: s.nextServiceDate, dueKm: s.nextServiceKm, currentKm, daysLeft: svcDays, kmLeft, overdue: (svcDays != null && svcDays < 0) || (kmLeft != null && kmLeft < 0) });
  }
  const pDays = daysLeft(s.puspakomDue);
  if (pDays != null && pDays <= settings.puspakomRemindDays) {
    out.push({ plate: s.plate, kind: 'puspakom', dueDate: s.puspakomDue, dueKm: null, currentKm, daysLeft: pDays, kmLeft: null, overdue: pDays < 0 });
  }
  return out;
}

// ---------------------------------------------------------------- validation of setup edits

const str = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max);
const num = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const strList = (v: unknown, max = 100) => (Array.isArray(v) ? v.map((x) => str(x, 200)).filter(Boolean).slice(0, max) : []);

export function cleanOutlet(input: any): Outlet {
  const name = str(input?.name, 80);
  if (!name) throw new Error('Outlet name is required');
  const open = TIME_RE.test(input?.open) ? input.open : '08:00';
  const close = TIME_RE.test(input?.close) ? input.close : '17:00';
  if (minutesOf(close) <= minutesOf(open)) throw new Error('Closing time must be after opening time');
  const bs = TIME_RE.test(input?.breakStart) ? input.breakStart : '';
  const be = TIME_RE.test(input?.breakEnd) ? input.breakEnd : '';
  return {
    id: idKey(input?.id || name),
    name,
    regionId: str(input?.regionId, 40).toUpperCase(),
    address: str(input?.address, 300),
    bays: Math.round(num(input?.bays, 1, 50, 1)),
    open, close,
    breakStart: bs && be && minutesOf(be) > minutesOf(bs) ? bs : '',
    breakEnd: bs && be && minutesOf(be) > minutesOf(bs) ? be : '',
    slotMinutes: [15, 30, 60, 90, 120].includes(Number(input?.slotMinutes)) ? Number(input.slotMinutes) : 60,
    closedWeekdays: Array.isArray(input?.closedWeekdays) ? [...new Set(input.closedWeekdays.map(Number).filter((d: number) => d >= 0 && d <= 6))] as number[] : [0],
    closedDates: strList(input?.closedDates, 400).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
    active: input?.active !== false,
  };
}

export function cleanVendor(input: any): Vendor {
  const name = str(input?.name, 80);
  if (!name) throw new Error('Vendor name is required');
  return {
    id: idKey(input?.id || name),
    name,
    kind: (VENDOR_KINDS as readonly string[]).includes(input?.kind) ? input.kind : 'other',
    contact: str(input?.contact, 80), phone: str(input?.phone, 40), email: str(input?.email, 120), address: str(input?.address, 300),
    active: input?.active !== false,
  };
}

export function cleanApproverRole(input: any): ApproverRole {
  const name = str(input?.name, 60);
  if (!name) throw new Error('Role name is required');
  const d = input?.delegate;
  const delegate = d && str(d.username) && /^\d{4}-\d{2}-\d{2}$/.test(d.from) && /^\d{4}-\d{2}-\d{2}$/.test(d.to) && d.from <= d.to
    ? { username: str(d.username, 60), from: d.from, to: d.to } : null;
  return { id: idKey(input?.id || name).toLowerCase(), name, members: strList(input?.members, 50), delegate };
}

export function cleanStep(input: any, i: number): StepDef {
  const name = str(input?.name, 100);
  if (!name) throw new Error(`Step ${i + 1} needs a name`);
  const kind: StepKind = (STEP_KINDS as readonly string[]).includes(input?.kind) ? input.kind : 'inhouse';
  const s: StepDef = { id: idKey(input?.id || `${name}_${i}`).toLowerCase() || `step_${i}`, name, kind };
  if (input?.vendorId) s.vendorId = idKey(input.vendorId);
  if (input?.destination) s.destination = str(input.destination, 40).toUpperCase();
  if (kind === 'approval') {
    s.approverRoles = strList(input?.approverRoles, 10);
    if (s.approverRoles.length === 0) throw new Error(`Step "${name}" is a sign-off: choose who signs`);
  }
  if (input?.hasResult) {
    s.hasResult = true;
    s.onFail = (ON_FAIL as readonly string[]).includes(input?.onFail) ? input.onFail : 'stay';
  }
  const cl = strList(input?.checklist, 80);
  if (cl.length) s.checklist = cl;
  const dc = strList(input?.defaultChecked, 80).filter((c) => cl.includes(c));
  if (dc.length) s.defaultChecked = dc;
  const hint = str(input?.hint, 300);
  if (hint) s.hint = hint;
  return s;
}

export function cleanJobType(input: any): JobType {
  const name = str(input?.name, 80);
  if (!name) throw new Error('Job type name is required');
  const steps = (Array.isArray(input?.steps) ? input.steps : []).slice(0, 30).map(cleanStep);
  if (steps.length === 0) throw new Error('A job type needs at least one step');
  const ids = new Set<string>();
  for (const s of steps) {
    while (ids.has(s.id)) s.id = `${s.id}_2`;
    ids.add(s.id);
  }
  return {
    id: idKey(input?.id || name).toLowerCase(),
    name,
    category: (JOB_CATEGORIES as readonly string[]).includes(input?.category) ? input.category : 'other',
    approvalRoles: strList(input?.approvalRoles, 10),
    defaultMinutes: Math.round(num(input?.defaultMinutes, 15, 60 * 24 * 5, 120)),
    steps,
    setsNextService: Boolean(input?.setsNextService),
    setsPuspakom: Boolean(input?.setsPuspakom),
    active: input?.active !== false,
  };
}

export function cleanPart(input: any): Part {
  const name = str(input?.name, 120);
  const code = str(input?.code, 40).toUpperCase();
  if (!name) throw new Error('Part name is required');
  if (!code) throw new Error('Part code is required');
  return {
    id: str(input?.id, 60) || `P-${idKey(code)}`,
    code, name,
    category: str(input?.category, 40) || 'Other',
    unit: str(input?.unit, 12) || 'pcs',
    unitCost: round2(num(input?.unitCost, 0, 1e7, 0)),
    minStock: num(input?.minStock, 0, 1e6, 0),
    active: input?.active !== false,
  };
}

export function cleanSettings(input: any, current: MaintenanceSettings): MaintenanceSettings {
  return {
    puspakomIntervalMonths: Math.round(num(input?.puspakomIntervalMonths, 1, 36, current.puspakomIntervalMonths)),
    puspakomRemindDays: Math.round(num(input?.puspakomRemindDays, 0, 180, current.puspakomRemindDays)),
    serviceIntervalKm: Math.round(num(input?.serviceIntervalKm, 0, 200000, current.serviceIntervalKm)),
    serviceIntervalMonths: Math.round(num(input?.serviceIntervalMonths, 0, 36, current.serviceIntervalMonths)),
    serviceRemindKm: Math.round(num(input?.serviceRemindKm, 0, 50000, current.serviceRemindKm)),
    serviceRemindDays: Math.round(num(input?.serviceRemindDays, 0, 180, current.serviceRemindDays)),
    emailApprovers: input?.emailApprovers === undefined ? current.emailApprovers : Boolean(input.emailApprovers),
    allowEmergencyStart: input?.allowEmergencyStart === undefined ? current.allowEmergencyStart : Boolean(input.allowEmergencyStart),
  };
}
