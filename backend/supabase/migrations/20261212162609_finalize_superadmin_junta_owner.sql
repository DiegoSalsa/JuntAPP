CREATE FUNCTION public.finalize_superadmin_junta_owner(
  p_junta_id uuid, p_user_id uuid, p_status text
) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  existing_owner uuid;
BEGIN
  IF p_user_id IS NULL OR p_status IS NULL OR p_status NOT IN ('pending', 'authorized') THEN
    RAISE EXCEPTION 'Titular o estado comercial inválido';
  END IF;

  SELECT j.owner_id INTO existing_owner FROM public.juntas j WHERE j.id = p_junta_id FOR UPDATE;
  IF NOT FOUND OR (existing_owner IS NOT NULL AND existing_owner <> p_user_id) THEN
    RAISE EXCEPTION 'La junta no existe o ya tiene otro titular';
  END IF;
  IF existing_owner = p_user_id THEN RETURN; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.member_invitations i
    WHERE i.junta_id = p_junta_id AND i.auth_user_id = p_user_id AND i.used_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'El titular no tiene una invitación consumida para esta junta';
  END IF;

  UPDATE public.profiles SET role = 'dirigente', board_position = 'presidente', cuota_status = 'al_dia'
  WHERE id = p_user_id AND junta_id = p_junta_id AND membership_status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'El perfil del titular no pertenece a esta junta'; END IF;

  UPDATE public.juntas SET owner_id = p_user_id, subscription_status = p_status,
    activated_at = CASE WHEN p_status = 'authorized' THEN coalesce(activated_at, now()) END
  WHERE id = p_junta_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.finalize_superadmin_junta_owner(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_superadmin_junta_owner(uuid, uuid, text) TO service_role;
