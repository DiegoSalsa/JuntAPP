CREATE FUNCTION public.directory_affiliation_history(p_junta uuid,p_membership uuid)
RETURNS TABLE (id uuid,registration_number text,joined_on date,ended_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT m.id,m.registration_number,m.joined_on,m.ended_at
  FROM public.directory_memberships selected JOIN public.directory_memberships m
    ON (m.junta_id,m.person_id)=(selected.junta_id,selected.person_id)
  WHERE selected.junta_id=p_junta AND selected.id=p_membership AND public.junta_can(p_junta,'roster.read')
  ORDER BY m.ended_at DESC NULLS FIRST,m.joined_on DESC NULLS LAST,m.id LIMIT 100
$$;

CREATE FUNCTION public.directory_readmit_member(p_junta uuid,p_previous uuid,p_joined date,p_registration text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE person uuid;
DECLARE prior_end timestamptz;
DECLARE active uuid;
BEGIN
  IF NOT public.junta_can(p_junta,'roster.write') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  SELECT m.person_id,m.ended_at INTO person,prior_end
  FROM public.directory_memberships m WHERE m.junta_id=p_junta AND m.id=p_previous FOR UPDATE;
  IF NOT FOUND OR prior_end IS NULL THEN
    RAISE EXCEPTION 'Selecciona una afiliación histórica de la junta' USING ERRCODE='P0002';
  END IF;
  IF p_joined IS NULL OR p_joined<timezone('America/Santiago',prior_end)::date OR p_joined>public.current_chile_date()
     OR length(btrim(p_registration))>50 THEN
    RAISE EXCEPTION 'Revisa la fecha y el número de la nueva inscripción' USING ERRCODE='22023';
  END IF;
  PERFORM 1 FROM public.directory_people WHERE id=person AND junta_id=p_junta FOR UPDATE;
  SELECT id INTO active FROM public.directory_memberships WHERE junta_id=p_junta AND person_id=person AND ended_at IS NULL;
  IF FOUND THEN RAISE EXCEPTION 'La persona ya tiene una afiliación activa' USING ERRCODE='23505'; END IF;
  INSERT INTO public.directory_memberships(junta_id,person_id,registration_number,joined_on,source)
  VALUES(p_junta,person,nullif(btrim(p_registration),''),p_joined,'manual') RETURNING id INTO active;
  INSERT INTO public.administrative_audit_events(actor,junta_id,operation,entity_type,entity_id)
  VALUES(auth.uid()::text,p_junta,'member.readmitted','directory_memberships',active::text);
  RETURN active;
END
$$;

REVOKE ALL ON FUNCTION public.directory_affiliation_history(uuid,uuid), public.directory_readmit_member(uuid,uuid,date,text)
  FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.directory_affiliation_history(uuid,uuid), public.directory_readmit_member(uuid,uuid,date,text)
  TO authenticated;
