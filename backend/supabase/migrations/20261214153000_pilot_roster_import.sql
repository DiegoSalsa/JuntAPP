-- A source without an incorporation date must not acquire today's date.
ALTER TABLE public.directory_memberships ALTER COLUMN joined_on DROP NOT NULL;

CREATE TABLE juntapp_private.import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  junta_id uuid NOT NULL REFERENCES public.juntas(id),
  kind text NOT NULL CHECK (kind IN ('roster','dues')),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 160),
  checksum bytea NOT NULL,
  actor uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  summary jsonb NOT NULL DEFAULT '{}',
  UNIQUE (junta_id,kind,checksum),
  UNIQUE (junta_id,id)
);
CREATE TABLE juntapp_private.import_members (
  batch_id uuid NOT NULL REFERENCES juntapp_private.import_batches(id),
  line integer NOT NULL,
  membership_id uuid NOT NULL REFERENCES public.directory_memberships(id),
  PRIMARY KEY(batch_id,line)
);
CREATE TABLE juntapp_private.import_homes (
  batch_id uuid NOT NULL REFERENCES juntapp_private.import_batches(id),
  household_id uuid NOT NULL REFERENCES public.households(id),
  PRIMARY KEY(batch_id,household_id)
);
ALTER TABLE juntapp_private.import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE juntapp_private.import_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE juntapp_private.import_homes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.import_batches,juntapp_private.import_members,juntapp_private.import_homes FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.pilot_import_batches(p_junta uuid)
RETURNS TABLE(id uuid,kind text,source text,created_at timestamptz,summary jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT b.id,b.kind,b.source,b.created_at,b.summary
    FROM juntapp_private.import_batches b
    WHERE b.junta_id=p_junta AND (
      (b.kind='roster' AND public.junta_can(p_junta,'roster.read'))
      OR (b.kind='dues' AND public.junta_can(p_junta,'finance.read')))
    ORDER BY b.created_at DESC,b.id LIMIT 50
$$;

CREATE FUNCTION juntapp_private.valid_import_rut(rut text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
DECLARE score integer:=0; check_digit integer;
BEGIN
  IF rut !~ '^[1-9][0-9]{5,7}[0-9K]$' THEN RETURN false; END IF;
  FOR i IN 1..length(rut)-1 LOOP
    score:=score+substring(rut,length(rut)-i,1)::int*(2+(i-1)%6);
  END LOOP;
  check_digit:=11-score%11;
  RETURN right(rut,1)=CASE check_digit WHEN 11 THEN '0' WHEN 10 THEN 'K' ELSE check_digit::text END;
END
$$;

CREATE FUNCTION public.pilot_import_roster(p_junta uuid,p_source text,p_rows jsonb,p_apply boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  batch uuid; fingerprint bytea; existing_summary jsonb;
  result jsonb:='[]'; report jsonb;
  errors text[]; warnings text[];
  error_count int:=0; warning_count int:=0; inserted int:=0; existing_count int:=0; skipped int:=0; created_homes int:=0;
  item record; other record;
  name_value text; rut_value text; registration text; mail text; phone text; address_value text; address_key text; unit_value text;
  date_value date; home uuid; person uuid; membership uuid; row_status text;
  normalized_name text;
BEGIN
  IF NOT public.junta_can(p_junta,'roster.write') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 1000
     OR pg_column_size(p_rows)>2000000 OR coalesce(length(trim(p_source)),0) NOT BETWEEN 1 AND 160
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE coalesce(r->>'row','') !~ '^[1-9][0-9]{0,5}$')
     OR (SELECT count(DISTINCT r->>'row') FROM jsonb_array_elements(p_rows) r)<>jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'La importación admite entre 1 y 1.000 filas identificadas' USING ERRCODE='22023';
  END IF;
  fingerprint:=extensions.digest(convert_to(p_rows::text,'UTF8'),'sha256');
  IF p_apply THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pilot-roster:'||p_junta,0));
  END IF;
    SELECT b.id,b.summary INTO batch,existing_summary FROM juntapp_private.import_batches b
      WHERE b.junta_id=p_junta AND b.kind='roster' AND b.checksum=fingerprint;
    IF FOUND THEN
      RETURN jsonb_build_object('rows','[]'::jsonb,'errors',0,'warnings',0,'batch',batch,'summary',existing_summary,'repeated',true);
    END IF;
  IF p_apply THEN
    INSERT INTO juntapp_private.import_batches(junta_id,kind,source,checksum,actor)
      VALUES(p_junta,'roster',trim(p_source),fingerprint,auth.uid()) RETURNING id INTO batch;
  END IF;

  FOR item IN SELECT (r->>'row')::int AS line,r AS fields FROM jsonb_array_elements(p_rows) r ORDER BY 1 LOOP
    errors:=ARRAY[]::text[]; warnings:=ARRAY[]::text[];
    name_value:=trim(coalesce(item.fields->>'name',''));
    normalized_name:=lower(regexp_replace(name_value,'\s+',' ','g'));
    IF item.fields->>'skip'='true' THEN
      skipped:=skipped+1;
      result:=result||jsonb_build_object('row',item.line,'name',name_value,'status','skip','errors',errors,'warnings',warnings);
      CONTINUE;
    END IF;
    registration:=nullif(trim(item.fields->>'registration_number'),'');
    rut_value:=nullif(regexp_replace(upper(trim(item.fields->>'rut')),'[. -]','','g'),'');
    address_value:=nullif(trim(item.fields->>'address'),'');
    unit_value:=nullif(trim(item.fields->>'unit'),'');
    mail:=nullif(lower(trim(item.fields->>'email')),'');
    phone:=nullif(trim(item.fields->>'phone'),'');
    address_key:=NULL; home:=NULL; date_value:=NULL; row_status:='new';
    IF length(name_value) NOT BETWEEN 2 AND 180 THEN errors:=array_append(errors,'Falta un nombre válido.'); END IF;
    IF rut_value IS NULL THEN warnings:=array_append(warnings,'Sin RUT. Revisa la identidad antes de confirmar.');
    ELSIF NOT juntapp_private.valid_import_rut(rut_value) THEN errors:=array_append(errors,'RUT inválido.'); END IF;
    IF length(registration)>50 THEN errors:=array_append(errors,'Número de inscripción demasiado largo.');
    ELSIF registration IS NULL THEN warnings:=array_append(warnings,'Sin número de inscripción.'); END IF;
    IF length(mail)>254 OR mail !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' OR length(phone)>40 THEN
      errors:=array_append(errors,'Revisa el correo o el teléfono indicado.');
    END IF;
    IF nullif(trim(item.fields->>'joined_on'),'') IS NULL THEN
      warnings:=array_append(warnings,'Sin fecha de incorporación. El dato queda vacío.');
    ELSE
      BEGIN
        IF item.fields->>'joined_on' !~ '^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION USING ERRCODE='22007'; END IF;
        date_value:=(item.fields->>'joined_on')::date;
        IF date_value>public.current_chile_date() OR date_value<'1900-01-01' THEN
          errors:=array_append(errors,'Fecha de incorporación fuera de rango.');
        END IF;
      EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
        errors:=array_append(errors,'Fecha de incorporación inválida.');
      END;
    END IF;

    IF address_value IS NULL THEN
      warnings:=array_append(warnings,'Sin domicilio.');
      IF unit_value IS NOT NULL THEN errors:=array_append(errors,'La unidad necesita una dirección.'); END IF;
    ELSIF length(address_value) NOT BETWEEN 3 AND 180 OR length(unit_value)>40 OR address_value !~ '[[:alnum:]]' THEN
      errors:=array_append(errors,'La dirección o la unidad no son válidas.');
    ELSE
      BEGIN
        address_key:=public.normalize_member_address(address_value||coalesce(' · Unidad '||unit_value,''));
        SELECT h.id INTO home FROM public.households h WHERE h.junta_id=p_junta AND h.normalized_address=address_key;
        IF home IS NULL AND NOT public.junta_can(p_junta,'homes.write') THEN
          errors:=array_append(errors,'El domicilio es nuevo y requiere permisos de alta.');
        END IF;
      EXCEPTION WHEN raise_exception THEN
        errors:=array_append(errors,'La dirección no se puede normalizar.');
      END;
    END IF;

    IF registration IS NOT NULL AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE (r->>'row')::int<>item.line
        AND r->>'skip' IS DISTINCT FROM 'true' AND lower(trim(r->>'registration_number'))=lower(registration)
    ) THEN errors:=array_append(errors,'Número de inscripción duplicado en el archivo.'); END IF;
    IF rut_value IS NOT NULL AND EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE (r->>'row')::int<>item.line AND r->>'skip' IS DISTINCT FROM 'true'
        AND regexp_replace(upper(trim(r->>'rut')),'[. -]','','g')=rut_value
    ) THEN errors:=array_append(errors,'RUT duplicado en el archivo.'); END IF;

    IF cardinality(errors)=0 THEN
      FOR other IN
        SELECT p.rut,p.name,p.email,p.phone,m.registration_number,m.joined_on,m.ended_at,h.normalized_address
        FROM public.directory_people p JOIN public.directory_memberships m ON (m.junta_id,m.person_id)=(p.junta_id,p.id)
        LEFT JOIN public.directory_residences r ON (r.junta_id,r.person_id)=(p.junta_id,p.id) AND r.ended_at IS NULL
        LEFT JOIN public.households h ON (h.junta_id,h.id)=(r.junta_id,r.household_id)
        WHERE p.junta_id=p_junta AND (p.rut=rut_value OR lower(m.registration_number)=lower(registration)
          OR lower(regexp_replace(trim(p.name),'\s+',' ','g'))=normalized_name)
      LOOP
        IF other.rut=rut_value OR lower(other.registration_number)=lower(registration) THEN
          IF row_status='new' AND other.ended_at IS NULL AND other.rut IS NOT DISTINCT FROM rut_value
             AND lower(other.registration_number) IS NOT DISTINCT FROM lower(registration)
             AND lower(regexp_replace(trim(other.name),'\s+',' ','g'))=normalized_name
             AND other.normalized_address IS NOT DISTINCT FROM address_key
             AND (date_value IS NULL OR other.joined_on=date_value)
             AND (mail IS NULL OR other.email=mail) AND (phone IS NULL OR other.phone=phone) THEN
            row_status:='existing';
          ELSE
            errors:=array_append(errors,'La identidad o inscripción coincide con una ficha que requiere revisión. Usa la ficha actual u omite esta fila.');
          END IF;
        ELSIF item.fields->>'distinct' IS DISTINCT FROM 'true' OR rut_value IS NULL
              OR other.rut IS NULL OR other.rut=rut_value THEN
          errors:=array_append(errors,'Posible socio duplicado por nombre. Revisa y confirma personas distintas solo cuando tengan RUT diferentes.');
        ELSE
          warnings:=array_append(warnings,'Homónimo revisado con RUT distinto.');
        END IF;
      END LOOP;

      IF EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE (r->>'row')::int<>item.line
          AND r->>'skip' IS DISTINCT FROM 'true' AND lower(regexp_replace(trim(r->>'name'),'\s+',' ','g'))=normalized_name
          AND (rut_value IS NULL OR item.fields->>'distinct' IS DISTINCT FROM 'true'
            OR nullif(regexp_replace(upper(trim(r->>'rut')),'[. -]','','g'),'') IS NULL)
      ) THEN errors:=array_append(errors,'Nombre repetido en el archivo. Confirma que los RUT diferentes pertenecen a personas distintas.'); END IF;
    END IF;

    IF cardinality(errors)>0 THEN
      row_status:='error'; error_count:=error_count+1;
    ELSIF row_status='existing' THEN
      existing_count:=existing_count+1;
    ELSE
      inserted:=inserted+1;
      IF p_apply THEN
        IF address_key IS NOT NULL AND home IS NULL THEN
          INSERT INTO public.households(junta_id,address,normalized_address,address_line,unit)
            VALUES(p_junta,address_value||coalesce(' · Unidad '||unit_value,''),address_key,address_value,unit_value)
            ON CONFLICT (junta_id,normalized_address) DO NOTHING RETURNING id INTO home;
          IF home IS NULL THEN
            SELECT h.id INTO STRICT home FROM public.households h WHERE h.junta_id=p_junta AND h.normalized_address=address_key;
          ELSE
            INSERT INTO juntapp_private.import_homes VALUES(batch,home);
            created_homes:=created_homes+1;
          END IF;
        END IF;
        INSERT INTO public.directory_people(junta_id,name,rut,email,phone)
          VALUES(p_junta,name_value,rut_value,mail,phone) RETURNING id INTO person;
        INSERT INTO public.directory_memberships(junta_id,person_id,registration_number,joined_on,source)
          VALUES(p_junta,person,registration,date_value,'import') RETURNING id INTO membership;
        IF home IS NOT NULL THEN
          INSERT INTO public.directory_residences(junta_id,person_id,household_id,source) VALUES(p_junta,person,home,'import');
        END IF;
        INSERT INTO juntapp_private.import_members VALUES(batch,item.line,membership);
      END IF;
    END IF;
    IF cardinality(warnings)>0 THEN warning_count:=warning_count+1; END IF;
    result:=result||jsonb_build_object('row',item.line,'name',name_value,'status',row_status,'errors',errors,'warnings',warnings);
  END LOOP;

  IF p_apply AND error_count>0 THEN
    RAISE EXCEPTION 'Hay conflictos pendientes. Revisa una nueva vista previa.' USING ERRCODE='22023';
  END IF;
  report:=jsonb_build_object('new',inserted,'existing',existing_count,'skipped',skipped,'homes_created',created_homes);
  IF p_apply THEN UPDATE juntapp_private.import_batches SET summary=report WHERE id=batch; END IF;
  RETURN jsonb_build_object('rows',result,'errors',error_count,'warnings',warning_count,'summary',report,'batch',batch);
END
$$;

REVOKE EXECUTE ON FUNCTION public.pilot_import_roster(uuid,text,jsonb,boolean),public.pilot_import_batches(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pilot_import_roster(uuid,text,jsonb,boolean),public.pilot_import_batches(uuid) TO authenticated;


CREATE OR REPLACE FUNCTION public.directory_save_member(p_junta uuid, p_id uuid, p_fields jsonb, p_source text DEFAULT 'manual')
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
  IF member_id IS NOT NULL AND nullif(p_fields->>'joined_on','') IS NULL THEN
    SELECT m.joined_on INTO selected_date FROM public.directory_memberships m WHERE m.id=member_id AND m.junta_id=p_junta;
  END IF;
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
