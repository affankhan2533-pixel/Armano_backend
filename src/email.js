import { Resend } from 'resend';
import { escapeHtml } from './validation.js';
import { getEnvConfig } from './config/env.js';

let cachedResendKey = null;
let cachedResendClient = null;

function getResendClient(apiKey) {
  if (!apiKey) return null;
  if (cachedResendClient && cachedResendKey === apiKey) {
    return cachedResendClient;
  }
  cachedResendKey = apiKey;
  cachedResendClient = new Resend(apiKey);
  return cachedResendClient;
}

/**
 * Dispatch procurement notification email for a saved RFQ via Resend.
 */
export async function sendRfqNotificationEmail(rfqData, referenceNumber, settings = null) {
  const env = getEnvConfig();
  const apiKey = env.resendApiKey;
  const recipientEmail = (settings?.contact_email && String(settings.contact_email).trim()) || env.rfqRecipientEmail;
  const fromEmail = env.rfqFromEmail;
  const isProductionEnabled =
    env.enableProductionEmail && (settings?.notifications_enabled !== false);

  if (!apiKey) {
    return { status: 'disabled', reason: 'RESEND_API_KEY is not configured in server environment.' };
  }

  if (!recipientEmail || recipientEmail.trim() === '') {
    return {
      status: 'disabled',
      reason: 'RFQ_RECIPIENT_EMAIL is not configured. Notification suppressed to prevent unconfirmed delivery.',
    };
  }

  if (!fromEmail || fromEmail.trim() === '') {
    return {
      status: 'disabled',
      reason: 'RFQ_FROM_EMAIL is not configured. Outbound email disabled to avoid unverified sender delivery.',
    };
  }

  if (!isProductionEnabled) {
    return {
      status: 'disabled',
      reason: 'Outbound production sending is disabled until an authorised sender domain is verified in Resend.',
    };
  }

  const resend = getResendClient(apiKey);
  const subject = `[New RFQ Draft] ${referenceNumber} — ${rfqData.product_sku}: ${rfqData.product_name} (${rfqData.company_name})`;
  const quantityDisplay =
    rfqData.provisional_quantity === 'custom'
      ? `Custom / Bespoke Scope: ${escapeHtml(rfqData.custom_quantity || 'To be graded')}`
      : `${Number(rfqData.provisional_quantity).toLocaleString('en-IN')} Units (Provisional Scale Tier)`;

  const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(subject)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #F7F4EF; color: #242424; margin: 0; padding: 24px; }
    .card { max-width: 620px; margin: 0 auto; background: #FFFFFF; border: 1px solid #E8DED0; border-radius: 4px; overflow: hidden; }
    .header { background: #10352C; padding: 28px 32px; color: #F7F4EF; }
    .header h1 { margin: 0 0 6px 0; font-size: 22px; font-weight: normal; letter-spacing: -0.01em; }
    .header .ref { font-family: monospace; font-size: 12px; color: #C5A059; text-transform: uppercase; letter-spacing: 0.1em; }
    .content { padding: 32px; }
    .section-title { font-size: 11px; text-transform: uppercase; letter-spacing: 0.15em; color: #737373; font-family: monospace; margin: 20px 0 8px 0; border-bottom: 1px solid #F0ECE1; padding-bottom: 4px; }
    .data-table { width: 100%; border-collapse: collapse; font-size: 13px; }
    .data-table td { padding: 8px 0; vertical-align: top; }
    .data-table td.label { width: 160px; color: #737373; font-family: monospace; font-size: 11px; text-transform: uppercase; }
    .data-table td.value { color: #242424; font-weight: 500; }
    .notes-box { background: #F7F4EF; border: 1px solid #E8DED0; padding: 14px 16px; font-size: 12px; line-height: 1.6; color: #4A4D53; border-radius: 2px; margin-top: 6px; }
    .footer { background: #F7F4EF; border-top: 1px solid #E8DED0; padding: 18px 32px; font-size: 11px; color: #737373; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <div class="header">
      <div class="ref">${escapeHtml(referenceNumber)} • Inbound Commercial Inquiry</div>
      <h1>Request For Quotation Draft</h1>
      <div style="font-size: 12px; color: #E8DED0; opacity: 0.9;">Direct Mumbai Manufacturing Desk</div>
    </div>
    <div class="content">
      <div class="section-title">Target Product Silhouette</div>
      <table class="data-table">
        <tr><td class="label">Official SKU:</td><td class="value">${escapeHtml(rfqData.product_sku)}</td></tr>
        <tr><td class="label">Product Name:</td><td class="value">${escapeHtml(rfqData.product_name)}</td></tr>
        <tr><td class="label">Catalogue Category:</td><td class="value">${escapeHtml(rfqData.product_category)}</td></tr>
        <tr><td class="label">Projected Scale:</td><td class="value">${quantityDisplay}</td></tr>
      </table>
      <div class="section-title">Commercial Client Information</div>
      <table class="data-table">
        <tr><td class="label">Company / Brand:</td><td class="value">${escapeHtml(rfqData.company_name)}</td></tr>
        <tr><td class="label">Contact Executive:</td><td class="value">${escapeHtml(rfqData.contact_person)}</td></tr>
        <tr><td class="label">Business Email:</td><td class="value">${escapeHtml(rfqData.business_email)}</td></tr>
        <tr><td class="label">Contact Phone / WA:</td><td class="value">${escapeHtml(rfqData.phone_number)}</td></tr>
      </table>
      <div class="section-title">Customisation & Technical Specifications</div>
      <div class="notes-box">
        ${rfqData.customisation_requirements ? escapeHtml(rfqData.customisation_requirements).replace(/\n/g, '<br>') : '<em>No additional technical specifications provided.</em>'}
      </div>
      <div class="section-title">Statutory & Consent Compliance</div>
      <table class="data-table" style="font-size: 11px; color: #737373;">
        <tr><td class="label">DPDP Consent:</td><td>Affirmatively verified (${escapeHtml(rfqData.privacy_policy_version)}) on ${escapeHtml(rfqData.privacy_consent_at)}</td></tr>
        <tr><td class="label">Marketing Consent:</td><td>${rfqData.marketing_consent ? 'Opted In' : 'Declined / Not Granted'}</td></tr>
      </table>
    </div>
    <div class="footer">ARMANO B2B Gateway • Sion-Dharavi Industrial Belt, Mumbai, India • Inquiry Ref: ${escapeHtml(referenceNumber)}</div>
  </div>
</body>
</html>`.trim();

  const textContent = `ARMANO — INBOUND B2B REQUEST FOR QUOTATION DRAFT (${referenceNumber})
SKU: ${rfqData.product_sku} | Product: ${rfqData.product_name} | Category: ${rfqData.product_category}
Scale: ${quantityDisplay}
Company: ${rfqData.company_name} | Contact: ${rfqData.contact_person} | Email: ${rfqData.business_email} | Phone: ${rfqData.phone_number}
Notes: ${rfqData.customisation_requirements || 'None specified.'}
DPDP Consent: Verified (${rfqData.privacy_policy_version}) at ${rfqData.privacy_consent_at} | Marketing: ${rfqData.marketing_consent ? 'Yes' : 'No'}`;

  try {
    const { data, error } = await resend.emails.send({
      from: fromEmail,
      to: [recipientEmail.trim()],
      replyTo: rfqData.business_email,
      subject,
      html: htmlContent,
      text: textContent,
      tags: [
        { name: 'category', value: 'b2b_rfq' },
        { name: 'sku', value: rfqData.product_sku },
      ],
    });

    if (error) {
      console.warn('[EMAIL_DISPATCH_WARNING] Resend delivery returned error:', error.message);
      return { status: 'failed', reason: error.message };
    }

    return { status: 'sent', messageId: data?.id };
  } catch (err) {
    console.warn('[EMAIL_DISPATCH_WARNING] Network exception during email dispatch:', err.message);
    return { status: 'failed', reason: err.message };
  }
}
