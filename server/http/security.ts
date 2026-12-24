import express from 'express';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { logger } from '../logger';
import { safeEqual } from '../passwordHash';
import { getStaffAccess, getStaffPassword } from '../rbacService';
import { getDriverByLogin, isActiveDriver } from '../storage';
import { clientIpOf } from './clientIp';
import { DATA_DIR } from '../paths';

// Moved verbatim from server.ts (rate limiting, JWT tokens, auth middleware, master password).

// Lightweight high-performance in-memory rate limiter
interface RateLimitEntry {
  count: number;
  resetTime: number;
}

/** Returns the bucket a request counts against, or null when this limiter does not apply to it. */
type RateLimitKeyFn = (req: express.Request) => string | null;

const clientIp: (req: express.Request) => string = clientIpOf;

export function createRateLimiter(
  windowMs: number,
  maxRequests: number,
  message: string,
  keyFn: RateLimitKeyFn = clientIp
) {
  const hitMap = new Map<string, RateLimitEntry>();

  // Cleanup expired entries periodically to prevent memory accumulation
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hitMap.entries()) {
      if (now > entry.resetTime) {
        hitMap.delete(key);
      }
    }
  }, Math.max(windowMs, 60000));
  if (cleanupTimer.unref) cleanupTimer.unref();

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = keyFn(req);
    if (key === null) return next();
    const now = Date.now();
    let entry = hitMap.get(key);

    if (!entry || now > entry.resetTime) {
      entry = { count: 1, resetTime: now + windowMs };
      hitMap.set(key, entry);
      return next();
    }

    entry.count++;
    if (entry.count > maxRequests) {
      const retryAfterSec = Math.ceil((entry.resetTime - now) / 1000);
      res.setHeader('Retry-After', retryAfterSec);
      return res.status(429).json({
        success: false,
        error: message,
        retryAfter: retryAfterSec,
      });
    }

    next();
  };
}

/** Runs several limiters in order; the first one that rejects ends the request. */
function chainLimiters(...limiters: express.RequestHandler[]): express.RequestHandler {
  return (req, res, next) => {
    let i = 0;
    const run = (): void => {
      if (i >= limiters.length) return next();
      const limiter = limiters[i++];
      limiter(req, res, run);
    };
    run();
  };
}

// Many drivers share one depot Wi-Fi / mobile carrier IP, so limits are counted per
// account (or per logged-in user), with a much higher per-IP ceiling as a backstop.
const loginAccountKey: RateLimitKeyFn = (req) => {
  const account = String(req.body?.username || req.body?.loginId || '').trim().toLowerCase();
  return `${clientIp(req)}|${account}`;
};
const userOrIpKey: RateLimitKeyFn = (req) => {
  const user = tryGetAuthUser(req);
  return user ? `user:${user.role}:${user.sub}` : `ip:${clientIp(req)}`;
};
const loggedInUserKey: RateLimitKeyFn = (req) => {
  const user = tryGetAuthUser(req);
  return user ? `user:${user.role}:${user.sub}` : null;
};
// Requests made before login (QR vehicle lookup, settings, version, login itself) can only be
// counted per IP. A driver page load makes ~5 of them, so this allows ~600 drivers a minute
// behind one shared IP. Login brute force is limited separately per account.
const anonymousIpKey: RateLimitKeyFn = (req) => (tryGetAuthUser(req) ? null : `ip:${clientIp(req)}`);

export const authRateLimiter = chainLimiters(
  createRateLimiter(60000, 25, 'Too many login attempts. Please wait 1 minute before trying again.', loginAccountKey),
  createRateLimiter(60000, 600, 'Too many login attempts. Please wait 1 minute before trying again.')
);
export const photoUploadLimiter = chainLimiters(
  createRateLimiter(60000, 120, 'Photo upload rate limit reached. Please wait a moment.', userOrIpKey),
  createRateLimiter(60000, 6000, 'Photo upload rate limit reached. Please wait a moment.')
);
export const backupHeavyLimiter = createRateLimiter(
  60000,
  15,
  'Backup action rate limit reached. Please wait a moment.'
);
export const generalApiLimiter = chainLimiters(
  createRateLimiter(60000, 600, 'API rate limit reached. Please slow down.', loggedInUserKey),
  createRateLimiter(60000, 3000, 'API rate limit reached. Please slow down.', anonymousIpKey),
  createRateLimiter(60000, 20000, 'API rate limit reached. Please slow down.')
);

// Cryptographic JWT Token Engine (Node native crypto, HMAC-SHA256)
// Security: Generate a robust persistent random key if not configured in environment
const JWT_SECRET_FILE = path.join(DATA_DIR, '.jwt_secret');
function getOrGenerateJwtSecret(): string {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16) {
    return process.env.JWT_SECRET.trim();
  }
  try {
    if (fs.existsSync(JWT_SECRET_FILE)) {
      const stored = fs.readFileSync(JWT_SECRET_FILE, 'utf-8').trim();
      if (stored.length >= 32) return stored;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(JWT_SECRET_FILE), { recursive: true });
    fs.writeFileSync(JWT_SECRET_FILE, generated, 'utf-8');
    return generated;
  } catch {
    return 'foms-auto-' + crypto.randomBytes(16).toString('hex');
  }
}
const JWT_SECRET = getOrGenerateJwtSecret();

export interface AuthTokenPayload {
  sub: string;       // driver loginId or admin username
  name: string;      // driver name or admin name
  role: 'admin' | 'driver';
  iat: number;       // issued at (epoch seconds)
  exp: number;       // expiration timestamp (epoch seconds)
  pw?: string;       // changes with the password: a new password ends the older sessions
}

function base64UrlEncode(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(str: string): string {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) {
    s += '=';
  }
  return Buffer.from(s, 'base64').toString('utf8');
}

/** Tells two passwords apart without giving anything about them away */
function passwordStamp(role: AuthTokenPayload['role'], sub: string): string {
  const password = role === 'driver' ? getDriverByLogin(sub)?.password : getStaffPassword(sub);
  return crypto.createHmac('sha256', JWT_SECRET).update(`password:${password || ''}`).digest('hex').slice(0, 16);
}

/** The account behind a session: still there, active, and with the password it was opened with */
function accountAllows(session: AuthTokenPayload): boolean {
  const active = session.role === 'driver' ? isActiveDriver(getDriverByLogin(session.sub)) : Boolean(getStaffAccess(session.sub));
  // Sessions from before December 2026 have no stamp; they end by themselves within a week
  return active && (session.pw === undefined || session.pw === passwordStamp(session.role, session.sub));
}

export function signToken(payload: Omit<AuthTokenPayload, 'iat' | 'exp' | 'pw'>, expiresInSeconds: number = 7 * 24 * 3600): string {
  const now = Math.floor(Date.now() / 1000);
  const fullPayload: AuthTokenPayload = {
    ...payload,
    iat: now,
    exp: now + expiresInSeconds,
    pw: passwordStamp(payload.role, payload.sub),
  };
  const header = { alg: 'HS256', typ: 'JWT' };
  const encHeader = base64UrlEncode(JSON.stringify(header));
  const encPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const signature = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${encHeader}.${encPayload}`)
    .digest();
  const encSignature = base64UrlEncode(signature);
  return `${encHeader}.${encPayload}.${encSignature}`;
}

export function verifyToken(token: string): AuthTokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.trim().split('.');
  if (parts.length !== 3) return null;
  const [encHeader, encPayload, encSignature] = parts;

  try {
    const expectedSig = crypto
      .createHmac('sha256', JWT_SECRET)
      .update(`${encHeader}.${encPayload}`)
      .digest();
    const actualSigBuf = Buffer.from(encSignature.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

    if (expectedSig.length !== actualSigBuf.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, actualSigBuf)) return null;

    const payload: AuthTokenPayload = JSON.parse(base64UrlDecode(encPayload));
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp && payload.exp < now) {
      return null; // Expired
    }
    return payload;
  } catch {
    return null;
  }
}

export function getBearerToken(req: express.Request): string | null {
  const authHeader = req.headers['authorization'];
  if (authHeader && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const customHeader = req.headers['x-auth-token'];
  if (customHeader && typeof customHeader === 'string') {
    return customHeader.trim();
  }
  // Query-string tokens end up in logs and browser history, so they are only accepted
  // for plain <a href> file downloads, which cannot send an Authorization header.
  const isDownloadLink =
    req.method === 'GET' && /^\/api\/backup\/(download|file)\//.test(req.originalUrl || req.url || '');
  if (isDownloadLink) {
    if (req.query?.authToken && typeof req.query.authToken === 'string') {
      return req.query.authToken.trim();
    }
    if (req.query?.token && typeof req.query.token === 'string' && req.query.token.includes('.')) {
      return req.query.token.trim();
    }
  }
  return null;
}

/** The signed-in user of a request, or null. Worked out once per request. */
export function tryGetAuthUser(req: express.Request): AuthTokenPayload | null {
  const known = (req as any).session as AuthTokenPayload | null | undefined;
  if (known !== undefined) return known;
  const token = getBearerToken(req);
  const session = token ? verifyToken(token) : null;
  return ((req as any).session = session && accountAllows(session) ? session : null);
}

// Middleware: Authenticate valid session (Driver or Admin)
export function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const user = tryGetAuthUser(req);
  if (!user) {
    const message = getBearerToken(req)
      ? 'Your sign-in has ended. Please sign in again.'
      : 'Authentication required: missing or invalid session token';
    return res.status(401).json({ success: false, message });
  }
  (req as any).user = user;
  next();
}

// Middleware: Enforce Admin role strictly (RBAC)
export function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const token = getBearerToken(req);
  if (!token) {
    return res.status(401).json({ success: false, message: 'Admin authentication required: please login as administrator' });
  }
  const payload = verifyToken(token);
  if (!payload) {
    return res.status(401).json({ success: false, message: 'Invalid or expired administrator session' });
  }
  if (payload.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Access denied: Administrator privileges required' });
  }
  // Checked on every request: an account that was switched off or deleted stops working at once
  if (!getStaffAccess(payload.sub)) {
    return res.status(403).json({ success: false, message: 'Access denied: this staff account is inactive or no longer exists' });
  }
  if (!accountAllows(payload)) {
    return res.status(401).json({ success: false, message: 'Your sign-in has ended because the password was changed. Please sign in again.' });
  }
  (req as any).user = payload;
  next();
}

/**
 * Middleware: a staff session that currently holds all `features` (checked against the live RBAC
 * store on every request). Global Admin always passes. Sets req.user and req.staff.
 */
export const requirePermission = (...features: string[]) =>
  staffWith(features, (has) => features.every(has));

/** The same for data that several screens show: one of the `features` is enough. */
export const requireAnyPermission = (...features: string[]) =>
  staffWith(features, (has) => features.some(has));

function staffWith(features: string[], isEnough: (has: (feature: string) => boolean) => boolean) {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    requireAdmin(req, res, () => {
      const user = (req as any).user as AuthTokenPayload;
      const access = getStaffAccess(user.sub);
      if (!access) {
        return res.status(403).json({ success: false, message: 'Access denied: this staff account is inactive or no longer exists' });
      }
      if (!isEnough((f) => access.permissions.includes(f))) {
        const missing = features.filter((f) => !access.permissions.includes(f));
        logger.warn('SECURITY', `Permission denied for ${access.username}: needs [${missing.join(', ')}] on ${req.method} ${req.originalUrl || req.url}`);
        return res.status(403).json({ success: false, message: `Access denied: your role does not have the "${missing.join('", "')}" permission` });
      }
      (req as any).staff = access;
      next();
    });
  };
}

// Master Security Password Verification (Protects database wipe, delete all, QR reset/edit)
// Configured via MASTER_SECURITY_PASSWORD in .env (never hard-coded). If unset, protected
// actions are refused (fail closed) until it is configured.
const MASTER_SECURITY_PASSWORD = (process.env.MASTER_SECURITY_PASSWORD || '').trim();
if (!MASTER_SECURITY_PASSWORD) {
  console.warn('[Security] MASTER_SECURITY_PASSWORD is not set in .env: wipe / QR reset / public-URL actions are disabled.');
}

export function verifySecurityPassword(req: express.Request): boolean {
  if (!MASTER_SECURITY_PASSWORD) return false;
  const entered = (
    req.body?.securityPassword ||
    req.headers['x-security-password'] ||
    ''
  ).toString().trim();
  return entered.length > 0 && safeEqual(entered, MASTER_SECURITY_PASSWORD);
}

export function requireSecurityPassword(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!verifySecurityPassword(req)) {
    logger.warn('SECURITY', `Security authorization failed on sensitive endpoint: ${req.method} ${req.originalUrl || req.url}`);
    return res.status(403).json({
      success: false,
      error: 'Security authorization failed: Incorrect master password.',
      message: 'Security authorization failed: Incorrect master password.',
    });
  }
  next();
}
