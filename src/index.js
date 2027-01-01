/* eslint-disable no-console */
import http from 'http';
import { getEnvConfig } from './config/env.js';
import { closeMongoClient } from './db/mongodb.js';
import { handleEnquiryRequest } from './routes/enquiry.js';
import {
  handleAnalytics,
  handleConsent,
  handleHealth,
  handlePublicCategories,
  handlePublicProducts,
} from './routes/public.js';
import { handleAdminRequest } from './routes/admin.js';
import { sendJson } from './http/utils.js';

export function createBackendServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (req.method === 'OPTIONS') {
      sendJson(req, res, 204, '');
      return;
    }

    if (url.pathname === '/api/health') {
      await handleHealth(req, res);
      return;
    }

    if (url.pathname === '/api/products') {
      await handlePublicProducts(req, res, url);
      return;
    }

    if (url.pathname === '/api/categories') {
      await handlePublicCategories(req, res);
      return;
    }

    if (url.pathname === '/api/analytics') {
      await handleAnalytics(req, res);
      return;
    }

    if (url.pathname === '/api/consent') {
      await handleConsent(req, res);
      return;
    }

    if (url.pathname === '/api/enquiry') {
      await handleEnquiryRequest(req, res);
      return;
    }

    if (url.pathname.startsWith('/api/admin/')) {
      const handled = await handleAdminRequest(req, res, url);
      if (handled) return;
    }

    sendJson(req, res, 404, {
      success: false,
      error: 'Endpoint not found on ARMANO Backend Server.',
      code: 'NOT_FOUND',
    });
  });
}

// Start listener when executed directly as entrypoint
const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const { port } = getEnvConfig();
  const server = createBackendServer();

  server.listen(port, () => {
    console.log(`✓ ARMANO MongoDB Backend Server listening on http://localhost:${port}`);
    console.log(`  - Health Check: http://localhost:${port}/api/health`);
    console.log(`  - Public Catalogue: http://localhost:${port}/api/products`);
    console.log(`  - RFQ Enquiry Endpoint: http://localhost:${port}/api/enquiry`);
    console.log(`  - Admin API Base: http://localhost:${port}/api/admin/*`);
  });

  const shutdown = async () => {
    console.log('Shutting down ARMANO Backend Server...');
    server.close(async () => {
      await closeMongoClient();
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
