-- New dues can belong to an independent dwelling. Historical profile references remain intact.
ALTER TABLE public.member_dues ALTER COLUMN profile_id DROP NOT NULL;
ALTER TABLE public.member_dues ADD CHECK (profile_id IS NOT NULL OR household_id IS NOT NULL);

CREATE FUNCTION public.directory_page(
  p_junta uuid, p_kind text, p_query text DEFAULT '', p_state text DEFAULT 'all',
  p_offset integer DEFAULT 0, p_limit integer DEFAULT 15, p_selected uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  found_rows jsonb;
  total_rows bigint;
  details jsonb;
  search_term text := lower(left(trim(coalesce(p_query,'')), 150));
  page_size int := greatest(1,least(p_limit,100));
  page_offset int := greatest(p_offset,0);
  roster boolean := public.junta_can(p_junta,'roster.read');
  finance boolean := public.junta_can(p_junta,'finance.read');
BEGIN
  IF p_kind='members' AND roster THEN
    WITH matching AS (
      SELECT m.id, m.person_id, m.joined_on, m.ended_at, m.exit_reason, m.registration_number, m.source,
        p.name, p.rut, p.email, p.phone, p.account_id, r.household_id, h.address
      FROM public.directory_memberships m JOIN public.directory_people p ON (p.junta_id,p.id)=(m.junta_id,m.person_id)
      LEFT JOIN public.directory_residences r ON (r.junta_id,r.person_id)=(p.junta_id,p.id) AND r.ended_at IS NULL
      LEFT JOIN public.households h ON (h.junta_id,h.id)=(r.junta_id,r.household_id)
      WHERE m.junta_id=p_junta
        AND (p_state='all' OR (p_state='active' AND m.ended_at IS NULL) OR (p_state='archived' AND m.ended_at IS NOT NULL))
        AND strpos(lower(concat_ws(' ',p.name,p.rut,p.email,m.registration_number,h.address)),search_term)>0
    ), page AS (SELECT * FROM matching ORDER BY lower(name),id LIMIT page_size OFFSET page_offset)
    SELECT (SELECT jsonb_agg(to_jsonb(page) ORDER BY lower(name),id) FROM page), (SELECT count(*) FROM matching)
    INTO found_rows,total_rows;
    IF p_selected IS NOT NULL THEN
      SELECT to_jsonb(m) || jsonb_build_object('name',p.name,'rut',p.rut,'email',p.email,'phone',p.phone,'account_id',p.account_id,
        'address',(SELECT h.address FROM public.directory_residences r JOIN public.households h ON (h.junta_id,h.id)=(r.junta_id,r.household_id) WHERE r.junta_id=p_junta AND r.person_id=p.id AND r.ended_at IS NULL),
        'household_id',(SELECT r.household_id FROM public.directory_residences r WHERE r.junta_id=p_junta AND r.person_id=p.id AND r.ended_at IS NULL),
        'history',coalesce((SELECT jsonb_agg(jsonb_build_object('address',h.address,'started_at',r.started_at,'ended_at',r.ended_at,'source',r.source) ORDER BY r.started_at DESC)
          FROM public.directory_residences r JOIN public.households h ON (h.junta_id,h.id)=(r.junta_id,r.household_id)
          WHERE r.junta_id=p_junta AND r.person_id=p.id),'[]'::jsonb))
      INTO details FROM public.directory_memberships m JOIN public.directory_people p ON (p.junta_id,p.id)=(m.junta_id,m.person_id)
      WHERE m.junta_id=p_junta AND m.id=p_selected;
    END IF;
  ELSIF p_kind='homes' AND public.junta_can(p_junta,'homes.read') THEN
    WITH matching AS (
      SELECT h.id,h.address, coalesce(h.address_line,h.address) AS address_line,h.unit,
        (SELECT count(*) FROM public.directory_residences r WHERE r.junta_id=p_junta AND r.household_id=h.id AND r.ended_at IS NULL) AS resident_count
      FROM public.households h WHERE h.junta_id=p_junta AND strpos(lower(h.address),search_term)>0
    ), page AS (SELECT * FROM matching ORDER BY lower(address),id LIMIT page_size OFFSET page_offset)
    SELECT (SELECT jsonb_agg(to_jsonb(page) ORDER BY lower(address),id) FROM page), (SELECT count(*) FROM matching)
    INTO found_rows,total_rows;
    IF p_selected IS NOT NULL THEN
      SELECT jsonb_build_object('id',h.id,'address',h.address,'address_line',coalesce(h.address_line,h.address),'unit',h.unit,
        'history',CASE WHEN roster THEN coalesce((SELECT jsonb_agg(jsonb_build_object('name',p.name,'started_at',r.started_at,'ended_at',r.ended_at,'source',r.source) ORDER BY r.started_at DESC)
          FROM public.directory_residences r JOIN public.directory_people p ON (p.junta_id,p.id)=(r.junta_id,r.person_id)
          WHERE r.junta_id=p_junta AND r.household_id=h.id),'[]'::jsonb) END,
        'dues',CASE WHEN finance THEN coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.period DESC) FROM
           (SELECT period,status,amount,payment_source FROM public.member_dues WHERE junta_id=p_junta AND household_id=h.id ORDER BY period DESC LIMIT 36) d),'[]'::jsonb) END)
      INTO details FROM public.households h WHERE h.junta_id=p_junta AND h.id=p_selected;
    END IF;
  ELSE
    RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('rows',coalesce(found_rows,'[]'::jsonb),'total',total_rows,'detail',details);
END
$$;

CREATE FUNCTION public.directory_save_household(p_junta uuid, p_id uuid, p_address text, p_unit text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE output_id uuid;
DECLARE unit_label text := nullif(trim(p_unit),'');
DECLARE line text := trim(p_address);
DECLARE full_address text;
BEGIN
  IF NOT public.junta_can(p_junta,'homes.write') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF line IS NULL OR length(line) NOT BETWEEN 3 AND 180 OR length(unit_label)>40 THEN
    RAISE EXCEPTION 'Ingresa una dirección y unidad válidas' USING ERRCODE='22023';
  END IF;
  full_address := line || coalesce(' · Unidad ' || unit_label,'');
  IF p_id IS NULL THEN
    INSERT INTO public.households(junta_id,address,normalized_address,address_line,unit)
    VALUES(p_junta,full_address,public.normalize_member_address(full_address),line,unit_label) RETURNING id INTO output_id;
  ELSE
    UPDATE public.households SET address=full_address, normalized_address=public.normalize_member_address(full_address),
      address_line=line, unit=unit_label, updated_at=now()
    WHERE junta_id=p_junta AND id=p_id RETURNING id INTO output_id;
    IF output_id IS NULL THEN RAISE EXCEPTION 'Domicilio no encontrado' USING ERRCODE='P0002'; END IF;
  END IF;
  RETURN output_id;
END
$$;

CREATE FUNCTION public.directory_save_member(p_junta uuid, p_id uuid, p_fields jsonb, p_source text DEFAULT 'manual')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE member_id uuid := p_id;
DECLARE selected_person uuid;
DECLARE selected_home uuid := nullif(p_fields->>'household_id','')::uuid;
DECLARE selected_name text := nullif(trim(p_fields->>'name'),'');
DECLARE selected_rut text := nullif(regexp_replace(upper(coalesce(p_fields->>'rut','')), '[. -]', '', 'g'),'');
DECLARE selected_mail text := nullif(lower(trim(p_fields->>'email')),'');
DECLARE selected_phone text := nullif(trim(p_fields->>'phone'),'');
DECLARE selected_date date := coalesce(nullif(p_fields->>'joined_on','')::date,(now() AT TIME ZONE 'America/Santiago')::date);
DECLARE registration text := nullif(trim(p_fields->>'registration_number'),'');
DECLARE existing_home uuid;
BEGIN
  IF NOT public.junta_can(p_junta,'roster.write') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF selected_home IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.households WHERE junta_id=p_junta AND id=selected_home) THEN
    RAISE EXCEPTION 'Domicilio no encontrado' USING ERRCODE='P0002';
  END IF;
  IF selected_name IS NULL OR char_length(selected_name) NOT BETWEEN 2 AND 180
     OR (selected_mail IS NOT NULL AND selected_mail !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$')
     OR selected_date>(now() AT TIME ZONE 'America/Santiago')::date OR p_source NOT IN ('manual','import') THEN
    RAISE EXCEPTION 'Revisa nombre, correo y fecha de incorporación' USING ERRCODE='22023';
  END IF;
  IF member_id IS NULL THEN
    INSERT INTO public.directory_people(junta_id,name,rut,email,phone)
      VALUES(p_junta,selected_name,selected_rut,selected_mail,selected_phone) RETURNING id INTO selected_person;
    INSERT INTO public.directory_memberships(junta_id,person_id,registration_number,joined_on,source)
      VALUES(p_junta,selected_person,registration,selected_date,p_source) RETURNING id INTO member_id;
  ELSE
    SELECT person_id INTO selected_person FROM public.directory_memberships
      WHERE junta_id=p_junta AND id=member_id AND ended_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Socio activo no encontrado' USING ERRCODE='P0002'; END IF;
    UPDATE public.directory_people SET name=selected_name,rut=selected_rut,email=selected_mail,phone=selected_phone
      WHERE junta_id=p_junta AND id=selected_person;
    UPDATE public.directory_memberships SET registration_number=registration,joined_on=selected_date
      WHERE junta_id=p_junta AND id=member_id;
  END IF;
  SELECT household_id INTO existing_home FROM public.directory_residences
    WHERE junta_id=p_junta AND person_id=selected_person AND ended_at IS NULL FOR UPDATE;
  IF existing_home IS DISTINCT FROM selected_home THEN
    UPDATE public.directory_residences SET ended_at=greatest(now(),started_at)
      WHERE junta_id=p_junta AND person_id=selected_person AND ended_at IS NULL;
    IF selected_home IS NOT NULL THEN
      INSERT INTO public.directory_residences(junta_id,person_id,household_id,source)
        VALUES(p_junta,selected_person,selected_home,p_source);
    END IF;
  END IF;
  RETURN member_id;
END
$$;

CREATE FUNCTION public.directory_end_membership(p_junta uuid,p_id uuid,p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.junta_can(p_junta,'roster.write') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF length(btrim(coalesce(p_reason,''))) NOT BETWEEN 3 AND 500 THEN
    RAISE EXCEPTION 'Indica el motivo de baja' USING ERRCODE='22023';
  END IF;
  UPDATE public.directory_memberships SET ended_at=now(), exit_reason=trim(p_reason)
    WHERE junta_id=p_junta AND id=p_id AND ended_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Socio activo no encontrado' USING ERRCODE='P0002'; END IF;
END
$$;

CREATE FUNCTION public.directory_import(p_junta uuid,p_rows jsonb,p_commit boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE row_data record;
DECLARE errors jsonb := '[]';
DECLARE input jsonb := '[]';
DECLARE options jsonb;
DECLARE problem text;
DECLARE row_number int;
DECLARE home_id uuid;
DECLARE unique_ruts text[] := ARRAY[]::text[];
DECLARE unique_numbers text[] := ARRAY[]::text[];
DECLARE no_rut_keys text[] := ARRAY[]::text[];
DECLARE rut_key text;
DECLARE number_key text;
DECLARE plain_key text;
BEGIN
  IF NOT public.junta_can(p_junta,'roster.write') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Importa entre 1 y 500 filas' USING ERRCODE='22023';
  END IF;
  FOR row_data IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
    row_number := jsonb_array_length(input)+2;
    options := row_data.value;
    problem := NULL;
    home_id := NULL;
    rut_key := nullif(regexp_replace(upper(coalesce(options->>'rut','')), '[. -]', '', 'g'),'');
    number_key := nullif(lower(trim(options->>'registration_number')),'');
    plain_key := lower(trim(coalesce(options->>'name',''))) || ':' || lower(trim(coalesce(options->>'address','')));
    IF length(trim(coalesce(options->>'address','')))>0 THEN
      SELECT id INTO home_id FROM public.households
      WHERE junta_id=p_junta AND normalized_address=public.normalize_member_address(options->>'address');
      IF NOT FOUND THEN problem := 'Domicilio no encontrado'; END IF;
    END IF;
    IF rut_key IS NOT NULL AND (rut_key=ANY(unique_ruts) OR EXISTS
       (SELECT 1 FROM public.directory_people WHERE junta_id=p_junta AND rut=rut_key)) THEN problem := 'RUT duplicado'; END IF;
    IF number_key IS NOT NULL AND (number_key=ANY(unique_numbers) OR EXISTS
       (SELECT 1 FROM public.directory_memberships WHERE junta_id=p_junta AND lower(registration_number)=number_key)) THEN problem := 'Número de inscripción duplicado'; END IF;
    IF rut_key IS NULL AND (plain_key=ANY(no_rut_keys) OR EXISTS (
       SELECT 1 FROM public.directory_people p
       LEFT JOIN public.directory_residences r ON (r.junta_id,r.person_id)=(p.junta_id,p.id) AND r.ended_at IS NULL
       WHERE p.junta_id=p_junta AND lower(p.name)=lower(trim(options->>'name')) AND r.household_id IS NOT DISTINCT FROM home_id
    )) THEN problem := 'Coincidencia por nombre y domicilio'; END IF;
    IF problem IS NULL THEN
      BEGIN
        IF NOT p_commit THEN
          PERFORM public.directory_save_member(p_junta,NULL,options||jsonb_build_object('household_id',home_id),'import');
          RAISE EXCEPTION USING ERRCODE='P0499';
        ELSE
          PERFORM public.directory_save_member(p_junta,NULL,options||jsonb_build_object('household_id',home_id),'import');
        END IF;
      EXCEPTION WHEN SQLSTATE 'P0499' THEN NULL;
        WHEN data_exception OR integrity_constraint_violation THEN problem := 'Valores inválidos o duplicados';
      END;
    END IF;
    IF rut_key IS NULL THEN no_rut_keys := array_append(no_rut_keys,plain_key);
    ELSE unique_ruts := array_append(unique_ruts,rut_key); END IF;
    IF number_key IS NOT NULL THEN unique_numbers := array_append(unique_numbers,number_key); END IF;
    IF problem IS NOT NULL THEN errors := errors || jsonb_build_object('row',row_number,'error',problem); END IF;
    input := input || jsonb_build_object('row',row_number,'name',left(coalesce(options->>'name',''),180),'error',problem);
  END LOOP;
  IF p_commit AND jsonb_array_length(errors)>0 THEN
    RAISE EXCEPTION 'El archivo cambió o contiene filas inválidas; vuelve a revisar la vista previa' USING ERRCODE='22023';
  END IF;
  RETURN jsonb_build_object('rows',input,'errors',jsonb_array_length(errors),'imported',CASE WHEN p_commit THEN jsonb_array_length(input) ELSE 0 END);
END
$$;

REVOKE EXECUTE ON FUNCTION public.directory_page(uuid,text,text,text,integer,integer,uuid),
  public.directory_save_household(uuid,uuid,text,text),
  public.directory_save_member(uuid,uuid,jsonb,text), public.directory_end_membership(uuid,uuid,text),
  public.directory_import(uuid,jsonb,boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.directory_page(uuid,text,text,text,integer,integer,uuid),
  public.directory_save_household(uuid,uuid,text,text),
  public.directory_save_member(uuid,uuid,jsonb,text), public.directory_end_membership(uuid,uuid,text),
  public.directory_import(uuid,jsonb,boolean) TO authenticated;


CREATE FUNCTION public.directory_claim_account(p_slug text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  verified_mail text;
  tenant uuid;
  person uuid;
BEGIN
  SELECT lower(trim(email)) INTO verified_mail
    FROM auth.users WHERE id=actor AND email_confirmed_at IS NOT NULL;
  SELECT id INTO tenant FROM public.juntas WHERE slug=p_slug;
  IF verified_mail IS NULL OR tenant IS NULL THEN RETURN false; END IF;
  IF EXISTS (SELECT 1 FROM public.directory_people WHERE junta_id=tenant AND account_id=actor) THEN
    RETURN true;
  END IF;

  SELECT CASE WHEN count(*)=1 THEN (array_agg(p.id))[1] END INTO person
    FROM public.directory_people p JOIN public.directory_memberships m
      ON (m.junta_id,m.person_id)=(p.junta_id,p.id) AND m.ended_at IS NULL
    WHERE p.junta_id=tenant AND lower(trim(p.email))=verified_mail;
  IF person IS NULL THEN RETURN false; END IF;

  UPDATE public.directory_people p SET account_id=actor
    WHERE p.junta_id=tenant AND p.id=person AND p.account_id IS NULL AND lower(trim(p.email))=verified_mail
      AND EXISTS (SELECT 1 FROM public.directory_memberships m
        WHERE m.junta_id=tenant AND m.person_id=person AND m.ended_at IS NULL);
  RETURN FOUND;
EXCEPTION WHEN unique_violation THEN
  RETURN EXISTS (SELECT 1 FROM public.directory_people WHERE junta_id=tenant AND id=person AND account_id=actor);
END
$$;
REVOKE EXECUTE ON FUNCTION public.directory_claim_account(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.directory_claim_account(text) TO authenticated;

-- Existing actor identifiers are also Auth account identifiers. Keep the values
-- and move the references so the ledger can attribute a payment to a mandate.
ALTER TABLE public.transactions
  DROP CONSTRAINT transactions_created_by_fkey,
  ADD CONSTRAINT transactions_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;
ALTER TABLE public.due_payment_batches
  DROP CONSTRAINT due_payment_batches_created_by_fkey,
  DROP CONSTRAINT due_payment_batches_reversed_by_fkey,
  ADD CONSTRAINT due_payment_batches_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD CONSTRAINT due_payment_batches_reversed_by_fkey FOREIGN KEY (reversed_by) REFERENCES auth.users(id);

CREATE OR REPLACE FUNCTION public.create_due_payment_batch(
  p_junta_id uuid, p_household_id uuid, p_periods date[], p_request_key text, p_created_by uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_request_key = 'manual:' || md5(p_household_id || ':' || array_to_string(p_periods,',')) THEN
    PERFORM public.assert_due_manual_actor(p_junta_id, p_created_by);
  ELSIF p_created_by IS NULL OR juntapp_private.audit_actor() IS DISTINCT FROM p_created_by::text
    OR NOT EXISTS (SELECT 1 FROM public.profiles
      WHERE id=p_created_by AND junta_id=p_junta_id AND membership_status='active') THEN
    RAISE EXCEPTION 'El cobro requiere un socio activo de la junta' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.juntas j WHERE j.id=p_junta_id
    AND j.subscription_plan IN ('juntapp','juntapp_web') AND j.subscription_status='authorized'
    AND (j.billing_mode<>'trial_then_subscription' OR j.trial_ends_at>now())) THEN
    RAISE EXCEPTION 'La suscripción vigente debe incluir la gestión de cuotas' USING ERRCODE = '42501';
  END IF;
  RETURN public.create_due_payment_batch_internal(p_junta_id,p_household_id,p_periods,p_request_key,p_created_by);
END
$$;
