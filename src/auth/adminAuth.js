import crypto from 'crypto';
import { getMongoDb } from '../db/mongodb.js';
import {
  findActiveSessionWithAdmin,
  createAdminSessionRecord,
  logAuditEvent,
} from '../repositories/adminRepository.js';
import { extractClientIp, hashClientIdentifier } from '../rateLimiter.js';

export const ADMIN_SESSION_COOKIE = 'armano_admin_session';
const SESSION_TTL_HOURS = 8;

export function hashPassword(password) {
  if (!password || typeof password !== 'string' || password.length < 12) {
    throw new Error('Password must be at least 12 characters.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!password || !storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, originalHex] = parts;
  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const original = Buffer.from(originalHex, 'hex');
    if (derived.length !== original.length) return false;
    return crypto.timingSafeEqual(derived, original);
  } catch {
    return false;
  }
}

export function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function parseCookies(cookieHeader = '') {
  const result = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return result;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function serializeCookie(name, value, { expires, maxAge, httpOnly = true, secure = false, sameSite = 'Lax', path = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, `SameSite=${sameSite}`];
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  if (expires instanceof Date) parts.push(`Expires=${expires.toUTCString()}`);
  if (typeof maxAge === 'number') parts.push(`Max-Age=${maxAge}`);
  return parts.join('; ');
}

function getHeader(req, name) {
  if (!req?.headers) return null;
  if (typeof req.headers.get === 'function') return req.headers.get(name);
  return req.headers[name.toLowerCase()] || null;
}

/**
 * Strict Origin/Host CSRF protection for mutating endpoints.
 * In production, Origin is required and must strictly equal Host.
 */
export function verifySameOrigin(req) {
  if (process.env.NODE_ENV !== 'production') return true;
  const origin = getHeader(req, 'origin');
  const host = getHeader(req, 'host');
  if (!origin || !host) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    return originHost === host.toLowerCase();
  } catch {
    return false;
  }
}

export function hasAdminRole(admin, allowedRoles) {
  if (!admin || !admin.role) return false;
  if (!Array.isArray(allowedRoles) || allowedRoles.length === 0) return true;
  return allowedRoles.includes(admin.role);
}

export async function createAdminSession(adminId, req) {
  const db = await getMongoDb();
  if (!db) throw new Error('Database not configured.');

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 60 * 60 * 1000);
  const ipHash = hashClientIdentifier(extractClientIp(req));
  const userAgent = String(getHeader(req, 'user-agent') || '').slice(0, 280);

  await createAdminSessionRecord(db, { adminId, tokenHash, expiresAt, ipHash, userAgent });
  return { rawToken, expiresAt };
}

export async function getAuthenticatedAdminFromRequest(req) {
  try {
    const cookieHeader = getHeader(req, 'cookie') || '';
    const cookies = parseCookies(cookieHeader);
    const token = cookies[ADMIN_SESSION_COOKIE];
    if (!token) return null;

    const db = await getMongoDb();
    if (!db) return null;

    return await findActiveSessionWithAdmin(db, hashSessionToken(token));
  } catch {
    return null;
  }
}

export async function recordAdminAudit(req, payload) {
  try {
    const db = await getMongoDb();
    if (!db) return;
    const ipHash = req ? hashClientIdentifier(extractClientIp(req)) : null;
    await logAuditEvent(db, { ...payload, ipHash });
  } catch (err) {
    console.warn('[AUDIT_LOG_WARN]', err.message);
  }
}
