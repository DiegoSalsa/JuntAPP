-- Migration-owned functions require explicit API grants. Platform-managed
-- objects owned by supabase_admin retain the platform's default privileges.
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.superadmin_sessions (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT statement_timestamp() + interval '8 hours',
  revoked_at timestamptz
);

ALTER TABLE public.superadmin_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.superadmin_sessions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE (revoked_at) ON public.superadmin_sessions TO service_role;

-- OTP verification and session creation commit together. A concurrent request
-- with the same challenge observes the consumed state after the row lock.
CREATE FUNCTION public.redeem_superadmin_challenge(
  p_email text, p_nonce uuid, p_code_hash text, p_session_id uuid
) RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT public.verify_superadmin_challenge(p_email, p_nonce, p_code_hash) THEN
    RETURN false;
  END IF;
  INSERT INTO public.superadmin_sessions (id, email) VALUES (p_session_id, p_email);
  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.redeem_superadmin_challenge(text, uuid, text, uuid) TO service_role;
