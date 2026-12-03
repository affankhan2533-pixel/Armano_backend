#!/usr/bin/env node
/**
 * ARMANO Secure Initial Administrator Bootstrap Script
 * Usage:
 *   node backend/scripts/bootstrap-admin.mjs --email owner@armanobags.com --name "Rehan" --password "YourStrongPassword123!" --role super_admin
 *
 * Security Rules:
 * - No default universal password.
 * - Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in environment (or backend/.env.local).
 * - Hashes password using Node crypto.scryptSync with random 16-byte salt.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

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

loadEnvFile(path.resolve(process.cwd(), 'backend/.env.local'));
loadEnvFile(path.resolve(process.cwd(), 'frontend/.env.local'));

const args = process.argv.slice(2);
const getArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx !== -1 ? args[idx + 1] : null;
};

const email = (getArg('--email') || '').trim().toLowerCase();
const fullName = (getArg('--name') || '').trim();
const password = getArg('--password') || '';
const role = getArg('--role') || 'super_admin';

if (!email || !fullName || password.length < 12) {
  console.error('Usage: node backend/scripts/bootstrap-admin.mjs --email <email> --name "<full_name>" --password "<min 12 chars>" [--role super_admin|admin|operations]');
  process.exit(1);
}

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !serviceKey) {
  console.error('Error: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured.');
  process.exit(1);
}

const salt = crypto.randomBytes(16).toString('hex');
const derived = crypto.scryptSync(password, salt, 64).toString('hex');
const passwordHash = `scrypt$${salt}$${derived}`;

const supabase = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const { data, error } = await supabase
  .from('admins')
  .upsert(
    {
      email,
      full_name: fullName,
      password_hash: passwordHash,
      role,
      is_active: true,
      failed_attempts: 0,
      locked_until: null,
    },
    { onConflict: 'email' }
  )
  .select('id, email, full_name, role')
  .single();

if (error) {
  console.error('Failed to bootstrap administrator:', error.message);
  process.exit(1);
}

console.log('✓ Administrator provisioned successfully:', data);
