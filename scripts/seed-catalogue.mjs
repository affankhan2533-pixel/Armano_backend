#!/usr/bin/env node
/**
 * ARMANO Master Catalogue & Categories MongoDB Seed Script
 * Usage: node scripts/seed-catalogue.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { closeMongoClient, getMongoDb } from '../src/db/mongodb.js';
import { seedCatalogue } from '../src/repositories/productRepository.js';
import { products } from '../src/data/products.js';
import { categories } from '../src/data/categories.js';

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

if (!process.env.MONGODB_URI) {
  console.error('Error: MONGODB_URI must be configured.');
  process.exit(1);
}

try {
  const db = await getMongoDb();
  const count = await seedCatalogue(db, products, categories);
  console.log(`✓ Seeded ${count} products and ${categories.length} categories into MongoDB.`);
} catch (err) {
  console.error('Failed to seed catalogue:', err.message);
  process.exitCode = 1;
} finally {
  await closeMongoClient();
}
