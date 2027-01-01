#!/usr/bin/env node
/**
 * ARMANO Secure Initial Administrator Bootstrap Script (MongoDB)
 * Usage:
 *   node scripts/bootstrap-admin.mjs --email owner@armanobags.com --name "Rehan" --password "YourStrongPassword123!" --role super_admin
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { closeMongoClient, getMongoDb } from '../src/db/mongodb.js';
import { VALID_ADMIN_ROLES } from '../src/validation.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BACKEND_ROOT = path.resolve(__dirname, '..');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

loadEnvFile(path.join(BACKEND_ROOT, '.env.local'));
loadEnvFile(path.join(BACKEND_ROOT, '.env'));
loadEnvFile(path.resolve(BACKEND_ROOT, '../Armano_Frontend/.env.local'));

const args = process.argv.slice(2);
const getArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : null;
};

const email = (getArg('--email') || '').trim().toLowerCase();
const fullName = (getArg('--name') || '').trim();
const password = getArg('--password') || '';
const role = getArg('--role') || 'super_admin';

if (!email || !fullName || password.length < 12 || !VALID_ADMIN_ROLES.includes(role)) {
  console.error(
    'Usage: node scripts/bootstrap-admin.mjs --email <email> --name "<full_name>" --password "<min 12 chars>" [--role super_admin|admin|operations]'
  );
  process.exit(1);
}

if (!process.env.MONGODB_URI) {
  console.error('Error: MONGODB_URI must be configured in environment or .env.local.');
  process.exit(1);
}

const salt = crypto.randomBytes(16).toString('hex');
const derived = crypto.scryptSync(password, salt, 64).toString('hex');
const passwordHash = `scrypt$${salt}$${derived}`;
const nowIso = new Date().toISOString();

try {
  const db = await getMongoDb();
  const result = await db.collection('admins').findOneAndUpdate(
    { email },
    {
      $set: {
        email,
        full_name: fullName,
        password_hash: passwordHash,
        role,
        is_active: true,
        failed_attempts: 0,
        locked_until: null,
        updated_at: nowIso,
      },
      $setOnInsert: {
        id: crypto.randomUUID(),
        last_login_at: null,
        created_at: nowIso,
      },
    },
    { upsert: true, returnDocument: 'after', projection: { password_hash: 0, _id: 0 } }
  );
  console.log('✓ Administrator provisioned successfully in MongoDB:', result);
} catch (err) {
  console.error('Failed to bootstrap administrator:', err.message);
  process.exitCode = 1;
} finally {
  await closeMongoClient();
}
