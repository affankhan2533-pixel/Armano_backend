/* eslint-disable no-console */
import http from 'http';
import { handleEnquiryRequest } from './routes/enquiry.js';
import { checkSupabaseHealth } from './supabase.js';

const PORT = process.env.PORT || 5000;

const server = http.createServer(async (req, res) => {
  // Global CORS Headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');

  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  // Pre-flight check
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Route: /api/health
  if (url.pathname === '/api/health') {
    const dbHealth = await checkSupabaseHealth();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      service: 'armano-b2b-backend',
      timestamp: new Date().toISOString(),
      database: dbHealth,
    }));
    return;
  }

  // Route: /api/enquiry
  if (url.pathname === '/api/enquiry') {
    await handleEnquiryRequest(req, res);
    return;
  }

  // 404 Fallback
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({
    success: false,
    error: 'Endpoint not found on ARMANO Backend Server.',
    code: 'NOT_FOUND',
  }));
});

server.listen(PORT, () => {
  console.log(`✓ ARMANO Backend Server listening on http://localhost:${PORT}`);
  console.log(`  - Health Check: http://localhost:${PORT}/api/health`);
  console.log(`  - RFQ Enquiry Endpoint: http://localhost:${PORT}/api/enquiry`);
});

process.on('SIGTERM', () => {
  console.log('Shutting down ARMANO Backend Server...');
  server.close(() => process.exit(0));
});

process.on('SIGINT', () => {
  console.log('Shutting down ARMANO Backend Server...');
  server.close(() => process.exit(0));
});
