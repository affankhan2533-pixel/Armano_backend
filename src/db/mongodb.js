import { MongoClient } from 'mongodb';
import { getEnvConfig } from '../config/env.js';

let cachedClient = null;
let cachedUri = null;
let connectPromise = null;
let indexedDbKey = null;

/**
 * Normalize a MongoDB document for API consumers:
 * guarantees a string `id` field and strips internal `_id`.
 */
export function serializeDoc(doc) {
  if (!doc) return null;
  const { _id, ...rest } = doc;
  return {
    id: rest.id || (_id ? String(_id) : undefined),
    ...rest,
  };
}

export function serializeDocs(docs) {
  return Array.isArray(docs) ? docs.map(serializeDoc) : [];
}

/**
 * Ensure all required indexes and TTL policies exist (idempotent, runs once per connection).
 */
export async function ensureMongoIndexes(db) {
  const key = db.databaseName;
  if (indexedDbKey === key) return;

  await Promise.all([
    db.collection('rfq_enquiries').createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { reference_number: 1 }, unique: true },
      { key: { created_at: -1 } },
      { key: { product_sku: 1 } },
      { key: { business_email: 1 } },
      { key: { status: 1 } },
    ]),
    db.collection('rfq_rate_limits').createIndexes([
      { key: { key: 1 }, unique: true },
      { key: { expires_at: 1 }, expireAfterSeconds: 0 },
    ]),
    db.collection('admins').createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { email: 1 }, unique: true },
    ]),
    db.collection('admin_sessions').createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { token_hash: 1 }, unique: true },
      { key: { admin_id: 1 } },
      { key: { expires_at: 1 }, expireAfterSeconds: 0 },
    ]),
    db.collection('admin_audit_events').createIndexes([
      { key: { created_at: -1 } },
      { key: { action: 1 } },
    ]),
    db.collection('categories').createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { slug: 1 }, unique: true },
      { key: { display_order: 1 } },
    ]),
    db.collection('products').createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { sku: 1 }, unique: true },
      { key: { slug: 1 }, unique: true },
      { key: { category_slug: 1 } },
      { key: { is_published: 1, display_order: 1, sku: 1 } },
    ]),
    db.collection('manufacturing_projects').createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { project_reference: 1 }, unique: true },
      { key: { enquiry_id: 1 } },
      { key: { enquiry_status: 1, created_at: -1 } },
      { key: { created_at: -1 } },
    ]),
    db.collection('internal_notes').createIndexes([
      { key: { id: 1 }, unique: true },
      { key: { project_id: 1, created_at: -1 } },
    ]),
    db.collection('consent_records').createIndexes([
      { key: { created_at: -1 } },
      { key: { subject_reference: 1 } },
    ]),
    db.collection('business_settings').createIndexes([
      { key: { setting_key: 1 }, unique: true },
    ]),
    db.collection('analytics_events').createIndexes([
      { key: { created_at: -1 } },
      { key: { event_type: 1, created_at: -1 } },
      { key: { product_sku: 1 } },
    ]),
  ]);

  indexedDbKey = key;
}

/**
 * Connect and return the MongoDB Db instance, or null if MONGODB_URI is not configured.
 */
export async function getMongoDb() {
  const { mongodbUri, mongodbDbName } = getEnvConfig();
  if (!mongodbUri) {
    return null;
  }

  // If MONGODB_URI changed (e.g. during tests), close stale client
  if (cachedClient && cachedUri !== mongodbUri) {
    await closeMongoClient();
  }

  if (!cachedClient) {
    if (!connectPromise) {
      const client = new MongoClient(mongodbUri, {
        maxPoolSize: 20,
        minPoolSize: 1,
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 5000,
      });
      connectPromise = client
        .connect()
        .then((connected) => {
          cachedClient = connected;
          cachedUri = mongodbUri;
          connectPromise = null;
          return connected;
        })
        .catch((err) => {
          connectPromise = null;
          throw err;
        });
    }
    await connectPromise;
  }

  const db = cachedClient.db(mongodbDbName);
  await ensureMongoIndexes(db);
  return db;
}

export async function getMongoClient() {
  await getMongoDb();
  return cachedClient;
}

export async function closeMongoClient() {
  indexedDbKey = null;
  connectPromise = null;
  if (cachedClient) {
    const c = cachedClient;
    cachedClient = null;
    cachedUri = null;
    await c.close().catch(() => {});
  }
}

/**
 * Database connectivity check. Never exposes raw connection strings or internal errors.
 */
export async function checkMongoHealth() {
  const { mongodbUri } = getEnvConfig();
  if (!mongodbUri) {
    return { ok: false, code: 'DB_UNCONFIGURED' };
  }

  try {
    const db = await getMongoDb();
    await db.command({ ping: 1 });
    return { ok: true };
  } catch (err) {
    console.error('[HEALTH_DB_ERROR]', err.message);
    return { ok: false, code: 'DB_UNREACHABLE' };
  }
}
