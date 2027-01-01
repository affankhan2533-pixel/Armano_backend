import { getMongoDb } from '../db/mongodb.js';
import {
  ADMIN_SESSION_COOKIE,
  createAdminSession,
  getAuthenticatedAdminFromRequest,
  hasAdminRole,
  recordAdminAudit,
  serializeCookie,
  verifyPassword,
  verifySameOrigin,
} from '../auth/adminAuth.js';
import {
  deleteAdminSessionById,
  findAdminByEmail,
  getOverviewStats,
  incrementAdminFailedLogin,
  resetAdminLoginState,
} from '../repositories/adminRepository.js';
import {
  addPassportNote,
  deletePassport,
  exportPassports,
  getPassportWithNotes,
  listPassports,
  updatePassport,
} from '../repositories/passportRepository.js';
import {
  createCategory,
  createProduct,
  deleteCategory,
  deleteProduct,
  getProductById,
  listCategories,
  listProducts,
  seedCatalogue,
  updateCategory,
  updateProduct,
} from '../repositories/productRepository.js';
import {
  DEFAULT_BUSINESS_SETTINGS,
  getBusinessSettings,
  upsertBusinessSettings,
} from '../repositories/settingsAndAnalyticsRepository.js';
import { checkRateLimit } from '../rateLimiter.js';
import {
  escapeCsvCell,
  isSafeImagePath,
  isValidEmail,
  isValidIdParam,
  isValidSku,
  sanitizeString,
  VALID_ENQUIRY_STATUSES,
  VALID_QUOTATION_STATUSES,
  VALID_SAMPLE_STATUSES,
} from '../validation.js';
import { products as masterProducts } from '../data/products.js';
import { categories as masterCategories } from '../data/categories.js';
import { getHeaderAdapter, HttpError, readJsonBody, sendCsv, sendJson } from '../http/utils.js';

const READ_ROLES = ['super_admin', 'admin', 'operations'];
const CATALOGUE_WRITE_ROLES = ['super_admin', 'admin'];
const SETTINGS_WRITE_ROLES = ['super_admin'];

async function requireAdmin(req, res, allowedRoles = READ_ROLES) {
  const admin = await getAuthenticatedAdminFromRequest(req);
  if (!admin) {
    sendJson(req, res, 401, { success: false, error: 'Unauthorized' });
    return null;
  }
  if (!hasAdminRole(admin, allowedRoles)) {
    sendJson(req, res, 403, { success: false, error: 'Insufficient permissions for this action.' });
    return null;
  }
  return admin;
}

export async function handleAdminRequest(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  if (method === 'OPTIONS') {
    sendJson(req, res, 204, '');
    return true;
  }

  try {
    // 1. POST /api/admin/login
    if (pathname === '/api/admin/login' && method === 'POST') {
      if (!verifySameOrigin(req)) {
        sendJson(req, res, 403, { success: false, error: 'Invalid request origin.' });
        return true;
      }

      const body = await readJsonBody(req, 16 * 1024);
      const email = sanitizeString(body?.email || '', 255).toLowerCase();
      const password = typeof body?.password === 'string' ? body.password : '';

      const rateLimit = await checkRateLimit(getHeaderAdapter(req), {
        namespace: 'admin_login',
        maxRequests: 10,
        windowSeconds: 600,
        extraKey: email,
      });
      if (!rateLimit.allowed) {
        sendJson(
          req,
          res,
          429,
          { success: false, error: 'Too many login attempts. Please wait before trying again.' },
          { 'Retry-After': String(rateLimit.resetInSeconds) }
        );
        return true;
      }

      if (!email || !password) {
        sendJson(req, res, 400, { success: false, error: 'Email and password are required.' });
        return true;
      }

      const db = await getMongoDb();
      if (!db) {
        sendJson(req, res, 503, { success: false, error: 'Authentication database is not configured.' });
        return true;
      }

      const admin = await findAdminByEmail(db, email);
      if (!admin || !admin.is_active) {
        await recordAdminAudit(req, {
          adminEmail: email,
          action: 'LOGIN_FAILED',
          resourceType: 'admin_session',
          details: { reason: 'unknown_or_inactive_account' },
        });
        sendJson(req, res, 401, { success: false, error: 'Invalid email or password.' });
        return true;
      }

      if (admin.locked_until && new Date(admin.locked_until) > new Date()) {
        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'LOGIN_BLOCKED_LOCKOUT',
          resourceType: 'admin_session',
        });
        sendJson(req, res, 423, {
          success: false,
          error: 'Account temporarily locked due to repeated failed attempts. Try again in 15 minutes.',
        });
        return true;
      }

      if (!verifyPassword(password, admin.password_hash)) {
        const updated = await incrementAdminFailedLogin(db, admin.id, 5, 15);
        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'LOGIN_FAILED',
          resourceType: 'admin_session',
          details: { attempts: updated?.failed_attempts || 1 },
        });
        sendJson(req, res, 401, { success: false, error: 'Invalid email or password.' });
        return true;
      }

      await resetAdminLoginState(db, admin.id);
      const { rawToken, expiresAt } = await createAdminSession(admin.id, req);

      await recordAdminAudit(req, {
        adminId: admin.id,
        adminEmail: admin.email,
        action: 'LOGIN_SUCCESS',
        resourceType: 'admin_session',
      });

      const cookieStr = serializeCookie(ADMIN_SESSION_COOKIE, rawToken, {
        expires: expiresAt,
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'Lax',
        path: '/',
      });

      sendJson(
        req,
        res,
        200,
        {
          success: true,
          admin: {
            id: admin.id,
            email: admin.email,
            full_name: admin.full_name,
            role: admin.role,
          },
        },
        { 'Set-Cookie': cookieStr }
      );
      return true;
    }

    // 2. POST /api/admin/logout
    if (pathname === '/api/admin/logout' && method === 'POST') {
      if (!verifySameOrigin(req)) {
        sendJson(req, res, 403, { success: false, error: 'Invalid request origin.' });
        return true;
      }
      const admin = await getAuthenticatedAdminFromRequest(req);
      if (admin?.sessionId) {
        const db = await getMongoDb();
        if (db) await deleteAdminSessionById(db, admin.sessionId);
        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'LOGOUT',
          resourceType: 'admin_session',
        });
      }
      const clearCookie = serializeCookie(ADMIN_SESSION_COOKIE, '', {
        expires: new Date(0),
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'Lax',
        path: '/',
      });
      sendJson(req, res, 200, { success: true }, { 'Set-Cookie': clearCookie });
      return true;
    }

    // 3. GET /api/admin/me
    if (pathname === '/api/admin/me' && method === 'GET') {
      const admin = await getAuthenticatedAdminFromRequest(req);
      if (!admin) {
        sendJson(req, res, 401, { authenticated: false });
        return true;
      }
      sendJson(req, res, 200, {
        authenticated: true,
        admin: {
          id: admin.id,
          email: admin.email,
          full_name: admin.full_name,
          role: admin.role,
          last_login_at: admin.last_login_at,
        },
      });
      return true;
    }

    // 4. GET /api/admin/overview
    if (pathname === '/api/admin/overview' && method === 'GET') {
      const admin = await requireAdmin(req, res, READ_ROLES);
      if (!admin) return true;
      const db = await getMongoDb();
      if (!db) {
        sendJson(req, res, 503, { success: false, error: 'Database not configured' });
        return true;
      }
      const overview = await getOverviewStats(db, masterProducts.length);
      sendJson(req, res, 200, { success: true, overview });
      return true;
    }

    // 5. GET /api/admin/enquiries/export
    if (pathname === '/api/admin/enquiries/export' && method === 'GET') {
      const admin = await requireAdmin(req, res, CATALOGUE_WRITE_ROLES);
      if (!admin) return true;
      const db = await getMongoDb();
      if (!db) {
        sendJson(req, res, 503, { success: false, error: 'Database not configured' });
        return true;
      }

      const status = url.searchParams.get('status') || 'all';
      const q = url.searchParams.get('q') || '';
      const rows = await exportPassports(db, { status, q });

      const headers = [
        'Project Reference',
        'Created At',
        'Company',
        'Contact Person',
        'Business Email',
        'Phone',
        'Division',
        'SKU',
        'Product Name',
        'Quantity',
        'Enquiry Status',
        'Sample Status',
        'Quotation Status',
        'Assigned Admin',
      ];

      const lines = [
        headers.map(escapeCsvCell).join(','),
        ...rows.map((row) =>
          [
            row.project_reference,
            row.created_at,
            row.company_name,
            row.contact_person,
            row.business_email,
            row.phone_number,
            row.division,
            row.product_sku,
            row.product_name,
            row.estimated_quantity,
            row.enquiry_status,
            row.sample_approval_status,
            row.quotation_status,
            row.assigned_admin_name || '',
          ]
            .map(escapeCsvCell)
            .join(',')
        ),
      ];

      await recordAdminAudit(req, {
        adminId: admin.id,
        adminEmail: admin.email,
        action: 'EXPORT_CSV',
        resourceType: 'manufacturing_projects',
        details: { rowCount: rows.length },
      });

      sendCsv(
        req,
        res,
        `armano-enquiries-${new Date().toISOString().slice(0, 10)}.csv`,
        lines.join('\r\n')
      );
      return true;
    }

    // 6. GET /api/admin/enquiries
    if (pathname === '/api/admin/enquiries' && method === 'GET') {
      const admin = await requireAdmin(req, res, READ_ROLES);
      if (!admin) return true;
      const db = await getMongoDb();
      if (!db) {
        sendJson(req, res, 503, { success: false, error: 'Database not configured' });
        return true;
      }
      const status = url.searchParams.get('status') || 'all';
      const q = url.searchParams.get('q') || '';
      const sort = url.searchParams.get('sort') || 'newest';
      const page = url.searchParams.get('page') || 1;
      const limit = url.searchParams.get('limit') || 50;

      const data = await listPassports(db, { status, q, sort, page, limit });
      sendJson(req, res, 200, { success: true, ...data });
      return true;
    }

    // 7. GET | PATCH | POST | DELETE /api/admin/enquiries/:id
    const enquiryIdMatch = pathname.match(/^\/api\/admin\/enquiries\/([^/]+)$/);
    if (enquiryIdMatch) {
      const id = decodeURIComponent(enquiryIdMatch[1]);
      if (!isValidIdParam(id)) {
        sendJson(req, res, 400, { success: false, error: 'Invalid enquiry ID format.' });
        return true;
      }

      if (method === 'GET') {
        const admin = await requireAdmin(req, res, READ_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const data = await getPassportWithNotes(db, id);
        if (!data) {
          sendJson(req, res, 404, { success: false, error: 'Project not found' });
          return true;
        }
        sendJson(req, res, 200, { success: true, ...data });
        return true;
      }

      if (method === 'PATCH') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, READ_ROLES);
        if (!admin) return true;
        const body = await readJsonBody(req, 32 * 1024);

        const updates = {};
        if (body.enquiry_status !== undefined) {
          if (!VALID_ENQUIRY_STATUSES.includes(body.enquiry_status)) {
            sendJson(req, res, 400, { success: false, error: 'Invalid enquiry_status value.' });
            return true;
          }
          updates.enquiry_status = body.enquiry_status;
        }
        if (body.sample_approval_status !== undefined) {
          if (!VALID_SAMPLE_STATUSES.includes(body.sample_approval_status)) {
            sendJson(req, res, 400, { success: false, error: 'Invalid sample_approval_status value.' });
            return true;
          }
          updates.sample_approval_status = body.sample_approval_status;
        }
        if (body.quotation_status !== undefined) {
          if (!VALID_QUOTATION_STATUSES.includes(body.quotation_status)) {
            sendJson(req, res, 400, { success: false, error: 'Invalid quotation_status value.' });
            return true;
          }
          updates.quotation_status = body.quotation_status;
        }
        if (typeof body.assigned_admin_name === 'string') {
          updates.assigned_admin_name = sanitizeString(body.assigned_admin_name, 120);
        }

        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }

        const result = await updatePassport(db, id, updates, admin.full_name || admin.email);
        if (!result) {
          sendJson(req, res, 404, { success: false, error: 'Project not found' });
          return true;
        }

        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'ENQUIRY_UPDATED',
          resourceType: 'manufacturing_projects',
          resourceId: result.project.project_reference,
          details: { changes: result.changes },
        });

        sendJson(req, res, 200, { success: true, project: result.project });
        return true;
      }

      if (method === 'POST') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, READ_ROLES);
        if (!admin) return true;
        const body = await readJsonBody(req, 16 * 1024);
        const noteText = sanitizeString(body?.note_text || '', 2000);
        if (!noteText) {
          sendJson(req, res, 400, { success: false, error: 'Note text is required.' });
          return true;
        }
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const saved = await addPassportNote(db, id, {
          adminId: admin.id,
          adminName: admin.full_name || admin.email,
          noteText,
        });
        if (!saved) {
          sendJson(req, res, 404, { success: false, error: 'Project not found' });
          return true;
        }

        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'NOTE_ADDED',
          resourceType: 'manufacturing_projects',
          resourceId: saved.project.project_reference,
        });

        sendJson(req, res, 200, { success: true, note: saved.note });
        return true;
      }

      if (method === 'DELETE') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, CATALOGUE_WRITE_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const deleted = await deletePassport(db, id);
        if (!deleted) {
          sendJson(req, res, 404, { success: false, error: 'Project not found' });
          return true;
        }
        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'ENQUIRY_DELETED',
          resourceType: 'manufacturing_projects',
          resourceId: deleted.project_reference,
        });
        sendJson(req, res, 200, { success: true, deletedId: id });
        return true;
      }
    }

    // 8. GET | POST /api/admin/products
    if (pathname === '/api/admin/products') {
      if (method === 'GET') {
        const admin = await requireAdmin(req, res, READ_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const items = await listProducts(db);
        sendJson(req, res, 200, { success: true, products: items, seeded: items.length > 0 });
        return true;
      }

      if (method === 'POST') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, CATALOGUE_WRITE_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }

        const body = await readJsonBody(req, 64 * 1024);
        if (body.action === 'seed') {
          const count = await seedCatalogue(db, masterProducts, masterCategories);
          await recordAdminAudit(req, {
            adminId: admin.id,
            adminEmail: admin.email,
            action: 'PRODUCTS_SEEDED',
            resourceType: 'products',
            details: { count },
          });
          sendJson(req, res, 200, { success: true, count });
          return true;
        }

        const sku = sanitizeString(body.sku || '', 50).toUpperCase();
        const title = sanitizeString(body.title || '', 180);
        const heroImage = sanitizeString(body.hero_image || '/images/products/AR-001.png', 300);

        if (!isValidSku(sku) || title.length < 2) {
          sendJson(req, res, 400, {
            success: false,
            error: 'Valid alphanumeric SKU (e.g. AR-014) and product title are required.',
          });
          return true;
        }
        if (!isSafeImagePath(heroImage)) {
          sendJson(req, res, 400, { success: false, error: 'Invalid hero_image path or URL.' });
          return true;
        }

        let gallery = [heroImage];
        if (Array.isArray(body.gallery)) {
          const safeGallery = body.gallery.filter((item) => isSafeImagePath(item)).slice(0, 10);
          if (safeGallery.length > 0) gallery = safeGallery;
        }

        const slug = sanitizeString(
          body.slug || `${sku.toLowerCase()}-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`,
          150
        );

        try {
          const created = await createProduct(db, {
            sku,
            slug,
            title,
            category_slug: sanitizeString(body.category_slug || 'cosmetic-pouches', 100),
            category_name: sanitizeString(body.category_name || 'Cosmetic & Skincare Pouches', 150),
            silhouette_family: sanitizeString(body.silhouette_family || '', 100),
            short_description: sanitizeString(body.short_description || '', 500),
            description: sanitizeString(body.description || '', 2000),
            hero_image: heroImage,
            gallery,
            dimensions: sanitizeString(body.dimensions || 'Owner confirmation required', 150),
            closure_type: sanitizeString(body.closure_type || 'Owner confirmation required', 150),
            moq: sanitizeString(body.moq || 'Owner confirmation required', 120),
            sampling_availability: sanitizeString(body.sampling_availability || 'Subject to confirmation', 120),
            production_lead_time: sanitizeString(body.production_lead_time || 'Owner confirmation required', 120),
            technical_notes: sanitizeString(body.technical_notes || '', 1000),
            is_published: body.is_published !== false,
          });

          await recordAdminAudit(req, {
            adminId: admin.id,
            adminEmail: admin.email,
            action: 'PRODUCT_CREATED',
            resourceType: 'products',
            resourceId: created.sku,
          });

          sendJson(req, res, 200, { success: true, product: created });
          return true;
        } catch (err) {
          if (err?.code === 'CONFLICT' || err?.code === 11000) {
            sendJson(req, res, 409, { success: false, error: 'A product with this SKU or slug already exists.' });
            return true;
          }
          throw err;
        }
      }
    }

    // 9. GET | PATCH | DELETE /api/admin/products/:id
    const productIdMatch = pathname.match(/^\/api\/admin\/products\/([^/]+)$/);
    if (productIdMatch) {
      const id = decodeURIComponent(productIdMatch[1]);
      if (!isValidIdParam(id)) {
        sendJson(req, res, 400, { success: false, error: 'Invalid product ID format.' });
        return true;
      }

      if (method === 'GET') {
        const admin = await requireAdmin(req, res, READ_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const product = await getProductById(db, id);
        if (!product) {
          sendJson(req, res, 404, { success: false, error: 'Product not found' });
          return true;
        }
        sendJson(req, res, 200, { success: true, product });
        return true;
      }

      if (method === 'PATCH') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, CATALOGUE_WRITE_ROLES);
        if (!admin) return true;
        const body = await readJsonBody(req, 32 * 1024);

        const updates = {};
        const textFields = [
          ['title', 180],
          ['category_slug', 100],
          ['category_name', 150],
          ['silhouette_family', 100],
          ['short_description', 500],
          ['description', 2000],
          ['dimensions', 150],
          ['closure_type', 150],
          ['moq', 120],
          ['sampling_availability', 120],
          ['production_lead_time', 120],
          ['technical_notes', 1000],
        ];
        for (const [key, maxLen] of textFields) {
          if (typeof body[key] === 'string') {
            updates[key] = sanitizeString(body[key], maxLen);
          }
        }
        if (typeof body.hero_image === 'string') {
          if (!isSafeImagePath(body.hero_image)) {
            sendJson(req, res, 400, { success: false, error: 'Invalid hero_image URL or path.' });
            return true;
          }
          updates.hero_image = sanitizeString(body.hero_image, 300);
        }
        if (typeof body.is_published === 'boolean') {
          updates.is_published = body.is_published;
        }

        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const updated = await updateProduct(db, id, updates);
        if (!updated) {
          sendJson(req, res, 404, { success: false, error: 'Product not found' });
          return true;
        }

        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'PRODUCT_UPDATED',
          resourceType: 'products',
          resourceId: updated.sku,
        });

        sendJson(req, res, 200, { success: true, product: updated });
        return true;
      }

      if (method === 'DELETE') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, CATALOGUE_WRITE_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const deleted = await deleteProduct(db, id);
        if (!deleted) {
          sendJson(req, res, 404, { success: false, error: 'Product not found' });
          return true;
        }
        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'PRODUCT_DELETED',
          resourceType: 'products',
          resourceId: deleted.sku,
        });
        sendJson(req, res, 200, { success: true, deletedId: id });
        return true;
      }
    }

    // 10. Categories CRUD (/api/admin/categories & /api/admin/categories/:id)
    if (pathname === '/api/admin/categories') {
      if (method === 'GET') {
        const admin = await requireAdmin(req, res, READ_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const categories = await listCategories(db);
        sendJson(req, res, 200, { success: true, categories });
        return true;
      }

      if (method === 'POST') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, CATALOGUE_WRITE_ROLES);
        if (!admin) return true;
        const body = await readJsonBody(req, 16 * 1024);
        const name = sanitizeString(body.name || '', 150);
        const slug = sanitizeString(
          body.slug || name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
          100
        );
        if (!name || !slug) {
          sendJson(req, res, 400, { success: false, error: 'Category name and slug are required.' });
          return true;
        }
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        try {
          const category = await createCategory(db, {
            name,
            slug,
            description: sanitizeString(body.description || '', 1000),
            display_order: Number(body.display_order) || 10,
            is_published: body.is_published !== false,
          });
          await recordAdminAudit(req, {
            adminId: admin.id,
            adminEmail: admin.email,
            action: 'CATEGORY_CREATED',
            resourceType: 'categories',
            resourceId: category.slug,
          });
          sendJson(req, res, 200, { success: true, category });
          return true;
        } catch (err) {
          if (err?.code === 'CONFLICT' || err?.code === 11000) {
            sendJson(req, res, 409, { success: false, error: 'Category slug already exists.' });
            return true;
          }
          throw err;
        }
      }
    }

    const catIdMatch = pathname.match(/^\/api\/admin\/categories\/([^/]+)$/);
    if (catIdMatch) {
      const id = decodeURIComponent(catIdMatch[1]);
      if (!isValidIdParam(id)) {
        sendJson(req, res, 400, { success: false, error: 'Invalid category ID format.' });
        return true;
      }

      if (method === 'PATCH') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, CATALOGUE_WRITE_ROLES);
        if (!admin) return true;
        const body = await readJsonBody(req, 16 * 1024);
        const updates = {};
        if (typeof body.name === 'string') updates.name = sanitizeString(body.name, 150);
        if (typeof body.description === 'string') updates.description = sanitizeString(body.description, 1000);
        if (typeof body.display_order === 'number') updates.display_order = body.display_order;
        if (typeof body.is_published === 'boolean') updates.is_published = body.is_published;

        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const updated = await updateCategory(db, id, updates);
        if (!updated) {
          sendJson(req, res, 404, { success: false, error: 'Category not found' });
          return true;
        }
        sendJson(req, res, 200, { success: true, category: updated });
        return true;
      }

      if (method === 'DELETE') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, CATALOGUE_WRITE_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }
        const deleted = await deleteCategory(db, id);
        if (!deleted) {
          sendJson(req, res, 404, { success: false, error: 'Category not found' });
          return true;
        }
        sendJson(req, res, 200, { success: true, deletedId: id });
        return true;
      }
    }

    // 11. GET | PUT /api/admin/settings
    if (pathname === '/api/admin/settings') {
      if (method === 'GET') {
        const admin = await requireAdmin(req, res, READ_ROLES);
        if (!admin) return true;
        const db = await getMongoDb();
        const settings = await getBusinessSettings(db);
        sendJson(req, res, 200, { success: true, settings });
        return true;
      }

      if (method === 'PUT') {
        if (!verifySameOrigin(req)) {
          sendJson(req, res, 403, { success: false, error: 'Invalid origin' });
          return true;
        }
        const admin = await requireAdmin(req, res, SETTINGS_WRITE_ROLES);
        if (!admin) return true;
        const body = await readJsonBody(req, 16 * 1024);

        const contactEmail = sanitizeString(body.contact_email || DEFAULT_BUSINESS_SETTINGS.contact_email, 150);
        if (!isValidEmail(contactEmail)) {
          sendJson(req, res, 400, { success: false, error: 'Please provide a valid contact_email address.' });
          return true;
        }

        const sanitized = {
          business_name: sanitizeString(body.business_name || DEFAULT_BUSINESS_SETTINGS.business_name, 150),
          legal_entity_name: sanitizeString(body.legal_entity_name || DEFAULT_BUSINESS_SETTINGS.legal_entity_name, 200),
          contact_phone: sanitizeString(body.contact_phone || DEFAULT_BUSINESS_SETTINGS.contact_phone, 40),
          contact_email: contactEmail.toLowerCase(),
          address: sanitizeString(body.address || DEFAULT_BUSINESS_SETTINGS.address, 300),
          operating_hours: sanitizeString(body.operating_hours || DEFAULT_BUSINESS_SETTINGS.operating_hours, 150),
          gstin: sanitizeString(body.gstin || DEFAULT_BUSINESS_SETTINGS.gstin, 60),
          policy_status: sanitizeString(body.policy_status || DEFAULT_BUSINESS_SETTINGS.policy_status, 120),
          notifications_enabled: Boolean(body.notifications_enabled),
        };

        const db = await getMongoDb();
        if (!db) {
          sendJson(req, res, 503, { success: false, error: 'Database not configured' });
          return true;
        }

        const settings = await upsertBusinessSettings(db, sanitized, admin.full_name || admin.email);
        await recordAdminAudit(req, {
          adminId: admin.id,
          adminEmail: admin.email,
          action: 'SETTINGS_UPDATED',
          resourceType: 'business_settings',
          resourceId: 'company_profile',
        });
        sendJson(req, res, 200, { success: true, settings });
        return true;
      }
    }

    return false;
  } catch (err) {
    if (err instanceof HttpError) {
      sendJson(req, res, err.status, { success: false, error: err.message, code: err.code });
      return true;
    }
    console.error('[ADMIN_ROUTE_ERROR]', err.message);
    sendJson(req, res, 500, { success: false, error: 'Internal administrative server error.' });
    return true;
  }
}
