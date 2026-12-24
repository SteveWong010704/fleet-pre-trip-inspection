// What belongs in the backup of one day: which records, and which photos.
import crypto from 'crypto';
import path from 'path';
import type { AuditLog, InspectionRecord } from '../../src/types';

const pause = () => new Promise<void>((resolve) => setImmediate(resolve));

const sortedKeys = (_key: string, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : value;

/** JSON with the fields in a fixed order: the same record always gives the same text. */
export const stableJson = (value: unknown): string => JSON.stringify(value, sortedKeys) ?? '';

const timeOf = (r: { timestamp?: string }) => {
  const t = new Date(r.timestamp || '').getTime();
  return Number.isNaN(t) ? 0 : t;
};

/** The live record wins, but a backup never gives up photos or answers that it already holds. */
function keepEvidence(saved: InspectionRecord, live: InspectionRecord): InspectionRecord {
  const photos = live.photos?.length ? live.photos : saved.photos;
  const items = live.items?.length ? live.items : saved.items;
  if (photos === live.photos && items === live.items) return live;
  return { ...live, photos: photos || [], items: items || [] };
}

/**
 * Records of a day = what the system holds now + what the backup already had. The system only
 * keeps the last weeks of inspections and the latest audit entries in memory, so without the
 * second part an old day would lose records every time its backup is refreshed.
 */
function mergeById<T extends { id?: string; timestamp?: string }>(saved: T[], live: T[], both: (saved: T, live: T) => T): T[] {
  const old = new Map<string, T>();
  for (const r of saved) if (r?.id) old.set(r.id, r);
  const merged = live.map((r) => {
    const before = r.id ? old.get(r.id) : undefined;
    if (r.id) old.delete(r.id);
    return before ? both(before, r) : r;
  });
  if (old.size === 0) return merged;
  return [...merged, ...old.values()].sort((a, b) => timeOf(b) - timeOf(a));
}

export const mergeInspections = (saved: InspectionRecord[], live: InspectionRecord[]) => mergeById(saved, live, keepEvidence);
export const mergeAuditLogs = (saved: AuditLog[], live: AuditLog[]) => mergeById(saved, live, (_saved, now) => now);

/** Fingerprint of a day's content; the order of records and fields does not matter. */
export async function contentHashOf(inspections: InspectionRecord[], auditLogs: AuditLog[]): Promise<string> {
  const hash = crypto.createHash('sha1');
  for (const list of [inspections, auditLogs] as { id?: string }[][]) {
    const ordered = [...list].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));
    for (let i = 0; i < ordered.length; i++) {
      if (i % 25 === 24) await pause();
      hash.update(stableJson(ordered[i])).update('\n');
    }
    hash.update('|');
  }
  return hash.digest('hex');
}

export interface DayPhoto {
  /** Address in the record: /uploads/... or data:image/... */
  url: string;
  /** Folder and file inside the day's backup folder, with "/" */
  target: string;
  inspection: InspectionRecord;
  itemId: string;
  itemTitle: string;
  caption?: string;
  timestamp?: string;
  /** False for signatures and for pictures that are only linked from an item or a defect */
  listed: boolean;
}

const clean = (text: string) => text.replace(/^[0-9]+\.\s*/, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '');

/**
 * Every picture of the day's inspections and where it goes in the backup. A photo keeps the folder
 * and the name it has on the server (upload/DATE/PLATE/01_Front_Left_Tyre_slot1.jpg), so restoring
 * the backup puts it back exactly where its record expects it.
 */
export function dayPhotos(dateStr: string, inspections: InspectionRecord[]): DayPhoto[] {
  const result: DayPhoto[] = [];
  const byUrl = new Set<string>();
  const usedTargets = new Set<string>();

  for (const inspection of inspections) {
    const plate = (inspection.vehicleNo || 'VEHICLE').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
    const add = (url: string | undefined, name: string, info: Partial<DayPhoto>) => {
      // An address with "..", "\\" or a drive letter never came from this system
      if (!url || (!url.startsWith('data:') && (/[\\:\0]/.test(url) || url.split('/').includes('..')))) return;
      let target: string;
      if (url.startsWith('/uploads/')) {
        if (byUrl.has(url)) return;
        byUrl.add(url);
        const parts = url.slice('/uploads/'.length).split('/').filter((p) => p && p !== '.');
        if (parts.length === 0) return;
        const mirrors = parts.length === 3 && /^\d{4}-\d{2}-\d{2}$/.test(parts[0]);
        target = mirrors ? `upload/${parts.join('/')}` : `upload/${dateStr}/${plate}/${path.basename(parts[parts.length - 1])}`;
      } else if (url.startsWith('data:image/')) {
        const ext = /^data:image\/png/i.test(url) ? 'png' : 'jpg';
        target = `upload/${dateStr}/${plate}/${name}.${ext}`;
        for (let n = 2; usedTargets.has(target); n++) target = `upload/${dateStr}/${plate}/${name}_${n}.${ext}`;
      } else {
        return; // sample pictures and links to other places are not evidence
      }
      usedTargets.add(target);
      result.push({ url, target, inspection, itemId: '', itemTitle: '', listed: false, ...info });
    };

    (inspection.photos || []).forEach((p, i) => {
      const title = p.itemTitle || p.itemId || `Checkpoint ${i + 1}`;
      const slot = p.slotName ? `_${clean(p.slotName)}` : typeof p.slotIndex === 'number' ? `_Slot${p.slotIndex + 1}` : '';
      add(p.url, `${String(i + 1).padStart(2, '0')}_${clean(title)}${slot}`, {
        itemId: p.itemId || '',
        itemTitle: p.itemTitle || title,
        caption: p.caption,
        timestamp: p.timestamp || inspection.timestamp,
        listed: true,
      });
    });
    (inspection.items || []).forEach((it, i) => add(it.photoUrl, `item_${i + 1}`, { itemId: it.id, itemTitle: it.title }));
    (inspection.checkpoints || []).forEach((cp: any, i: number) => add(cp?.photoUrl, `checkpoint_${i + 1}`, { itemId: cp?.id || '' }));
    (inspection.defects || []).forEach((d: any, i: number) => add(d?.photoUrl, `defect_${i + 1}`, {}));
    add(inspection.signature, 'signature', {});
  }
  return result;
}
