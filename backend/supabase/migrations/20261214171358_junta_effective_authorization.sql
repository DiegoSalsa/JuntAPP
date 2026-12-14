-- Effective administration comes from the current mandate, including for old tokens.
ALTER TABLE public.junta_mandates ADD COLUMN custom_capabilities text[];

CREATE OR REPLACE FUNCTION juntapp_private.junta_capabilities(p_position text)
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_position
    WHEN 'presidente' THEN ARRAY[
      'mandates.manage','finance.connect','billing.manage','junta.settings','roster.read','roster.write',
      'roster.export','membership.review','homes.read','homes.write','finance.read','finance.manual',
      'finance.reverse','finance.settings','finance.ledger','finance.reconcile','finance.export','qr.manage',
      'portal.edit','portal.publish','community.moderate','community.publish','documents.manage']
    WHEN 'secretario' THEN ARRAY[
      'roster.read','roster.write','roster.export','membership.review','homes.read','homes.write',
      'portal.edit','community.moderate','community.publish','documents.manage']
    WHEN 'tesorero' THEN ARRAY[
      'homes.read','finance.read','finance.manual','finance.reverse','finance.settings','finance.ledger',
      'finance.reconcile','finance.export','qr.manage','community.moderate','community.publish']
    WHEN 'dirigente' THEN ARRAY['portal.edit','community.moderate','community.publish']
    ELSE ARRAY[]::text[]
  END
$$;

CREATE FUNCTION juntapp_private.delegable_capabilities()
RETURNS text[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT array_remove(array_remove(array_remove(array_remove(array_remove(
    juntapp_private.junta_capabilities('presidente'),
    'mandates.manage'), 'finance.connect'), 'billing.manage'), 'finance.reverse'), 'junta.settings')
$$;

CREATE FUNCTION juntapp_private.account_enabled(p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users
    WHERE id=p_actor AND deleted_at IS NULL AND NOT is_anonymous
      AND (banned_until IS NULL OR banned_until <= now())
  )
$$;

CREATE FUNCTION juntapp_private.active_mandates(p_actor uuid, p_junta uuid DEFAULT NULL)
RETURNS SETOF public.junta_mandates LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT m.* FROM public.junta_mandates m
  WHERE m.account_id=p_actor AND (p_junta IS NULL OR p_junta=m.junta_id)
    AND m.revoked_at IS NULL AND m.starts_at<=now() AND (m.expires_at IS NULL OR m.expires_at>now())
    AND juntapp_private.account_enabled(p_actor)
$$;

CREATE FUNCTION juntapp_private.operational_capabilities(p_junta uuid, p_position text, p_custom text[])
RETURNS text[] LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT ARRAY(
    SELECT c.capability
    FROM (
      SELECT capability FROM unnest(juntapp_private.junta_capabilities(p_position)) capability
      WHERE p_custom IS NULL OR NOT capability=ANY(juntapp_private.delegable_capabilities())
      UNION SELECT custom FROM unnest(p_custom) custom
    ) c
    JOIN public.juntas j ON j.id=p_junta
    WHERE CASE
      WHEN c.capability IN ('mandates.manage','billing.manage','finance.reverse','finance.reconcile')
        OR c.capability LIKE '%.read' OR c.capability LIKE '%.export' THEN true
      WHEN c.capability IN ('portal.edit','portal.publish') THEN public.portal_entitled(p_junta)
      ELSE j.subscription_status='authorized'
        AND (j.billing_mode<>'trial_then_subscription' OR j.trial_ends_at>now())
        AND (c.capability NOT LIKE 'finance.%' AND c.capability<>'qr.manage'
          OR j.subscription_plan IN ('juntapp','juntapp_web'))
      END
    ORDER BY c.capability
  )
$$;

CREATE OR REPLACE FUNCTION juntapp_private.junta_actor_can(p_junta uuid, p_actor uuid, p_capability text)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM juntapp_private.active_mandates(p_actor,p_junta) m
    WHERE p_capability=ANY(juntapp_private.operational_capabilities(m.junta_id,m.position,m.custom_capabilities))
  )
$$;

CREATE OR REPLACE FUNCTION public.my_junta_mandates()
RETURNS TABLE (junta_id uuid, name text, slug text, "position" text, capabilities text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT j.id,j.name,j.slug,m.position,
    juntapp_private.operational_capabilities(m.junta_id,m.position,m.custom_capabilities)
  FROM juntapp_private.active_mandates(auth.uid()) m JOIN public.juntas j ON j.id=m.junta_id
  ORDER BY j.name,j.id
$$;

CREATE OR REPLACE FUNCTION public.current_user_board_position()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.position
  FROM juntapp_private.active_mandates(auth.uid(),public.current_junta_id()) m
  WHERE public.current_junta_id() IS NOT NULL
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN public.current_user_board_position() IS NOT NULL THEN 'dirigente' ELSE 'vecino' END
  WHERE juntapp_private.account_enabled(auth.uid())
    AND (public.current_user_board_position() IS NOT NULL OR public.is_active_member())
$$;

-- Keep the old profile bootstrap for existing provisioning and maintainers.
-- An explicitly managed or revoked mandate cannot be revived by a profile write.
CREATE OR REPLACE FUNCTION juntapp_private.mirror_legacy_mandate()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP='UPDATE' AND (OLD.junta_id,OLD.role,OLD.board_position,OLD.membership_status)
    IS NOT DISTINCT FROM (NEW.junta_id,NEW.role,NEW.board_position,NEW.membership_status) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM public.junta_mandates m WHERE m.junta_id=NEW.junta_id
      AND m.account_id=NEW.id AND m.source='mandate') THEN RETURN NEW; END IF;
  -- Administrative requests must use the mandate API. Auth bootstrap and
  -- initial owner provisioning are the remaining legacy producers.
  IF TG_OP='UPDATE' AND auth.role()='service_role' AND juntapp_private.audit_actor() IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.juntas j JOIN public.member_invitations i ON i.junta_id=j.id
      WHERE j.id=NEW.junta_id AND j.owner_id IS NULL AND i.auth_user_id=NEW.id AND i.used_at IS NOT NULL) THEN
    RETURN NEW;
  END IF;
  UPDATE public.junta_mandates SET revoked_at=now()
  WHERE account_id=NEW.id AND source='legacy' AND revoked_at IS NULL;
  IF NEW.role='dirigente' AND NEW.membership_status='active' THEN
    INSERT INTO public.junta_mandates(junta_id,account_id,position,source)
    VALUES(NEW.junta_id,NEW.id,coalesce(NEW.board_position,'dirigente'),'legacy') ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE public.junta_mandates ADD CONSTRAINT junta_mandates_delegation
  CHECK (custom_capabilities IS NULL OR (position<>'presidente'
    AND array_position(custom_capabilities,NULL) IS NULL
    AND custom_capabilities <@ juntapp_private.delegable_capabilities()));

CREATE FUNCTION juntapp_private.set_mandate(
  p_junta uuid,p_account uuid,p_position text,p_expires_at timestamptz,p_capabilities text[],p_confirm_transfer boolean
) RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  previous public.junta_mandates%ROWTYPE;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION 'Sesión requerida' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_junta::text,802));
  IF NOT public.junta_can(p_junta,'mandates.manage') THEN
    RAISE EXCEPTION 'Requiere Presidencia de esta junta' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.junta_mandate_candidates(p_junta) c WHERE c.account_id=p_account) THEN
    RAISE EXCEPTION 'La cuenta debe estar vinculada a esta organización' USING ERRCODE='42501';
  END IF;
  IF p_position IS NOT NULL AND NOT juntapp_private.account_enabled(p_account) THEN
    RAISE EXCEPTION 'La cuenta debe estar habilitada' USING ERRCODE='22023';
  END IF;
  IF p_expires_at<=now() OR (p_position='presidente' AND p_expires_at IS NOT NULL)
    OR (p_position IS NOT NULL AND p_position NOT IN ('presidente','secretario','tesorero','dirigente'))
    OR (p_capabilities IS NOT NULL AND (p_position IS NULL OR p_position='presidente'
      OR array_position(p_capabilities,NULL) IS NOT NULL
      OR NOT p_capabilities <@ juntapp_private.delegable_capabilities())) THEN
    RAISE EXCEPTION 'Cargo, vigencia o permisos inválidos' USING ERRCODE='22023';
  END IF;
  SELECT * INTO previous FROM public.junta_mandates
  WHERE junta_id=p_junta AND account_id=p_account AND revoked_at IS NULL;

  IF previous.position='presidente' THEN
    IF p_position='presidente' THEN RETURN; END IF;
    RAISE EXCEPTION 'Primero traspasa Presidencia a otra cuenta' USING ERRCODE='42501';
  END IF;
  IF p_position='presidente' AND (p_confirm_transfer IS DISTINCT FROM true OR p_account=actor) THEN
    RAISE EXCEPTION 'Confirma el traspaso a otra cuenta' USING ERRCODE='22023';
  END IF;
  IF p_position IN ('secretario','tesorero') AND EXISTS (
    SELECT 1 FROM public.junta_mandates m WHERE m.junta_id=p_junta AND m.position=p_position
      AND m.revoked_at IS NULL AND m.account_id<>p_account AND (m.expires_at IS NULL OR m.expires_at>now())
  ) THEN
    RAISE EXCEPTION 'Ese cargo ya está ocupado en la junta' USING ERRCODE='23505';
  END IF;

  UPDATE public.junta_mandates SET revoked_at=now(),revoked_by=actor,source='mandate'
  WHERE junta_id=p_junta AND revoked_at IS NULL
    AND (account_id=p_account OR (position=p_position AND position<>'dirigente'));
  IF p_position IS NOT NULL THEN
    INSERT INTO public.junta_mandates(junta_id,account_id,position,expires_at,granted_by,source,custom_capabilities)
    VALUES(p_junta,p_account,p_position,p_expires_at,actor,'mandate',
      CASE WHEN p_capabilities IS NOT NULL THEN ARRAY(SELECT DISTINCT c FROM unnest(p_capabilities) c ORDER BY c) END);
  END IF;
END
$$;
REVOKE ALL ON FUNCTION juntapp_private.set_mandate(uuid,uuid,text,timestamptz,text[],boolean)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.change_junta_mandate(p_junta uuid,p_account uuid,p_position text,p_expires_at timestamptz DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT juntapp_private.set_mandate(p_junta,p_account,p_position,p_expires_at,NULL,false)
$$;

CREATE FUNCTION public.configure_junta_mandate(
  p_junta uuid,p_account uuid,p_position text,p_expires_at timestamptz,p_capabilities text[],p_confirm_transfer boolean
) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  SELECT juntapp_private.set_mandate(p_junta,p_account,p_position,p_expires_at,p_capabilities,p_confirm_transfer)
$$;
REVOKE ALL ON FUNCTION public.configure_junta_mandate(uuid,uuid,text,timestamptz,text[],boolean)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.configure_junta_mandate(uuid,uuid,text,timestamptz,text[],boolean) TO authenticated;

CREATE FUNCTION public.junta_mandate_permissions(p_junta uuid)
RETURNS TABLE (account_id uuid,capabilities text[]) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.account_id,CASE WHEN m.starts_at<=now() AND (m.expires_at IS NULL OR m.expires_at>now())
    AND juntapp_private.account_enabled(m.account_id)
    THEN juntapp_private.operational_capabilities(m.junta_id,m.position,m.custom_capabilities)
    ELSE ARRAY[]::text[] END
  FROM public.junta_mandates m
  WHERE m.junta_id=p_junta AND m.revoked_at IS NULL AND public.junta_can(p_junta,'mandates.manage')
$$;
REVOKE ALL ON FUNCTION public.junta_mandate_permissions(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.junta_mandate_permissions(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.assert_mercadopago_connection_actor(p_junta_id uuid,p_actor_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_actor_id IS NULL OR juntapp_private.audit_actor() IS DISTINCT FROM p_actor_id::text
    OR NOT juntapp_private.junta_actor_can(p_junta_id,p_actor_id,'finance.connect') THEN
    RAISE EXCEPTION 'Solo Presidencia habilitada puede administrar la conexión' USING ERRCODE='42501';
  END IF;
END
$$;

-- A revoked user can still act as an ordinary resident when their affiliation is active.
ALTER POLICY "Members can read own profile or board roster" ON public.profiles
  USING ((id=auth.uid() AND membership_status='active') OR
    (membership_status='active' AND public.junta_can(junta_id,'roster.read')));
ALTER POLICY "Members can update their own profile" ON public.profiles
  WITH CHECK (id=auth.uid() AND junta_id=public.current_junta_id());
ALTER POLICY "Dirigentes can update profiles in their junta" ON public.profiles
  USING (public.junta_can(junta_id,'roster.write')) WITH CHECK (public.junta_can(junta_id,'roster.write'));
ALTER POLICY "Dirigentes can manage households in their junta" ON public.households
  USING (public.junta_can(junta_id,'homes.write')) WITH CHECK (public.junta_can(junta_id,'homes.write'));
CREATE POLICY household_operational_read ON public.households FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'homes.read'));

ALTER POLICY "Dirigentes can insert announcements in their junta" ON public.announcements
  WITH CHECK (public.junta_can(junta_id,'community.publish'));
ALTER POLICY "Dirigentes can update announcements in their junta" ON public.announcements
  USING (public.junta_can(junta_id,'community.publish')) WITH CHECK (public.junta_can(junta_id,'community.publish'));
ALTER POLICY "Dirigentes can delete announcements in their junta" ON public.announcements
  USING (public.junta_can(junta_id,'community.publish'));
CREATE POLICY announcement_staff_read ON public.announcements FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'community.publish'));

ALTER POLICY "Dirigentes can insert polls in their junta" ON public.polls
  WITH CHECK (public.junta_can(junta_id,'community.publish'));
ALTER POLICY "Dirigentes can update polls in their junta" ON public.polls
  USING (public.junta_can(junta_id,'community.moderate')) WITH CHECK (public.junta_can(junta_id,'community.moderate'));
ALTER POLICY "Dirigentes can delete polls in their junta" ON public.polls
  USING (public.junta_can(junta_id,'community.moderate'));
CREATE POLICY poll_staff_read ON public.polls FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'community.publish') OR public.junta_can(junta_id,'community.moderate'));
ALTER POLICY "Members can read own proposals and board can read all" ON public.poll_proposals
  USING ((junta_id=public.current_junta_id() AND proposed_by=auth.uid()) OR public.junta_can(junta_id,'community.moderate'));
ALTER POLICY "Board can read applications in their junta" ON public.membership_applications
  USING (public.junta_can(junta_id,'membership.review'));

ALTER POLICY "Dirigentes can insert manual transactions in their junta" ON public.transactions
  WITH CHECK (public.junta_can(junta_id,'finance.ledger') AND created_by=auth.uid()
    AND source='manual' AND verification_status='manual' AND NOT is_immutable);
ALTER POLICY "Dirigentes can update manual transactions in their junta" ON public.transactions
  USING (public.junta_can(junta_id,'finance.ledger') AND source='manual' AND NOT is_immutable)
  WITH CHECK (public.junta_can(junta_id,'finance.ledger') AND source='manual'
    AND verification_status='manual' AND NOT is_immutable);

CREATE FUNCTION juntapp_private.check_sensitive_junta_updates()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user='authenticated' THEN
    IF OLD.monthly_due_amount IS DISTINCT FROM NEW.monthly_due_amount
      AND NOT public.junta_can(OLD.id,'finance.settings') THEN
      RAISE EXCEPTION 'No puedes cambiar la tarifa de cuotas' USING ERRCODE='42501';
    END IF;
    IF (to_jsonb(OLD)-'monthly_due_amount') IS DISTINCT FROM (to_jsonb(NEW)-'monthly_due_amount')
      AND NOT public.junta_can(OLD.id,'junta.settings') THEN
      RAISE EXCEPTION 'No puedes modificar la configuración de la junta' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER a_check_sensitive_junta_updates BEFORE UPDATE ON public.juntas
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.check_sensitive_junta_updates();
ALTER POLICY "Dirigentes can update their junta" ON public.juntas
  USING (public.junta_can(id,'junta.settings') OR public.junta_can(id,'finance.settings'))
  WITH CHECK (public.junta_can(id,'junta.settings') OR public.junta_can(id,'finance.settings'));
CREATE POLICY junta_setting_read ON public.juntas FOR SELECT TO authenticated
  USING (public.junta_can(id,'junta.settings') OR public.junta_can(id,'finance.settings'));

CREATE OR REPLACE FUNCTION public.junta_has_secretary()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.junta_can(public.current_junta_id(),'membership.review') AND EXISTS (
    SELECT 1 FROM public.junta_mandates m WHERE m.junta_id=public.current_junta_id()
      AND m.position='secretario' AND juntapp_private.junta_actor_can(m.junta_id,m.account_id,'membership.review')
  )
$$;


CREATE OR REPLACE FUNCTION public.protect_junta_server_fields()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE trusted BOOLEAN := current_user IN ('service_role','postgres','supabase_admin');
BEGIN
  IF NEW.monthly_due_amount IS DISTINCT FROM OLD.monthly_due_amount
     AND (NEW.id,NEW.owner_id,NEW.invite_code,NEW.subscription_status,NEW.subscription_price,NEW.subscription_plan,NEW.whatsapp_addon,NEW.billing_mode,NEW.trial_ends_at,NEW.trial_warning_sent_at,NEW.trial_expired_at,NEW.trial_expired_notice_sent_at,NEW.billing_notes,NEW.subscription_next_payment_date,NEW.mercadopago_preference_id,NEW.mercadopago_payment_id,NEW.mercadopago_subscription_id,NEW.activated_at,NEW.subscription_last_payment_status,NEW.subscription_last_synced_at,NEW.created_at)
         IS NOT DISTINCT FROM
         (OLD.id,OLD.owner_id,OLD.invite_code,OLD.subscription_status,OLD.subscription_price,OLD.subscription_plan,OLD.whatsapp_addon,OLD.billing_mode,OLD.trial_ends_at,OLD.trial_warning_sent_at,OLD.trial_expired_at,OLD.trial_expired_notice_sent_at,OLD.billing_notes,OLD.subscription_next_payment_date,OLD.mercadopago_preference_id,OLD.mercadopago_payment_id,OLD.mercadopago_subscription_id,OLD.activated_at,OLD.subscription_last_payment_status,OLD.subscription_last_synced_at,OLD.created_at)
  THEN
    IF trusted OR public.junta_can(NEW.id,'finance.settings') THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Solo Presidencia o Tesoreria puede modificar la cuota mensual' USING ERRCODE='42501';
  END IF;
  IF (NEW.id,NEW.owner_id,NEW.invite_code,NEW.subscription_status,NEW.subscription_price,NEW.subscription_plan,NEW.whatsapp_addon,NEW.billing_mode,NEW.trial_ends_at,NEW.trial_warning_sent_at,NEW.trial_expired_at,NEW.trial_expired_notice_sent_at,NEW.billing_notes,NEW.subscription_next_payment_date,NEW.mercadopago_preference_id,NEW.mercadopago_payment_id,NEW.mercadopago_subscription_id,NEW.activated_at,NEW.subscription_last_payment_status,NEW.subscription_last_synced_at,NEW.created_at)
     IS NOT DISTINCT FROM
     (OLD.id,OLD.owner_id,OLD.invite_code,OLD.subscription_status,OLD.subscription_price,OLD.subscription_plan,OLD.whatsapp_addon,OLD.billing_mode,OLD.trial_ends_at,OLD.trial_warning_sent_at,OLD.trial_expired_at,OLD.trial_expired_notice_sent_at,OLD.billing_notes,OLD.subscription_next_payment_date,OLD.mercadopago_preference_id,OLD.mercadopago_payment_id,OLD.mercadopago_subscription_id,OLD.activated_at,OLD.subscription_last_payment_status,OLD.subscription_last_synced_at,OLD.created_at)
  THEN RETURN NEW; END IF;
  IF trusted THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Los campos de suscripcion y propietario solo pueden modificarse en el servidor' USING ERRCODE='42501';
END; $$;

CREATE OR REPLACE FUNCTION public.junta_roster_page(
  p_period DATE,
  p_search TEXT DEFAULT NULL,
  p_role TEXT DEFAULT NULL,
  p_position TEXT DEFAULT NULL,
  p_due TEXT DEFAULT NULL,
  p_offset INTEGER DEFAULT 0,
  p_limit INTEGER DEFAULT 50
)
RETURNS TABLE(
  id UUID,
  junta_id UUID,
  household_id UUID,
  name TEXT,
  rut TEXT,
  address TEXT,
  phone TEXT,
  email TEXT,
  role TEXT,
  board_position TEXT,
  cuota_status TEXT,
  created_at TIMESTAMPTZ,
  household_created_at TIMESTAMPTZ,
  total_count BIGINT
)
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT
    p.id,
    p.junta_id,
    p.household_id,
    p.name,
    p.rut,
    p.address,
    p.phone,
    p.email,
    CASE WHEN m.position IS NULL THEN 'vecino' ELSE 'dirigente' END,
    m.position,
    CASE WHEN EXISTS (
      SELECT 1 FROM public.member_dues AS paid
      WHERE paid.junta_id = p.junta_id
        AND paid.household_id = p.household_id
        AND paid.period = p_period
        AND paid.status = 'paid'
    ) THEN 'al_dia' ELSE 'pendiente' END,
    p.created_at,
    h.created_at,
    COUNT(*) OVER ()
  FROM public.profiles AS p
  JOIN public.households AS h ON h.id = p.household_id AND h.junta_id = p.junta_id
  LEFT JOIN LATERAL juntapp_private.active_mandates(p.id,p.junta_id) m ON true
  WHERE public.junta_can(p.junta_id,'roster.read')
    AND p.junta_id = public.current_junta_id()
    AND p.membership_status = 'active'
    AND (p_search IS NULL OR p_search = '' OR p.name ILIKE '%' || p_search || '%' OR p.rut ILIKE '%' || p_search || '%' OR p.address ILIKE '%' || p_search || '%')
    AND (p_role IS NULL OR p_role = '' OR CASE WHEN m.position IS NULL THEN 'vecino' ELSE 'dirigente' END = p_role)
    AND (p_position IS NULL OR p_position = '' OR m.position = p_position)
    AND (
      p_due IS NULL OR p_due = ''
      OR (p_due = 'al_dia' AND EXISTS (
        SELECT 1 FROM public.member_dues AS paid_filter
        WHERE paid_filter.junta_id = p.junta_id AND paid_filter.household_id = p.household_id AND paid_filter.period = p_period AND paid_filter.status = 'paid'
      ))
      OR (p_due = 'pendiente' AND NOT EXISTS (
        SELECT 1 FROM public.member_dues AS paid_filter
        WHERE paid_filter.junta_id = p.junta_id AND paid_filter.household_id = p.household_id AND paid_filter.period = p_period AND paid_filter.status = 'paid'
      ))
    )
  ORDER BY p.name ASC, p.id ASC
  OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100);
$$;
CREATE OR REPLACE FUNCTION public.junta_due_history(
  p_household_ids UUID[],
  p_offset INTEGER DEFAULT 0,
  p_limit INTEGER DEFAULT 200
)
RETURNS TABLE(
  household_id UUID,
  period DATE,
  status TEXT,
  amount NUMERIC,
  payment_source TEXT,
  payment_batch_id UUID,
  total_count BIGINT
)
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT
    d.household_id,
    d.period,
    d.status,
    d.amount,
    d.payment_source,
    d.payment_batch_id,
    COUNT(*) OVER ()
  FROM public.member_dues AS d
  WHERE d.junta_id = public.current_junta_id()
    AND d.household_id = ANY(COALESCE(p_household_ids, ARRAY[]::UUID[]))
    AND (
      public.junta_can(d.junta_id,'finance.read')
      OR d.household_id = (
        SELECT actor.household_id
        FROM public.profiles AS actor
        WHERE actor.id = auth.uid()
          AND actor.junta_id = public.current_junta_id()
          AND actor.membership_status = 'active'
      )
    )
  ORDER BY d.household_id ASC, d.period DESC
  OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 200), 1), 200);
$$;

CREATE OR REPLACE FUNCTION public.reverse_manual_household_dues(p_junta_id UUID,p_household_id UUID,p_periods DATE[],p_actor UUID)
RETURNS BIGINT LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE b public.due_payment_batches%ROWTYPE; d public.member_dues%ROWTYPE; tx BIGINT; last_tx BIGINT; periods DATE[];
BEGIN
  IF p_actor IS NULL OR juntapp_private.audit_actor() IS DISTINCT FROM p_actor::text
    OR NOT juntapp_private.junta_actor_can(p_junta_id,p_actor,'finance.reverse') THEN
    RAISE EXCEPTION 'Se requiere autorización para revertir cuotas' USING ERRCODE='42501';
  END IF;
  SELECT array_agg(x ORDER BY x) INTO periods FROM (SELECT DISTINCT unnest(p_periods) x) a;
  IF coalesce(cardinality(periods),0) NOT BETWEEN 1 AND 12 THEN RAISE EXCEPTION 'Selecciona entre uno y doce períodos'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_junta_id||':'||p_household_id,0));
  PERFORM 1 FROM public.households WHERE id=p_household_id AND junta_id=p_junta_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Domicilio no encontrado'; END IF;
  FOR d IN SELECT * FROM public.member_dues WHERE junta_id=p_junta_id AND household_id=p_household_id AND period=ANY(periods) ORDER BY period FOR UPDATE LOOP
    IF d.status='preference_created'
      OR (d.status='pending' AND (d.mercadopago_payment_id IS NOT NULL OR d.mercadopago_preference_id IS NOT NULL))
      OR EXISTS(SELECT 1 FROM public.due_payment_batches b1 WHERE b1.id=d.payment_batch_id AND b1.status IN ('pending','preference_created')) THEN
      RAISE EXCEPTION 'Existe una operación externa abierta'; END IF;
    IF d.status='paid' AND d.payment_source IS DISTINCT FROM 'manual' THEN RAISE EXCEPTION 'Un pago externo requiere reembolso del proveedor'; END IF;
    IF d.status='paid' AND d.payment_batch_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.due_payment_batch_items i
      WHERE i.batch_id=d.payment_batch_id AND NOT(i.period=ANY(periods))) THEN RAISE EXCEPTION 'Selecciona todos los períodos del lote manual'; END IF;
  END LOOP;
  FOR b IN SELECT * FROM public.due_payment_batches b1 WHERE b1.junta_id=p_junta_id AND b1.household_id=p_household_id
    AND b1.status='approved' AND b1.payment_source='manual' AND b1.id IN(SELECT payment_batch_id FROM public.member_dues
      WHERE household_id=p_household_id AND period=ANY(periods) AND status='paid') ORDER BY b1.id FOR UPDATE LOOP
    INSERT INTO public.transactions(junta_id,type,description,amount,date,created_by,account_code,category,is_immutable)
      VALUES(p_junta_id,'egreso','Reversa de lote manual '||b.id,b.total_amount,public.current_chile_date(),p_actor,
        CASE WHEN b.manual_payment_method='transfer' THEN 'bank' ELSE 'cash' END,'reversa_cuota_manual',true) RETURNING id INTO tx;
    UPDATE public.due_payment_batches SET status='reversed',reversal_transaction_id=tx,reversed_at=now(),reversed_by=p_actor,updated_at=now() WHERE id=b.id;
    UPDATE public.member_dues SET status='pending',paid_at=NULL,payment_source=NULL,manual_payment_method=NULL,updated_at=now() WHERE payment_batch_id=b.id;
    last_tx:=tx;
  END LOOP;
  FOR d IN SELECT * FROM public.member_dues WHERE junta_id=p_junta_id AND household_id=p_household_id AND period=ANY(periods)
    AND status='paid' AND payment_source='manual' AND payment_batch_id IS NULL ORDER BY period FOR UPDATE LOOP
    INSERT INTO public.transactions(junta_id,type,description,amount,date,created_by,category,is_immutable)
      VALUES(p_junta_id,'egreso','Reversa cuota manual '||d.period,d.amount,public.current_chile_date(),p_actor,'reversa_cuota_manual',true) RETURNING id INTO tx;
    INSERT INTO public.member_due_payment_attempts(due_id,status,amount) VALUES(d.id,'cancelled',d.amount);
    UPDATE public.member_dues SET status='pending',paid_at=NULL,payment_source=NULL,manual_payment_method=NULL,refund_transaction_id=tx,updated_at=now() WHERE id=d.id;
    last_tx:=tx;
  END LOOP;
  PERFORM public.refresh_household_due_status(p_household_id); RETURN last_tx;
END; $$;

CREATE OR REPLACE FUNCTION public.current_junta_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT junta_id FROM public.profiles WHERE id=auth.uid() AND membership_status='active'
    AND juntapp_private.account_enabled(auth.uid())
$$;

CREATE OR REPLACE FUNCTION public.is_active_member()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.current_junta_id() IS NOT NULL
$$;

ALTER POLICY "Households can read own due payment batches" ON public.due_payment_batches
  USING (public.junta_can(junta_id,'finance.read') OR (junta_id=public.current_junta_id()
    AND household_id=(SELECT household_id FROM public.profiles WHERE id=auth.uid())));
ALTER POLICY "Households can read own due payment batch items" ON public.due_payment_batch_items
  USING (EXISTS (SELECT 1 FROM public.due_payment_batches b WHERE b.id=due_payment_batch_items.batch_id));
ALTER POLICY "Read own provider receipts" ON public.due_provider_receipts
  USING (public.junta_can(junta_id,'finance.read') OR (junta_id=public.current_junta_id()
    AND household_id=(SELECT household_id FROM public.profiles WHERE id=auth.uid())));
ALTER POLICY "Households can read their dues and dirigentes can read junta du" ON public.member_dues
  USING (public.junta_can(junta_id,'finance.read') OR (junta_id=public.current_junta_id()
    AND household_id=(SELECT household_id FROM public.profiles WHERE id=auth.uid())));

CREATE POLICY ledger_staff_read ON public.transactions FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'finance.read'));

ALTER POLICY "Dirigentes can upload documents to their junta" ON storage.objects
  WITH CHECK (bucket_id='transparency_reports' AND (storage.foldername(name))[1]=public.current_junta_id()::text
    AND public.junta_can(public.current_junta_id(),'documents.manage'));
ALTER POLICY "Dirigentes can update documents from their junta" ON storage.objects
  USING (bucket_id='transparency_reports' AND (storage.foldername(name))[1]=public.current_junta_id()::text
    AND public.junta_can(public.current_junta_id(),'documents.manage'))
  WITH CHECK (bucket_id='transparency_reports' AND (storage.foldername(name))[1]=public.current_junta_id()::text
    AND public.junta_can(public.current_junta_id(),'documents.manage'));
ALTER POLICY "Dirigentes can delete documents from their junta" ON storage.objects
  USING (bucket_id='transparency_reports' AND (storage.foldername(name))[1]=public.current_junta_id()::text
    AND public.junta_can(public.current_junta_id(),'documents.manage'));

ALTER POLICY "Dirigentes can notify members of their junta" ON public.notifications
  WITH CHECK (public.junta_can(public.current_junta_id(),'community.publish') AND EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id=notifications.user_id AND p.junta_id=public.current_junta_id()));

-- Database-side recheck for API writes performed with a verified service actor.
CREATE FUNCTION juntapp_private.require_service_actor_capability()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor text := juntapp_private.audit_actor();
BEGIN
  IF auth.role()='service_role' AND actor IS NOT NULL AND
    (actor !~ '^[a-fA-F0-9-]{36}$' OR NOT juntapp_private.junta_actor_can(NEW.junta_id,actor::uuid,TG_ARGV[0])) THEN
    RAISE EXCEPTION 'No tienes permiso para esta operación' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION juntapp_private.require_service_actor_capability() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER require_membership_reviewer BEFORE UPDATE OF status ON public.membership_applications
  FOR EACH ROW WHEN (NEW.status IN ('approved','rejected'))
  EXECUTE FUNCTION juntapp_private.require_service_actor_capability('membership.review');
CREATE TRIGGER require_poll_reviewer BEFORE UPDATE OF status ON public.poll_proposals
  FOR EACH ROW WHEN (NEW.status IN ('approved','rejected'))
  EXECUTE FUNCTION juntapp_private.require_service_actor_capability('community.moderate');



CREATE OR REPLACE FUNCTION public.junta_mandate_candidates(p_junta uuid)
RETURNS TABLE (account_id uuid,name text) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id,coalesce(person.name,profile.name,a.raw_app_meta_data->>'juntapp_staff_name','Cuenta de directiva')
  FROM auth.users a
  LEFT JOIN public.directory_people person ON person.junta_id=p_junta AND person.account_id=a.id
  LEFT JOIN public.profiles profile ON profile.junta_id=p_junta AND profile.id=a.id
  WHERE public.junta_can(p_junta,'mandates.manage') AND (
    person.account_id IS NOT NULL OR profile.membership_status='active'
    OR (a.email_confirmed_at IS NOT NULL AND a.raw_app_meta_data->>'juntapp_account_only'='true'
      AND a.raw_app_meta_data->>'juntapp_staff_junta'=p_junta::text)
    OR EXISTS (SELECT 1 FROM public.junta_mandates m WHERE m.junta_id=p_junta AND m.account_id=a.id)
  )
  ORDER BY 2,1
$$;

CREATE FUNCTION public.authorize_member_invitation(p_junta uuid,p_email text,p_rut text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.junta_can(p_junta,'roster.write') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF length(p_email) NOT BETWEEN 3 AND 254 OR length(p_rut) NOT BETWEEN 2 AND 12 THEN
    RAISE EXCEPTION 'Datos de invitación inválidos' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.member_invitations(junta_id,email,rut,created_by)
    VALUES(p_junta,lower(p_email),p_rut,auth.uid());
END
$$;
REVOKE ALL ON FUNCTION public.authorize_member_invitation(uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.authorize_member_invitation(uuid,text,text) TO authenticated;

CREATE FUNCTION public.deactivate_legacy_member(p_junta uuid,p_account uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  result text;
  membership uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_junta::text,802));
  IF NOT public.junta_can(p_junta,'roster.write') OR p_account=auth.uid() THEN
    RAISE EXCEPTION 'No tienes autorización para dar de baja esa cuenta' USING ERRCODE='42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.junta_mandates m WHERE m.junta_id=p_junta AND m.account_id=p_account
      AND m.revoked_at IS NULL AND (m.expires_at IS NULL OR m.expires_at>now())) THEN
    RAISE EXCEPTION 'Revoca el mandato de esta junta antes de dar de baja al socio' USING ERRCODE='22023';
  END IF;
  UPDATE public.profiles SET membership_status='inactive',inactive_at=now(),inactive_reason='Baja solicitada por la directiva'
    WHERE junta_id=p_junta AND id=p_account AND membership_status='active' RETURNING name INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION 'Socio activo no encontrado en la junta' USING ERRCODE='P0002'; END IF;
  SELECT m.id INTO membership
    FROM public.directory_memberships m JOIN public.directory_people p ON (p.junta_id,p.id)=(m.junta_id,m.person_id)
    WHERE m.junta_id=p_junta AND p.account_id=p_account AND m.ended_at IS NULL;
  IF membership IS NOT NULL THEN
    PERFORM public.directory_end_membership(p_junta,membership,'Baja solicitada por la directiva');
  END IF;
  RETURN result;
END
$$;
REVOKE ALL ON FUNCTION public.deactivate_legacy_member(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.deactivate_legacy_member(uuid,uuid) TO authenticated;


CREATE OR REPLACE FUNCTION public.protect_profile_admin_fields()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_user = 'authenticated' AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=auth.uid() AND membership_status='active') THEN
    RAISE EXCEPTION 'La membresia esta inactiva' USING ERRCODE='42501';
  END IF;
  IF current_user NOT IN ('service_role','postgres','supabase_admin') THEN
    IF NEW.email IS DISTINCT FROM OLD.email OR NEW.name IS DISTINCT FROM OLD.name OR NEW.address IS DISTINCT FROM OLD.address THEN
      RAISE EXCEPTION 'El correo se cambia mediante Auth y los datos del padron son administrativos' USING ERRCODE='42501';
    END IF;
    IF NEW.phone IS DISTINCT FROM OLD.phone AND auth.uid() IS DISTINCT FROM NEW.id THEN
      RAISE EXCEPTION 'Solo puedes modificar tu propio telefono' USING ERRCODE='42501';
    END IF;
  END IF;
  IF (NEW.id,NEW.role,NEW.board_position,NEW.rut,NEW.junta_id,NEW.household_id,NEW.cuota_status,NEW.membership_status,NEW.inactive_at,NEW.inactive_reason,NEW.created_at)
     IS NOT DISTINCT FROM (OLD.id,OLD.role,OLD.board_position,OLD.rut,OLD.junta_id,OLD.household_id,OLD.cuota_status,OLD.membership_status,OLD.inactive_at,OLD.inactive_reason,OLD.created_at)
  THEN RETURN NEW; END IF;
  IF current_user IN ('service_role','postgres','supabase_admin') THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'Los campos administrativos del padron solo pueden modificarse en el servidor' USING ERRCODE='42501';
END; $$;

CREATE OR REPLACE FUNCTION public.protect_profile_board_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.role IS NOT DISTINCT FROM OLD.role
     AND NEW.board_position IS NOT DISTINCT FROM OLD.board_position THEN
    RETURN NEW;
  END IF;

  IF current_user IN ('service_role', 'postgres', 'supabase_admin') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Los cargos de directiva solo pueden modificarse por Presidencia.'
    USING ERRCODE = '42501';
END;
$$;


CREATE OR REPLACE FUNCTION public.junta_due_household_counts(
  p_junta_id UUID,
  p_period DATE
)
RETURNS TABLE(total_households BIGINT, paid_households BIGINT)
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT
    COUNT(DISTINCT h.id),
    COUNT(DISTINCT d.household_id) FILTER (WHERE d.status = 'paid')
  FROM public.households AS h
  LEFT JOIN public.member_dues AS d
    ON d.household_id = h.id
   AND d.junta_id = p_junta_id
   AND d.period = p_period
  WHERE h.junta_id = p_junta_id
    AND public.junta_can(h.junta_id,'finance.read');
$$;

CREATE OR REPLACE FUNCTION public.treasury_summary(
  p_junta_id UUID,
  p_from_date DATE DEFAULT NULL,
  p_to_date DATE DEFAULT NULL,
  p_type TEXT DEFAULT NULL,
  p_source TEXT DEFAULT NULL
)
RETURNS TABLE(income NUMERIC, expenses NUMERIC, fees NUMERIC, balance NUMERIC)
LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT
    COALESCE(SUM(CASE WHEN t.accounting_kind = 'income' THEN t.gross_amount ELSE 0 END), 0),
    COALESCE(SUM(CASE
      WHEN t.accounting_kind = 'income' THEN COALESCE(t.fee_amount, 0)
      WHEN t.accounting_kind = 'expense' THEN ABS(t.net_amount)
      ELSE 0
    END), 0),
    COALESCE(SUM(CASE WHEN t.accounting_kind = 'income' THEN COALESCE(t.fee_amount, 0) ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN t.accounting_kind <> 'transfer' THEN t.net_amount ELSE 0 END), 0)
  FROM public.transactions AS t
  WHERE t.junta_id = p_junta_id
    AND (public.junta_can(t.junta_id,'finance.read') OR t.junta_id=public.current_junta_id())
    AND (p_from_date IS NULL OR t.date >= p_from_date)
    AND (p_to_date IS NULL OR t.date <= p_to_date)
    AND (p_type IS NULL OR t.type = p_type)
    AND (p_source IS NULL OR t.source = p_source);
$$;
