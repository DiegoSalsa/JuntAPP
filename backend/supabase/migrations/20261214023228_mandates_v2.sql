CREATE TABLE public.junta_mandates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  junta_id uuid NOT NULL REFERENCES public.juntas(id),
  account_id uuid NOT NULL REFERENCES auth.users(id),
  position text NOT NULL CHECK (position IN ('presidente','secretario','tesorero','dirigente')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz CHECK (expires_at IS NULL OR expires_at > starts_at),
  revoked_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id),
  granted_by uuid REFERENCES auth.users(id),
  source text NOT NULL CHECK (source IN ('legacy','mandate'))
);
CREATE INDEX junta_mandates_account ON public.junta_mandates (account_id, junta_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX junta_one_mandate_per_account ON public.junta_mandates (junta_id, account_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX junta_one_officer_per_position ON public.junta_mandates (junta_id, position)
  WHERE revoked_at IS NULL AND position IN ('presidente','secretario','tesorero');
ALTER TABLE public.junta_mandates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.junta_mandates FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.junta_mandates TO authenticated;

CREATE FUNCTION juntapp_private.junta_capabilities(p_position text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_position
    WHEN 'presidente' THEN ARRAY['roster.read','roster.write','homes.read','homes.write','finance.read','finance.manual','mandates.manage','portal.edit','portal.publish','qr.manage','community.moderate','community.publish','finance.connect']
    WHEN 'secretario' THEN ARRAY['roster.read','roster.write','homes.read','homes.write','portal.edit','community.moderate','community.publish']
    WHEN 'tesorero' THEN ARRAY['homes.read','finance.read','finance.manual','qr.manage','community.moderate','community.publish']
    WHEN 'dirigente' THEN ARRAY['portal.edit','community.moderate','community.publish']
    ELSE ARRAY[]::text[]
  END
$$;

CREATE FUNCTION juntapp_private.junta_actor_can(p_junta uuid, p_actor uuid, p_capability text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.junta_mandates m WHERE m.junta_id = p_junta AND m.account_id = p_actor
      AND m.revoked_at IS NULL AND m.starts_at <= now()
      AND (m.expires_at IS NULL OR m.expires_at > now())
      AND p_capability = ANY(juntapp_private.junta_capabilities(m.position))
  )
$$;

CREATE FUNCTION public.junta_can(p_junta uuid, p_capability text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL AND juntapp_private.junta_actor_can(p_junta, auth.uid(), p_capability)
$$;
REVOKE EXECUTE ON FUNCTION public.junta_can(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.junta_can(uuid,text) TO authenticated;

CREATE FUNCTION public.my_junta_mandates()
RETURNS TABLE (junta_id uuid, name text, slug text, "position" text, capabilities text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT j.id, j.name, j.slug, m.position, juntapp_private.junta_capabilities(m.position)
  FROM public.junta_mandates m JOIN public.juntas j ON j.id = m.junta_id
  WHERE m.account_id = auth.uid() AND m.revoked_at IS NULL AND m.starts_at <= now()
     AND (m.expires_at IS NULL OR m.expires_at > now())
  ORDER BY j.name, j.id
$$;
REVOKE EXECUTE ON FUNCTION public.my_junta_mandates() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.my_junta_mandates() TO authenticated;

CREATE POLICY mandate_read ON public.junta_mandates FOR SELECT TO authenticated
  USING (account_id = (SELECT auth.uid()) OR public.junta_can(junta_id,'mandates.manage'));
CREATE POLICY directory_people_read ON public.directory_people FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'roster.read'));
CREATE POLICY directory_memberships_read ON public.directory_memberships FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'roster.read'));
CREATE POLICY directory_residences_read ON public.directory_residences FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'roster.read'));
CREATE POLICY directory_profile_links_read ON public.directory_profile_links FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'roster.read'));
CREATE POLICY directory_exceptions_read ON public.directory_backfill_exceptions FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'roster.read'));
GRANT SELECT ON public.directory_people, public.directory_memberships, public.directory_residences,
  public.directory_profile_links, public.directory_backfill_exceptions TO authenticated;

INSERT INTO public.junta_mandates (junta_id,account_id,position,source)
SELECT junta_id,id,coalesce(board_position,'dirigente'),'legacy'
FROM public.profiles WHERE role = 'dirigente' AND membership_status = 'active'
ON CONFLICT DO NOTHING;

CREATE FUNCTION juntapp_private.mirror_legacy_mandate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Assignments managed by the new panel are authoritative, including revoked ones.
  IF EXISTS (SELECT 1 FROM public.junta_mandates m WHERE m.junta_id = NEW.junta_id
      AND m.account_id = NEW.id AND m.source = 'mandate') THEN RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.junta_id, OLD.role, OLD.board_position, OLD.membership_status)
      IS NOT DISTINCT FROM (NEW.junta_id, NEW.role, NEW.board_position, NEW.membership_status) THEN RETURN NEW;
  END IF;
  UPDATE public.junta_mandates SET revoked_at = now()
  WHERE account_id = NEW.id AND source = 'legacy' AND revoked_at IS NULL;
  IF NEW.role = 'dirigente' AND NEW.membership_status = 'active' THEN
    INSERT INTO public.junta_mandates (junta_id,account_id,position,source)
    VALUES (NEW.junta_id,NEW.id,coalesce(NEW.board_position,'dirigente'),'legacy') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION juntapp_private.mirror_legacy_mandate() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER mirror_legacy_mandate AFTER INSERT OR UPDATE OF role, board_position, membership_status, junta_id
ON public.profiles FOR EACH ROW EXECUTE FUNCTION juntapp_private.mirror_legacy_mandate();

CREATE OR REPLACE FUNCTION public.current_user_board_position()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.position FROM public.junta_mandates m JOIN public.profiles p ON p.id = m.account_id AND p.junta_id = m.junta_id
  WHERE p.id=auth.uid() AND p.membership_status='active' AND m.revoked_at IS NULL
    AND m.starts_at<=now() AND (m.expires_at IS NULL OR m.expires_at>now())
$$;
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN public.current_user_board_position() IS NOT NULL THEN 'dirigente' ELSE 'vecino' END
  FROM public.profiles WHERE id=auth.uid() AND membership_status='active'
$$;

CREATE FUNCTION public.junta_mandate_candidates(p_junta uuid)
RETURNS TABLE (account_id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, coalesce(p.name, a.raw_app_meta_data->>'juntapp_staff_name', 'Cuenta de directiva')
  FROM auth.users a
    LEFT JOIN public.directory_people p ON p.junta_id=p_junta AND p.account_id=a.id
  WHERE public.junta_can(p_junta,'mandates.manage') AND (
    p.account_id IS NOT NULL
    OR (a.email_confirmed_at IS NOT NULL AND a.raw_app_meta_data->>'juntapp_account_only'='true'
      AND a.raw_app_meta_data->>'juntapp_staff_junta'=p_junta::text)
    OR EXISTS (SELECT 1 FROM public.junta_mandates m WHERE m.junta_id=p_junta AND m.account_id=a.id)
  )
  ORDER BY 2, 1
$$;
REVOKE EXECUTE ON FUNCTION public.junta_mandate_candidates(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.junta_mandate_candidates(uuid) TO authenticated;

CREATE FUNCTION public.change_junta_mandate(p_junta uuid, p_account uuid, p_position text, p_expires_at timestamptz DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE old_position text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sesión requerida' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_junta::text, 802));
  IF NOT public.junta_can(p_junta,'mandates.manage') THEN
    RAISE EXCEPTION 'Requiere Presidencia de esta junta' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.junta_mandate_candidates(p_junta) c WHERE c.account_id=p_account) THEN
    RAISE EXCEPTION 'La cuenta debe estar vinculada a esta organización' USING ERRCODE='42501';
  END IF;
  IF p_expires_at <= now() OR (p_position='presidente' AND p_expires_at IS NOT NULL)
     OR (p_position IS NOT NULL AND p_position NOT IN ('presidente','secretario','tesorero','dirigente')) THEN
    RAISE EXCEPTION 'Cargo o vigencia inválidos' USING ERRCODE='22023';
  END IF;
  SELECT position INTO old_position FROM public.junta_mandates
    WHERE junta_id=p_junta AND account_id=p_account AND revoked_at IS NULL;
  IF old_position='presidente' AND p_position IS DISTINCT FROM 'presidente' THEN
    RAISE EXCEPTION 'Primero traspasa Presidencia a otra cuenta';
  END IF;
  UPDATE public.junta_mandates SET revoked_at=now(), revoked_by=auth.uid(), source='mandate'
  WHERE junta_id=p_junta AND revoked_at IS NULL AND
    (account_id=p_account OR (position=p_position AND position<>'dirigente'));
  IF p_position IS NOT NULL THEN
    INSERT INTO public.junta_mandates(junta_id, account_id, position, expires_at, granted_by,source)
    VALUES(p_junta,p_account,p_position,p_expires_at,auth.uid(),'mandate');
  END IF;
END
$$;
REVOKE EXECUTE ON FUNCTION public.change_junta_mandate(uuid,uuid,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.change_junta_mandate(uuid,uuid,text,timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.assert_due_manual_actor(p_junta_id uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_actor IS NULL OR juntapp_private.audit_actor() IS DISTINCT FROM p_actor::text
    OR NOT juntapp_private.junta_actor_can(p_junta_id,p_actor,'finance.manual') THEN
    RAISE EXCEPTION 'Solo Presidencia o Tesorería habilitada de la junta puede registrar pagos manuales' USING ERRCODE='42501';
  END IF;
END
$$;
