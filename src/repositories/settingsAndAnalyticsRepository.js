import crypto from 'crypto';

export const DEFAULT_BUSINESS_SETTINGS = {
  business_name: 'ARMANO',
  legal_entity_name: '[VERIFIED LEGAL ENTITY NAME — OWNER CONFIRMATION REQUIRED]',
  contact_phone: '+91 8591897469',
  contact_email: 'armanoindustries@gmail.com',
  address: 'Sion-Dharavi Industrial Facility, Mumbai, Maharashtra, India',
  operating_hours: 'Monday – Saturday, 10:00 AM – 7:00 PM IST',
  gstin: '[GSTIN — OWNER CONFIRMATION REQUIRED]',
  policy_status: 'Draft — Pending Legal & Owner Sign-Off',
  notifications_enabled: false,
};

export async function getBusinessSettings(db) {
  if (!db) return { ...DEFAULT_BUSINESS_SETTINGS };
  const doc = await db.collection('business_settings').findOne({ setting_key: 'company_profile' });
  return doc?.setting_value
    ? { ...DEFAULT_BUSINESS_SETTINGS, ...doc.setting_value }
    : { ...DEFAULT_BUSINESS_SETTINGS };
}

export async function upsertBusinessSettings(db, sanitized, updatedBy) {
  const nowIso = new Date().toISOString();
  await db.collection('business_settings').updateOne(
    { setting_key: 'company_profile' },
    {
      $set: {
        setting_key: 'company_profile',
        setting_value: sanitized,
        updated_by: updatedBy,
        updated_at: nowIso,
      },
      $setOnInsert: {
        id: crypto.randomUUID(),
      },
    },
    { upsert: true }
  );
  return { ...DEFAULT_BUSINESS_SETTINGS, ...sanitized };
}

export async function recordAnalyticsEvent(db, { event_type, path, product_sku = null, referrer_domain = null }) {
  const doc = {
    id: crypto.randomUUID(),
    event_type,
    path,
    product_sku,
    referrer_domain,
    created_at: new Date().toISOString(),
  };
  await db.collection('analytics_events').insertOne(doc);
  return doc.id;
}

export async function recordConsent(db, { consent_type, essential_accepted = true, analytics_accepted = false, policy_version, subject_reference = null }) {
  const doc = {
    id: crypto.randomUUID(),
    consent_type,
    essential_accepted: Boolean(essential_accepted),
    analytics_accepted: Boolean(analytics_accepted),
    policy_version,
    subject_reference,
    created_at: new Date().toISOString(),
  };
  await db.collection('consent_records').insertOne(doc);
  return doc.id;
}
