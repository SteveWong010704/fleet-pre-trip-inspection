import type { ManualRole } from './types';

/**
 * The standard positions, used when the live permission matrix cannot be read (and for the copy of
 * the manual kept in docs/). A test checks this matches DEFAULT_ROLES in server/rbacService.ts.
 */
export const DEFAULT_MANUAL_ROLES: ManualRole[] = [
  { name: 'Global Admin', permissions: [] },
  { name: 'Logistic Admin', permissions: ['fleet', 'truck_status', 'operations', 'bulk', 'qr', 'history', 'qa_pattern'] },
  { name: 'Sales Operation', permissions: ['analytics', 'operations', 'history', 'qa_pattern'] },
  { name: 'Logistics Manager', permissions: ['analytics', 'fleet', 'operations', 'history', 'qa_pattern', 'bulk', 'qr'] },
  { name: 'Feeder Admin', permissions: ['fleet', 'operations', 'history', 'qa_pattern', 'qr'] },
  { name: 'Senior SPV', permissions: ['analytics', 'fleet', 'drivers', 'history', 'qa_pattern'] },
  { name: 'Executive SPV', permissions: ['analytics', 'fleet', 'drivers', 'history', 'qa_pattern'] },
];
