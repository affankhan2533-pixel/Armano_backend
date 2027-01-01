import crypto from 'crypto';
import { serializeDoc, serializeDocs } from '../db/mongodb.js';

export async function listProducts(db, { publishedOnly = false, categorySlug = null } = {}) {
  const filter = {};
  if (publishedOnly) filter.is_published = true;
  if (categorySlug) filter.category_slug = categorySlug;

  const docs = await db
    .collection('products')
    .find(filter)
    .sort({ display_order: 1, sku: 1 })
    .toArray();
  return serializeDocs(docs);
}

export async function countProducts(db) {
  return db.collection('products').countDocuments({});
}

export async function getProductById(db, id) {
  const doc = await db.collection('products').findOne({ id });
  return serializeDoc(doc);
}

export async function getProductBySlug(db, slug, { publishedOnly = false } = {}) {
  const filter = { slug };
  if (publishedOnly) filter.is_published = true;
  const doc = await db.collection('products').findOne(filter);
  return serializeDoc(doc);
}

export async function getProductBySku(db, sku, { publishedOnly = false } = {}) {
  const filter = { sku: String(sku || '').toUpperCase() };
  if (publishedOnly) filter.is_published = true;
  const doc = await db.collection('products').findOne(filter);
  return serializeDoc(doc);
}

export async function seedCatalogue(db, masterProducts, masterCategories = []) {
  const nowIso = new Date().toISOString();

  if (Array.isArray(masterCategories) && masterCategories.length > 0) {
    const catOps = masterCategories.map((c, idx) => ({
      updateOne: {
        filter: { slug: c.slug },
        update: {
          $setOnInsert: {
            id: crypto.randomUUID(),
            slug: c.slug,
            name: c.name || c.title,
            description: c.description || '',
            display_order: c.display_order ?? idx + 1,
            is_published: c.is_published !== false,
            created_at: nowIso,
            updated_at: nowIso,
          },
        },
        upsert: true,
      },
    }));
    await db.collection('categories').bulkWrite(catOps, { ordered: false });
  }

  const ops = masterProducts.map((p, index) => ({
    updateOne: {
      filter: { sku: p.sku },
      update: {
        $setOnInsert: {
          id: crypto.randomUUID(),
          sku: p.sku,
          slug: p.slug,
          title: p.workingName || p.name || p.title,
          working_name: p.workingName || p.name || p.title,
          category_slug: p.category || 'cosmetic-pouches',
          category_name: p.categoryName || 'Cosmetic & Skincare Pouches',
          silhouette_family: p.silhouetteFamily || p.silhouette || '',
          short_description: p.shortDescription || '',
          description: p.description || '',
          hero_image: p.heroImage,
          gallery: p.gallery || [p.heroImage],
          dimensions: p.dimensions || 'Owner confirmation required',
          material_options: p.observedAppearance || p.observedFinishes || [],
          closure_type: p.observedHardware || p.hardware || 'Owner confirmation required',
          colour_options: p.colourOptions || ['Custom / Pantone Confirmed'],
          branding_methods: p.brandingOptions || [],
          customisation_options: p.clientConfirmedSpecs || [],
          moq: p.moq || 'Owner confirmation required (provisional 10k / 20k / 50k)',
          sampling_availability: p.samplingAvailability || 'Available (subject to confirmation)',
          production_lead_time: p.productionLeadTime || 'Owner confirmation required',
          technical_notes: p.visualObservation || '',
          missing_specs: p.missingSpecs || '',
          source_document: p.sourceDocument || 'ARMANO MANUFACTURER.pdf',
          source_page: p.sourcePage || '',
          is_3d_enabled: Boolean(p.is3DEnabled),
          three_d_status: p.threeDStatus || null,
          is_published: true,
          display_order: index + 1,
          created_at: nowIso,
          updated_at: nowIso,
        },
      },
      upsert: true,
    },
  }));

  if (ops.length > 0) {
    await db.collection('products').bulkWrite(ops, { ordered: false });
  }
  return ops.length;
}

export async function createProduct(db, payload) {
  const nowIso = new Date().toISOString();
  const col = db.collection('products');

  const existing = await col.findOne({ $or: [{ sku: payload.sku }, { slug: payload.slug }] });
  if (existing) {
    const err = new Error('A product with this SKU or slug already exists.');
    err.code = 'CONFLICT';
    throw err;
  }

  const totalCount = await col.countDocuments({});
  const doc = {
    id: crypto.randomUUID(),
    sku: payload.sku,
    slug: payload.slug,
    title: payload.title,
    working_name: payload.title,
    category_slug: payload.category_slug,
    category_name: payload.category_name,
    silhouette_family: payload.silhouette_family || '',
    short_description: payload.short_description || '',
    description: payload.description || '',
    hero_image: payload.hero_image,
    gallery: payload.gallery || [payload.hero_image],
    dimensions: payload.dimensions || 'Owner confirmation required',
    material_options: payload.material_options || [],
    closure_type: payload.closure_type || 'Owner confirmation required',
    colour_options: payload.colour_options || ['Custom / Pantone Confirmed'],
    branding_methods: payload.branding_methods || [],
    customisation_options: payload.customisation_options || [],
    moq: payload.moq || 'Owner confirmation required',
    sampling_availability: payload.sampling_availability || 'Subject to confirmation',
    production_lead_time: payload.production_lead_time || 'Owner confirmation required',
    technical_notes: payload.technical_notes || '',
    missing_specs: payload.missing_specs || '',
    is_3d_enabled: Boolean(payload.is_3d_enabled),
    three_d_status: payload.three_d_status || null,
    is_published: payload.is_published !== false,
    display_order: payload.display_order ?? totalCount + 1,
    created_at: nowIso,
    updated_at: nowIso,
  };

  await col.insertOne(doc);
  return serializeDoc(doc);
}

export async function updateProduct(db, id, updates) {
  const setFields = { ...updates, updated_at: new Date().toISOString() };
  if (typeof updates.title === 'string') {
    setFields.working_name = updates.title;
  }
  const updated = await db.collection('products').findOneAndUpdate(
    { id },
    { $set: setFields },
    { returnDocument: 'after' }
  );
  return serializeDoc(updated);
}

export async function deleteProduct(db, id) {
  const deleted = await db.collection('products').findOneAndDelete({ id });
  return serializeDoc(deleted);
}

// Category CRUD
export async function listCategories(db, { publishedOnly = false } = {}) {
  const filter = publishedOnly ? { is_published: true } : {};
  const docs = await db.collection('categories').find(filter).sort({ display_order: 1 }).toArray();
  return serializeDocs(docs);
}

export async function createCategory(db, payload) {
  const nowIso = new Date().toISOString();
  const col = db.collection('categories');
  const existing = await col.findOne({ slug: payload.slug });
  if (existing) {
    const err = new Error('A category with this slug already exists.');
    err.code = 'CONFLICT';
    throw err;
  }
  const doc = {
    id: crypto.randomUUID(),
    slug: payload.slug,
    name: payload.name,
    description: payload.description || '',
    display_order: payload.display_order ?? 10,
    is_published: payload.is_published !== false,
    created_at: nowIso,
    updated_at: nowIso,
  };
  await col.insertOne(doc);
  return serializeDoc(doc);
}

export async function updateCategory(db, id, updates) {
  const updated = await db.collection('categories').findOneAndUpdate(
    { id },
    { $set: { ...updates, updated_at: new Date().toISOString() } },
    { returnDocument: 'after' }
  );
  return serializeDoc(updated);
}

export async function deleteCategory(db, id) {
  const deleted = await db.collection('categories').findOneAndDelete({ id });
  return serializeDoc(deleted);
}
