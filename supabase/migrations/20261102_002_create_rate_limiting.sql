-- ==============================================================================
-- ARMANO B2B MANUFACTURING PLATFORM — SUPABASE MIGRATION 002
-- Table: rfq_rate_limits
-- Function: check_and_increment_rfq_rate_limit
-- Description: Persistent, database-backed rate limiting for serverless Next.js.
-- Privacy: Stores SHA-256 hash of client identifier; raw IP addresses are NEVER stored.
-- Security: Atomic check & increment via stored function. RLS enabled.
-- ==============================================================================

-- 1. Create Rate Limits Table
CREATE TABLE IF NOT EXISTS public.rfq_rate_limits (
  client_hash VARCHAR(64) PRIMARY KEY, -- SHA-256 hexadecimal hash
  request_count INT DEFAULT 1 NOT NULL,
  window_start TIMESTAMPTZ DEFAULT now() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

-- 2. Index for Garbage Collection
CREATE INDEX IF NOT EXISTS idx_rfq_rate_limits_window ON public.rfq_rate_limits(window_start);

-- 3. Enable Row Level Security (RLS)
ALTER TABLE public.rfq_rate_limits ENABLE ROW LEVEL SECURITY;

-- 4. Revoke direct access from public/anon roles
REVOKE ALL ON public.rfq_rate_limits FROM anon;
REVOKE ALL ON public.rfq_rate_limits FROM authenticated;
REVOKE ALL ON public.rfq_rate_limits FROM public;

GRANT ALL ON public.rfq_rate_limits TO service_role;

-- 5. Atomic Check and Increment Function
-- Parameters:
--   p_client_hash: SHA-256 hash of client identity
--   p_max_requests: Maximum allowed requests within window (default: 5)
--   p_window_seconds: Duration of rate limit window in seconds (default: 600 = 10 min)
-- Returns:
--   allowed: BOOLEAN
--   current_count: INT
--   reset_in_seconds: INT
CREATE OR REPLACE FUNCTION public.check_and_increment_rfq_rate_limit(
  p_client_hash VARCHAR(64),
  p_max_requests INT DEFAULT 5,
  p_window_seconds INT DEFAULT 600
)
RETURNS TABLE (
  allowed BOOLEAN,
  current_count INT,
  reset_in_seconds INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_window_start TIMESTAMPTZ;
  v_count INT;
  v_reset INT;
  v_allowed BOOLEAN;
BEGIN
  -- Cleanup old records older than 1 hour to keep table lean
  DELETE FROM public.rfq_rate_limits
  WHERE window_start < v_now - INTERVAL '1 hour';

  -- Select current window state for this client hash with row lock
  SELECT r.request_count, r.window_start
  INTO v_count, v_window_start
  FROM public.rfq_rate_limits r
  WHERE r.client_hash = p_client_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    -- First request from this client hash
    INSERT INTO public.rfq_rate_limits (client_hash, request_count, window_start, updated_at)
    VALUES (p_client_hash, 1, v_now, v_now);
    
    RETURN QUERY SELECT true, 1, p_window_seconds;
    RETURN;
  END IF;

  -- Check if the current window has expired
  IF v_now >= v_window_start + (p_window_seconds || ' seconds')::INTERVAL THEN
    -- Window expired, start new window
    UPDATE public.rfq_rate_limits
    SET request_count = 1,
        window_start = v_now,
        updated_at = v_now
    WHERE client_hash = p_client_hash;

    RETURN QUERY SELECT true, 1, p_window_seconds;
    RETURN;
  END IF;

  -- Window is still active: compute seconds remaining until reset
  v_reset := GREATEST(1, EXTRACT(EPOCH FROM (v_window_start + (p_window_seconds || ' seconds')::INTERVAL - v_now))::INT);

  -- Check if under limit
  IF v_count < p_max_requests THEN
    UPDATE public.rfq_rate_limits
    SET request_count = v_count + 1,
        updated_at = v_now
    WHERE client_hash = p_client_hash;

    RETURN QUERY SELECT true, v_count + 1, v_reset;
    RETURN;
  ELSE
    -- Rate limit exceeded
    RETURN QUERY SELECT false, v_count, v_reset;
    RETURN;
  END IF;
END;
$$;

-- 6. Grant execute privilege strictly to service_role
REVOKE ALL ON FUNCTION public.check_and_increment_rfq_rate_limit FROM anon;
REVOKE ALL ON FUNCTION public.check_and_increment_rfq_rate_limit FROM authenticated;
REVOKE ALL ON FUNCTION public.check_and_increment_rfq_rate_limit FROM public;

GRANT EXECUTE ON FUNCTION public.check_and_increment_rfq_rate_limit TO service_role;
