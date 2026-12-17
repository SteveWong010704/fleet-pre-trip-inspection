/**
 * Rules for driver accounts, shared by the admin screens, the CSV import and the server,
 * so a route code (BL02) or a job title (SUPERVISOR) can never end up as a depot name again.
 */

/** The only designations a driver account may have */
export const DRIVER_DESIGNATIONS = ['SALESMAN', 'FEEDER', 'SPARE FEEDER', 'FEEDER SPV', 'SPV', 'SENIOR SPV', 'EXECUTIVE SPV', 'DELIVERY', 'ATS'] as const;

const DESIGNATION_ALIASES: Record<string, string> = {
  'SUPERVISOR': 'SPV',
  'SPV / SUPERVISOR': 'SPV',
  'SPV/SUPERVISOR': 'SPV',
  'SENIOR SUPERVISOR': 'SENIOR SPV',
  'SNR SPV': 'SENIOR SPV',
  'EXECUTIVE SUPERVISOR': 'EXECUTIVE SPV',
  'EXEC SPV': 'EXECUTIVE SPV',
  'DELIVERY CREW': 'DELIVERY',
  // The position DRIVER is called FEEDER now; old accounts and old import files still say DRIVER
  'DRIVER': 'FEEDER',
  'FEEDER DRIVER': 'FEEDER',
  'FEEDER SUPERVISOR': 'FEEDER SPV',
  'SPV FEEDER': 'FEEDER SPV',
  'SPAREFEEDER': 'SPARE FEEDER',
  'SPARE DRIVER': 'SPARE FEEDER',
};

/** 'supervisor ' -> 'SPV';  'BL11' -> '' (not a designation) */
export function normalizeDesignation(raw: unknown): string {
  const s = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!s) return '';
  const mapped = DESIGNATION_ALIASES[s] || s;
  return (DRIVER_DESIGNATIONS as readonly string[]).includes(mapped) ? mapped : '';
}

/** Looks like a route code: two letters/digits then digits, e.g. BL02, MN09, 7K27 */
export const looksLikeRouteCode = (v: string) => /^[A-Z0-9]{2}\d{2,}$/.test(v);

/** A depot name that is clearly something else: empty, a route code or a job title */
export function isBadDepotName(raw: unknown): boolean {
  const s = String(raw ?? '').trim().toUpperCase();
  if (!s) return true;
  if (looksLikeRouteCode(s)) return true;
  if (s === 'FEEDER') return false; // a position, but also the name of a real depot
  if (normalizeDesignation(s)) return true;
  return false;
}

export interface DepotLike { code: string; name?: string }

/**
 * The depot name to store for a depot code:
 * 1. the depot list's own name, when it has a real one (BL -> BALAKONG);
 * 2. otherwise the name that was given, if it is a sensible one;
 * 3. otherwise the depot code itself.
 */
export function resolveDepotName(depotCode: unknown, given: unknown, depots: DepotLike[]): string {
  const code = String(depotCode ?? '').trim().toUpperCase();
  const master = depots.find((d) => String(d.code || '').toUpperCase() === code);
  const masterName = String(master?.name || '').trim().toUpperCase();
  if (masterName && masterName !== code) return masterName;
  const g = String(given ?? '').trim().toUpperCase();
  if (g && !isBadDepotName(g)) return g;
  return masterName || code;
}

/** Column names accepted in the driver CSV, for each field */
export const DRIVER_CSV_COLUMNS: Record<string, string[]> = {
  no: ['NO', 'NO.', '#', 'BIL'],
  depot: ['DEPOT', 'DEPOT CODE', 'BRANCH', 'CAWANGAN'],
  depotName: ['DEPOT NAME', 'BRANCH NAME'],
  employeeId: ['EMPLOYEE ID', 'EMPLOYEEID', 'EMP ID', 'STAFF ID', 'STAFF NO'],
  loginId: ['LOGIN ID', 'LOGINID', 'LOGIN'],
  password: ['PASSWORD', 'PIN', 'PASSWORD / PIN'],
  name: ['NAME', 'DRIVER NAME', 'FULL NAME', 'NAMA'],
  designation: ['DESIGNATION', 'POSITION', 'JAWATAN', 'ROLE', 'JOB TITLE'],
  licenseType: ['LICENSE TYPE', 'LICENCE TYPE', 'LICENSE', 'LICENCE', 'LESEN'],
  phone: ['PHONE', 'PHONE NO', 'TEL', 'MOBILE', 'HP', 'NO TEL'],
  status: ['STATUS'],
};
