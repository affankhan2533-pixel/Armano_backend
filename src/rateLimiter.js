import crypto from 'crypto';
import { getMongoDb } from './db/mongodb.js';
import { getEnvConfig } from './config/env.js';

const DEFAULT_MAX_REQUESTS = 5;
const DEFAULT_WINDOW_SECONDS = 600;
const FALLBACK_MAX_ENTRIES = 5000;

const devFallbackStore = new Map();

function pruneFallbackStore(now) {
  if (devFallbackStore.size < FALLBACK_MAX_ENTRIES) return;
  for (const [k, v] of devFallbackStore.entries()) {
    if (now >= v.windowExpiresAt) {
      devFallbackStore.delete(k);
    }
  }
  while (devFallbackStore.size >= FALLBACK_MAX_ENTRIES) {
    const oldestKey = devFallbackStore.keys().next().value;
    if (oldestKey === undefined) break;
    devFallbackStore.delete(oldestKey);
  }
}

function getHeader(request, name) {
  if (!request?.headers) return null;
  if (typeof request.headers.get === 'function') {
    return request.headers.get(name);
  }
  return request.headers[name.toLowerCase()] || null;
}

export function hashClientIdentifier(rawIdentifier) {
  const { isProd, rateLimitSalt } = getEnvConfig();
  if (isProd && !rateLimitSalt) {
    throw new Error('RATE_LIMIT_SALT must be configured in production.');
  }
  const salt = rateLimitSalt || 'armano_dev_rate_limit_salt_local';
  const normalized = (rawIdentifier || 'unknown-client').trim().toLowerCase();
  return crypto.createHmac('sha256', salt).update(normalized).digest('hex');
}

/**
 * Extract client IP safely:
 * - Only trusts proxy forwarding headers when TRUST_PROXY_HEADERS=true or platform-injected cf-connecting-ip / x-vercel-forwarded-for is used.
 * - Falls back to socket remoteAddress when available.
 */
export function extractClientIp(request) {
  const { trustProxyHeaders } = getEnvConfig();

  const socketIp = request?.socket?.remoteAddress || null;

  if (trustProxyHeaders) {
    const vercelIp = getHeader(request, 'x-vercel-forwarded-for');
    if (vercelIp) {
      const first = vercelIp.split(',')[0].trim();
      if (first) return first;
    }

    const cfIp = getHeader(request, 'cf-connecting-ip');
    if (cfIp && cfIp.trim()) return cfIp.trim();

    const realIp = getHeader(request, 'x-real-ip');
    if (realIp && realIp.trim()) return realIp.trim();

    const forwardedFor = getHeader(request, 'x-forwarded-for');
    if (forwardedFor) {
      const parts = forwardedFor.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }

  return socketIp || '127.0.0.1';
}

/**
 * Namespaced atomic rate limit check backed by MongoDB (TTL auto-expiry).
 */
export async function checkRateLimit(
  request,
  {
    namespace = 'rfq',
    maxRequests = DEFAULT_MAX_REQUESTS,
    windowSeconds = DEFAULT_WINDOW_SECONDS,
    extraKey = '',
  } = {}
) {
  const clientIp = extractClientIp(request);
  const clientHash = hashClientIdentifier(`${clientIp}:${extraKey}`);
  const bucketKey = `${namespace}:${clientHash}`;
  const nowMs = Date.now();
  const now = new Date(nowMs);
  const expiresAt = new Date(nowMs + windowSeconds * 1000);

  try {
    const db = await getMongoDb();
    if (db) {
      const col = db.collection('rfq_rate_limits');
      // Atomic window check/reset/increment via MongoDB aggregation pipeline update
      const result = await col.findOneAndUpdate(
        { key: bucketKey },
        [
          {
            $set: {
              key: bucketKey,
              client_hash: clientHash,
              namespace,
              _isExpired: {
                $or: [
                  { $eq: [{ $ifNull: ['$window_start', null] }, null] },
                  { $lte: ['$expires_at', now] },
                ],
              },
            },
          },
          {
            $set: {
              window_start: { $cond: ['$_isExpired', now, '$window_start'] },
              expires_at: { $cond: ['$_isExpired', expiresAt, '$expires_at'] },
              request_count: {
                $cond: [
                  '$_isExpired',
                  1,
                  {
                    $cond: [
                      { $lt: ['$request_count', maxRequests] },
                      { $add: ['$request_count', 1] },
                      '$request_count',
                    ],
                  },
                ],
              },
              _wasExceeded: {
                $cond: [
                  '$_isExpired',
                  false,
                  { $gte: ['$request_count', maxRequests] },
                ],
              },
              updated_at: now,
            },
          },
          { $unset: '_isExpired' },
        ],
        { upsert: true, returnDocument: 'after' }
      );

      if (result) {
        const resetInSeconds = Math.max(
          1,
          Math.ceil((new Date(result.expires_at).getTime() - nowMs) / 1000)
        );
        return {
          allowed: !result._wasExceeded,
          currentCount: result.request_count,
          resetInSeconds,
          source: 'mongodb-persistent',
        };
      }
    }
  } catch (err) {
    console.warn('[RATE_LIMIT_WARNING] MongoDB rate limiter failed, using bounded fallback:', err.message);
  }

  // Bounded memory fallback (only when MongoDB is unconfigured or unreachable)
  pruneFallbackStore(nowMs);
  const existing = devFallbackStore.get(bucketKey);

  if (!existing || nowMs >= existing.windowExpiresAt) {
    devFallbackStore.set(bucketKey, {
      count: 1,
      windowExpiresAt: nowMs + windowSeconds * 1000,
    });
    return {
      allowed: true,
      currentCount: 1,
      resetInSeconds: windowSeconds,
      source: 'memory-fallback',
    };
  }

  const resetInSeconds = Math.max(1, Math.round((existing.windowExpiresAt - nowMs) / 1000));
  if (existing.count < maxRequests) {
    existing.count += 1;
    devFallbackStore.set(bucketKey, existing);
    return {
      allowed: true,
      currentCount: existing.count,
      resetInSeconds,
      source: 'memory-fallback',
    };
  }

  return {
    allowed: false,
    currentCount: existing.count,
    resetInSeconds,
    source: 'memory-fallback',
  };
}

export async function checkRfqRateLimit(request) {
  return checkRateLimit(request, {
    namespace: 'rfq',
    maxRequests: DEFAULT_MAX_REQUESTS,
    windowSeconds: DEFAULT_WINDOW_SECONDS,
  });
}
