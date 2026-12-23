import crypto from 'crypto';
import { validateRfqPayload } from '../validation.js';
import { checkRfqRateLimit, extractClientIp } from '../rateLimiter.js';
import { verifyTurnstileToken } from '../turnstile.js';
import { getSupabaseServiceClient } from '../supabase.js';
import { sendRfqNotificationEmail } from '../email.js';

const MAX_PAYLOAD_BYTES = 64 * 1024;

/**
 * Generate a cryptographically secure, human-readable quotation reference number
 * Format: RFQ-YYYYMMDD-XXXXXX (e.g., RFQ-20261102-7A9B3C)
 */
export function generateReferenceNumber() {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randomHex = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `RFQ-${dateStr}-${randomHex}`;
}

/**
 * Handle Enquiry Requests (both native Node and Next.js / Express compatible)
 */
export async function handleEnquiryRequest(req, res, parsedBody = null) {
  const method = req.method;

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    });
    res.end();
    return;
  }

  if (method === 'GET') {
    res.writeHead(405, {
      'Content-Type': 'application/json',
      'Allow': 'POST',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify({
      success: false,
      error: 'Method Not Allowed. Enquiries must be submitted via POST.',
      code: 'METHOD_NOT_ALLOWED',
    }));
    return;
  }

  if (method !== 'POST') {
    res.writeHead(405, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(JSON.stringify({
      success: false,
      error: `Method ${method} Not Allowed`,
    }));
    return;
  }

  try {
    // 1. Check Content-Length if present
    const contentLength = req.headers['content-length'];
    if (contentLength && parseInt(contentLength, 10) > MAX_PAYLOAD_BYTES) {
      res.writeHead(413, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({
        success: false,
        error: 'Request payload exceeds maximum allowed size (64 KB).',
        code: 'PAYLOAD_TOO_LARGE',
      }));
      return;
    }

    // 2. Parse Body if not already parsed
    let body = parsedBody;
    if (!body) {
      body = await new Promise((resolve, reject) => {
        let raw = '';
        req.on('data', (chunk) => {
          raw += chunk;
          if (raw.length > MAX_PAYLOAD_BYTES) {
            reject(new Error('PAYLOAD_TOO_LARGE'));
          }
        });
        req.on('end', () => {
          try {
            resolve(raw ? JSON.parse(raw) : {});
          } catch {
            reject(new Error('INVALID_JSON'));
          }
        });
        req.on('error', reject);
      });
    }

    // Adapt request for rate limiter headers
    const reqAdapter = {
      headers: {
        get: (h) => req.headers[h.toLowerCase()] || null,
      },
    };

    // 3. Persistent Rate Limiting
    const rateLimit = await checkRfqRateLimit(reqAdapter);
    if (!rateLimit.allowed) {
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'Retry-After': String(rateLimit.resetInSeconds),
        'Access-Control-Allow-Origin': '*',
      });
      res.end(JSON.stringify({
        success: false,
        error: 'Quotation request limit reached. Please wait before submitting again, or contact our Mumbai workshop desk directly at +91 8591897469.',
        code: 'RATE_LIMITED',
        retryAfter: rateLimit.resetInSeconds,
      }));
      return;
    }

    // 4. Cloudflare Turnstile Verification
    const turnstileToken = body.turnstile_token || body['cf-turnstile-response'];
    const clientIp = extractClientIp(reqAdapter);
    const turnstileResult = await verifyTurnstileToken(turnstileToken, clientIp);

    if (!turnstileResult.success) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({
        success: false,
        error: turnstileResult.error || 'Security verification failed.',
        code: 'BOT_CHALLENGE_FAILED',
      }));
      return;
    }

    // 5. Schema Validation & Sanitization
    const validation = validateRfqPayload(body);
    if (!validation.valid) {
      res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({
        success: false,
        error: 'RFQ submission failed validation.',
        code: 'VALIDATION_ERROR',
        errors: validation.errors,
      }));
      return;
    }

    // 6. Honeypot check
    if (validation.isBot) {
      console.warn('[SECURITY] Silent bot entrapment triggered for IP:', clientIp);
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify({
        success: true,
        reference: generateReferenceNumber(),
        message: 'Your commercial inquiry has been received.',
      }));
      return;
    }

    const rfqData = validation.data;
    const referenceNumber = generateReferenceNumber();

    // 7. Supabase Database Persistence (aligned with 20261102_001_create_rfq_enquiries.sql)
    const supabase = getSupabaseServiceClient();
    let dbRecordId = null;

    if (supabase) {
      const dbPayload = {
        reference_number: referenceNumber,
        company_name: rfqData.company_name,
        contact_person: rfqData.contact_person,
        business_email: rfqData.business_email,
        phone_number: rfqData.phone_number,
        product_sku: rfqData.product_sku,
        product_name: rfqData.product_name,
        product_category: rfqData.product_category,
        provisional_quantity: rfqData.provisional_quantity,
        custom_quantity: rfqData.custom_quantity || null,
        customisation_requirements: rfqData.customisation_requirements || null,
        privacy_consent_at: rfqData.privacy_consent_at,
        privacy_policy_version: rfqData.privacy_policy_version,
        marketing_consent: rfqData.marketing_consent,
        email_status: 'pending',
        status: 'submitted',
      };

      const { data: inserted, error: dbError } = await supabase
        .from('rfq_enquiries')
        .insert([dbPayload])
        .select('id')
        .single();

      if (dbError) {
        console.error('[DATABASE_ERROR] RFQ insertion failed:', dbError.message);
      } else {
        dbRecordId = inserted?.id || null;
      }
    }

    // 8. Transactional Email Notification
    sendRfqNotificationEmail(
      {
        ...rfqData,
        db_id: dbRecordId,
      },
      referenceNumber
    ).catch((mailErr) => {
      console.warn('[EMAIL_DISPATCH_NOTICE] Email delivery non-blocking notice:', mailErr?.message);
    });

    // 9. Success Response
    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({
      success: true,
      reference: referenceNumber,
      message: 'Quotation request recorded for engineering review. Physical counter-sampling scheduled on commercial inquiry.',
      sku: rfqData.product_sku,
      productName: rfqData.product_name,
    }));
  } catch (err) {
    console.error('[UNHANDLED_RFQ_ERROR]:', err);
    res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
    res.end(JSON.stringify({
      success: false,
      error: 'An internal error occurred processing your quotation request.',
      code: 'SERVER_ERROR',
    }));
  }
}
