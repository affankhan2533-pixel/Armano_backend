/**
 * Centralized Runtime Environment Configuration
 * Enforces explicit production safeguards without hardcoding secrets.
 */

export function getEnvConfig() {
  const nodeEnv = process.env.NODE_ENV || 'development';
  const isProd = nodeEnv === 'production';

  return {
    nodeEnv,
    isProd,
    port: Number(process.env.PORT) || 5000,
    mongodbUri: process.env.MONGODB_URI || '',
    mongodbDbName: process.env.MONGODB_DB_NAME || 'armano_b2b',
    rateLimitSalt: process.env.RATE_LIMIT_SALT || (isProd ? '' : 'armano_dev_rate_limit_salt_local'),
    turnstileSecretKey: process.env.TURNSTILE_SECRET_KEY || '',
    allowTestTurnstile: !isProd && process.env.ALLOW_TEST_TURNSTILE !== 'false',
    resendApiKey: process.env.RESEND_API_KEY || '',
    rfqRecipientEmail: process.env.RFQ_RECIPIENT_EMAIL || '',
    rfqFromEmail: process.env.RFQ_FROM_EMAIL || '',
    enableProductionEmail: process.env.ENABLE_PRODUCTION_EMAIL === 'true',
    corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    trustProxyHeaders: process.env.TRUST_PROXY_HEADERS === 'true',
  };
}
