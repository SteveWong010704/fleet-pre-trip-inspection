import * as XLSX from 'xlsx';
import type { Driver, RbacUser } from '../types';
import { klDate, klDateTimeSeconds } from './klTime';

/** Passwords are never sent to the browser (the server strips them), so they can not be in an export. */

function download(sheetName: string, rows: Record<string, string | number>[], widths: number[], filePrefix: string) {
  const ws = XLSX.utils.json_to_sheet(rows);
  ws['!cols'] = widths.map((wch) => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, `${filePrefix}_${klDate()}.xlsx`);
}

/** Every driver / salesman / SPV account with every field the system keeps. */
export function exportDriversToExcel(drivers: Driver[]): number {
  const rows = driverRows(drivers);
  download('Drivers', rows, [6, 13, 11, 28, 16, 8, 20, 18, 16, 15, 10, 14, 12, 10, 22], 'Driver_List');
  return rows.length;
}

export function driverRows(drivers: Driver[], now: number = Date.now()) {
  return drivers.map((d) => {
    const lockedUntil = d.lockedUntil ? new Date(d.lockedUntil).getTime() : 0;
    return {
      'No': d.no ?? '',
      'Employee ID': d.employeeId || '',
      'Login ID': d.loginId || '',
      'Name': d.name || '',
      'Designation': d.designation || '',
      'Depot': d.depot || '',
      'Depot Name': d.depotName || '',
      'All Depots (Senior/Executive SPV)': d.depots || '',
      'License Type': d.licenseType || '',
      'Phone': d.phone || '',
      'Status': d.status === 'A' ? 'Active' : d.status === 'I' ? 'Inactive' : String(d.status || ''),
      'Date Created': d.dateCreated || '',
      'Failed Login Attempts': d.failedAttempts ?? 0,
      'Locked Now': lockedUntil > now ? 'Yes' : 'No',
      'Locked Until (UTC+8)': d.lockedUntil ? klDateTimeSeconds(d.lockedUntil, String(d.lockedUntil)) : '',
    };
  });
}

/** Every staff (admin portal) account with every field the system keeps. */
export function exportStaffToExcel(users: RbacUser[]): number {
  const rows = staffRows(users);
  download('Staff Accounts', rows, [18, 28, 22, 16, 10, 32, 14, 22, 22], 'Staff_Accounts');
  return rows.length;
}

export function staffRows(users: RbacUser[]) {
  return users.map((u) => ({
    'Username': u.username || '',
    'Name': u.name || '',
    'Position / Role': u.role || '',
    'Assigned Depot': u.assignedDepot || '',
    'Status': u.active ? 'Active' : 'Disabled',
    'Email': u.email || '',
    'Receives Email Reports': u.receiveReports ? 'Yes' : 'No',
    'Created (UTC+8)': u.createdAt ? klDateTimeSeconds(u.createdAt, String(u.createdAt)) : '',
    'Last Login (UTC+8)': u.lastLogin ? klDateTimeSeconds(u.lastLogin, String(u.lastLogin)) : 'Never',
  }));
}
