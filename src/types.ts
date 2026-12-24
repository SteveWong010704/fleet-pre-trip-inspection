export type VehicleStatus = 'Ready' | 'Pending Inspection' | 'Grounded';

export type TruckCategory = 'Feeder' | 'Small Truck';

export interface Vehicle {
  no: number;
  vehicleNo: string; // License Plate
  qrToken?: string; // Static randomized secret token for anti-guessing/anti-spoofing QR validation
  cardNo: string;
  pinNo: string;
  litre: number | string;
  limitRm: number | string;
  area: string;
  branch: string; // Depot code (e.g., KL, KJ, GB, NL, BL, etc.)
  region?: string; // Regional territory (e.g., NORTHERN, CENTRAL, EAST, SOUTH)
  costCenter: string;
  brand: string;
  logoDate?: string;
  advertisement?: string;
  yearOfMade: string | number;
  model: string;
  engineNo: string;
  chassisNo: string;
  registrationDate: string;
  truckCategory: TruckCategory; // 'Feeder' (Big Truck / APAD) or 'Small Truck' (Local)
  tonnage?: number | string;
  capacity: number | string;
  permit: string;
  tyreSize: string;
  batteryType: string;
  ages?: string | number;
  currentStatus: VehicleStatus;
  lastInspectionDate?: string;
  lastInspectionCode?: string;
  lastDriverName?: string;
  currentOdometer?: number;
  assignedRoute?: string;
}

export interface Driver {
  no: number;
  employeeId: string; // e.g. SF9001
  loginId: string;    // e.g. 9001
  password: string;
  name: string;
  designation: string; // SALESMAN, FEEDER, SPV ... (DRIVER_DESIGNATIONS)
  depot: string;      // BL, KL, KJ, etc.
  depotName?: string; // BALAKONG, KUALA LUMPUR, etc.
  depots?: string;    // Senior / Executive SPV only: every depot covered ('BL,KL'), the first one equals `depot`
  licenseType: string; // GDL Heavy, Class E, Class D, etc.
  phone: string;
  dateCreated: string;
  status: 'A' | 'I';  // Active, Inactive
  avatarUrl?: string;
  failedAttempts?: number;
  lockedUntil?: string | null;
}

/**
 * Checks if a driver holds a supervisor designation (SPV / SUPERVISOR)
 */
export function isSupervisor(designation?: string | null): boolean {
  if (!designation) return false;
  const d = String(designation).trim().toUpperCase();
  return d === 'SPV' || d.includes('SUPERVISOR') || d.includes('SPV');
}

export interface AdminUser {
  username: string; // e.g. steve, admin, etc.
  name: string;
  role: string;
  assignedDepot?: string; // 'ALL' or specific depot code
  permissions?: string[]; // Allowed tab/feature IDs
}

export interface RbacFeature {
  id: string;
  label: string;
  category: 'Analytics' | 'Fleet & Assets' | 'Operations' | 'Audits & Security' | 'Checklist CMS' | 'Maintenance' | 'System';
  description: string;
}

export const ADMIN_FEATURES: RbacFeature[] = [
  { id: 'analytics', label: 'Executive Analytics', category: 'Analytics', description: 'Statutory compliance KPI overview, failure hotspots, and executive audit summaries' },
  { id: 'fleet', label: 'Vehicles Catalog', category: 'Fleet & Assets', description: 'Fleet roadworthiness status, chassis, registration, and depot assignment' },
  { id: 'drivers', label: 'Drivers & Accounts', category: 'Operations', description: 'Driver directory, PIN resets, SPV multi-trip designations, and accounts' },
  { id: 'tracking', label: 'GPS Tracking (View)', category: 'Fleet & Assets', description: 'Live map, trips and playback, mileage, idling, speeding, harsh driving, alarms and tracking reports of the trucks in the user\'s depot(s)' },
  { id: 'tracking_setup', label: 'GPS Tracking (Setup)', category: 'Fleet & Assets', description: 'Places / geofences (depots, HQ, Puspakom, workshops, outlets), speed limit and fuel rates (needs View)' },
  { id: 'truck_status', label: 'Truck Status (Puspakom / Workshop / HQ)', category: 'Operations', description: 'Mark trucks that are at Puspakom, in the workshop or parked in HQ, so they are left out of the completion rate and the reports' },
  { id: 'operations', label: 'Manage Route, Depo, Region', category: 'Operations', description: 'Depot hubs, geographic regions, delivery route allocations, and master sync' },
  { id: 'history', label: 'Inspection Audit & Export', category: 'Audits & Security', description: 'Pre-trip log archive, digital certificates, fault records, and statutory PDF/Excel exports' },
  { id: 'qa_pattern', label: 'Driver QA & Mistake Patterns', category: 'Audits & Security', description: 'Inspection photo verification, wrong spare part / angle audit, false positive/negative analysis, and driver pattern reports' },
  { id: 'bulk', label: 'Bulk Upload & Auto-QR', category: 'Fleet & Assets', description: 'Spreadsheet import batch processor and automatic QR code generation' },
  { id: 'qr', label: 'QR Label Generator', category: 'Fleet & Assets', description: 'Physical high-entropy QR windshield decals and printable label sheets' },
  { id: 'logs', label: 'Security Audit Logs', category: 'Audits & Security', description: 'Forensic tamper-evident audit trails, operator logins, and IP tracking' },
  { id: 'backup', label: 'Daily Backup', category: 'System', description: 'Local offline database backups, automated snapshots, and retention manager' },
  { id: 'checklist', label: 'Checklist Manager (View)', category: 'Checklist CMS', description: 'View inspection checkpoints, photo slots, sample photos, texts and published versions' },
  { id: 'checklist_edit', label: 'Checklist Manager (Edit Draft)', category: 'Checklist CMS', description: 'Edit the checklist draft and upload sample photos (needs View). Drivers are not affected until published' },
  { id: 'checklist_publish', label: 'Checklist Manager (Publish)', category: 'Checklist CMS', description: 'Publish the checklist draft to all drivers (needs View). Every publish is versioned and logged' },
  { id: 'email_reports', label: 'Email Reports', category: 'System', description: 'Daily missing-inspection email: schedule, format, working days, holidays, recipients and send log' },
  { id: 'maintenance', label: 'Maintenance (Jobs & Approvals)', category: 'Maintenance', description: 'Defects, work orders, outlet booking, due services and Puspakom, lorry history and cost reports' },
  { id: 'maintenance_tech', label: 'Maintenance (Technician)', category: 'Maintenance', description: 'Check lorries in, record diagnosis, parts used, costs, files and finish job steps' },
  { id: 'maintenance_setup', label: 'Maintenance Setup', category: 'Maintenance', description: 'Outlets, vendors, job types and their steps, approvers and the parts list' },
  { id: 'inventory', label: 'Inventory', category: 'Maintenance', description: 'Stock in, transfers between outlets, stock take and the parts import' },
  { id: 'users', label: 'User Management & RBAC', category: 'System', description: 'Staff account provisioning, depot assignment, custom positions, and permission matrix' },
];

// Roles (staff) and designations (drivers) that can cover several depots at once
export const SENIOR_SPV_ROLE = 'Senior SPV';
export const EXECUTIVE_SPV_ROLE = 'Executive SPV';
export const MULTI_DEPOT_ROLES = [SENIOR_SPV_ROLE, EXECUTIVE_SPV_ROLE];

export function isMultiDepotRole(roleName?: string | null): boolean {
  const name = String(roleName || '').trim().toLowerCase();
  return MULTI_DEPOT_ROLES.some((role) => role.toLowerCase() === name);
}

/** 'BL, kl,BL' -> ['BL', 'KL'];  'ALL' / '' -> [] (meaning all depots) */
export function parseAssignedDepots(value?: string | string[] | null): string[] {
  const raw = Array.isArray(value) ? value : String(value || '').split(',');
  const codes = raw.map((c) => String(c).trim().toUpperCase()).filter(Boolean);
  if (codes.length === 0 || codes.includes('ALL')) return [];
  return Array.from(new Set(codes));
}

/** Canonical stored form: 'ALL', 'BL' or 'BL,KL' (order kept as chosen, no duplicates) */
export function formatAssignedDepots(value?: string | string[] | null): string {
  const codes = parseAssignedDepots(value);
  return codes.length === 0 ? 'ALL' : codes.join(',');
}

/** Every depot a driver belongs to: the primary `depot`, plus the others of a Senior / Executive SPV */
export function getDriverDepots(driver: { depot?: string; depots?: string; designation?: string }): string[] {
  const primary = String(driver.depot || '').trim().toUpperCase();
  const own = primary ? [primary] : [];
  if (!isMultiDepotRole(driver.designation)) return own;
  return Array.from(new Set([...own, ...parseAssignedDepots(driver.depots)]));
}

export interface RbacRole {
  id: string;            // unique identifier (e.g. 'global_admin', 'logistic_admin')
  name: string;          // display name (e.g. 'Global Admin', 'Logistic Admin')
  description: string;
  isSystem?: boolean;    // true for Global Admin (cannot be deleted)
  permissions: string[]; // array of feature ids: ['analytics', 'fleet', ...]
  createdAt: string;
  updatedAt?: string;
}

export interface RbacUser {
  username: string;
  name: string;
  password?: string;
  role: string;          // corresponds to role name
  assignedDepot: string; // 'ALL', one depot code ('BL'), or several for Senior / Executive SPV ('BL,KL')
  active: boolean;
  /** Work email, used for the scheduled email reports */
  email?: string;
  /** Receives the daily email reports for their assigned depot(s) */
  receiveReports?: boolean;
  createdAt: string;
  lastLogin?: string;
}

export interface RegionItem {
  id: string;       // e.g. 'NORTHERN', 'CENTRAL', 'EAST', 'SOUTH'
  name: string;     // e.g. 'NORTHERN', 'CENTRAL', 'EAST', 'SOUTH'
  description?: string;
  depotsCount?: number;
  vehiclesCount?: number;
}

export interface DepotItem {
  id: string;       // e.g. 'KJ', 'BL', 'KL'
  code: string;     // e.g. 'KJ', 'BL', 'KL'
  name?: string;    // e.g. 'KJ'
  regionId: string; // e.g. 'NORTHERN', 'CENTRAL', 'EAST', 'SOUTH'
  address?: string;
  supervisorName?: string;
  phone?: string;
  active: boolean;
  /** Counted in the Executive Dashboard and the email reports (default on). Off = testing / not started yet */
  countInReports?: boolean;
  /** First day (YYYY-MM-DD) the reports count for this depot; '' = always */
  reportsFrom?: string;
  /** Weekly off days (0 = Sunday … 6 = Saturday): the depot's routes are not expected on these days */
  offDays?: number[];
  routesCount?: number;
  vehiclesCount?: number;
  assignedVehiclePlates?: string[];
}

export interface RouteItem {
  id: string;       // e.g. '7K01', 'BL01'
  code: string;     // e.g. '7K01', 'BL01'
  name?: string;    // e.g. '7K01'
  depotId: string;  // e.g. 'KJ', 'BL'
  assignedVehiclePlate?: string;
  assignedDriverId?: string;
  active: boolean;
  description?: string;
  /** Own weekly off days (0 = Sunday … 6 = Saturday; [] = every day). Not set = same as its depot */
  offDays?: number[];
}

export type CheckStatus = 'Pass' | 'Fail' | 'NA';

export interface InspectionCheckItem {
  id: string;
  code: number;
  category: string;
  title: string;
  subtext: string;
  status: CheckStatus;
  defectNote?: string;
  defectTags?: string[];
  photoUrl?: string;
  photos?: string[];
  dashboardChecks?: {
    engineLightOff: boolean;
    doubleSignalOk: boolean;
    batteryLightOff: boolean;
    oilLightOff: boolean;
  };
  systemChecks?: Record<string, boolean>;
}

export type PhotoQuality = 'correct' | 'wrong_part' | 'wrong_position';
export type AssessmentAccuracy = 'accurate' | 'false_positive' | 'false_negative';

export interface PhotoQaAudit {
  photoQuality: PhotoQuality; // 'correct' = valid part & angle, 'wrong_part' = wrong spare part photographed, 'wrong_position' = bad angle/blurry/too far
  accuracyType: AssessmentAccuracy; // 'accurate' = driver claim matched, 'false_positive' = spare part had NO issue but driver reported defect, 'false_negative' = defect present but driver marked pass
  adminNote?: string;
  auditedBy: string;
  auditedAt: string;
}

export interface InspectionPhoto {
  url: string;
  itemId?: string;
  itemTitle?: string;
  isDefect?: boolean;
  caption?: string;
  slotIndex?: number;
  slotName?: string;
  timestamp: string;
  gps?: {
    lat: number;
    lng: number;
    accuracy?: number;
    address?: string;
  };
  qaAudit?: PhotoQaAudit;
  /** Phone only: which photo this is while it is being sent (see src/lib/photoUploads.ts) */
  key?: string;
  /** Phone only: the server already has this photo under this id */
  uploadId?: string;
}

export interface InspectionRecord {
  id: string; // e.g. INSP-20260819-0142
  timestamp: string;
  formattedDate: string;
  driverId: string;
  driverName: string;
  driverDesignation: string;
  driverDepot: string;
  vehicleNo: string;
  vehicleBrand: string;
  vehicleModel: string;
  vehicleBranch: string;
  truckCategory?: TruckCategory;
  route?: string;
  /** KM the driver typed; null when nothing was filled in */
  odometer: number | null;
  /** 0 to 100 (%); null when nothing was filled in */
  fuelLevel: number | null;
  healthDeclaration: boolean;
  overallResult: 'Pass' | 'Fail';
  items: InspectionCheckItem[];
  quickChecks?: Record<string, boolean>;
  safetyEquipment?: { id: string; name: string; required: boolean; present: boolean; conditionOk: boolean; unit: string }[];
  driverDeclaration?: {
    uniformAndLicense: boolean;
    fitAndRested: boolean;
    substanceFree: boolean;
    scheduleAndRestAcknowledged: boolean;
    cargoSafeBDM: boolean;
  };
  defectCount: number;
  defectSummary?: string;
  primaryPhotoUrl?: string;
  photoCount?: number;
  photos: InspectionPhoto[];
  qaAudits?: Record<string, PhotoQaAudit>; // Keyed by photo URL or itemId
  qaAuditedAt?: string;
  qaAuditedBy?: string;
  gpsLocation?: {
    lat: number;
    lng: number;
    accuracy?: number;
    address?: string;
  };
  checkpoints?: any[];
  defects?: any[];
  signature?: string;
  /** Checklist Manager version the driver's cards came from (0 = built-in) */
  checklistVersion?: number;
  /** Made by the phone once per inspection, so sending it twice never stores it twice */
  submissionId?: string;
}

export interface AuditLog {
  id: string;
  timestamp: string;
  eventType: string;
  operator: string;
  ip: string;
  details: string;
  severity: 'info' | 'warning' | 'danger' | 'success';
}

export interface DepotCompletionItem {
  branch: string;
  total: number;
  inspected: number;
  pending: number;
  passed: number;
  defects: number;
  completionRate: number;
}

export interface FleetStats {
  totalVehicles: number;
  totalFilteredVehicles?: number;
  totalFleet?: number;
  readyVehicles: number;
  pendingVehicles: number;
  groundedVehicles: number;
  totalDrivers: number;
  todayInspections: number;
  inspectedCount?: number;
  todayPassCount: number;
  todayDefectCount: number;
  completionRate?: number;
  /** Trucks that could be inspected (without Puspakom / workshop / HQ) */
  expectedVehicles?: number;
  puspakomVehicles?: number;
  workshopVehicles?: number;
  parkedVehicles?: number;
  selectedDate?: string;
  selectedBranch?: string;
  branchBreakdown?: Record<string, { total: number; ready: number; pending: number; grounded: number }>;
  depotBreakdown?: DepotCompletionItem[];
  pendingVehicleList?: Vehicle[];
}

// ============================================================================
// INSPECTION CHECKPOINTS: WEEKDAY (MONDAY - FRIDAY: 6 PHOTOS) VS SATURDAY (FULL SET)
// ============================================================================

// 1. WEEKDAY ROUTINE (MONDAY - FRIDAY): EXACTLY 5 CHECKPOINTS, 6 PHOTOS
export const WEEKDAY_6_POINT_ITEMS: Omit<InspectionCheckItem, 'status' | 'defectNote' | 'photoUrl'>[] = [
  {
    id: 'tires_wheels',
    code: 1,
    category: 'Chassis & Rolling Gear',
    title: 'Front Tires (Front-Left & Front-Right: 2 Photos)',
    subtext: 'Mandatory 2 photos: Front-Left and Front-Right tires. Check inflation pressure, tread depth, and wheel nuts.',
  },
  {
    id: 'fluids_powertrain',
    code: 2,
    category: 'Engine & Fluids',
    title: 'Engine Oil Dipstick Level (Photo Required)',
    subtext: 'Pull dipstick, wipe clean, re-insert and inspect oil level between MIN and MAX notches.',
  },
  {
    id: 'radiator_coolant',
    code: 3,
    category: 'Engine & Cooling',
    title: 'Radiator & Coolant Level (Photo Required)',
    subtext: 'Inspect radiator core, coolant expansion tank fluid level, cap tightness, and check for hose leaks.',
  },
  {
    id: 'diesel_fuel_cap',
    code: 4,
    category: 'Fuel & Security',
    title: 'Diesel Fuel Tank & Cap (Photo Required)',
    subtext: 'Photo of diesel tank and filler neck. Verify cap is firmly locked and no diesel leaks around tank.',
  },
  {
    id: 'dashboard_warnings',
    code: 5,
    category: 'Instruments & Electronics',
    title: 'Meter & Dashboard (START VEHICLE ENGINE FIRST)',
    subtext: 'MANDATORY: Turn key ON and start engine before taking photo. Ensure odometer digits and gauges are fully lit. Turn ON camera flash (⚡).',
    dashboardChecks: {
      engineLightOff: true,
      doubleSignalOk: true,
      batteryLightOff: true,
      oilLightOff: true,
    },
  },
];

// 2. SATURDAY AUDIT (WEEKLY DEEP AUDIT: FULL SET WITH DASHBOARD LAST)
export const SATURDAY_FULL_ITEMS: Omit<InspectionCheckItem, 'status' | 'defectNote' | 'photoUrl'>[] = [
  {
    id: 'tires_wheels',
    code: 1,
    category: 'Chassis & Rolling Gear',
    title: 'Tires & Wheels (5 Photos: 4 Tyres + 1 Spare)',
    subtext: 'Mandatory 5 photos: Front-Left, Front-Right, Rear-Left, Rear-Right, and Spare Tyre. Check pressure & tread depth.',
  },
  {
    id: 'brake_system',
    code: 2,
    category: 'Control & Stopping',
    title: 'Brake System (Brake Fluid Level Photo Required)',
    subtext: 'Mandatory photo of brake fluid level reservoir (MIN/MAX). Check foot brake pedal response, air buildup, and parking brake hold.',
  },
  {
    id: 'lights_indicators',
    code: 3,
    category: 'Visibility & Signals',
    title: 'Lights & Indicators',
    subtext: 'Headlights (high/low), brake lights, left/right turn signals, hazard flashers, and reverse buzzer.',
  },
  {
    id: 'steering_handling',
    code: 4,
    category: 'Control & Stopping',
    title: 'Steering & Handling (Power Steering Fluid Photo Required)',
    subtext: 'Mandatory photo of power steering fluid reservoir & level. Verify steering wheel free play and smooth hydraulic response.',
  },
  {
    id: 'radiator_coolant',
    code: 5,
    category: 'Engine & Cooling',
    title: 'Radiator & Coolant Level (Photo Required)',
    subtext: 'Inspect radiator tank, coolant reservoir fluid level, cap condition, hose connections, and check for leaks.',
  },
  {
    id: 'fluids_powertrain',
    code: 6,
    category: 'Engine & Fluids',
    title: 'Engine Oil & Powertrain (Engine Oil Photo Required)',
    subtext: 'Mandatory photo of engine oil dipstick & level. Verify battery terminal condition, transmission, and fluid leaks.',
  },
  {
    id: 'diesel_fuel_cap',
    code: 7,
    category: 'Fuel & Security',
    title: 'Diesel Fuel Tank & Cap (Photo Required)',
    subtext: 'Photo of diesel fuel filler cap and tank seal. Ensure fuel cap is tightly locked, seal intact, and no diesel leakage.',
  },
  {
    id: 'emergency_equipment',
    code: 8,
    category: 'Safety & Emergency',
    title: 'Emergency Equipment',
    subtext: 'Fire extinguisher validity and pressure pin, emergency triangle, first aid kit, and seatbelts.',
  },
  {
    id: 'body_passenger_doors',
    code: 9,
    category: 'Cargo & Body (4 Sides Walkaround)',
    title: 'Cargo & Body (4 Photos: Front, Back, Left, Right)',
    subtext: 'Mandatory 4 photos covering all 4 sides of the lorry (Front, Rear, Left, Right). Pinch/zoom camera enabled.',
  },
  {
    id: 'dashboard_warnings',
    code: 10,
    category: 'Instruments & Electronics',
    title: 'Meter & Dashboard (START VEHICLE ENGINE FIRST)',
    subtext: 'MANDATORY: Turn key ON and start engine before taking photo. Ensure odometer digits and gauges are fully lit. Turn ON camera flash (⚡).',
    dashboardChecks: {
      engineLightOff: true,
      doubleSignalOk: true,
      batteryLightOff: true,
      oilLightOff: true,
    },
  },
  {
    id: 'puspakum_roadtax',
    code: 11,
    category: 'Vehicle Documents',
    title: 'PUSPAKOM & Road Tax (1 Combined Photo)',
    subtext: 'MANDATORY: Take ONE photo showing both the valid PUSPAKOM inspection disc and Road Tax together. Ensure both documents are clearly visible and readable.',
  },
];

export function isSaturdayInspection(): boolean {
  if (typeof window !== 'undefined') {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('mode') === 'saturday') return true;
      if (params.get('mode') === 'weekday') return false;
    } catch {}
  }
  // Saturday in Malaysia (UTC+8), not on the phone's own clock
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return new Date(`${today}T00:00:00Z`).getUTCDay() === 6;
}

/**
 * Helper to identify if a vehicle is classified as a Feeder (Long-haul / Heavy).
 */
export function isFeederVehicle(veh?: { truckCategory?: string; model?: string } | null): boolean {
  if (!veh) return false;
  const cat = String(veh.truckCategory || '').trim().toLowerCase();
  const model = String(veh.model || '').trim().toLowerCase();
  return cat === 'feeder' || model.includes('feeder');
}

/**
 * Inspection photo requirement rules:
 * - Feeder trucks: ALWAYS require 15 photos fullset every day (Monday through Saturday/Sunday).
 * - Sales trucks (Small Truck):
 *   - Mon ~ Fri: 6 photos routine (5 checkpoints, 6 photos)
 *   - Saturday: 15 photos fullset (10 checkpoints, 15 photos)
 */
export function requiresFull15PhotoInspection(
  target?: boolean | { truckCategory?: string; model?: string } | null,
  isSaturday: boolean = isSaturdayInspection()
): boolean {
  if (typeof target === 'boolean') return target;
  if (isFeederVehicle(target)) return true;
  return isSaturday;
}

export function getActiveInspectionItems(
  target?: boolean | { truckCategory?: string; model?: string } | null,
  isSaturday: boolean = isSaturdayInspection()
): Omit<InspectionCheckItem, 'status' | 'defectNote' | 'photoUrl'>[] {
  const isFullSet = requiresFull15PhotoInspection(target, isSaturday);
  // Saturday: everyone gets the full 11-checkpoint set (incl. PUSPAKOM + Road Tax).
  // Feeder vehicles also use the full 11-checkpoint set on weekdays (confirmed rule).
  // Small trucks use the 5-checkpoint routine Monday to Friday.
  if (isSaturday) return SATURDAY_FULL_ITEMS;
  return isFullSet ? SATURDAY_FULL_ITEMS : WEEKDAY_6_POINT_ITEMS;
}

export const STANDARD_10_POINT_ITEMS = SATURDAY_FULL_ITEMS;

export interface SafetyEquipmentSpec {
  id: string;
  name: string;
  unit: string;
  feederOnly: boolean;
  description: string;
}

export const APAD_SAFETY_EQUIPMENT_SPEC: SafetyEquipmentSpec[] = [
  {
    id: 'fire_extinguisher',
    name: 'Fire Extinguisher',
    unit: '1 unit (9kg for Feeder)',
    feederOnly: false,
    description: 'Dry chemical powder extinguisher with valid inspection tag & pressure needle in green zone.',
  },
  {
    id: 'warning_triangle',
    name: 'Emergency Warning Triangle',
    unit: '1 unit',
    feederOnly: false,
    description: 'Foldable retro-reflective red safety triangle in good working condition.',
  },
  {
    id: 'first_aid_kit',
    name: 'First Aid Kit (Peti Kecemasan)',
    unit: '1 unit',
    feederOnly: true,
    description: 'Standard emergency medical first aid box with valid dressings and antiseptic supplies.',
  },
  {
    id: 'safety_vest',
    name: 'High-Visibility Safety Vest (Jaket Keselamatan)',
    unit: '1 unit',
    feederOnly: true,
    description: 'Fluorescent high-visibility reflective vest for emergency roadside visibility.',
  },
  {
    id: 'flashlight',
    name: 'Heavy-Duty Flashlight (Lampu Suluh)',
    unit: '1 unit',
    feederOnly: true,
    description: 'Handheld inspection torchlight with tested charged batteries.',
  },
  {
    id: 'reflective_string',
    name: '50m Reflective Line (Rentetan Reflektif 50m)',
    unit: '1 unit',
    feederOnly: true,
    description: '50-meter perimeter reflective safety cord / warning ribbon for hazard cordoning.',
  },
  {
    id: 'safety_cones',
    name: 'Safety Warning Cones (Kon Keselamatan)',
    unit: '5 units',
    feederOnly: true,
    description: 'Standard 5-unit set of reflective orange traffic safety cones for perimeter marking.',
  },
];

export interface QuickSystemCheckItem {
  id: string;
  group: 'Lights & Signals' | 'Cab & Controls' | 'Drive & Mechanical';
  label: string;
  detail: string;
}

export const APAD_QUICK_SYSTEMS: QuickSystemCheckItem[] = [
  { id: 'light_headlights', group: 'Lights & Signals', label: 'Headlights (High & Low Beam)', detail: 'Both front headlights operational without cracked lenses' },
  { id: 'light_brakes', group: 'Lights & Signals', label: 'Brake Lamps', detail: 'Both rear red stop lights illuminate upon foot brake pedal press' },
  { id: 'light_signals', group: 'Lights & Signals', label: 'Turn Signal Flashers (Left & Right)', detail: 'Front and rear blinkers cycle steadily at normal rhythm' },
  { id: 'light_hazard', group: 'Lights & Signals', label: 'Hazard Warning Double Signals', detail: 'Emergency hazard switch flashes all indicators simultaneously' },
  { id: 'cab_horn', group: 'Cab & Controls', label: 'Audible Horn', detail: 'Horn horn sounds loudly and clearly when pressed' },
  { id: 'cab_mirrors', group: 'Cab & Controls', label: 'Side & Rearview Mirrors', detail: 'Mirrors clean, undamaged, and securely positioned for driver blindspots' },
  { id: 'cab_wipers', group: 'Cab & Controls', label: 'Windshield Wipers & Washer Fluid', detail: 'Wiper arms sweep smoothly across glass without rubber tearing' },
  { id: 'cab_seatbelt', group: 'Cab & Controls', label: 'Driver & Passenger Seatbelts', detail: 'Seatbelt webbings intact and inertial retractors lock firmly' },
  { id: 'mech_brakes', group: 'Drive & Mechanical', label: 'Foot Service & Parking Brakes', detail: 'Brake pedal has firm resistance and parking brake holds securely on slope' },
  { id: 'mech_steering', group: 'Drive & Mechanical', label: 'Power Steering Handling', detail: 'Steering wheel turns freely without excessive play, stiffness, or vibration' },
  { id: 'mech_leaks_noise', group: 'Drive & Mechanical', label: 'No Fluid Leaks & Abnormal Noise', detail: 'No knocking sounds or oil/fluid drips underneath engine and chassis' },
];

export interface DailyTrendPoint {
  date: string;
  dayLabel: string;
  shortDate: string;
  inspected: number;
  passed: number;
  defects: number;
  totalRoutes?: number;
  completedRoutes?: number;
  /** Routes left out that day: truck at Puspakom / in the workshop / parked in HQ (not in totalRoutes) */
  puspakomRoutes?: number;
  workshopRoutes?: number;
  parkedRoutes?: number;
  offDayRoutes?: number; // left out: the route's / depot's off day
  complianceRate: number; // Route compliance %: (completedRoutes / totalRoutes) * 100
  defectRate?: number;     // Defect %: (defects / inspected) * 100
  score?: number;          // Combined score from route compliance & grounded vehicles/defects
}

export interface DepotRankingItem {
  rank: number;
  depot: string;
  depotName: string;
  assignedVehicles: number;
  /** Routes that could be inspected: without the ones below */
  totalRoutes: number;
  completedRoutes: number;
  /** Not inspected because the truck was at Puspakom / in the workshop / parked in HQ: left out of the rate */
  puspakomRoutes: number;
  workshopRoutes: number;
  parkedRoutes: number;
  offDayRoutes?: number; // left out: the route's / depot's off day
  totalInspections: number;
  passedCount: number;
  defectCount: number;
  groundedVehicles: number; // Grounded vehicles
  completionRate: number;
  passRate: number;
  complianceRate: number; // based on: (completedRoutes / totalRoutes) * 100
  defectRate: number;     // based on: (defectCount / totalInspections) * 100
  complianceScore: number;// combined score from route compliance and grounded vehicles (groundedVehicles & defectRate)
  statusTier: 'Exceptional' | 'Compliant' | 'Needs Attention';
}

export interface DefectHotspotItem {
  checkpointId: string;
  title: string;
  category: string;
  defectCount: number;
  percentage: number;
  severity: 'Critical' | 'High' | 'Medium' | 'Low';
  commonIssues: string[];
  topRemarks: string[];
  affectedVehicles: string[];
}

export interface DailyDepotMetric {
  date: string;
  formattedDate: string;
  depot: string;
  region?: string;
  assignedVehicles: number;
  /** Routes that could be inspected: without the ones below */
  totalRoutes: number;
  completedRoutes: number;
  /** Not inspected because the truck was at Puspakom / in the workshop / parked in HQ: left out of the rate */
  puspakomRoutes: number;
  workshopRoutes: number;
  parkedRoutes: number;
  offDayRoutes?: number; // left out: the route's / depot's off day
  totalInspections: number;
  passedCount: number;
  defectCount: number;
  groundedVehicles: number; // Grounded vehicles
  complianceRate: number;   // based on: (completedRoutes / totalRoutes) * 100
  defectRate: number;       // based on: (defectCount / totalInspections) * 100
  score: number;            // combined from: complianceRate, grounded vehicles, and defectRate
  statusTier: 'Exceptional' | 'Compliant' | 'Needs Attention';
}

export interface RouteDailyMetric {
  date: string;
  depot: string;
  /** Route code, e.g. BL01 */
  route: string;
  assignedVehicles: string[];
  status: 'Inspected' | 'Not inspected' | 'In Puspakom' | 'In workshop' | 'Parking in HQ' | 'Off day';
  totalInspections: number;
  passedCount: number;
  defectCount: number;
  vehiclesInspected: string[];
  drivers: string[];
}

export interface ExecutiveAnalyticsData {
  summary: {
    totalInspections: number;
    passedCount: number;
    defectCount: number;
    totalRoutes: number;
    completedRoutes: number;
    puspakomRoutes: number;
    workshopRoutes: number;
    parkedRoutes: number;
    offDayRoutes?: number; // left out: the route's / depot's off day
    complianceRate: number; // based on: (completedRoutes / totalRoutes) * 100
    defectRate: number;     // based on: (defectCount / totalInspections) * 100
    complianceScore: number;// combined score from route compliance and grounded vehicles
    firstTimePassRate: number;
    activeVehiclesInspected: number;
    totalFleetVehicles: number;
    fleetCoverageRate: number;
    groundedVehiclesNow: number; // Grounded vehicles
    totalDefectItemsLogged: number;
    avgInspectionsPerDay: number;
  };
  dailyTrends: DailyTrendPoint[];
  depotRankings: DepotRankingItem[];
  dailyDepotMetrics: DailyDepotMetric[];
  routeDailyMetrics?: RouteDailyMetric[];
  defectHotspots: DefectHotspotItem[];
  recentDefectLogs: {
    id: string;
    timestamp: string;
    formattedDate: string;
    vehicleNo: string;
    vehicleBranch: string;
    truckCategory?: string;
    driverName: string;
    driverDepot: string;
    defectCount: number;
    defectSummary: string;
    failedItems: { id: string; title: string; defectNote: string }[];
  }[];
  meta: {
    timeframe: string;
    startDate: string;
    endDate: string;
    selectedBranch: string;
    selectedCategory: string;
    generatedAt: string;
  };
}

// ================= DRIVER QA & MISTAKE PATTERN REPORT TYPES =================
export interface DriverMistakeItem {
  id: string;
  inspectionId: string;
  formattedDate: string;
  timestamp: string;
  vehicleNo: string;
  vehicleBranch: string;
  driverId: string;
  driverName: string;
  driverDepot: string;
  itemId: string;
  itemTitle: string;
  photoUrl: string;
  driverClaimStatus: 'Pass' | 'Fail';
  photoQuality: PhotoQuality;
  accuracyType: AssessmentAccuracy;
  adminNote?: string;
  auditedBy: string;
  auditedAt: string;
}

export interface DriverAuditedInspectionRef {
  id: string;
  formattedDate: string;
  timestamp: string;
  vehicleNo: string;
  vehicleBranch: string;
  overallResult: string;
  auditedPhotosCount: number;
  mistakesCount: number;
}

export interface DriverQaPatternSummary {
  driverId: string;
  driverName: string;
  driverDepot: string;
  totalInspections: number;
  totalPhotosAudited: number;
  correctPhotosCount: number;
  wrongPartCount: number;
  wrongPositionCount: number;
  accurateAssessmentsCount: number;
  falsePositivesCount: number; // Spare part OK, driver said issue
  falseNegativesCount: number; // Defect present, driver passed (CRITICAL)
  photoValidityRate: number; // percentage (0-100)
  assessmentAccuracyRate: number; // percentage (0-100)
  overallQualityScore: number; // percentage (0-100)
  identifiedPatterns: string[];
  mistakes: DriverMistakeItem[];
  inspections: DriverAuditedInspectionRef[];
}

export interface DepotQaPatternGroup {
  depotCode: string;
  depotName: string;
  totalDrivers: number;
  totalInspections: number;
  totalPhotosAudited: number;
  wrongPartCount: number;
  wrongPositionCount: number;
  falsePositivesCount: number;
  falseNegativesCount: number;
  depotAccuracyRate: number;
  drivers: DriverQaPatternSummary[];
}

export interface DriverQaReportResult {
  summary: {
    totalInspections: number;
    totalAuditedPhotos: number;
    totalDriversAudited: number;
    correctPhotosCount: number;
    wrongPartCount: number;
    wrongPositionCount: number;
    falsePositivesCount: number;
    falseNegativesCount: number;
    overallAccuracyRate: number;
    photoValidityRate: number;
  };
  depotGroups: DepotQaPatternGroup[];
  dateRange: {
    dateFrom: string;
    dateTo: string;
  };
}

export interface UninspectedDriverItem {
  employeeId: string;
  loginId: string;
  name: string;
  depot: string;
  depotName: string;
  designation: string;
  phone: string;
  status: 'A' | 'I';
  totalDays: number;
  missedCount: number;
  inspectedCount: number;
  missedDates: string[];
  inspectedDates: string[];
  complianceRate: number;
  complianceStatus: 'Non-Compliant' | 'Partially Compliant' | 'Fully Compliant';
  latestInspectionDate?: string;
  assignedRoute?: string;
  assignedVehicle?: string;
}

export interface UninspectedDriversReportResult {
  summary: {
    totalActiveDrivers: number;
    uninspectedDriversCount: number;
    fullyCompliantCount: number;
    overallComplianceRate: number;
    dateFrom: string;
    dateTo: string;
    depot: string;
    totalDays: number;
    /** Shown when the asked days are not all in the system any more */
    note?: string;
  };
  drivers: UninspectedDriverItem[];
  dailyRoster: {
    date: string;
    formattedDate: string;
    dayOfWeek: string;
    totalDrivers: number;
    uninspectedCount: number;
    compliantCount: number;
    missingDrivers: {
      employeeId: string;
      loginId: string;
      name: string;
      depot: string;
      designation: string;
      phone: string;
    }[];
  }[];
}