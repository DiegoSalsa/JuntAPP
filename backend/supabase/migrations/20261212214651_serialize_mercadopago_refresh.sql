ALTER TABLE public.mercadopago_junta_accounts
  ADD COLUMN refresh_lease_id uuid,
  ADD COLUMN refresh_lease_until timestamptz,
  ADD CONSTRAINT mercadopago_refresh_lease_pair
    CHECK ((refresh_lease_id IS NULL) = (refresh_lease_until IS NULL));

-- Reconnection through the existing upsert retires any in-flight refresh.
CREATE FUNCTION juntapp_private.clear_mercadopago_refresh_lease()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.refresh_lease_id := NULL;
  NEW.refresh_lease_until := NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER clear_mercadopago_refresh_lease
BEFORE UPDATE OF access_token_encrypted ON public.mercadopago_junta_accounts
FOR EACH ROW EXECUTE FUNCTION juntapp_private.clear_mercadopago_refresh_lease();

CREATE FUNCTION public.claim_mercadopago_refresh(
  p_junta_id uuid, p_lease_id uuid, p_encryption_key text
) RETURNS TABLE (
  junta_id uuid, mercadopago_user_id bigint, access_token text,
  refresh_token text, public_key text, expires_at timestamptz
) LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.mercadopago_junta_accounts AS a
  SET refresh_lease_id = p_lease_id,
      refresh_lease_until = clock_timestamp() + interval '45 seconds'
  WHERE a.junta_id = p_junta_id AND p_lease_id IS NOT NULL
    AND a.expires_at <= clock_timestamp() + interval '5 minutes'
    AND a.refresh_token_encrypted IS NOT NULL
    AND (a.refresh_lease_until IS NULL OR a.refresh_lease_until <= clock_timestamp());
  IF FOUND THEN
    RETURN QUERY SELECT * FROM public.get_mercadopago_junta_account(p_junta_id, p_encryption_key);
  END IF;
END;
$$;

CREATE FUNCTION public.complete_mercadopago_refresh(
  p_junta_id uuid, p_lease_id uuid, p_mercadopago_user_id bigint, p_access_token text,
  p_refresh_token text, p_public_key text, p_expires_at timestamptz, p_encryption_key text
) RETURNS boolean LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.mercadopago_junta_accounts AS a
  SET access_token_encrypted = extensions.pgp_sym_encrypt(p_access_token, p_encryption_key, 'cipher-algo=aes256'),
      refresh_token_encrypted = CASE WHEN p_refresh_token IS NULL THEN a.refresh_token_encrypted
        ELSE extensions.pgp_sym_encrypt(p_refresh_token, p_encryption_key, 'cipher-algo=aes256') END,
      public_key = coalesce(p_public_key, a.public_key),
      expires_at = p_expires_at,
      updated_at = clock_timestamp()
  WHERE a.junta_id = p_junta_id AND a.refresh_lease_id = p_lease_id
    AND a.refresh_lease_until > clock_timestamp()
    AND a.mercadopago_user_id = p_mercadopago_user_id;
  RETURN FOUND;
END;
$$;

REVOKE EXECUTE ON FUNCTION
  public.claim_mercadopago_refresh(uuid, uuid, text),
  public.complete_mercadopago_refresh(uuid, uuid, bigint, text, text, text, timestamptz, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.claim_mercadopago_refresh(uuid, uuid, text),
  public.complete_mercadopago_refresh(uuid, uuid, bigint, text, text, text, timestamptz, text)
TO service_role;
