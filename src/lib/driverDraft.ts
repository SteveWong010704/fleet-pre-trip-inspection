// Keeps a driver's inspection in progress on the phone, so it survives a page reload.
//
// Phones often unload the browser page while the camera app is open (low memory). When the
// driver comes back the page loads again from scratch, and before this everything was only in
// memory: the driver landed on the sign-in screen and lost every photo already taken.
// The draft is kept in IndexedDB (photos are too big for localStorage) and is used again only
// for the same driver, on the same Malaysia day, with a sign-in that has not expired.
import type { Driver, InspectionCheckItem, InspectionPhoto, Vehicle } from '../types';
import type { ResolvedChecklist } from './checklistModel';
import { klDate } from './klTime';

export type DraftStep = 'scanner' | 'checklist' | 'declaration';

export interface DriverDraft {
  version: 1;
  savedAt: number;
  /** Malaysia date (YYYY-MM-DD) the draft belongs to */
  day: string;
  /** Who the draft belongs to: the sign-in token's subject */
  tokenSub: string;
  step: DraftStep;
  driver: Driver;
  vehicle: Vehicle | null;
  checklist: ResolvedChecklist | null;
  items: InspectionCheckItem[];
  photos: InspectionPhoto[];
  /** Goes along with every try to submit this inspection, so it can never be stored twice */
  submissionId?: string;
  cardIndex: number;
  quota: { done: number; max: number } | null;
  canRecheck: boolean;
}

/** Reasons that end with signing in: the draft is kept, and used after that */
export const WAITS_FOR_SIGN_IN = ['not signed in', 'sign-in expired'];

/** A draft older than this is never restored, even on the same day */
export const DRAFT_MAX_AGE_MS = 12 * 3600 * 1000;

export interface RestoreContext {
  now: number;
  /** The driver sign-in token currently stored on the phone (null when signed out) */
  token: string | null;
  /** The plate in the page link (?plate=...), if any */
  urlPlate: string | null;
}

/** Reads the subject and expiry of a sign-in token without verifying it (the server does that). */
export function tokenClaims(token: string | null): { sub: string; exp: number; role: string } | null {
  if (!token) return null;
  try {
    const part = token.split('.')[1];
    const json = typeof atob === 'function'
      ? atob(part.replace(/-/g, '+').replace(/_/g, '/'))
      : Buffer.from(part, 'base64url').toString('utf-8');
    const p = JSON.parse(json);
    if (typeof p.sub !== 'string' || typeof p.exp !== 'number') return null;
    return { sub: p.sub, exp: p.exp, role: String(p.role || '') };
  } catch {
    return null;
  }
}

const samePlate = (a?: string | null, b?: string | null) =>
  String(a || '').replace(/[^A-Z0-9]/gi, '').toUpperCase() === String(b || '').replace(/[^A-Z0-9]/gi, '').toUpperCase();

/**
 * Decides whether a saved draft may be put back. Returns the reason when it may not
 * (useful for logs and tests), or null when it may.
 */
export function draftRejectReason(draft: DriverDraft | null | undefined, ctx: RestoreContext): string | null {
  if (!draft || draft.version !== 1) return 'no draft';
  if (!['scanner', 'checklist', 'declaration'].includes(draft.step)) return 'unknown step';
  if (!draft.driver) return 'no driver';
  const claims = tokenClaims(ctx.token);
  if (!claims || claims.role !== 'driver') return 'not signed in';
  if (claims.exp * 1000 <= ctx.now) return 'sign-in expired';
  if (claims.sub !== draft.tokenSub) return 'another driver';
  if (draft.day !== klDate(new Date(ctx.now))) return 'another day';
  if (ctx.now - draft.savedAt > DRAFT_MAX_AGE_MS || draft.savedAt > ctx.now + 60_000) return 'too old';
  if (draft.step !== 'scanner' && !draft.vehicle) return 'no vehicle';
  // A new QR code was scanned: that truck wins over an unfinished draft of another truck
  if (ctx.urlPlate && draft.vehicle && !samePlate(ctx.urlPlate, draft.vehicle.vehicleNo)) return 'another truck';
  return null;
}

// ---------------- IndexedDB storage ----------------

const DB_NAME = 'foms-driver';
const STORE = 'drafts';
const KEY = 'current';

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise<T | undefined>((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const req = run(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
      tx.onerror = () => { db.close(); resolve(undefined); };
      tx.onabort = () => { db.close(); resolve(undefined); };
    } catch {
      db.close();
      resolve(undefined);
    }
  });
}

/** Never throws: a phone without storage simply keeps the old behaviour. */
export async function saveDriverDraft(draft: DriverDraft): Promise<void> {
  try { await withStore('readwrite', (s) => s.put(draft, KEY)); } catch {}
}

export async function loadDriverDraft(): Promise<DriverDraft | null> {
  try {
    const d = await withStore<DriverDraft>('readonly', (s) => s.get(KEY) as IDBRequest<DriverDraft>);
    return d || null;
  } catch {
    return null;
  }
}

export async function clearDriverDraft(): Promise<void> {
  try { await withStore('readwrite', (s) => s.delete(KEY)); } catch {}
}
