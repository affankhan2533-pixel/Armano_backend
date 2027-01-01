import crypto from 'crypto';
import { serializeDoc, serializeDocs } from '../db/mongodb.js';

export async function findAdminByEmail(db, email) {
  const doc = await db.collection('admins').findOne({ email: String(email || '').trim().toLowerCase() });
  return serializeDoc(doc);
}

/**
 * Atomically increment failed_attempts and apply 15-minute lockout at 5 attempts.
 */
export async function incrementAdminFailedLogin(db, adminId, maxAttempts = 5, lockMinutes = 15) {
  const now = new Date();
  const lockDate = new Date(now.getTime() + lockMinutes * 60 * 1000).toISOString();

  const updated = await db.collection('admins').findOneAndUpdate(
    { id: adminId },
    [
      {
        $set: {
          failed_attempts: { $add: [{ $ifNull: ['$failed_attempts', 0] }, 1] },
          updated_at: now.toISOString(),
        },
      },
      {
        $set: {
          locked_until: {
            $cond: [{ $gte: ['$failed_attempts', maxAttempts] }, lockDate, '$locked_until'],
          },
        },
      },
    ],
    { returnDocument: 'after' }
  );

  return serializeDoc(updated);
}

export async function resetAdminLoginState(db, adminId) {
  const nowIso = new Date().toISOString();
  await db.collection('admins').updateOne(
    { id: adminId },
    { $set: { failed_attempts: 0, locked_until: null, last_login_at: nowIso, updated_at: nowIso } }
  );
}

export async function createAdminSessionRecord(db, { adminId, tokenHash, expiresAt, ipHash, userAgent }) {
  const doc = {
    id: crypto.randomUUID(),
    admin_id: adminId,
    token_hash: tokenHash,
    expires_at: expiresAt instanceof Date ? expiresAt : new Date(expiresAt),
    ip_hash: ipHash || null,
    user_agent: userAgent || '',
    created_at: new Date().toISOString(),
  };
  await db.collection('admin_sessions').insertOne(doc);
  return serializeDoc(doc);
}

export async function findActiveSessionWithAdmin(db, tokenHash) {
  const session = await db.collection('admin_sessions').findOne({ token_hash: tokenHash });
  if (!session) return null;

  if (new Date(session.expires_at) <= new Date()) {
    await db.collection('admin_sessions').deleteOne({ id: session.id });
    return null;
  }

  const admin = await db.collection('admins').findOne(
    { id: session.admin_id },
    { projection: { password_hash: 0 } }
  );
  if (!admin || !admin.is_active) return null;

  return {
    ...serializeDoc(admin),
    sessionId: session.id,
  };
}

export async function deleteAdminSessionById(db, sessionId) {
  await db.collection('admin_sessions').deleteOne({ id: sessionId });
}

export async function logAuditEvent(
  db,
  { adminId = null, adminEmail = null, action, resourceType, resourceId = null, details = {}, ipHash = null }
) {
  const doc = {
    id: crypto.randomUUID(),
    admin_id: adminId,
    admin_email: adminEmail,
    action,
    resource_type: resourceType,
    resource_id: resourceId ? String(resourceId) : null,
    details,
    ip_hash: ipHash,
    created_at: new Date().toISOString(),
  };
  await db.collection('admin_audit_events').insertOne(doc);
  return serializeDoc(doc);
}

export async function getOverviewStats(db, fallbackProductCount = 13) {
  const [statusAgg, totalProducts, pageViews, topSkuAgg, recentAudit] = await Promise.all([
    db
      .collection('manufacturing_projects')
      .aggregate([{ $group: { _id: '$enquiry_status', count: { $sum: 1 } } }])
      .toArray(),
    db.collection('products').countDocuments({}),
    db.collection('analytics_events').countDocuments({ event_type: 'page_view' }),
    db
      .collection('analytics_events')
      .aggregate([
        { $match: { event_type: 'product_view', product_sku: { $nin: [null, ''] } } },
        { $group: { _id: '$product_sku', views: { $sum: 1 } } },
        { $sort: { views: -1 } },
        { $limit: 5 },
        { $project: { _id: 0, sku: '$_id', views: 1 } },
      ])
      .toArray(),
    db.collection('admin_audit_events').find({}).sort({ created_at: -1 }).limit(25).toArray(),
  ]);

  const statusCounts = {
    total: 0,
    new: 0,
    reviewing: 0,
    contacted: 0,
    qualified: 0,
    quotation_sent: 0,
    negotiation: 0,
    converted: 0,
    closed: 0,
    spam: 0,
  };

  for (const bucket of statusAgg) {
    statusCounts.total += bucket.count;
    if (bucket._id && Object.prototype.hasOwnProperty.call(statusCounts, bucket._id)) {
      statusCounts[bucket._id] = bucket.count;
    }
  }

  const productCount = totalProducts > 0 ? totalProducts : fallbackProductCount;
  const conversionRate =
    pageViews > 0 ? Number(((statusCounts.total / pageViews) * 100).toFixed(2)) : null;

  return {
    enquiries: statusCounts,
    catalogueProducts: productCount,
    dbProductsSeeded: totalProducts > 0,
    analytics: {
      configured: true,
      totalPageViews: pageViews,
      topProducts: topSkuAgg,
      conversionRate,
    },
    recentAuditEvents: serializeDocs(recentAudit),
  };
}
