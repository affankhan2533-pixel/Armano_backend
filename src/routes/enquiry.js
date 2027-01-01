import crypto from 'crypto';
import { validateRfqPayload } from '../validation.js';
import { checkRfqRateLimit, extractClientIp } from '../rateLimiter.js';
import { verifyTurnstileToken } from '../turnstile.js';
import { getMongoDb } from '../db/mongodb.js';
import { listProducts, countProducts } from '../repositories/productRepository.js';
import { createRfqWithPassport, updateRfqEmailStatus } from '../repositories/rfqRepository.js';
import { getBusinessSettings } from '../repositories/settingsAndAnalyticsRepository.js';
import { sendRfqNotificationEmail } from '../email.js';
import { getHeaderAdapter, HttpError, readJsonBody, sendJson } from '../http/utils.js';
import { verifySameOrigin } from '../auth/adminAuth.js';
import { getEnvConfig } from '../config/env.js';

const MAX_PAYLOAD_BYTES = 64 * 1024;

export function generateReferenceNumber() {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomHex = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `RFQ-${dateStr}-${randomHex}`;
}

export async function handleEnquiryRequest(req, res, parsedBody = null) {
  const method = req.method;

  if (method === 'OPTIONS') {
    sendJson(req, res, 204, '');
    return;
  }

  if (method === 'GET') {
    sendJson(
      req,
      res,
      405,
      {
        success: false,
        error: 'Method Not Allowed. Enquiries must be submitted via POST.',
        code: 'METHOD_NOT_ALLOWED',
      },
      { Allow: 'POST' }
    );
    return;
  }

  if (method !== 'POST') {
    sendJson(req, res, 405, {
      success: false,
      error: `Method ${method} Not Allowed`,
      code: 'METHOD_NOT_ALLOWED',
    });
    return;
  }

  try {
    if (!verifySameOrigin(req)) {
      sendJson(req, res, 403, {
        success: false,
        error: 'Cross-origin request rejected.',
        code: 'FORBIDDEN_ORIGIN',
      });
      return;
    }

    const body = parsedBody !== null ? parsedBody : await readJsonBody(req, MAX_PAYLOAD_BYTES);
    const reqAdapter = getHeaderAdapter(req);

    // 1. Rate Limiting
    const rateLimit = await checkRfqRateLimit(reqAdapter);
    if (!rateLimit.allowed) {
      sendJson(
        req,
        res,
        429,
        {
          success: false,
          error:
            'Quotation request limit reached. Please wait before submitting again, or contact our Mumbai workshop desk directly at +91 8591897469.',
          code: 'RATE_LIMITED',
          retryAfter: rateLimit.resetInSeconds,
        },
        { 'Retry-After': String(rateLimit.resetInSeconds) }
      );
      return;
    }

    // 2. Cloudflare Turnstile Verification
    const turnstileToken = body.turnstile_token || body['cf-turnstile-response'];
    const clientIp = extractClientIp(reqAdapter);
    const turnstileResult = await verifyTurnstileToken(turnstileToken, clientIp);

    if (!turnstileResult.success) {
      sendJson(req, res, 400, {
        success: false,
        error: turnstileResult.error || 'Security verification failed.',
        code: 'SECURITY_CHALLENGE_FAILED',
      });
      return;
    }

    // 3. Load Authoritative Catalogue from MongoDB (if seeded)
    const db = await getMongoDb();
    const { isProd } = getEnvConfig();
    if (!db && isProd) {
      sendJson(req, res, 503, {
        success: false,
        error: 'Procurement database infrastructure is currently unconfigured.',
        code: 'DATABASE_UNCONFIGURED',
      });
      return;
    }

    let catalogueProducts = null;
    if (db) {
      const totalDbProducts = await countProducts(db);
      if (totalDbProducts > 0) {
        catalogueProducts = await listProducts(db, { publishedOnly: true });
      }
    }

    // 4. Validate Payload (Check honeypot BEFORE !validation.valid)
    const validation = validateRfqPayload(body, catalogueProducts);
    if (validation.isBot) {
      console.warn('[SECURITY] Silent bot entrapment triggered');
      sendJson(req, res, 200, {
        success: true,
        reference: generateReferenceNumber(),
        message: 'Your commercial inquiry has been received.',
      });
      return;
    }

    if (!validation.valid) {
      sendJson(req, res, 400, {
        success: false,
        error: 'Please correct the highlighted fields before submitting.',
        code: 'VALIDATION_ERROR',
        errors: validation.errors,
      });
      return;
    }

    const rfqData = validation.data;
    let referenceNumber = generateReferenceNumber();
    let projectReference = referenceNumber.replace('RFQ-', 'AR-PRJ-');

    // 5. Atomic MongoDB Persistence (with duplicate reference retry)
    if (db) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await createRfqWithPassport(db, rfqData, referenceNumber, projectReference);
          break;
        } catch (err) {
          if (err?.code === 11000 && attempt < 2) {
            referenceNumber = generateReferenceNumber();
            projectReference = referenceNumber.replace('RFQ-', 'AR-PRJ-');
            continue;
          }
          console.error('[DATABASE_ERROR] RFQ persistence failed:', err.message);
          sendJson(req, res, 500, {
            success: false,
            error: 'We were unable to record your quotation draft at this time. Please call our factory desk directly at +91 8591897469.',
            code: 'PERSISTENCE_FAILED',
          });
          return;
        }
      }
    }

    // 6. Transactional Email Dispatch (decoupled from DB confirmation)
    const settings = db ? await getBusinessSettings(db).catch(() => null) : null;
    const emailResult = await sendRfqNotificationEmail(rfqData, referenceNumber, settings);

    if (db) {
      await updateRfqEmailStatus(db, referenceNumber, emailResult.status).catch((err) => {
        console.warn('[EMAIL_STATUS_UPDATE_WARNING]', err.message);
      });
    }

    sendJson(req, res, 200, {
      success: true,
      reference: referenceNumber,
      projectReference,
      productSku: rfqData.product_sku,
      productName: rfqData.product_name,
      sku: rfqData.product_sku,
      message:
        'Your commercial quotation draft and Manufacturing Passport have been securely recorded. Our Mumbai manufacturing desk will review specifications and follow up with counter-sampling guidance.',
    });
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(req, res, err.status, {
        success: false,
        error: err.message,
        code: err.code,
        ...err.extra,
      });
      return;
    }
    console.error('[UNHANDLED_RFQ_ERROR]:', err.message);
    sendJson(req, res, 500, {
      success: false,
      error: 'An internal error occurred processing your quotation request.',
      code: 'INTERNAL_ERROR',
    });
  }
}
