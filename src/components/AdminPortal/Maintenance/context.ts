import { createContext, useContext } from 'react';
import type { AdminUser } from '../../../types';
import type { MaintenanceSetup } from '../../../lib/maintenanceModel';

export type Sub = 'overview' | 'defects' | 'jobs' | 'booking' | 'inventory' | 'history' | 'reports' | 'setup';

export interface MaintCtxValue {
  setup: MaintenanceSetup;
  reloadSetup: () => Promise<void>;
  can: (f: 'maintenance' | 'maintenance_tech' | 'maintenance_setup' | 'inventory') => boolean;
  myRoles: string[];
  user: AdminUser;
  openJob: (id: string) => void;
  openHistory: (plate: string) => void;
  go: (s: Sub) => void;
  /** Bumped after any change, so lists reload */
  version: number;
  changed: () => void;
}

/** Kept apart from MaintenanceHub so the screens do not import the hub (no import loop) */
export const MaintCtx = createContext<MaintCtxValue | null>(null);
export const useMaint = () => {
  const v = useContext(MaintCtx);
  if (!v) throw new Error('useMaint must be used inside MaintenanceHub');
  return v;
};
