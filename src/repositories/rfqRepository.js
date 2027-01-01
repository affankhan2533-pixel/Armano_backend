import crypto from 'crypto';
import { getMongoClient, serializeDoc } from '../db/mongodb.js';

function isTransactionUnsupportedError(err) {
  const msg = String(err?.message || '');
  return (
    err?.code === 20 ||
    msg.includes('Transaction numbers are only allowed on a replica set') ||
    msg.includes('sessions are not supported')
  );
}

/**
 * Atomically persist rfq_enquiries, manufacturing_projects, and consent_records.
 * Uses MongoDB multi-document transaction when running on a replica set/Atlas,
 * and falls back to sequential insert with compensating rollback on standalone mongod.
 */
export async function createRfqWithPassport(db, rfqData, referenceNumber, projectReference) {
  const now = new Date();
  const nowIso = now.toISOString();
  const enquiryId = crypto.randomUUID();
  const projectId = crypto.randomUUID();

  const enquiryDoc = {
    id: enquiryId,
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
    marketing_consent: Boolean(rfqData.marketing_consent),
    whatsapp_consent: Boolean(rfqData.whatsapp_consent),
    email_status: 'pending',
    status: 'submitted',
    created_at: nowIso,
    updated_at: nowIso,
  };

  const estimatedQuantityLabel =
    rfqData.provisional_quantity === 'custom'
      ? rfqData.custom_quantity || 'Custom'
      : `${Number(rfqData.provisional_quantity).toLocaleString('en-IN')} units`;

  const passportDoc = {
    id: projectId,
    project_reference: projectReference,
    enquiry_id: enquiryId,
    company_name: rfqData.company_name,
    contact_person: rfqData.contact_person,
    business_email: rfqData.business_email,
    phone_number: rfqData.phone_number,
    division: rfqData.division || rfqData.product_category,
    product_sku: rfqData.product_sku,
    product_name: rfqData.product_name,
    material_preference: rfqData.material_preference || '',
    dimensions: rfqData.dimensions || '',
    colour_preference: rfqData.colour_preference || '',
    branding_requirements: rfqData.branding_requirements || '',
    hardware_closure: rfqData.hardware_closure || '',
    estimated_quantity: estimatedQuantityLabel,
    technical_requirements: rfqData.customisation_requirements || '',
    whatsapp_consent: Boolean(rfqData.whatsapp_consent),
    spec_document_url: null,
    sample_approval_status: 'pending',
    quotation_status: 'pending',
    enquiry_status: 'new',
    assigned_admin_id: null,
    assigned_admin_name: null,
    revision_history: [
      {
        timestamp: nowIso,
        event: 'Enquiry & Manufacturing Passport created via ARMANO Manufacturing Desk',
        actor: 'Buyer Submission',
      },
    ],
    created_at: nowIso,
    updated_at: nowIso,
  };

  const consentDocs = [
    {
      id: crypto.randomUUID(),
      consent_type: 'rfq_privacy',
      essential_accepted: true,
      analytics_accepted: false,
      policy_version: rfqData.privacy_policy_version,
      subject_reference: projectReference,
      created_at: nowIso,
    },
    ...(rfqData.marketing_consent
      ? [
          {
            id: crypto.randomUUID(),
            consent_type: 'rfq_marketing',
            essential_accepted: true,
            analytics_accepted: true,
            policy_version: rfqData.privacy_policy_version,
            subject_reference: projectReference,
            created_at: nowIso,
          },
        ]
      : []),
    ...(rfqData.whatsapp_consent
      ? [
          {
            id: crypto.randomUUID(),
            consent_type: 'rfq_whatsapp',
            essential_accepted: true,
            analytics_accepted: false,
            policy_version: rfqData.privacy_policy_version,
            subject_reference: projectReference,
            created_at: nowIso,
          },
        ]
      : []),
  ];

  const runInserts = async (session = undefined) => {
    const opts = session ? { session } : {};
    await db.collection('rfq_enquiries').insertOne(enquiryDoc, opts);
    await db.collection('manufacturing_projects').insertOne(passportDoc, opts);
    await db.collection('consent_records').insertMany(consentDocs, opts);
  };

  const client = await getMongoClient();
  if (client) {
    const session = client.startSession();
    try {
      await session.withTransaction(async () => {
        await runInserts(session);
      });
      return { enquiry: serializeDoc(enquiryDoc), passport: serializeDoc(passportDoc) };
    } catch (err) {
      if (!isTransactionUnsupportedError(err)) {
        throw err;
      }
    } finally {
      await session.endSession();
    }
  }

  // Standalone mongod fallback with compensating cleanup on error
  try {
    await db.collection('rfq_enquiries').insertOne(enquiryDoc);
    await db.collection('manufacturing_projects').insertOne(passportDoc);
    await db.collection('consent_records').insertMany(consentDocs);
    return { enquiry: serializeDoc(enquiryDoc), passport: serializeDoc(passportDoc) };
  } catch (err) {
    await db.collection('consent_records').deleteMany({ subject_reference: projectReference }).catch(() => {});
    await db.collection('manufacturing_projects').deleteOne({ id: projectId }).catch(() => {});
    await db.collection('rfq_enquiries').deleteOne({ id: enquiryId }).catch(() => {});
    throw err;
  }
}

export async function updateRfqEmailStatus(db, referenceNumber, emailStatus) {
  await db.collection('rfq_enquiries').updateOne(
    { reference_number: referenceNumber },
    { $set: { email_status: emailStatus, updated_at: new Date().toISOString() } }
  );
}
