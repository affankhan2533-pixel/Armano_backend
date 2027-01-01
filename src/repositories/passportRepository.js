import crypto from 'crypto';
import { serializeDoc, serializeDocs } from '../db/mongodb.js';

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildPassportFilter({ status = '', q = '' }) {
  const filter = {};
  if (status && status !== 'all') {
    filter.enquiry_status = status;
  }
  const search = String(q || '').trim();
  if (search) {
    const regex = { $regex: escapeRegex(search), $options: 'i' };
    filter.$or = [
      { project_reference: regex },
      { company_name: regex },
      { contact_person: regex },
      { business_email: regex },
      { product_sku: regex },
      { product_name: regex },
    ];
  }
  return filter;
}

export async function listPassports(db, { status = 'all', q = '', sort = 'newest', page = 1, limit = 50 } = {}) {
  const filter = buildPassportFilter({ status, q });
  const safeLimit = Math.min(Math.max(1, Number(limit) || 50), 250);
  const safePage = Math.max(1, Number(page) || 1);
  const skip = (safePage - 1) * safeLimit;
  const sortDir = sort === 'oldest' ? 1 : -1;

  const col = db.collection('manufacturing_projects');
  const [rows, total] = await Promise.all([
    col.find(filter).sort({ created_at: sortDir }).skip(skip).limit(safeLimit).toArray(),
    col.countDocuments(filter),
  ]);

  return {
    enquiries: serializeDocs(rows),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    },
  };
}

export async function exportPassports(db, { status = 'all', q = '', limit = 5000 } = {}) {
  const filter = buildPassportFilter({ status, q });
  const rows = await db
    .collection('manufacturing_projects')
    .find(filter)
    .sort({ created_at: -1 })
    .limit(limit)
    .toArray();
  return serializeDocs(rows);
}

export async function getPassportWithNotes(db, id) {
  const project = await db.collection('manufacturing_projects').findOne({ id });
  if (!project) return null;

  const notes = await db
    .collection('internal_notes')
    .find({ project_id: project.id })
    .sort({ created_at: -1 })
    .toArray();

  return {
    project: serializeDoc(project),
    notes: serializeDocs(notes),
  };
}

export async function updatePassport(db, id, updates, actorLabel) {
  const col = db.collection('manufacturing_projects');
  const existing = await col.findOne({ id });
  if (!existing) return null;

  const changes = [];
  const setFields = { updated_at: new Date().toISOString() };

  if (updates.enquiry_status !== undefined && updates.enquiry_status !== existing.enquiry_status) {
    setFields.enquiry_status = updates.enquiry_status;
    changes.push(`Enquiry status: ${existing.enquiry_status} → ${updates.enquiry_status}`);
  }
  if (
    updates.sample_approval_status !== undefined &&
    updates.sample_approval_status !== existing.sample_approval_status
  ) {
    setFields.sample_approval_status = updates.sample_approval_status;
    changes.push(`Sample status: ${existing.sample_approval_status} → ${updates.sample_approval_status}`);
  }
  if (updates.quotation_status !== undefined && updates.quotation_status !== existing.quotation_status) {
    setFields.quotation_status = updates.quotation_status;
    changes.push(`Quotation status: ${existing.quotation_status} → ${updates.quotation_status}`);
  }
  if (updates.assigned_admin_name !== undefined) {
    const nextAssignee = updates.assigned_admin_name || null;
    if (nextAssignee !== (existing.assigned_admin_name || null)) {
      setFields.assigned_admin_name = nextAssignee;
      changes.push(`Assigned to: ${nextAssignee || 'Unassigned'}`);
    }
  }
  if (updates.assigned_admin_id !== undefined) {
    setFields.assigned_admin_id = updates.assigned_admin_id || null;
  }

  const updateOp = { $set: setFields };
  if (changes.length > 0) {
    updateOp.$push = {
      revision_history: {
        $each: [
          {
            timestamp: new Date().toISOString(),
            event: changes.join(' | '),
            actor: actorLabel,
          },
        ],
        $position: 0,
        $slice: 50,
      },
    };
  }

  const updated = await col.findOneAndUpdate({ id }, updateOp, { returnDocument: 'after' });

  // Keep linked rfq_enquiries.status synchronized when enquiry_status changes
  if (setFields.enquiry_status && existing.enquiry_id) {
    await db.collection('rfq_enquiries').updateOne(
      { id: existing.enquiry_id },
      { $set: { status: setFields.enquiry_status, updated_at: setFields.updated_at } }
    );
  }

  return {
    project: serializeDoc(updated),
    changes,
  };
}

export async function addPassportNote(db, projectId, { adminId, adminName, noteText }) {
  const project = await db.collection('manufacturing_projects').findOne({ id: projectId });
  if (!project) return null;

  const noteDoc = {
    id: crypto.randomUUID(),
    project_id: projectId,
    admin_id: adminId || null,
    admin_name: adminName,
    note_text: noteText,
    created_at: new Date().toISOString(),
  };

  await db.collection('internal_notes').insertOne(noteDoc);
  return { project: serializeDoc(project), note: serializeDoc(noteDoc) };
}

export async function deletePassport(db, id) {
  const project = await db.collection('manufacturing_projects').findOne({ id });
  if (!project) return null;

  await db.collection('internal_notes').deleteMany({ project_id: id });
  await db.collection('manufacturing_projects').deleteOne({ id });
  if (project.enquiry_id) {
    await db.collection('rfq_enquiries').deleteOne({ id: project.enquiry_id });
  }
  return serializeDoc(project);
}
