import type { AuditLog, Driver, InspectionRecord, Vehicle } from '../src/types';
import { SqlBacklog, type SqlKind } from './sqlBacklog';

export interface SqlData {
  vehicles: Vehicle[];
  drivers: Driver[];
  inspections: InspectionRecord[];
  auditLogs: AuditLog[];
}

export const plateKey = (plate: unknown): string => String(plate ?? '').replace(/\s+/g, '').toUpperCase();
export const employeeKey = (id: unknown): string => String(id ?? '').trim().toUpperCase();

const newestFirst = <T extends { timestamp: string }>(list: T[]): T[] =>
  list.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

/** SQL Server's list, with the records changed here as they are here (or gone, when deleted here). */
function takeOver<T>(own: T[], fromSql: T[], idOf: (item: T) => string, changedHere: (id: string) => boolean): T[] {
  const changed = new Map(own.filter((item) => changedHere(idOf(item))).map((item) => [idOf(item), item]));
  const result: T[] = [];
  for (const item of fromSql) {
    const id = idOf(item);
    if (!changedHere(id)) result.push(item);
    else if (changed.has(id)) {
      result.push(changed.get(id)!);
      changed.delete(id);
    }
  }
  return [...result, ...changed.values()];
}

/** SQL Server's copy, plus photo reviews and photos only this side still has. */
function mergeInspection(own: InspectionRecord, fromSql: InspectionRecord): InspectionRecord {
  const sqlHasQa = fromSql.qaAudits && Object.keys(fromSql.qaAudits).length > 0;
  let photos = fromSql.photos?.length ? fromSql.photos : own.photos || [];
  if (own.photos?.length && photos.length > 0) {
    photos = photos.map((p) => ({ ...p, qaAudit: p.qaAudit || own.photos.find((x) => x.url === p.url)?.qaAudit }));
  }
  return {
    ...fromSql,
    qaAudits: sqlHasQa ? { ...own.qaAudits, ...fromSql.qaAudits } : own.qaAudits || fromSql.qaAudits,
    qaAuditedAt: fromSql.qaAuditedAt || own.qaAuditedAt,
    qaAuditedBy: fromSql.qaAuditedBy || own.qaAuditedBy,
    photos,
    items: fromSql.items?.length ? fromSql.items : own.items || [],
  };
}

/**
 * What the system works with after reading SQL Server. SQL Server is the master, except for the
 * records in `changedHere` (keys of SqlBacklog): it does not have those changes yet.
 */
export function mergeFromSql(own: SqlData, fromSql: SqlData, changedHere: Set<string>): SqlData {
  const changed = (kind: SqlKind) => (id: string) => changedHere.has(SqlBacklog.key(kind, id));

  const onlyHere = new Map(own.inspections.filter((i) => i?.id).map((i) => [i.id, i]));
  const inspections = fromSql.inspections.map((theirs) => {
    const ours = onlyHere.get(theirs.id);
    onlyHere.delete(theirs.id);
    if (!ours) return theirs;
    return changed('inspection')(theirs.id) ? ours : mergeInspection(ours, theirs);
  });
  const knownLogs = new Set(fromSql.auditLogs.map((l) => l.id));

  return {
    vehicles: takeOver(own.vehicles, fromSql.vehicles, (v) => plateKey(v.vehicleNo), changed('vehicle')),
    drivers: takeOver(own.drivers, fromSql.drivers, (d) => employeeKey(d.employeeId), changed('driver')),
    inspections: newestFirst([...inspections, ...onlyHere.values()]),
    auditLogs: newestFirst([...fromSql.auditLogs, ...own.auditLogs.filter((l) => !knownLogs.has(l.id))]),
  };
}
