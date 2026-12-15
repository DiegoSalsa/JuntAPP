-- Affiliation and current residence come from the directory. Auth credentials
-- and mandates retain their own lifecycles.
ALTER TABLE public.profiles ALTER COLUMN household_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.assign_profile_household_from_address()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE person uuid;
BEGIN
  IF TG_OP='UPDATE' THEN
    SELECT person_id INTO person FROM public.directory_profile_links
    WHERE profile_id=OLD.id AND junta_id=OLD.junta_id;
    IF FOUND THEN
      IF NEW.junta_id IS DISTINCT FROM OLD.junta_id THEN
        RAISE EXCEPTION 'No se puede trasladar un perfil vinculado a otra junta' USING ERRCODE='42501';
      END IF;
      SELECT h.id,h.address INTO NEW.household_id,NEW.address
      FROM public.directory_residences r JOIN public.households h ON (h.junta_id,h.id)=(r.junta_id,r.household_id)
      WHERE r.junta_id=OLD.junta_id AND r.person_id=person AND r.ended_at IS NULL;
      NEW.address:=coalesce(NEW.address,'');
      RETURN NEW;
    END IF;
  END IF;
  IF NEW.junta_id IS NULL OR length(trim(coalesce(NEW.address,'')))<3 THEN
    RAISE EXCEPTION 'La junta y dirección del socio son obligatorias';
  END IF;
  NEW.address:=trim(NEW.address);
  INSERT INTO public.households(junta_id,address,normalized_address)
    VALUES(NEW.junta_id,NEW.address,public.normalize_member_address(NEW.address))
    ON CONFLICT(junta_id,normalized_address) DO UPDATE SET updated_at=now() RETURNING id INTO NEW.household_id;
  RETURN NEW;
END
$$;

CREATE FUNCTION juntapp_private.project_directory_profile(p_person uuid,p_junta uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
  WITH desired AS (
    SELECT l.profile_id, d.name, d.phone, h.id AS house, coalesce(h.address,'') AS address,
      CASE WHEN m.ended_at IS NULL THEN 'active' ELSE 'inactive' END AS membership_status,
      m.ended_at, m.exit_reason,
      CASE WHEN EXISTS (SELECT 1 FROM public.member_dues b WHERE b.junta_id=d.junta_id AND b.household_id=h.id
        AND b.period=date_trunc('month',public.current_chile_date())::date AND b.status='paid')
      THEN 'al_dia' ELSE 'pendiente' END AS cuota_status
    FROM public.directory_people d
    JOIN public.directory_profile_links l ON (l.junta_id,l.person_id)=(d.junta_id,d.id)
    JOIN LATERAL (
      SELECT m.ended_at,m.exit_reason FROM public.directory_memberships m
      WHERE (m.junta_id,m.person_id)=(d.junta_id,d.id)
      ORDER BY m.ended_at DESC NULLS FIRST,m.id DESC LIMIT 1
    ) m ON true
    LEFT JOIN public.directory_residences r ON (r.junta_id,r.person_id)=(d.junta_id,d.id) AND r.ended_at IS NULL
    LEFT JOIN public.households h ON (h.junta_id,h.id)=(r.junta_id,r.household_id)
    WHERE (d.id,d.junta_id)=(p_person,p_junta)
  )
  UPDATE public.profiles p SET name=x.name,phone=x.phone,household_id=x.house,address=x.address,
    membership_status=x.membership_status,inactive_at=x.ended_at,inactive_reason=x.exit_reason,cuota_status=x.cuota_status
  FROM desired x WHERE p.id=x.profile_id AND p.junta_id=p_junta
    AND (p.name,p.phone,p.household_id,p.address,p.membership_status,p.inactive_at,p.inactive_reason,p.cuota_status)
      IS DISTINCT FROM (x.name,x.phone,x.house,x.address,x.membership_status,x.ended_at,x.exit_reason,x.cuota_status)
$$;

CREATE FUNCTION juntapp_private.sync_directory_to_profile()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF TG_TABLE_NAME='directory_people' THEN
    PERFORM juntapp_private.project_directory_profile(NEW.id,NEW.junta_id);
  ELSE
    PERFORM juntapp_private.project_directory_profile(NEW.person_id,NEW.junta_id);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER project_membership AFTER INSERT OR UPDATE OF ended_at,exit_reason ON public.directory_memberships
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.sync_directory_to_profile();
CREATE TRIGGER project_residence AFTER INSERT OR UPDATE OF ended_at,household_id ON public.directory_residences
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.sync_directory_to_profile();
CREATE TRIGGER project_person AFTER UPDATE OF name,phone ON public.directory_people
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.phone IS DISTINCT FROM NEW.phone)
  EXECUTE FUNCTION juntapp_private.sync_directory_to_profile();

CREATE FUNCTION juntapp_private.sync_household_directory_profiles()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM juntapp_private.project_directory_profile(r.person_id,r.junta_id)
  FROM public.directory_residences r JOIN public.directory_profile_links l
    ON (l.junta_id,l.person_id)=(r.junta_id,r.person_id)
  WHERE r.junta_id=NEW.junta_id AND r.household_id=NEW.id AND r.ended_at IS NULL;
  RETURN NEW;
END
$$;
CREATE TRIGGER project_household_address AFTER UPDATE OF address ON public.households
  FOR EACH ROW WHEN (OLD.address IS DISTINCT FROM NEW.address)
  EXECUTE FUNCTION juntapp_private.sync_household_directory_profiles();

-- Legacy self-service phone and lifecycle writes enter the same directory.
CREATE FUNCTION juntapp_private.adapt_legacy_profile()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE person uuid;
DECLARE ended timestamptz;
BEGIN
  IF pg_trigger_depth()>1 THEN RETURN NEW; END IF;
  SELECT person_id INTO person FROM public.directory_profile_links WHERE profile_id=NEW.id AND junta_id=NEW.junta_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.phone IS DISTINCT FROM OLD.phone THEN
    UPDATE public.directory_people SET phone=nullif(btrim(NEW.phone),'') WHERE id=person AND junta_id=NEW.junta_id;
  END IF;
  IF NEW.membership_status IS DISTINCT FROM OLD.membership_status THEN
    IF NEW.membership_status='inactive' THEN
      UPDATE public.directory_memberships SET ended_at=coalesce(NEW.inactive_at,now()),
        exit_reason=CASE WHEN length(btrim(NEW.inactive_reason))>=3 THEN left(btrim(NEW.inactive_reason),500) ELSE 'Baja administrativa' END
      WHERE junta_id=NEW.junta_id AND person_id=person AND ended_at IS NULL;
    ELSE
      -- Existing signed legacy membership changes get a fresh affiliation.
      SELECT max(ended_at) INTO ended FROM public.directory_memberships WHERE junta_id=NEW.junta_id AND person_id=person;
      INSERT INTO public.directory_memberships(junta_id,person_id,joined_on,source)
      VALUES(NEW.junta_id,person,greatest(public.current_chile_date(),timezone('America/Santiago',ended)::date),'legacy')
      ON CONFLICT (junta_id,person_id) WHERE ended_at IS NULL DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER adapt_legacy_profile AFTER UPDATE OF phone,membership_status ON public.profiles
  FOR EACH ROW WHEN (OLD.phone IS DISTINCT FROM NEW.phone OR OLD.membership_status IS DISTINCT FROM NEW.membership_status)
  EXECUTE FUNCTION juntapp_private.adapt_legacy_profile();

CREATE FUNCTION juntapp_private.bootstrap_profile_directory()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE person uuid;
DECLARE normalized text:=nullif(regexp_replace(upper(coalesce(NEW.rut,'')),'[^0-9K]','','g'),'');
BEGIN
  IF length(btrim(NEW.name)) NOT BETWEEN 2 AND 180 OR (normalized IS NOT NULL AND normalized !~ '^[0-9]{6,8}[0-9K]$') THEN
    INSERT INTO public.directory_backfill_exceptions(profile_id,junta_id,reason) VALUES(NEW.id,NEW.junta_id,'invalid_identity');
    RETURN NEW;
  END IF;
  INSERT INTO public.directory_people(junta_id,account_id,name,rut,email,phone,created_at)
    VALUES(NEW.junta_id,NEW.id,btrim(NEW.name),normalized,nullif(lower(btrim(NEW.email)),''),nullif(left(btrim(NEW.phone),40),''),NEW.created_at)
    ON CONFLICT DO NOTHING RETURNING id INTO person;
  IF NOT FOUND THEN
    INSERT INTO public.directory_backfill_exceptions(profile_id,junta_id,reason) VALUES(NEW.id,NEW.junta_id,'duplicate_identity');
    RETURN NEW;
  END IF;
  INSERT INTO public.directory_residences(junta_id,person_id,household_id,started_at,source)
    VALUES(NEW.junta_id,person,NEW.household_id,NEW.created_at,'legacy');
  INSERT INTO public.directory_memberships(junta_id,person_id,joined_on,ended_at,exit_reason,source)
    VALUES(NEW.junta_id,person,timezone('America/Santiago',NEW.created_at)::date,
      CASE WHEN NEW.membership_status='inactive' THEN coalesce(NEW.inactive_at,NEW.created_at) END,
      CASE WHEN NEW.membership_status='inactive' THEN coalesce(nullif(left(btrim(NEW.inactive_reason),500),''),'Baja administrativa') END,'legacy');
  INSERT INTO public.directory_profile_links(profile_id,junta_id,person_id) VALUES(NEW.id,NEW.junta_id,person);
  RETURN NEW;
END
$$;
CREATE TRIGGER provision_profile_directory AFTER INSERT ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.bootstrap_profile_directory();

-- Affiliation projection can neither revoke nor recreate an administrative mandate.
DROP TRIGGER mirror_legacy_mandate ON public.profiles;
CREATE TRIGGER mirror_legacy_mandate AFTER INSERT OR UPDATE OF role,board_position,junta_id ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.mirror_legacy_mandate();

CREATE OR REPLACE FUNCTION public.deactivate_legacy_member(p_junta uuid,p_account uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE membership uuid;
DECLARE result text;
BEGIN
  IF NOT public.junta_can(p_junta,'roster.write') OR p_account=auth.uid() THEN
    RAISE EXCEPTION 'No tienes autorización para dar de baja esa cuenta' USING ERRCODE='42501';
  END IF;
  SELECT m.id,d.name INTO membership,result FROM public.directory_memberships m
    JOIN public.directory_people d ON (d.junta_id,d.id)=(m.junta_id,m.person_id)
  WHERE d.junta_id=p_junta AND d.account_id=p_account AND m.ended_at IS NULL;
  IF FOUND THEN
    PERFORM public.directory_end_membership(p_junta,membership,'Baja solicitada por la directiva');
    RETURN result;
  END IF;
  -- Quarantined legacy identity without a directory match.
  UPDATE public.profiles p SET membership_status='inactive',inactive_at=now(),inactive_reason='Baja solicitada por la directiva'
    WHERE p.junta_id=p_junta AND p.id=p_account AND p.membership_status='active'
      AND NOT EXISTS(SELECT 1 FROM public.directory_profile_links l WHERE l.profile_id=p.id)
    RETURNING name INTO result;
  IF NOT FOUND THEN RAISE EXCEPTION 'Socio activo no encontrado en la junta' USING ERRCODE='P0002'; END IF;
  RETURN result;
END
$$;

REVOKE ALL ON FUNCTION juntapp_private.project_directory_profile(uuid,uuid),juntapp_private.sync_directory_to_profile(),
  juntapp_private.sync_household_directory_profiles(),juntapp_private.adapt_legacy_profile(),juntapp_private.bootstrap_profile_directory()
  FROM PUBLIC,anon,authenticated,service_role;

SELECT juntapp_private.project_directory_profile(person_id,junta_id) FROM public.directory_profile_links;
