import { getEnvConfig } from '../config/env.js';

export class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function getSecurityHeaders(req) {
  const { corsAllowedOrigins, isProd } = getEnvConfig();
  const origin = req?.headers?.origin || '';

  const headers = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cache-Control': 'no-store',
  };

  if (isProd) {
    headers['Strict-Transport-Security'] = 'max-age=63072000; includeSubDomains; preload';
  }

  if (origin && corsAllowedOrigins.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
    headers['Access-Control-Allow-Credentials'] = 'true';
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PATCH, PUT, DELETE, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Authorization, X-Requested-With';
    headers['Vary'] = 'Origin';
  }

  return headers;
}

export function sendJson(req, res, status, body, extraHeaders = {}) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    ...getSecurityHeaders(req),
    ...extraHeaders,
  };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

export function sendCsv(req, res, filename, csvBody) {
  const headers = {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    ...getSecurityHeaders(req),
  };
  res.writeHead(200, headers);
  res.end(csvBody);
}

/**
 * Safely parse JSON body with strict UTF-8 byte ceiling (destroys stream on overflow).
 */
export async function readJsonBody(req, maxBytes = 64 * 1024) {
  const contentLength = req.headers['content-length'];
  if (contentLength && parseInt(contentLength, 10) > maxBytes) {
    throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Request payload exceeds maximum allowed size (${Math.round(maxBytes / 1024)} KB).`);
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      reject(err);
    };

    const onData = (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        if (typeof req.destroy === 'function') req.destroy();
        fail(new HttpError(413, 'PAYLOAD_TOO_LARGE', `Request payload exceeds maximum allowed size (${Math.round(maxBytes / 1024)} KB).`));
        return;
      }
      chunks.push(buf);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, 'INVALID_JSON', 'Malformed JSON payload.'));
      }
    };

    const onError = (err) => fail(err);

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
  });
}

export function getHeaderAdapter(req) {
  return {
    socket: req.socket,
    headers: {
      get: (h) => req.headers[h.toLowerCase()] || null,
    },
  };
}
