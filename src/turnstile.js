import { getEnvConfig } from './config/env.js';

const CLOUDFLARE_SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_TIMEOUT_MS = 5000;

/**
 * Verify Cloudflare Turnstile token server-side.
 * Fails closed in production: test bypass tokens are strictly disallowed when NODE_ENV === 'production'.
 */
export async function verifyTurnstileToken(token, clientIp = '') {
  const { isProd, turnstileSecretKey, allowTestTurnstile } = getEnvConfig();

  if (allowTestTurnstile) {
    if (token === 'TEST_PASS_TOKEN' || token === '1x0000000000000000000000000000000AA') {
      return { success: true, simulated: true };
    }
    if (token === 'TEST_FAIL_TOKEN' || token === '2x0000000000000000000000000000000AA') {
      return { success: false, error: 'Invalid security verification token.' };
    }
  }

  if (!turnstileSecretKey) {
    if (isProd) {
      return {
        success: false,
        error: 'Security verification service is not configured on the server.',
      };
    }
    return {
      success: true,
      simulated: true,
      warning: 'TURNSTILE_SECRET_KEY is not configured. Security verification simulated in development.',
    };
  }

  if (!token || typeof token !== 'string' || token.trim() === '') {
    return { success: false, error: 'Turnstile verification token is missing.' };
  }

  if (isProd && (token === 'TEST_PASS_TOKEN' || token === '1x0000000000000000000000000000000AA')) {
    return { success: false, error: 'Test security verification tokens are rejected in production.' };
  }

  try {
    const formData = new URLSearchParams();
    formData.append('secret', turnstileSecretKey);
    formData.append('response', token);
    if (clientIp) {
      formData.append('remoteip', clientIp);
    }

    const res = await fetch(CLOUDFLARE_SITEVERIFY_URL, {
      method: 'POST',
      body: formData,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { success: false, error: `Turnstile verification service responded with status ${res.status}.` };
    }

    const data = await res.json();
    if (data.success) {
      return { success: true };
    }

    const errorCodes = Array.isArray(data['error-codes']) ? data['error-codes'].join(', ') : 'Verification rejected';
    return { success: false, error: `Security check failed (${errorCodes}).` };
  } catch (err) {
    console.error('[TURNSTILE_ERROR] Verification request error:', err.message);
    return { success: false, error: 'Unable to verify security challenge due to a network or timeout error.' };
  }
}
