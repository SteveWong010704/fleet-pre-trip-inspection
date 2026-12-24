import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { RbacRole, RbacUser, ADMIN_FEATURES, SENIOR_SPV_ROLE, EXECUTIVE_SPV_ROLE, MULTI_DEPOT_ROLES, isMultiDepotRole, parseAssignedDepots, formatAssignedDepots } from '../src/types';
import { verifyPassword, hashPassword, passwordForStorage, isHashingEnabled } from './passwordHash';
import { DATA_DIR } from './paths';


const RBAC_FILE = path.join(DATA_DIR, 'rbac_store.json');
const RBAC_BACKUP_FILE = path.join(DATA_DIR, 'rbac_store.json.bak');

export interface RbacStoreState {
  users: RbacUser[];
  roles: RbacRole[];
  /** One-time changes already applied to this store */
  migrations?: string[];
}

const ALL_FEATURE_IDS = ADMIN_FEATURES.map(f => f.id);

export const GLOBAL_ADMIN_ROLE = 'Global Admin';

export function isGlobalAdminRoleName(roleName?: string | null): boolean {
  return String(roleName || '').trim().toLowerCase() === GLOBAL_ADMIN_ROLE.toLowerCase();
}

function isGlobalAdminUser(user: Pick<RbacUser, 'username' | 'role'>): boolean {
  return user.username.toLowerCase() === 'steve' || isGlobalAdminRoleName(user.role);
}

/** Who is making a change in User Management (taken from the verified session, never the request body). */
export interface RbacActor {
  username: string;
  isGlobalAdmin: boolean;
}

/** The stored password (or its hash) of a staff account; only to notice that it was changed */
export function getStaffPassword(username: string): string | undefined {
  const clean = String(username || '').trim().toLowerCase();
  return rbacStore.users.find(u => u.username.toLowerCase() === clean)?.password;
}

const MIN_PASSWORD_LENGTH = 4;

/** Nobody can add to a position, or to their own account, what they may not do themselves. */
function checkWithinOwnRights(actor: RbacActor | undefined, permissions: string[], what: string): void {
  if (!actor || actor.isGlobalAdmin) return;
  const own = getStaffAccess(actor.username)?.permissions || [];
  const more = permissions.filter(p => !own.includes(p));
  if (more.length > 0) {
    throw new RbacForbiddenError(`Only a Global Admin can ${what}: it includes permissions you do not have (${more.join(', ')})`);
  }
}
const permissionsOfRole = (roleName: string): string[] =>
  rbacStore.roles.find(r => r.name.toLowerCase() === roleName.trim().toLowerCase())?.permissions || [];

/** An error the API answers with 403 instead of 400. */
export class RbacForbiddenError extends Error {
  status = 403;
}

/**
 * Current access of a staff account, read from the store on every request, so a deactivated
 * account or a removed permission stops working immediately instead of at the next login.
 */
export function getStaffAccess(username: string): {
  username: string;
  name: string;
  role: string;
  isGlobalAdmin: boolean;
  permissions: string[];
} | null {
  const clean = String(username || '').trim().toLowerCase();
  const user = rbacStore.users.find(u => u.username.toLowerCase() === clean);
  if (!user || !user.active) return null;
  if (isGlobalAdminUser(user)) {
    return { username: user.username, name: user.name, role: user.role, isGlobalAdmin: true, permissions: [...ALL_FEATURE_IDS] };
  }
  const roleObj = rbacStore.roles.find(r => r.name.toLowerCase() === user.role.toLowerCase());
  return {
    username: user.username,
    name: user.name,
    role: user.role,
    isGlobalAdmin: false,
    permissions: roleObj ? [...roleObj.permissions] : [],
  };
}

export const DEFAULT_ROLES: RbacRole[] = [
  {
    id: 'global_admin',
    name: 'Global Admin',
    description: 'Full unconstrained system authority over all branches, fleets, users, and regulatory audits.',
    isSystem: true,
    permissions: [...ALL_FEATURE_IDS],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'logistic_admin',
    name: 'Logistic Admin',
    description: 'Fleet catalog management, operations depot & route allocation, bulk spreadsheet uploads, and vehicle QR decals.',
    isSystem: false,
    permissions: ['fleet', 'truck_status', 'operations', 'bulk', 'qr', 'history', 'qa_pattern'],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'sales_operation',
    name: 'Sales Operation',
    description: 'Executive analytics inspection compliance trends, depot route status, and historical audit certificate review.',
    isSystem: false,
    permissions: ['analytics', 'operations', 'history', 'qa_pattern'],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'logistics_manager',
    name: 'Logistics Manager',
    description: 'Depot-level operational oversight, vehicle readiness, driver dispatch compliance, and audit record analysis.',
    isSystem: false,
    permissions: ['analytics', 'fleet', 'operations', 'history', 'qa_pattern', 'bulk', 'qr'],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'feeder_admin',
    name: 'Feeder Admin',
    description: 'Heavy feeder / long-haul APAD compliance tracking, line-haul route status, and QR badge verification.',
    isSystem: false,
    permissions: ['fleet', 'operations', 'history', 'qa_pattern', 'qr'],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'senior_spv',
    name: SENIOR_SPV_ROLE,
    description: 'Multi-depot senior supervisor: compliance analytics, vehicles, drivers, inspection audits and QA patterns across the assigned depots.',
    isSystem: false,
    permissions: ['analytics', 'fleet', 'drivers', 'history', 'qa_pattern'],
    createdAt: new Date().toISOString(),
  },
  {
    id: 'executive_spv',
    name: EXECUTIVE_SPV_ROLE,
    description: 'Multi-depot supervisor: compliance analytics, vehicles, drivers, inspection audits and QA patterns across the assigned depots.',
    isSystem: false,
    permissions: ['analytics', 'fleet', 'drivers', 'history', 'qa_pattern'],
    createdAt: new Date().toISOString(),
  },
];

/**
 * Normalises a depot assignment ('ALL', 'BL' or 'BL,KL') and enforces that only the
 * Senior SPV and Executive SPV roles may hold more than one depot.
 */
function normalizeDepotAssignment(value: string | string[] | undefined, roleName: string): string {
  const depots = formatAssignedDepots(value);
  if (parseAssignedDepots(depots).length > 1 && !isMultiDepotRole(roleName)) {
    const allowed = MULTI_DEPOT_ROLES.map((role) => `"${role}"`).join(' and ');
    throw new Error(`Only the ${allowed} roles can be assigned to more than one depot`);
  }
  return depots;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,20}$/;

/** '' = no email. Anything else must look like an address. */
export function normalizeStaffEmail(value: unknown): string {
  const email = String(value ?? '').trim().toLowerCase();
  if (email && (email.length > 254 || !EMAIL_RE.test(email))) {
    throw new Error(`"${email}" is not a valid email address`);
  }
  return email;
}

/**
 * Password for the primary Global Admin ("steve") ONLY when that account has none yet
 * (first run, or an empty store). Taken from ADMIN_PASSWORD in .env; if that is unset a
 * random one is generated and printed once. It is never a hard-coded value.
 */
function getBootstrapAdminPassword(): string {
  const fromEnv = (process.env.ADMIN_PASSWORD || '').trim();
  if (fromEnv.length >= 8) return fromEnv;
  const generated = crypto.randomBytes(12).toString('base64url');
  console.warn('==================================================================');
  console.warn('[RBAC] No ADMIN_PASSWORD set in .env. Generated a one-time password');
  console.warn(`[RBAC] for admin user "steve": ${generated}`);
  console.warn('[RBAC] Log in and change it in User Management & RBAC.');
  console.warn('==================================================================');
  return generated;
}

function buildDefaultGlobalAdmin(): RbacUser {
  return {
    username: 'steve',
    name: 'Administrator',
    password: getBootstrapAdminPassword(),
    role: 'Global Admin',
    assignedDepot: 'ALL',
    active: true,
    createdAt: new Date().toISOString(),
  };
}

let rbacStore: RbacStoreState = {
  users: [],
  roles: [],
};

function saveRbacStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const json = JSON.stringify(rbacStore, null, 2);
    const tmp = `${RBAC_FILE}.tmp`;
    fs.writeFileSync(tmp, json, 'utf-8');
    fs.renameSync(tmp, RBAC_FILE);
    fs.copyFileSync(RBAC_FILE, RBAC_BACKUP_FILE);
  } catch (err) {
    console.error('[RBAC Storage Error] Failed to persist rbac_store.json:', err);
  }
}

export function initRbacStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    if (fs.existsSync(RBAC_FILE)) {
      try {
        const raw = fs.readFileSync(RBAC_FILE, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.users) && Array.isArray(parsed.roles)) {
          rbacStore = parsed;
        }
      } catch (err) {
        console.error('[RBAC Error] Primary rbac_store.json corrupted, checking backup:', err);
        if (fs.existsSync(RBAC_BACKUP_FILE)) {
          try {
            const rawBak = fs.readFileSync(RBAC_BACKUP_FILE, 'utf-8');
            rbacStore = JSON.parse(rawBak);
          } catch {}
        }
      }
    }

    // Ensure default roles exist
    if (!rbacStore.roles || rbacStore.roles.length === 0) {
      rbacStore.roles = [...DEFAULT_ROLES];
    } else {
      // Ensure Global Admin role always has all permissions
      const globalAdminRole = rbacStore.roles.find(r => r.id === 'global_admin' || r.name.toLowerCase() === 'global admin');
      if (globalAdminRole) {
        globalAdminRole.permissions = [...ALL_FEATURE_IDS];
        globalAdminRole.isSystem = true;
      } else {
        rbacStore.roles.unshift({ ...DEFAULT_ROLES[0] });
      }

      // Check if any default position is missing and add it
      for (const defRole of DEFAULT_ROLES) {
        const exists = rbacStore.roles.some(r => r.name.toLowerCase() === defRole.name.toLowerCase() || r.id === defRole.id);
        if (!exists) {
          rbacStore.roles.push({ ...defRole });
        }
      }
    }

    // Truck Status is new: the existing Logistic Admin position gets it once (it can be taken away again)
    const migrations = (rbacStore.migrations ||= []);
    if (!migrations.includes('truck_status')) {
      const logistic = rbacStore.roles.find(r => r.id === 'logistic_admin' || r.name.toLowerCase() === 'logistic admin');
      if (logistic && !logistic.permissions.includes('truck_status')) logistic.permissions.push('truck_status');
      migrations.push('truck_status');
    }

    // Ensure Steve Global Admin account always exists
    if (!rbacStore.users || rbacStore.users.length === 0) {
      rbacStore.users = [buildDefaultGlobalAdmin()];
    } else {
      const steve = rbacStore.users.find(u => u.username.toLowerCase() === 'steve');
      if (!steve) {
        rbacStore.users.unshift(buildDefaultGlobalAdmin());
      } else {
        // Enforce Steve is always Global Admin, active, and has required credentials
        steve.role = 'Global Admin';
        steve.assignedDepot = 'ALL';
        steve.active = true;
        if (!steve.password) {
          steve.password = getBootstrapAdminPassword();
        } else if (
          (process.env.RESET_ADMIN_PASSWORD || '').trim().toLowerCase() === 'true' &&
          (process.env.ADMIN_PASSWORD || '').trim().length >= 8
        ) {
          // Recovery switch for someone with access to .env: set RESET_ADMIN_PASSWORD=true
          // plus ADMIN_PASSWORD, restart once, then remove RESET_ADMIN_PASSWORD again.
          steve.password = (process.env.ADMIN_PASSWORD || '').trim();
          console.warn('[RBAC] Password of "steve" was reset from ADMIN_PASSWORD (RESET_ADMIN_PASSWORD=true). Remove that switch now.');
        }
      }
    }

    saveRbacStore();
    console.log(`[RBAC Service] Initialized successfully. ${rbacStore.users.length} users, ${rbacStore.roles.length} roles configured.`);
  } catch (err) {
    console.error('[RBAC Service] Initialization failed:', err);
  }
}

// ===================== ROLES & PERMISSION MATRIX =====================

export function getRbacRoles(): RbacRole[] {
  return rbacStore.roles;
}

export function createRbacRole(data: { name: string; description?: string; permissions?: string[] }, actor?: RbacActor): RbacRole {
  const cleanName = data.name.trim();
  if (!cleanName) {
    throw new Error('Role / Position name is required');
  }

  const existing = rbacStore.roles.find(r => r.name.toLowerCase() === cleanName.toLowerCase());
  if (existing) {
    throw new Error(`Role with name "${cleanName}" already exists`);
  }
  checkWithinOwnRights(actor, data.permissions || [], 'create this position');

  const id = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '_');
  const newRole: RbacRole = {
    id: `${id}_${Date.now().toString(36)}`,
    name: cleanName,
    description: (data.description || `Custom position for ${cleanName}`).trim(),
    isSystem: false,
    permissions: Array.isArray(data.permissions) ? data.permissions.filter(p => ALL_FEATURE_IDS.includes(p)) : [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  rbacStore.roles.push(newRole);
  saveRbacStore();
  return newRole;
}

export function updateRbacRole(roleId: string, updates: { name?: string; description?: string; permissions?: string[] }, actor?: RbacActor): RbacRole {
  const role = rbacStore.roles.find(r => r.id === roleId);
  if (!role) {
    throw new Error(`Role with ID "${roleId}" not found`);
  }
  checkWithinOwnRights(actor, [...role.permissions, ...(updates.permissions || [])], 'change this position');

  if (updates.name && !role.isSystem) {
    const cleanName = updates.name.trim();
    const duplicate = rbacStore.roles.find(r => r.id !== roleId && r.name.toLowerCase() === cleanName.toLowerCase());
    if (duplicate) {
      throw new Error(`Another role with name "${cleanName}" already exists`);
    }
    // Also update any users associated with the old role name
    const oldName = role.name;
    role.name = cleanName;
    for (const u of rbacStore.users) {
      if (u.role === oldName) {
        u.role = cleanName;
      }
    }
  }

  if (updates.description !== undefined) {
    role.description = updates.description.trim();
  }

  if (Array.isArray(updates.permissions)) {
    if (role.isSystem || role.name === 'Global Admin') {
      // Global Admin retains all features
      role.permissions = [...ALL_FEATURE_IDS];
    } else {
      role.permissions = updates.permissions.filter(p => ALL_FEATURE_IDS.includes(p));
    }
  }

  role.updatedAt = new Date().toISOString();
  saveRbacStore();
  return role;
}

export function deleteRbacRole(roleId: string, actor?: RbacActor): boolean {
  const role = rbacStore.roles.find(r => r.id === roleId);
  if (!role) return false;
  checkWithinOwnRights(actor, role.permissions, 'delete this position');
  if (role.isSystem || role.name === 'Global Admin') {
    throw new Error('System role "Global Admin" cannot be deleted');
  }

  // Check if any users currently have this role
  const assignedUsers = rbacStore.users.filter(u => u.role === role.name);
  if (assignedUsers.length > 0) {
    throw new Error(`Cannot delete role "${role.name}" because ${assignedUsers.length} user(s) are currently assigned to it.`);
  }

  rbacStore.roles = rbacStore.roles.filter(r => r.id !== roleId);
  saveRbacStore();
  return true;
}

// ===================== USER MANAGEMENT =====================

export function getRbacUsers(): Omit<RbacUser, 'password'>[] {
  return rbacStore.users.map(({ password, ...rest }) => rest);
}

export async function createRbacUser(data: {
  username: string;
  name: string;
  password?: string;
  role: string;
  assignedDepot: string | string[];
  email?: string;
  receiveReports?: boolean;
}, actor?: RbacActor): Promise<RbacUser> {
  const cleanUsername = data.username.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '');
  if (!cleanUsername || cleanUsername.length < 2) {
    throw new Error('Username must be at least 2 alphanumeric characters');
  }

  const existing = rbacStore.users.find(u => u.username.toLowerCase() === cleanUsername);
  if (existing) {
    throw new Error(`Username "${cleanUsername}" is already taken`);
  }

  const cleanName = data.name.trim();
  if (!cleanName) {
    throw new Error('Full Name is required');
  }

  const cleanPassword = (data.password || '').trim();
  if (cleanPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
  }

  // Verify role exists
  const roleMatch = rbacStore.roles.find(r => r.name.toLowerCase() === data.role.trim().toLowerCase());
  const roleName = roleMatch ? roleMatch.name : data.role.trim();
  if (actor && !actor.isGlobalAdmin && isGlobalAdminRoleName(roleName)) {
    throw new RbacForbiddenError('Only a Global Admin can create another Global Admin');
  }

  if (data.receiveReports && !normalizeStaffEmail(data.email)) {
    throw new Error('Enter an email address to receive the daily reports');
  }

  const newUser: RbacUser = {
    username: cleanUsername,
    name: cleanName,
    password: await passwordForStorage(cleanPassword),
    role: roleName,
    assignedDepot: normalizeDepotAssignment(data.assignedDepot, roleName),
    active: true,
    ...(normalizeStaffEmail(data.email) ? { email: normalizeStaffEmail(data.email) } : {}),
    ...(data.receiveReports ? { receiveReports: true } : {}),
    createdAt: new Date().toISOString(),
  };

  rbacStore.users.push(newUser);
  saveRbacStore();

  const { password, ...safeUser } = newUser;
  return safeUser as RbacUser;
}

export async function updateRbacUser(
  username: string,
  updates: {
    name?: string;
    password?: string;
    role?: string;
    assignedDepot?: string | string[];
    active?: boolean;
    email?: string;
    receiveReports?: boolean;
  },
  actor?: RbacActor
): Promise<Omit<RbacUser, 'password'>> {
  const cleanUsername = username.trim().toLowerCase();
  const user = rbacStore.users.find(u => u.username.toLowerCase() === cleanUsername);
  if (!user) {
    throw new Error(`User "${username}" not found`);
  }
  if (actor && !actor.isGlobalAdmin) {
    if (isGlobalAdminUser(user)) {
      throw new RbacForbiddenError('Only a Global Admin can change a Global Admin account');
    }
    if (updates.role && isGlobalAdminRoleName(updates.role)) {
      throw new RbacForbiddenError('Only a Global Admin can give the Global Admin role');
    }
    if (updates.role && user.username.toLowerCase() === actor.username.toLowerCase()) {
      checkWithinOwnRights(actor, permissionsOfRole(updates.role), 'give you this position');
    }
  }
  const newPassword = (updates.password || '').trim();
  if (newPassword && newPassword.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
  }

  // Work out the resulting role and depots first, so an invalid combination changes nothing
  let nextRole = user.role;
  if (updates.role) {
    if (user.username === 'steve' && updates.role !== 'Global Admin') {
      throw new Error('Global Admin user "steve" cannot be demoted');
    }
    const roleMatch = rbacStore.roles.find(r => r.name.toLowerCase() === updates.role!.trim().toLowerCase());
    nextRole = roleMatch ? roleMatch.name : updates.role.trim();
  }
  if (user.username === 'steve' && updates.active === false) {
    throw new Error('Primary Global Admin "steve" cannot be deactivated');
  }
  const nextDepot = normalizeDepotAssignment(
    updates.assignedDepot !== undefined ? updates.assignedDepot : user.assignedDepot,
    nextRole
  );
  const nextEmail = updates.email !== undefined ? normalizeStaffEmail(updates.email) : user.email || '';
  const nextReports = typeof updates.receiveReports === 'boolean' ? updates.receiveReports : Boolean(user.receiveReports);
  if (nextReports && !nextEmail) {
    throw new Error('Enter an email address to receive the daily reports');
  }

  if (updates.name) {
    user.name = updates.name.trim();
  }

  user.role = nextRole;
  user.assignedDepot = nextDepot;
  if (nextEmail) user.email = nextEmail;
  else delete user.email;
  if (typeof updates.receiveReports === 'boolean') {
    if (updates.receiveReports) user.receiveReports = true;
    else delete user.receiveReports;
  }

  if (newPassword) user.password = await passwordForStorage(newPassword);

  if (typeof updates.active === 'boolean') {
    user.active = updates.active;
  }

  saveRbacStore();
  const { password, ...safeUser } = user;
  return safeUser;
}

export function deleteRbacUser(username: string, actor?: RbacActor): boolean {
  const cleanUsername = username.trim().toLowerCase();
  if (cleanUsername === 'steve') {
    throw new Error('Primary Global Administrator "steve" cannot be deleted');
  }
  const target = rbacStore.users.find(u => u.username.toLowerCase() === cleanUsername);
  if (actor && !actor.isGlobalAdmin && target && isGlobalAdminUser(target)) {
    throw new RbacForbiddenError('Only a Global Admin can delete a Global Admin account');
  }

  const initialLen = rbacStore.users.length;
  rbacStore.users = rbacStore.users.filter(u => u.username.toLowerCase() !== cleanUsername);
  if (rbacStore.users.length === initialLen) return false;

  saveRbacStore();
  return true;
}

// ===================== AUTHENTICATION WITH RBAC RESOLUTION =====================

export async function verifyRbacLogin(
  usernameAttempt: string,
  passwordAttempt: string
): Promise<{
  success: boolean;
  admin?: {
    username: string;
    name: string;
    role: string;
    assignedDepot: string;
    permissions: string[];
  };
  message?: string;
}> {
  const cleanUser = usernameAttempt.trim().toLowerCase();
  const cleanPass = passwordAttempt.trim();

  // Find user in RBAC store
  const user = rbacStore.users.find(u => u.username.toLowerCase() === cleanUser);

  if (!user) {
    return { success: false, message: 'Invalid admin username or password.' };
  }

  if (!user.active) {
    return { success: false, message: 'This staff account has been deactivated. Please contact your Global Administrator.' };
  }

  // Stored value is a scrypt hash, or plaintext for accounts not migrated yet.
  // Only the stored password is accepted: no hard-coded or shared env password.
  const check = user.password ? await verifyPassword(user.password, cleanPass) : { ok: false, legacy: false };
  if (!check.ok) {
    return { success: false, message: 'Invalid admin username or password.' };
  }

  // Upgrade legacy plaintext to a hash on successful login (only when HASH_PASSWORDS=true)
  if (check.legacy && isHashingEnabled()) {
    try {
      user.password = await hashPassword(cleanPass);
    } catch (err) {
      console.error('[RBAC] Failed to upgrade password hash:', err);
    }
  }

  // Update last login
  user.lastLogin = new Date().toISOString();
  saveRbacStore();

  // Resolve permissions from role
  let permissions: string[] = [];
  if (user.role === 'Global Admin' || user.username === 'steve') {
    permissions = [...ALL_FEATURE_IDS];
  } else {
    const roleObj = rbacStore.roles.find(r => r.name.toLowerCase() === user.role.toLowerCase());
    permissions = roleObj ? roleObj.permissions : ['analytics'];
  }

  return {
    success: true,
    admin: {
      username: user.username,
      name: user.name,
      role: user.role,
      assignedDepot: user.assignedDepot || 'ALL',
      permissions,
    },
  };
}
