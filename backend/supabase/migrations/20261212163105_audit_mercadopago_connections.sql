CREATE TABLE public.mercadopago_connection_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  junta_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('connected', 'disconnected')),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.mercadopago_connection_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.mercadopago_connection_events FROM PUBLIC, anon, authenticated, service_role;
GRANT INSERT, SELECT ON TABLE public.mercadopago_connection_events TO service_role;

CREATE FUNCTION public.assert_mercadopago_connection_actor(p_junta_id uuid, p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p JOIN public.juntas j ON j.id = p.junta_id
    WHERE p.id = p_actor_id AND j.id = p_junta_id AND p.membership_status = 'active'
      AND p.role = 'dirigente' AND (p.board_position = 'presidente' OR j.owner_id = p.id)
  ) THEN
    RAISE EXCEPTION 'Solo la presidencia activa puede administrar la conexión' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE FUNCTION public.connect_mercadopago_junta_account(
  p_junta_id uuid, p_actor_id uuid, p_mercadopago_user_id bigint, p_access_token text,
  p_refresh_token text, p_public_key text, p_expires_at timestamptz, p_encryption_key text
) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.assert_mercadopago_connection_actor(p_junta_id, p_actor_id);
  PERFORM public.store_mercadopago_junta_account(p_junta_id, p_mercadopago_user_id,
    p_access_token, p_refresh_token, p_public_key, p_expires_at, p_encryption_key);
  INSERT INTO public.mercadopago_connection_events (junta_id, actor_id, action)
  VALUES (p_junta_id, p_actor_id, 'connected');
END;
$$;

CREATE FUNCTION public.disconnect_mercadopago_junta_account(p_junta_id uuid, p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  PERFORM public.assert_mercadopago_connection_actor(p_junta_id, p_actor_id);
  DELETE FROM public.mercadopago_junta_accounts WHERE junta_id = p_junta_id;
  IF FOUND THEN
    INSERT INTO public.mercadopago_connection_events (junta_id, actor_id, action)
    VALUES (p_junta_id, p_actor_id, 'disconnected');
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION
  public.assert_mercadopago_connection_actor(uuid, uuid),
  public.connect_mercadopago_junta_account(uuid, uuid, bigint, text, text, text, timestamptz, text),
  public.disconnect_mercadopago_junta_account(uuid, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.assert_mercadopago_connection_actor(uuid, uuid),
  public.connect_mercadopago_junta_account(uuid, uuid, bigint, text, text, text, timestamptz, text),
  public.disconnect_mercadopago_junta_account(uuid, uuid)
TO service_role;
