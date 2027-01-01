import { products as seedProducts } from './data/products.js';

const EMAIL_REGEX =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/;
const PHONE_REGEX = /^[+]?[(]?[0-9]{1,4}[)]?[-\s./0-9]{6,20}$/;
const SKU_REGEX = /^[A-Z0-9][A-Z0-9-]{1,48}$/;
const VALID_QUANTITY_TIERS = ['10000', '20000', '50000', 'custom'];

export const CURRENT_PRIVACY_POLICY_VERSION = 'v1.0-pending-legal';

export const VALID_ENQUIRY_STATUSES = [
  'new',
  'reviewing',
  'contacted',
  'qualified',
  'quotation_sent',
  'negotiation',
  'converted',
  'closed',
  'spam',
];
export const VALID_SAMPLE_STATUSES = [
  'pending',
  'in_sampling',
  'sent',
  'approved',
  'revision_requested',
];
export const VALID_QUOTATION_STATUSES = [
  'pending',
  'drafting',
  'sent',
  'negotiation',
  'approved',
  'declined',
];
export const VALID_ADMIN_ROLES = ['super_admin', 'admin', 'operations'];

export function sanitizeString(val, maxLen = 200) {
  if (typeof val !== 'string') return '';
  return val
    .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) and quote per RFC 4180.
 */
export function escapeCsvCell(val) {
  let str = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

export function isSafeImagePath(val) {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed || trimmed.length > 500) return false;
  if (trimmed.startsWith('/')) return !trimmed.startsWith('//');
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isValidSku(sku) {
  return typeof sku === 'string' && SKU_REGEX.test(sku.trim().toUpperCase());
}

export function isValidEmail(email) {
  return typeof email === 'string' && EMAIL_REGEX.test(email.trim().toLowerCase());
}

export function isValidIdParam(id) {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  return /^[a-fA-F0-9]{24}$/.test(trimmed) || /^[0-9a-fA-F-]{36}$/.test(trimmed) || /^[a-zA-Z0-9_-]{8,64}$/.test(trimmed);
}

/**
 * Validate incoming RFQ request payload.
 * @param {object} body - Parsed JSON body
 * @param {Array|null} catalogueProducts - Optional authoritative product list from MongoDB
 */
export function validateRfqPayload(body, catalogueProducts = null) {
  const errors = {};

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, errors: { _general: 'Invalid request payload format.' } };
  }

  // 1. Honeypot Check
  const honeypot = body.website || body._hp_confirm;
  if (honeypot && String(honeypot).trim() !== '') {
    return {
      valid: false,
      isBot: true,
      errors: { _general: 'Request rejected by security filter.' },
    };
  }

  // 2. Company Name
  const rawCompany = body.company_name;
  if (!rawCompany || typeof rawCompany !== 'string') {
    errors.company_name = 'Company name is required.';
  } else {
    const company = sanitizeString(rawCompany, 150);
    if (company.length < 2) {
      errors.company_name = 'Company name must be at least 2 characters.';
    }
  }

  // 3. Contact Person
  const rawContact = body.contact_person;
  if (!rawContact || typeof rawContact !== 'string') {
    errors.contact_person = 'Contact person name is required.';
  } else {
    const contact = sanitizeString(rawContact, 100);
    if (contact.length < 2) {
      errors.contact_person = 'Contact person name must be at least 2 characters.';
    }
  }

  // 4. Business Email
  const rawEmail = body.business_email;
  if (!rawEmail || typeof rawEmail !== 'string') {
    errors.business_email = 'Business email address is required.';
  } else {
    const email = sanitizeString(rawEmail.toLowerCase(), 255);
    if (!EMAIL_REGEX.test(email)) {
      errors.business_email = 'Please provide a valid corporate email address.';
    }
  }

  // 5. Phone Number
  const rawPhone = body.phone_number;
  if (!rawPhone || typeof rawPhone !== 'string') {
    errors.phone_number = 'Contact phone number is required.';
  } else {
    const phone = sanitizeString(rawPhone, 30);
    const digitCount = (phone.match(/\d/g) || []).length;
    if (!PHONE_REGEX.test(phone) || digitCount < 7) {
      errors.phone_number = 'Please provide a valid telephone or WhatsApp number with country code.';
    }
  }

  // 6. Product SKU & Authoritative Catalogue Resolution
  const rawSku = body.product_sku;
  let resolvedProduct = null;
  const activeCatalogue = Array.isArray(catalogueProducts) ? catalogueProducts : seedProducts;

  if (!rawSku || typeof rawSku !== 'string') {
    errors.product_sku = 'Target product SKU or silhouette selection is required.';
  } else {
    const sku = sanitizeString(rawSku.toUpperCase(), 50);
    if (sku === 'BESPOKE') {
      resolvedProduct = {
        sku: 'BESPOKE',
        name: 'Bespoke Custom Silhouette (From Client Tech-Pack)',
        category: 'Bespoke OEM Service',
      };
    } else {
      const match = activeCatalogue.find(
        (p) => (p.sku || '').toUpperCase() === sku && p.is_published !== false
      );
      if (match) {
        resolvedProduct = {
          sku: match.sku,
          name: match.workingName || match.working_name || match.name || match.title,
          category: match.categoryName || match.category_name || 'Cosmetic & Skincare Pouches',
        };
      } else {
        errors.product_sku = `The selected SKU "${escapeHtml(rawSku)}" is not recognized in our active catalogue.`;
      }
    }
  }

  // 7. Provisional Order Scale
  const rawScale = body.provisional_quantity;
  if (!rawScale || !VALID_QUANTITY_TIERS.includes(String(rawScale))) {
    errors.provisional_quantity = 'Please select a provisional order scale (10,000, 20,000, 50,000, or Custom).';
  }

  // 8. Custom Quantity
  let customQuantity = null;
  if (String(rawScale) === 'custom') {
    const rawCustom = body.custom_quantity;
    if (!rawCustom || typeof rawCustom !== 'string' || sanitizeString(rawCustom, 50).length === 0) {
      errors.custom_quantity = 'Please specify your projected batch quantity or programme scope.';
    } else {
      customQuantity = sanitizeString(rawCustom, 50);
    }
  }

  // 9. Customisation / Tech-Pack Requirements
  const rawNotes = body.customisation_requirements;
  let notes = null;
  if (rawNotes && typeof rawNotes === 'string') {
    notes = sanitizeString(rawNotes, 2000) || null;
  }

  // 10. Privacy Policy Consent
  if (body.privacy_consent !== true && body.privacy_consent !== 'true') {
    errors.privacy_consent = 'Consent to the Privacy Policy is mandatory for processing quotation inquiries.';
  }

  // 11. Marketing & Optional WhatsApp Consent (Separate, Optional, Unchecked by Default)
  const marketingConsent = body.marketing_consent === true || body.marketing_consent === 'true';
  const whatsappConsent = body.whatsapp_consent === true || body.whatsapp_consent === 'true';

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      company_name: sanitizeString(body.company_name, 150),
      contact_person: sanitizeString(body.contact_person, 100),
      business_email: sanitizeString(body.business_email.toLowerCase(), 255),
      phone_number: sanitizeString(body.phone_number, 30),
      product_sku: resolvedProduct.sku,
      product_name: resolvedProduct.name,
      product_category: resolvedProduct.category,
      provisional_quantity: String(rawScale),
      custom_quantity: customQuantity,
      customisation_requirements: notes,
      division: sanitizeString(body.division || resolvedProduct.category, 100),
      material_preference: sanitizeString(body.material_preference || '', 150),
      dimensions: sanitizeString(body.dimensions || '', 150),
      colour_preference: sanitizeString(body.colour_preference || '', 100),
      branding_requirements: sanitizeString(body.branding_requirements || '', 200),
      hardware_closure: sanitizeString(body.hardware_closure || '', 150),
      privacy_consent_at: new Date().toISOString(),
      privacy_policy_version: CURRENT_PRIVACY_POLICY_VERSION,
      marketing_consent: marketingConsent,
      whatsapp_consent: whatsappConsent,
    },
  };
}
