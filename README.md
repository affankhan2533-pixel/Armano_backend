# ARMANO — Server (Backend)

Node.js B2B Procurement & RFQ API Server for ARMANO.

## Features
- **Endpoints**:
  - `GET /api/health` — Service health & database connectivity check
  - `POST /api/enquiry` — Secure quotation request ingestion pipeline
  - `GET /api/enquiry` — HTTP 405 Method Not Allowed safeguard
- **Security & Governance**:
  - Request size limits (64 KB ceiling)
  - Persistent rate limiting via deterministic SHA-256 IP hashing
  - Cloudflare Turnstile bot verification
  - Server-side catalogue SKU resolution (prevents client price/name tampering)
  - Mandatory DPDP Act 2023 privacy consent enforcement
  - Honeypot entrapment detection
  - Supabase PostgreSQL persistence (Row Level Security protected)
  - Resend transactional email notification dispatch

## Available Scripts

Run directly from within the `server/` folder:

```bash
npm start     # Start Node backend server on port 5000
npm run dev   # Start development server with file watch
npm test      # Run the 46-assertion security audit suite
```

Or from the monorepo root:

```bash
npm run start:server
npm test
```

## Environment Variables

Configured via `server/.env` or server environment:

```env
PORT=5000
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SECRET_KEY=sb_secret_...
TURNSTILE_SECRET_KEY=0x...
RESEND_API_KEY=re_...
RFQ_RECIPIENT_EMAIL=armanoindustries@gmail.com
RFQ_FROM_EMAIL=procurement@armanobags.com
ENABLE_PRODUCTION_EMAIL=false
```
