import { checkMongoHealth, getMongoDb } from '../db/mongodb.js';
import {
  listProducts,
  listCategories,
  countProducts,
  getProductBySlug,
} from '../repositories/productRepository.js';
import { recordAnalyticsEvent, recordConsent } from '../repositories/settingsAndAnalyticsRepository.js';
import { checkRateLimit } from '../rateLimiter.js';
import { CURRENT_PRIVACY_POLICY_VERSION, sanitizeString } from '../validation.js';
import { products as seedProducts } from '../data/products.js';
import { categories as seedCategories } from '../data/categories.js';
import { getHeaderAdapter, HttpError, readJsonBody, sendJson } from '../http/utils.js';
import { verifySameOrigin } from '../auth/adminAuth.js';

const ALLOWED_EVENTS = ['page_view', 'product_view', 'rfq_started', 'rfq_submitted'];

export async function handleHealth(req, res) {
  if (req.method !== 'GET') {
    sendJson(req, res, 405, { success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
    return;
  }
  const dbHealth = await checkMongoHealth();
  const status = dbHealth.ok ? 200 : 503;
  sendJson(req, res, status, {
    status: dbHealth.ok ? 'ok' : 'degraded',
    service: 'armano-b2b-backend',
    timestamp: new Date().toISOString(),
    database: dbHealth,
  });
}

export async function handlePublicProducts(req, res, url) {
  if (req.method !== 'GET') {
    sendJson(req, res, 405, { success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
    return;
  }

  const slugParam = url.searchParams.get('slug');
  const categoryParam = url.searchParams.get('category');

  const db = await getMongoDb();
  if (db) {
    const total = await countProducts(db);
    if (total > 0) {
      if (slugParam) {
        const item = await getProductBySlug(db, slugParam, { publishedOnly: true });
        if (!item) {
          sendJson(req, res, 404, { success: false, error: 'Product not found', code: 'NOT_FOUND' });
          return;
        }
        sendJson(req, res, 200, { success: true, product: item, source: 'mongodb' });
        return;
      }
      const items = await listProducts(db, {
        publishedOnly: true,
        categorySlug: categoryParam || null,
      });
      sendJson(req, res, 200, { success: true, products: items, source: 'mongodb' });
      return;
    }
  }

  // Fallback only if DB is unconfigured or completely unseeded
  if (slugParam) {
    const found = seedProducts.find((p) => p.slug === slugParam);
    if (!found) {
      sendJson(req, res, 404, { success: false, error: 'Product not found', code: 'NOT_FOUND' });
      return;
    }
    sendJson(req, res, 200, { success: true, product: found, source: 'seed' });
    return;
  }
  const filtered = categoryParam ? seedProducts.filter((p) => p.category === categoryParam) : seedProducts;
  sendJson(req, res, 200, { success: true, products: filtered, source: 'seed' });
}

export async function handlePublicCategories(req, res) {
  if (req.method !== 'GET') {
    sendJson(req, res, 405, { success: false, error: 'Method Not Allowed', code: 'METHOD_NOT_ALLOWED' });
    return;
  }
  const db = await getMongoDb();
  if (db) {
    const items = await listCategories(db, { publishedOnly: true });
    if (items.length > 0) {
      sendJson(req, res, 200, { success: true, categories: items, source: 'mongodb' });
      return;
    }
  }
  sendJson(req, res, 200, { success: true, categories: seedCategories, source: 'seed' });
}

export async function handleAnalytics(req, res) {
  if (req.method !== 'POST') {
    sendJson(req, res, 405, { ok: false, error: 'Method Not Allowed' });
    return;
  }
  try {
    if (!verifySameOrigin(req)) {
      sendJson(req, res, 403, { ok: false, error: 'Forbidden origin' });
      return;
    }
    const rl = await checkRateLimit(getHeaderAdapter(req), {
      namespace: 'analytics',
      maxRequests: 120,
      windowSeconds: 60,
    });
    if (!rl.allowed) {
      sendJson(req, res, 429, { ok: false, error: 'Rate limit exceeded' });
      return;
    }

    const body = await readJsonBody(req, 4 * 1024);
    if (!body || !ALLOWED_EVENTS.includes(body.event_type)) {
      sendJson(req, res, 400, { ok: false, error: 'Invalid event_type' });
      return;
    }

    const db = await getMongoDb();
    if (!db) {
      sendJson(req, res, 200, { ok: true, recorded: false });
      return;
    }

    await recordAnalyticsEvent(db, {
      event_type: body.event_type,
      path: sanitizeString(body.path || '/', 200),
      product_sku: body.product_sku ? sanitizeString(body.product_sku, 50) : null,
      referrer_domain: body.referrer_domain ? sanitizeString(body.referrer_domain, 150) : null,
    });
    sendJson(req, res, 200, { ok: true, recorded: true });
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(req, res, err.status, { ok: false, error: err.message });
      return;
    }
    console.error('[ANALYTICS_ERROR]', err.message);
    sendJson(req, res, 500, { ok: false, error: 'Failed to record analytics event' });
  }
}

export async function handleConsent(req, res) {
  if (req.method !== 'POST') {
    sendJson(req, res, 405, { ok: false, error: 'Method Not Allowed' });
    return;
  }
  try {
    if (!verifySameOrigin(req)) {
      sendJson(req, res, 403, { ok: false, error: 'Forbidden origin' });
      return;
    }
    const rl = await checkRateLimit(getHeaderAdapter(req), {
      namespace: 'consent',
      maxRequests: 30,
      windowSeconds: 60,
    });
    if (!rl.allowed) {
      sendJson(req, res, 429, { ok: false, error: 'Rate limit exceeded' });
      return;
    }

    const body = await readJsonBody(req, 4 * 1024);
    if (!body || typeof body !== 'object') {
      sendJson(req, res, 400, { ok: false, error: 'Invalid payload' });
      return;
    }

    const db = await getMongoDb();
    if (db) {
      await recordConsent(db, {
        consent_type: 'cookie_preferences',
        essential_accepted: true,
        analytics_accepted: Boolean(body.analytics_accepted),
        policy_version: CURRENT_PRIVACY_POLICY_VERSION,
      });
    }
    sendJson(req, res, 200, { ok: true });
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(req, res, err.status, { ok: false, error: err.message });
      return;
    }
    console.error('[CONSENT_ERROR]', err.message);
    sendJson(req, res, 500, { ok: false, error: 'Failed to record consent' });
  }
}
