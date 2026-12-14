CREATE TABLE public.superadmin_login_challenges (
  email text PRIMARY KEY,
  nonce uuid NOT NULL,
  code_hash text NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  consumed_at timestamptz
);

ALTER TABLE public.superadmin_login_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.superadmin_login_challenges FROM PUBLIC, anon, authenticated;
GRANT INSERT, UPDATE, SELECT, DELETE ON TABLE public.superadmin_login_challenges TO service_role;

CREATE FUNCTION public.issue_superadmin_challenge(
  p_email text, p_nonce uuid, p_code_hash text
) RETURNS boolean LANGUAGE sql SET search_path = '' AS $$
  WITH issued AS (
    INSERT INTO public.superadmin_login_challenges AS challenge (email, nonce, code_hash, issued_at, expires_at)
    VALUES (p_email, p_nonce, p_code_hash, statement_timestamp(), statement_timestamp() + interval '10 minutes')
    ON CONFLICT (email) DO UPDATE SET
      nonce = excluded.nonce,
      code_hash = excluded.code_hash,
      issued_at = excluded.issued_at,
      expires_at = excluded.expires_at,
      attempts = 0,
      consumed_at = NULL
    WHERE challenge.issued_at <= statement_timestamp() - interval '60 seconds'
    RETURNING 1
  ) SELECT EXISTS (SELECT 1 FROM issued);
$$;

-- A single conditional UPDATE serializes concurrent verifications for this account.
CREATE FUNCTION public.verify_superadmin_challenge(
  p_email text, p_nonce uuid, p_code_hash text
) RETURNS boolean LANGUAGE sql SET search_path = '' AS $$
  WITH verified AS (
    UPDATE public.superadmin_login_challenges
    SET attempts = attempts + 1,
        consumed_at = CASE WHEN code_hash = p_code_hash THEN statement_timestamp() END
    WHERE email = p_email
      AND nonce = p_nonce
      AND expires_at > statement_timestamp()
      AND attempts < 5
      AND consumed_at IS NULL
    RETURNING consumed_at IS NOT NULL AS accepted
  ) SELECT coalesce((SELECT accepted FROM verified), false);
$$;

REVOKE EXECUTE ON FUNCTION public.issue_superadmin_challenge(text, uuid, text),
  public.verify_superadmin_challenge(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_superadmin_challenge(text, uuid, text),
  public.verify_superadmin_challenge(text, uuid, text) TO service_role;
