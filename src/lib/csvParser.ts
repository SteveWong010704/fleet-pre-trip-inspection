import { Vehicle, Driver, isMultiDepotRole, parseAssignedDepots } from '../types';
import { DRIVER_CSV_COLUMNS, DRIVER_DESIGNATIONS, normalizeDesignation, isBadDepotName, looksLikeRouteCode } from './driverRules';
import { csvRow } from './csvCell';

/**
 * One CSV line -> cells. Only double quotes quote ("" is a quote inside); an apostrophe (DA'UD) is
 * plain text, except the one our own export puts in front of = + - @ (see csvCell).
 */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  const add = (cell: string) => out.push(cell.trim().replace(/^'(?=[=+\-@])/, ''));
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { add(cur); cur = ''; }
    else cur += ch;
  }
  add(cur);
  return out;
}

/** Finds the column of each field by its NAME, so moved, missing or extra columns can not shift values */
function findColumns(headerLine: string, names: Record<string, string[]>) {
  const headers = splitCsvLine(headerLine).map((h) => h.toUpperCase().replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim());
  const at: Record<string, number | undefined> = {};
  for (const [field, accepted] of Object.entries(names)) {
    const index = headers.findIndex((h) => accepted.includes(h));
    if (index >= 0) at[field] = index;
  }
  return { at, unknown: headers.filter((h, i) => h && !Object.values(at).includes(i)) };
}

const linesOf = (csvText: string) => csvText.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim().length > 0);

/** Header names of the truck list, in capitals and without dots */
const VEHICLE_CSV_COLUMNS = {
  vehicleNo: ['VEHICLE NO', 'VEHICLENO', 'VEHICLE', 'PLATE', 'PLATE NO', 'PLATE NUMBER', 'NO PLAT'],
  cardNo: ['CARD NO', 'CARDNO', 'FUEL CARD', 'FUEL CARD NO'],
  pinNo: ['PIN NO', 'PINNO', 'PIN'],
  litre: ['LITRE (L)', 'LITRE'],
  limitRm: ['LIMIT (RM)', 'LIMIT RM', 'LIMIT'],
  area: ['AREA', 'ROUTE', 'AREA CODE', 'ASSIGNED ROUTE', 'ROUTE / AREA'],
  branch: ['BRANCH', 'DEPOT', 'DEPOT CODE', 'CAWANGAN'],
  costCenter: ['COST CENTER', 'COSTCENTER', 'COST CENTRE'],
  brand: ['BRAND'],
  logoDate: ['LOGO DATE'],
  advertisement: ['ADVERTISEMENT'],
  yearOfMade: ['YEAR OF MADE', 'YEAR'],
  model: ['MODEL'],
  engineNo: ['ENGINE NO', 'ENGINENO'],
  chassisNo: ['CHASIS NO', 'CHASSIS NO', 'CHASSISNO'],
  registrationDate: ['REGISTRATION DATE'],
  tonnage: ['TONNAGE'],
  capacity: ['CAPACITY'],
  permit: ['PERMIT'],
  tyreSize: ['TYRE SIZE', 'TYRESIZE'],
  batteryType: ['BATTERY TYPE', 'BATTERY'],
  qrToken: ['QR TOKEN', 'QRTOKEN', 'TOKEN'],
};
const NUMBER_FIELDS = ['litre', 'limitRm', 'yearOfMade', 'tonnage', 'capacity'];
const CAPITAL_FIELDS = ['area', 'branch', 'qrToken'];
/** Columns of our own export that an import leaves alone */
const NEVER_IMPORTED = ['NO', '#', 'BIL', 'AGES', 'STATUS', 'LAST INSPECTION'];

export interface VehicleCsvResult {
  vehicles: Partial<Vehicle>[];
  /** Problems that stop the import (nothing is saved while there is one) */
  errors: string[];
  /** Things that were left out or ignored */
  warnings: string[];
}

/**
 * Reads the truck list by column NAME only. A row holds just what its cells say: an empty cell or a
 * missing column leaves that field of an existing truck as it is.
 */
export function parseVehicleCsv(csvText: string): VehicleCsvResult {
  const vehicles: Partial<Vehicle>[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  const lines = linesOf(csvText);
  if (lines.length < 2) return { vehicles, errors: ['The file needs a header row and at least one vehicle row.'], warnings };

  const { at, unknown } = findColumns(lines[0], VEHICLE_CSV_COLUMNS);
  if (at.vehicleNo === undefined) {
    return { vehicles, errors: ['Missing column: Vehicle No. Use the headers of the template in the first row.'], warnings };
  }
  const ignored = unknown.filter((h) => !NEVER_IMPORTED.includes(h));
  if (ignored.length) warnings.push(`These columns are not used and were ignored: ${ignored.join(', ')}.`);

  const seen = new Set<string>();
  for (let i = 1; i < lines.length; i++) {
    const values = splitCsvLine(lines[i]);
    if (!values.some((v) => v)) continue;
    const vehicle: Record<string, string | number> = {};
    const plate = String(values[at.vehicleNo] ?? '').replace(/['"\s]/g, '').toUpperCase();
    if (!plate) {
      errors.push(`Row ${i + 1}: no Vehicle No.`);
      continue;
    }
    const who = `Row ${i + 1} (${plate})`;
    if (seen.has(plate)) warnings.push(`${who}: this plate is in the file more than once; the last row counts.`);
    seen.add(plate);

    for (const [field, index] of Object.entries(at)) {
      const text = String(values[index!] ?? '').trim();
      if (!text || text === '****') continue; // '****' = hidden from the person who exported the file
      if (NUMBER_FIELDS.includes(field)) {
        const number = parseFloat(text.replace(/,/g, ''));
        if (Number.isFinite(number)) vehicle[field] = number;
        else warnings.push(`${who}: "${text}" is not a number and was left out.`);
      } else {
        vehicle[field] = CAPITAL_FIELDS.includes(field) ? text.toUpperCase() : text;
      }
    }
    vehicles.push({ ...vehicle, vehicleNo: plate, ...(vehicle.area ? { assignedRoute: vehicle.area } : {}) } as Partial<Vehicle>);
  }
  return { vehicles, errors, warnings };
}

export interface DriverCsvResult {
  drivers: Partial<Driver>[];
  /** Problems that stop the import (nothing is saved while there is one) */
  errors: string[];
  /** Things that were fixed or ignored automatically */
  warnings: string[];
}

/**
 * Reads the driver roster CSV by column NAME only (never by position), so a file with its columns
 * in another order, or with extra columns such as ROUTE, can not shift values into the wrong field.
 */
export function parseDriverCsv(csvText: string): DriverCsvResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const lines = linesOf(csvText);
  if (lines.length < 2) return { drivers: [], errors: ['The file needs a header row and at least one driver row.'], warnings };

  const { at: col, unknown } = findColumns(lines[0], DRIVER_CSV_COLUMNS);
  if (unknown.length) warnings.push(`These columns are not used and were ignored: ${unknown.join(', ')}.`);

  const missing: string[] = [];
  if (col.employeeId === undefined && col.loginId === undefined) missing.push('Employee ID (or Login ID)');
  if (col.name === undefined) missing.push('Name');
  if (col.designation === undefined) missing.push('Designation');
  if (col.depot === undefined) missing.push('Depot');
  if (missing.length) {
    errors.push(`Missing column(s): ${missing.join(', ')}. Use the template headers: No, Depot, Depot Name, Employee ID, Login ID, Password, Name, Designation, License Type, Phone, Status.`);
    return { drivers: [], errors, warnings };
  }

  const drivers: Partial<Driver>[] = [];
  for (let i = 1; i < lines.length; i++) {
    const rowNo = i + 1; // as Excel shows it
    const values = splitCsvLine(lines[i]);
    const get = (field: keyof typeof DRIVER_CSV_COLUMNS) => {
      const idx = col[field];
      return idx === undefined ? '' : String(values[idx] ?? '').trim();
    };

    const employeeId = get('employeeId').toUpperCase();
    const loginId = (get('loginId') || employeeId).toUpperCase();
    if (!employeeId && !loginId) {
      if (values.some(v => v)) errors.push(`Row ${rowNo}: no Employee ID or Login ID.`);
      continue;
    }
    const who = `Row ${rowNo} (${employeeId || loginId})`;

    const rawDesignation = get('designation');
    const designation = normalizeDesignation(rawDesignation);
    if (!designation) {
      errors.push(`${who}: Designation "${rawDesignation || '(empty)'}" is not allowed. Use one of: ${DRIVER_DESIGNATIONS.join(', ')}.`);
    } else if (designation !== rawDesignation.toUpperCase().trim()) {
      warnings.push(`${who}: Designation "${rawDesignation}" saved as ${designation}.`);
    }

    const depotCell = get('depot').toUpperCase();
    if (!depotCell) errors.push(`${who}: Depot is empty.`);
    else if (looksLikeRouteCode(depotCell.split(/[\/;|,]/)[0].trim())) errors.push(`${who}: Depot "${depotCell}" looks like a route code, not a depot code.`);
    // Senior / Executive SPV may list several depots in one cell: BL/KL (also ; | or a quoted comma)
    const depotCodes = isMultiDepotRole(designation)
      ? parseAssignedDepots(depotCell.split(/[\/;|,]/))
      : [];
    const depot = depotCodes[0] || depotCell;

    // A depot name that is really a route code or a job title is dropped; the server fills in the real one
    const givenDepotName = get('depotName').toUpperCase();
    if (givenDepotName && isBadDepotName(givenDepotName)) {
      warnings.push(`${who}: Depot Name "${givenDepotName}" is not a depot name; it will be taken from depot ${depot}.`);
    }

    const name = get('name').toUpperCase();
    if (!name) errors.push(`${who}: Name is empty.`);

    const rawStatus = get('status').toUpperCase();
    const status: 'A' | 'I' = (rawStatus === 'I' || rawStatus.startsWith('INACT')) ? 'I' : 'A';
    const parsedNo = parseInt(get('no'), 10);

    drivers.push({
      ...(Number.isNaN(parsedNo) ? {} : { no: parsedNo }),
      employeeId: employeeId || loginId,
      loginId,
      // An empty cell changes nothing on a driver who is in the list already
      ...(get('password') ? { password: get('password') } : {}),
      name,
      designation,
      depot,
      ...(givenDepotName && !isBadDepotName(givenDepotName) ? { depotName: givenDepotName } : {}),
      ...(depotCodes.length > 1 ? { depots: depotCodes.join(',') } : {}),
      ...(get('licenseType') ? { licenseType: get('licenseType') } : {}),
      ...(get('phone') ? { phone: get('phone') } : {}),
      ...(rawStatus ? { status } : {}),
      // No dateCreated: the server sets it for new drivers only, so an import never rewrites it
    });
  }

  return { drivers, errors, warnings };
}

export function exportVehiclesToCsv(vehicles: Vehicle[]): string {
  const headers = [
    'No',
    'Card No',
    'Vehicle No',
    'PIN No',
    'Litre (L)',
    'Limit (RM)',
    'Area',
    'Branch',
    'Cost Center',
    'Brand',
    'Model',
    'Year',
    'Engine No',
    'Chassis No',
    'Tonnage',
    'Capacity',
    'Tyre Size',
    'Battery Type',
    'QR Token',
    'Status',
    'Last Inspection',
  ];
  const rows = vehicles.map((v, i) => csvRow([
    i + 1,
    v.cardNo,
    v.vehicleNo,
    v.pinNo,
    v.litre,
    v.limitRm,
    v.area,
    v.branch,
    v.costCenter,
    v.brand,
    v.model,
    v.yearOfMade,
    v.engineNo,
    v.chassisNo,
    v.tonnage,
    v.capacity,
    v.tyreSize,
    v.batteryType,
    v.qrToken,
    v.currentStatus,
    v.lastInspectionDate || 'N/A',
  ]));
  return [headers.join(','), ...rows].join('\n');
}
