-- ==============================================================================
-- ARMANO B2B MANUFACTURING PLATFORM — SUPABASE MIGRATION 001
-- Table: rfq_enquiries
-- Description: Persistent B2B Request For Quotation records with Row Level Security.
-- Compliance: Minimal PII collection, DPDP Act (2023) alignment.
-- Security: RLS enabled; public/anon access revoked; service_role access only.
-- ==============================================================================

-- 1. Enable UUID Extension (standard in PostgreSQL / Supabase)
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 2. Create the RFQ Enquiries Table
CREATE TABLE IF NOT EXISTS public.rfq_enquiries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  reference_number VARCHAR(40) UNIQUE NOT NULL,
  
  -- Commercial B2B Contact Fields (Minimal Necessary Data)
  company_name VARCHAR(150) NOT NULL,
  contact_person VARCHAR(100) NOT NULL,
  business_email VARCHAR(255) NOT NULL,
  phone_number VARCHAR(30) NOT NULL,
  
  -- Master Catalogue Resolution (Validated server-side against src/data/products.js)
  product_sku VARCHAR(50) NOT NULL,
  product_name VARCHAR(150) NOT NULL,
  product_category VARCHAR(100) NOT NULL,
  
  -- Commercial Order Scale & Tech-Pack Requirements
  provisional_quantity VARCHAR(50) NOT NULL,
  custom_quantity VARCHAR(50) DEFAULT NULL,
  customisation_requirements TEXT DEFAULT NULL,
  
  -- Data Privacy & Consent Governance (DPDP Act 2023)
  privacy_consent_at TIMESTAMPTZ NOT NULL,
  privacy_policy_version VARCHAR(30) NOT NULL,
  marketing_consent BOOLEAN DEFAULT false NOT NULL,
  
  -- Delivery & Processing Lifecycle Tracking
  email_status VARCHAR(30) DEFAULT 'pending' NOT NULL,
  status VARCHAR(30) DEFAULT 'submitted' NOT NULL,
  
  -- Anti-tamper audit timestamp
  updated_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

-- 3. Comments for Schema Documentation
COMMENT ON TABLE public.rfq_enquiries IS 'Inbound B2B Request For Quotation records for ARMANO Mumbai facility.';
COMMENT ON COLUMN public.rfq_enquiries.reference_number IS 'Human-readable unique identifier formatted as RFQ-YYYYMMDD-XXXX.';
COMMENT ON COLUMN public.rfq_enquiries.product_name IS 'Server-resolved product name from verified master catalogue, never trusted from client input.';
COMMENT ON COLUMN public.rfq_enquiries.privacy_consent_at IS 'Audit timestamp when the buyer affirmatively checked the Privacy Policy consent box.';
COMMENT ON COLUMN public.rfq_enquiries.email_status IS 'Separate tracking for transactional email dispatch (pending, sent, disabled, failed).';

-- 4. Create Performance Indexes for Operational Queries
CREATE INDEX IF NOT EXISTS idx_rfq_enquiries_created_at ON public.rfq_enquiries(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rfq_enquiries_sku ON public.rfq_enquiries(product_sku);
CREATE INDEX IF NOT EXISTS idx_rfq_enquiries_ref ON public.rfq_enquiries(reference_number);
CREATE INDEX IF NOT EXISTS idx_rfq_enquiries_email ON public.rfq_enquiries(business_email);
CREATE INDEX IF NOT EXISTS idx_rfq_enquiries_status ON public.rfq_enquiries(status);

-- 5. Enable Row Level Security (RLS)
ALTER TABLE public.rfq_enquiries ENABLE ROW LEVEL SECURITY;

-- 6. Revoke All Direct Privileges from Untrusted Roles
-- Crucial: Anonymous browser users and standard authenticated clients must NEVER read or query enquiry records.
REVOKE ALL ON public.rfq_enquiries FROM anon;
REVOKE ALL ON public.rfq_enquiries FROM authenticated;
REVOKE ALL ON public.rfq_enquiries FROM public;

-- 7. Grant Privileges Exclusively to Service Role
GRANT SELECT, INSERT, UPDATE ON public.rfq_enquiries TO service_role;

-- 8. Explicit Strict RLS Policies
-- Policy 1: Service role can insert new records
CREATE POLICY "Service role insert enquiry"
  ON public.rfq_enquiries
  FOR INSERT
  TO service_role
  WITH CHECK (true);

-- Policy 2: Service role can read records for server-side processing
CREATE POLICY "Service role select enquiry"
  ON public.rfq_enquiries
  FOR SELECT
  TO service_role
  USING (true);

-- Policy 3: Service role can update status (e.g., email dispatch status)
CREATE POLICY "Service role update enquiry"
  ON public.rfq_enquiries
  FOR UPDATE
  TO service_role
  USING (true);

-- Explicitly ensure NO POLICIES exist for anon or authenticated roles.
-- Since RLS is enabled and default is deny, anon and authenticated can execute ZERO operations.
