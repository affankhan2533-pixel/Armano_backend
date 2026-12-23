-- ==============================================================================
-- ARMANO B2B MANUFACTURING PLATFORM — SUPABASE MIGRATION 004
-- Additive Smart Lead Communication Logs & WhatsApp Consent
-- Security: RLS enabled; anon/authenticated revoked; service_role access only.
-- ==============================================================================

BEGIN;

-- 1. Extend manufacturing_projects with Smart Lead fields
ALTER TABLE public.manufacturing_projects
  ADD COLUMN IF NOT EXISTS whatsapp_consent BOOLEAN DEFAULT false NOT NULL,
  ADD COLUMN IF NOT EXISTS product_url TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS product_image TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS email_draft TEXT DEFAULT NULL,
  ADD COLUMN IF NOT EXISTS whatsapp_draft TEXT DEFAULT NULL;

-- 2. Extend consent_records.consent_type CHECK constraint to allow 'rfq_whatsapp'
ALTER TABLE public.consent_records
  DROP CONSTRAINT IF EXISTS consent_records_consent_type_check;

ALTER TABLE public.consent_records
  ADD CONSTRAINT consent_records_consent_type_check
  CHECK (consent_type IN ('cookie_preferences', 'rfq_privacy', 'rfq_marketing', 'rfq_whatsapp'));

-- 3. Create communication_logs table
CREATE TABLE IF NOT EXISTS public.communication_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL,
  project_id UUID NOT NULL REFERENCES public.manufacturing_projects(id) ON DELETE CASCADE,
  channel VARCHAR(20) NOT NULL CHECK (channel IN ('email', 'whatsapp')),
  recipient VARCHAR(255) NOT NULL,
  subject VARCHAR(255) DEFAULT NULL,
  message_body TEXT NOT NULL,
  status VARCHAR(20) NOT NULL CHECK (status IN ('draft', 'sent', 'failed', 'blocked')),
  provider_message_id VARCHAR(150) DEFAULT NULL,
  sent_by_admin_id UUID REFERENCES public.admins(id) ON DELETE SET NULL,
  sent_by_admin_name VARCHAR(120) DEFAULT NULL,
  idempotency_key VARCHAR(120) UNIQUE NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comm_logs_project ON public.communication_logs(project_id, created_at DESC);

-- 4. Enforce RLS strictly to service_role
ALTER TABLE public.communication_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.communication_logs FROM anon;
REVOKE ALL ON public.communication_logs FROM authenticated;
REVOKE ALL ON public.communication_logs FROM public;
GRANT ALL ON public.communication_logs TO service_role;

DROP POLICY IF EXISTS "Service role full access" ON public.communication_logs;
CREATE POLICY "Service role full access"
  ON public.communication_logs
  FOR ALL
  TO service_role
  USING (true)
  WITH CHECK (true);

COMMIT;
