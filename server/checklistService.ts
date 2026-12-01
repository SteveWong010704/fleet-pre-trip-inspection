/**
 * Checklist CMS storage: one JSON file (data/checklist_config.json) with
 *   - the draft that admins edit (drivers never see it),
 *   - the published version drivers use, and
 *   - the history of every published version (for audit and restore).
 * With no file yet, the built-in checklist (the original hard-coded one) is "version 0".
 */
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import {
  ChecklistConfig,
  normalizeChecklistConfig,
  validateChecklistConfig,
  cloneChecklistConfig,
} from '../src/lib/checklistModel';
import { BUILT_IN_CHECKLIST } from '../src/lib/checklistDefaults';

const DATA_DIR = path.join(process.cwd(), 'data');
export const CHECKLIST_FILE = path.join(DATA_DIR, 'checklist_config.json');
const CHECKLIST_BACKUP_FILE = `${CHECKLIST_FILE}.bak`;
export const SAMPLE_PHOTO_DIR = path.join(process.cwd(), 'public', 'sample-photos', 'cms');
const HISTORY_LIMIT = 100;

export interface PublishedChecklist {
  version: number;
  publishedAt: string;
  publishedBy: string;
  note?: string;
  config: ChecklistConfig;
}

interface ChecklistStoreState {
  schemaVersion: 1;
  draft: ChecklistConfig;
  draftRevision: number;
  draftUpdatedAt?: string;
  draftUpdatedBy?: string;
  published: PublishedChecklist;
  /** Newest first; includes the current published version */
  history: PublishedChecklist[];
}

/** An error the API answers with this HTTP status (and optional details) */
export class ChecklistError extends Error {
  constructor(message: string, public status = 400, public details?: string[]) {
    super(message);
  }
}

// Cleaned the same way as saved configs, so "is the draft different?" compares like with like
const builtInConfig = () => normalizeChecklistConfig(cloneChecklistConfig(BUILT_IN_CHECKLIST));
const builtInPublished = (): PublishedChecklist => ({
  version: 0,
  publishedAt: '',
  publishedBy: 'built-in',
  config: builtInConfig(),
});

let state: ChecklistStoreState = {
  schemaVersion: 1,
  draft: builtInConfig(),
  draftRevision: 0,
  published: builtInPublished(),
  history: [],
};

function persist() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${CHECKLIST_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf-8');
  fs.renameSync(tmp, CHECKLIST_FILE);
  try {
    fs.copyFileSync(CHECKLIST_FILE, CHECKLIST_BACKUP_FILE);
  } catch {}
}

function readStateFile(file: string): ChecklistStoreState | null {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
  if (!parsed || !parsed.published || !parsed.draft) return null;
  const clean = (p: any): PublishedChecklist => ({
    version: Math.max(0, Math.trunc(Number(p?.version) || 0)),
    publishedAt: String(p?.publishedAt || ''),
    publishedBy: String(p?.publishedBy || ''),
    ...(p?.note ? { note: String(p.note).slice(0, 300) } : {}),
    config: normalizeChecklistConfig(p?.config),
  });
  return {
    schemaVersion: 1,
    draft: normalizeChecklistConfig(parsed.draft),
    draftRevision: Math.max(0, Math.trunc(Number(parsed.draftRevision) || 0)),
    draftUpdatedAt: parsed.draftUpdatedAt ? String(parsed.draftUpdatedAt) : undefined,
    draftUpdatedBy: parsed.draftUpdatedBy ? String(parsed.draftUpdatedBy) : undefined,
    published: clean(parsed.published),
    history: Array.isArray(parsed.history) ? parsed.history.map(clean) : [],
  };
}

export function initChecklistStore() {
  for (const file of [CHECKLIST_FILE, CHECKLIST_BACKUP_FILE]) {
    if (!fs.existsSync(file)) continue;
    try {
      const loaded = readStateFile(file);
      if (loaded) {
        // A published checklist that no longer passes validation (e.g. edited by hand) is
        // ignored: drivers fall back to the built-in one instead of getting a broken list.
        const problems = validateChecklistConfig(loaded.published.config);
        if (problems.length > 0) {
          console.error(`[Checklist] Published version ${loaded.published.version} in ${path.basename(file)} is invalid; using the built-in checklist. Problems: ${problems.join(' | ')}`);
          loaded.published = builtInPublished();
        }
        state = loaded;
        console.log(`[Checklist] Loaded published version ${state.published.version} (${state.history.length} in history).`);
        return;
      }
    } catch (err) {
      console.error(`[Checklist] Could not read ${path.basename(file)}:`, err);
    }
  }
  console.log('[Checklist] No checklist published yet: using the built-in checklist (version 0).');
}

export function getPublishedChecklist(): PublishedChecklist {
  return state.published;
}

/** Checkpoints that were already used: built-in or in any published version. */
export function getLockedCheckpointIds(): string[] {
  const ids = new Set<string>(BUILT_IN_CHECKLIST.checkpoints.map((c) => c.id));
  for (const p of [state.published, ...state.history]) p.config.checkpoints.forEach((c) => ids.add(c.id));
  return [...ids];
}

const meta = (p: PublishedChecklist) => ({
  version: p.version,
  publishedAt: p.publishedAt,
  publishedBy: p.publishedBy,
  note: p.note || '',
});

export function getChecklistAdminState() {
  return {
    draft: state.draft,
    draftRevision: state.draftRevision,
    draftUpdatedAt: state.draftUpdatedAt || '',
    draftUpdatedBy: state.draftUpdatedBy || '',
    hasUnpublishedChanges: JSON.stringify(state.draft) !== JSON.stringify(state.published.config),
    published: state.published,
    history: state.history.map(meta),
    lockedIds: getLockedCheckpointIds(),
  };
}

export function getChecklistVersion(version: number): PublishedChecklist | null {
  if (version === 0) return builtInPublished();
  return state.history.find((h) => h.version === version) || (state.published.version === version ? state.published : null);
}

function checkRevision(expectedRevision: unknown) {
  if (Number(expectedRevision) !== state.draftRevision) {
    throw new ChecklistError(
      'Someone else changed the draft after you opened it. Reload to see their changes, then make yours again.',
      409
    );
  }
}

function setDraft(config: ChecklistConfig, by: string) {
  state.draft = config;
  state.draftRevision += 1;
  state.draftUpdatedAt = new Date().toISOString();
  state.draftUpdatedBy = by;
}

export function saveChecklistDraft(input: unknown, expectedRevision: unknown, by: string) {
  checkRevision(expectedRevision);
  const config = normalizeChecklistConfig(input);
  const problems = validateChecklistConfig(config, getLockedCheckpointIds());
  if (problems.length > 0) throw new ChecklistError('The checklist has problems that must be fixed first.', 400, problems);
  setDraft(config, by);
  persist();
  return getChecklistAdminState();
}

export function discardChecklistDraft(expectedRevision: unknown, by: string) {
  checkRevision(expectedRevision);
  setDraft(cloneChecklistConfig(state.published.config), by);
  persist();
  return getChecklistAdminState();
}

export function restoreChecklistVersionToDraft(version: number, expectedRevision: unknown, by: string) {
  checkRevision(expectedRevision);
  const found = getChecklistVersion(version);
  if (!found) throw new ChecklistError(`Version ${version} was not found.`, 404);
  const config = cloneChecklistConfig(found.config);
  // An old version may not contain checkpoints added later: keep them, switched off
  for (const cp of state.draft.checkpoints) {
    if (!config.checkpoints.some((c) => c.id === cp.id) && getLockedCheckpointIds().includes(cp.id)) {
      config.checkpoints.push({ ...cp, active: false });
    }
  }
  const normalized = normalizeChecklistConfig(config);
  const problems = validateChecklistConfig(normalized, getLockedCheckpointIds());
  if (problems.length > 0) throw new ChecklistError('That version cannot be restored as it is.', 400, problems);
  setDraft(normalized, by);
  persist();
  return getChecklistAdminState();
}

export function publishChecklistDraft(expectedRevision: unknown, by: string, note?: string) {
  checkRevision(expectedRevision);
  const problems = validateChecklistConfig(state.draft, getLockedCheckpointIds());
  if (problems.length > 0) throw new ChecklistError('The draft has problems that must be fixed first.', 400, problems);
  if (JSON.stringify(state.draft) === JSON.stringify(state.published.config)) {
    throw new ChecklistError('Nothing to publish: the draft is the same as the published checklist.', 400);
  }
  const version = Math.max(state.published.version, ...state.history.map((h) => h.version)) + 1;
  const published: PublishedChecklist = {
    version,
    publishedAt: new Date().toISOString(),
    publishedBy: by,
    ...(note && String(note).trim() ? { note: String(note).trim().slice(0, 300) } : {}),
    config: cloneChecklistConfig(state.draft),
  };
  state.published = published;
  state.history = [published, ...state.history].slice(0, HISTORY_LIMIT);
  persist();
  return getChecklistAdminState();
}

// ---------------------------------------------------------------- sample photos

const IMAGE_TYPES: Record<string, { ext: string; magic: (b: Buffer) => boolean }> = {
  'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: 'png', magic: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  'image/webp': { ext: 'webp', magic: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
};
export const MAX_SAMPLE_PHOTO_BYTES = 5 * 1024 * 1024;

/** Saves an uploaded sample photo (JPEG / PNG / WebP data URL) and returns its public address. */
export function saveSamplePhoto(dataUrl: unknown): { url: string; bytes: number } {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl || ''));
  if (!match) throw new ChecklistError('Only JPEG, PNG or WebP photos can be uploaded.');
  const type = IMAGE_TYPES[match[1]];
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length === 0) throw new ChecklistError('The photo is empty.');
  if (bytes.length > MAX_SAMPLE_PHOTO_BYTES) throw new ChecklistError('The photo is larger than 5 MB.');
  if (!type.magic(bytes)) throw new ChecklistError('The file is not a valid photo.');
  if (!fs.existsSync(SAMPLE_PHOTO_DIR)) fs.mkdirSync(SAMPLE_PHOTO_DIR, { recursive: true });
  const name = `${new Date().toISOString().slice(0, 10)}_${crypto.randomBytes(8).toString('hex')}.${type.ext}`;
  fs.writeFileSync(path.join(SAMPLE_PHOTO_DIR, name), bytes);
  return { url: `/sample-photos/cms/${name}`, bytes: bytes.length };
}

// ---------------------------------------------------------------- Malaysia calendar day

const KL_DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kuala_Lumpur', weekday: 'short' });
const KL_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' });
const DAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function getMalaysiaToday(now: Date = new Date()) {
  const dayOfWeek = DAY_INDEX[KL_DAY.format(now)] ?? new Date(now.getTime() + 8 * 3600_000).getUTCDay();
  return { date: KL_DATE.format(now), dayOfWeek };
}
