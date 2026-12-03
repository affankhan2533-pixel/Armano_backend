-- ==============================================================================
-- ARMANO B2B MANUFACTURING PLATFORM — SUPABASE MIGRATION 003
-- Complete Platform Schema: Admins, Sessions, Audit Events, Categories, Products,
-- Manufacturing Passports, Internal Notes, Consent Records, Business Settings,
-- and Privacy-Separated Aggregate Analytics.
-- Security: RLS enabled on ALL tables; anon/authenticated access revoked;
--           service_role access only.
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. Administrators Table (No public registration)
CREATE TABLE IF NOT EXISTS public.admins (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  full_name VARCHAR(120) NOT NULL,
  role VARCHAR(30) DEFAULT 'admin' NOT NULL CHECK (role IN ('super_admin', 'admin', 'operations')),
  is_active BOOLEAN DEFAULT true NOT NULL,
  failed_attempts INT DEFAULT 0 NOT NULL,
  locked_until TIMESTAMPTZ DEFAULT NULL,
  last_login_at TIMESTAMPTZ DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_admins_email ON public.admins(email);

-- 2. Admin Sessions Table (Server-side HTTP-only session tracking)
CREATE TABLE IF NOT EXISTS public.admin_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  admin_id UUID NOT NULL REFERENCES public.admins(id) ON DELETE CASCADE,
  token_hash VARCHAR(64) UNIQUE NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  ip_hash VARCHAR(64) DEFAULT NULL,
  user_agent VARCHAR(300) DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_token ON public.admin_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires ON public.admin_sessions(expires_at);

-- 3. Administrative Audit Events
CREATE TABLE IF NOT EXISTS public.admin_audit_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  admin_id UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  admin_email VARCHAR(255) DEFAULT NULL,
  action VARCHAR(100) NOT NULL,
  resource_type VARCHAR(60) NOT NULL,
  resource_id VARCHAR(120) DEFAULT NULL,
  details JSONB DEFAULT '{}'::jsonb NOT NULL,
  ip_hash VARCHAR(64) DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_events_created ON public.admin_audit_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_events_action ON public.admin_audit_events(action);

-- 4. Product Categories
CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  slug VARCHAR(100) UNIQUE NOT NULL,
  name VARCHAR(150) NOT NULL,
  description TEXT DEFAULT '',
  display_order INT DEFAULT 0 NOT NULL,
  is_published BOOLEAN DEFAULT true NOT NULL
);

-- 5. Products Table (Editable Master Catalogue AR-001 through AR-013+)
CREATE TABLE IF NOT EXISTS public.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  sku VARCHAR(50) UNIQUE NOT NULL,
  slug VARCHAR(150) UNIQUE NOT NULL,
  title VARCHAR(180) NOT NULL,
  category_slug VARCHAR(100) NOT NULL,
  category_name VARCHAR(150) NOT NULL,
  silhouette_family VARCHAR(100) DEFAULT '',
  short_description TEXT DEFAULT '',
  description TEXT DEFAULT '',
  hero_image TEXT NOT NULL,
  gallery JSONB DEFAULT '[]'::jsonb NOT NULL,
  dimensions VARCHAR(150) DEFAULT 'Owner confirmation required',
  material_options JSONB DEFAULT '[]'::jsonb NOT NULL,
  closure_type VARCHAR(150) DEFAULT 'Owner confirmation required',
  colour_options JSONB DEFAULT '[]'::jsonb NOT NULL,
  branding_methods JSONB DEFAULT '[]'::jsonb NOT NULL,
  customisation_options JSONB DEFAULT '[]'::jsonb NOT NULL,
  moq VARCHAR(120) DEFAULT 'Owner confirmation required',
  sampling_availability VARCHAR(120) DEFAULT 'Subject to confirmation',
  production_lead_time VARCHAR(120) DEFAULT 'Owner confirmation required',
  technical_notes TEXT DEFAULT '',
  missing_specs TEXT DEFAULT '',
  is_published BOOLEAN DEFAULT true NOT NULL,
  display_order INT DEFAULT 0 NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_products_sku ON public.products(sku);
CREATE INDEX IF NOT EXISTS idx_products_category ON public.products(category_slug);
CREATE INDEX IF NOT EXISTS idx_products_published ON public.products(is_published);

-- 6. Manufacturing Projects (ARMANO Manufacturing Passport)
CREATE TABLE IF NOT EXISTS public.manufacturing_projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  project_reference VARCHAR(40) UNIQUE NOT NULL,
  enquiry_id UUID REFERENCES public.rfq_enquiries(id) ON DELETE SET NULL,
  company_name VARCHAR(150) NOT NULL,
  contact_person VARCHAR(100) NOT NULL,
  business_email VARCHAR(255) NOT NULL,
  phone_number VARCHAR(30) NOT NULL,
  division VARCHAR(100) DEFAULT '',
  product_sku VARCHAR(50) NOT NULL,
  product_name VARCHAR(150) NOT NULL,
  material_preference VARCHAR(150) DEFAULT '',
  dimensions VARCHAR(150) DEFAULT '',
  colour_preference VARCHAR(100) DEFAULT '',
  branding_requirements VARCHAR(200) DEFAULT '',
  hardware_closure VARCHAR(150) DEFAULT '',
  estimated_quantity VARCHAR(80) NOT NULL,
  technical_requirements TEXT DEFAULT '',
  spec_document_url TEXT DEFAULT NULL,
  sample_approval_status VARCHAR(30) DEFAULT 'pending' NOT NULL
    CHECK (sample_approval_status IN ('pending', 'in_sampling', 'sent', 'approved', 'revision_requested')),
  quotation_status VARCHAR(30) DEFAULT 'pending' NOT NULL
    CHECK (quotation_status IN ('pending', 'drafting', 'sent', 'negotiation', 'approved', 'declined')),
  enquiry_status VARCHAR(30) DEFAULT 'new' NOT NULL
    CHECK (enquiry_status IN ('new', 'reviewing', 'contacted', 'qualified', 'quotation_sent', 'negotiation', 'converted', 'closed', 'spam')),
  assigned_admin_id UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  assigned_admin_name VARCHAR(120) DEFAULT NULL,
  revision_history JSONB DEFAULT '[]'::jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mfg_projects_ref ON public.manufacturing_projects(project_reference);
CREATE INDEX IF NOT EXISTS idx_mfg_projects_status ON public.manufacturing_projects(enquiry_status);
CREATE INDEX IF NOT EXISTS idx_mfg_projects_created ON public.manufacturing_projects(created_at DESC);

-- 7. Internal Notes on Manufacturing Passports
CREATE TABLE IF NOT EXISTS public.internal_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  project_id UUID NOT NULL REFERENCES public.manufacturing_projects(id) ON DELETE CASCADE,
  admin_id UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  admin_name VARCHAR(120) NOT NULL,
  note_text TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_internal_notes_project ON public.internal_notes(project_id, created_at DESC);

-- 8. Consent Records (Cookie & Form Consent Audit)
CREATE TABLE IF NOT EXISTS public.consent_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  consent_type VARCHAR(40) NOT NULL CHECK (consent_type IN ('cookie_preferences', 'rfq_privacy', 'rfq_marketing')),
  essential_accepted BOOLEAN DEFAULT true NOT NULL,
  analytics_accepted BOOLEAN DEFAULT false NOT NULL,
  policy_version VARCHAR(40) NOT NULL,
  subject_reference VARCHAR(60) DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_consent_records_created ON public.consent_records(created_at DESC);

-- 9. Business Settings (Owner-Verified Facility & Contact Configuration)
CREATE TABLE IF NOT EXISTS public.business_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  updated_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  setting_key VARCHAR(80) UNIQUE NOT NULL,
  setting_value JSONB NOT NULL,
  updated_by VARCHAR(120) DEFAULT NULL
);

-- 10. Aggregate Analytics Events (Strictly separated from identifiable enquiries; zero PII)
CREATE TABLE IF NOT EXISTS public.analytics_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  event_type VARCHAR(40) NOT NULL CHECK (event_type IN ('page_view', 'product_view', 'rfq_started', 'rfq_submitted')),
  path VARCHAR(200) NOT NULL,
  product_sku VARCHAR(50) DEFAULT NULL,
  referrer_domain VARCHAR(150) DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_analytics_created ON public.analytics_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_analytics_path ON public.analytics_events(path);
CREATE INDEX IF NOT EXISTS idx_analytics_sku ON public.analytics_events(product_sku);

-- 11. Enforce RLS and Restrict All Direct Access to service_role Only
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'admins',
    'admin_sessions',
    'admin_audit_events',
    'categories',
    'products',
    'manufacturing_projects',
    'internal_notes',
    'consent_records',
    'business_settings',
    'analytics_events'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM authenticated;', tbl);
    EXECUTE format('REVOKE ALL ON public.%I FROM public;', tbl);
    EXECUTE format('GRANT ALL ON public.%I TO service_role;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS "Service role full access" ON public.%I;', tbl);
    EXECUTE format('CREATE POLICY "Service role full access" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true);', tbl);
  END LOOP;
END $$;
