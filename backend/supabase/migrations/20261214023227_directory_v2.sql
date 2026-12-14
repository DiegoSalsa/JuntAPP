ALTER TABLE public.households ADD COLUMN address_line text, ADD COLUMN unit text;
ALTER TABLE public.households ADD UNIQUE (junta_id, id);

CREATE TABLE public.directory_people (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  junta_id uuid NOT NULL REFERENCES public.juntas(id),
  account_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 180),
  rut text CHECK (rut IS NULL OR rut ~ '^[0-9]{6,8}[0-9K]$'),
  email text CHECK (email IS NULL OR length(email) <= 254),
  phone text CHECK (phone IS NULL OR length(phone) <= 40),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (junta_id, id),
  UNIQUE (junta_id, account_id),
  UNIQUE (junta_id, rut)
);

CREATE TABLE public.directory_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  junta_id uuid NOT NULL,
  person_id uuid NOT NULL,
  registration_number text CHECK (registration_number IS NULL OR length(registration_number) <= 50),
  joined_on date NOT NULL,
  ended_at timestamptz,
  exit_reason text CHECK (exit_reason IS NULL OR length(btrim(exit_reason)) BETWEEN 3 AND 500),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('legacy', 'manual', 'import')),
  CHECK ((ended_at IS NULL) = (exit_reason IS NULL)),
  FOREIGN KEY (junta_id, person_id) REFERENCES public.directory_people(junta_id, id)
);
CREATE INDEX directory_memberships_list ON public.directory_memberships (junta_id, joined_on DESC, id);
CREATE UNIQUE INDEX directory_one_active_membership
  ON public.directory_memberships (junta_id, person_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX directory_registration_unique
  ON public.directory_memberships (junta_id, lower(registration_number)) WHERE registration_number IS NOT NULL;

CREATE TABLE public.directory_residences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  junta_id uuid NOT NULL,
  person_id uuid NOT NULL,
  household_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz CHECK (ended_at IS NULL OR ended_at >= started_at),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('legacy', 'manual', 'import')),
  FOREIGN KEY (junta_id, person_id) REFERENCES public.directory_people(junta_id, id),
  FOREIGN KEY (junta_id, household_id) REFERENCES public.households(junta_id, id)
);
CREATE UNIQUE INDEX directory_one_open_residence
  ON public.directory_residences (junta_id, person_id) WHERE ended_at IS NULL;
CREATE INDEX directory_household_history ON public.directory_residences (junta_id, household_id, started_at DESC);

CREATE TABLE public.directory_profile_links (
  profile_id uuid PRIMARY KEY REFERENCES public.profiles(id),
  junta_id uuid NOT NULL,
  person_id uuid NOT NULL,
  UNIQUE (junta_id, person_id),
  FOREIGN KEY (junta_id, person_id) REFERENCES public.directory_people(junta_id, id)
);
CREATE TABLE public.directory_backfill_exceptions (
  profile_id uuid PRIMARY KEY REFERENCES public.profiles(id),
  junta_id uuid NOT NULL REFERENCES public.juntas(id),
  reason text NOT NULL CHECK (reason IN ('household_scope', 'invalid_identity', 'duplicate_identity')),
  detected_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

ALTER TABLE public.directory_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directory_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directory_residences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directory_profile_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directory_backfill_exceptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.directory_people, public.directory_memberships, public.directory_residences,
  public.directory_profile_links, public.directory_backfill_exceptions FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.directory_backfill()
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  legacy record;
  person uuid;
  normalized_rut text;
  problem text;
  imported int := 0;
  rejected int := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(727420, 3);
  FOR legacy IN
    SELECT p.* FROM public.profiles p
    WHERE NOT EXISTS (SELECT 1 FROM public.directory_profile_links l WHERE l.profile_id = p.id)
    ORDER BY p.created_at, p.id
  LOOP
    normalized_rut := nullif(regexp_replace(upper(coalesce(legacy.rut, '')), '[^0-9K]', '', 'g'), '');
    problem := NULL;
    IF NOT EXISTS (SELECT 1 FROM public.households h WHERE (h.junta_id,h.id) = (legacy.junta_id,legacy.household_id)) THEN
      problem := 'household_scope';
    ELSIF length(btrim(legacy.name)) NOT BETWEEN 2 AND 180
        OR (normalized_rut IS NOT NULL AND normalized_rut !~ '^[0-9]{6,8}[0-9K]$') THEN
      problem := 'invalid_identity';
    END IF;

    IF problem IS NULL THEN
      INSERT INTO public.directory_people (junta_id, account_id, name, rut, email, phone, created_at)
      VALUES (legacy.junta_id, legacy.id, trim(legacy.name), normalized_rut,
        nullif(lower(trim(legacy.email)), ''), nullif(left(trim(legacy.phone), 40), ''), legacy.created_at)
      ON CONFLICT DO NOTHING RETURNING id INTO person;
      IF person IS NULL THEN
        problem := 'duplicate_identity';
      ELSE
        INSERT INTO public.directory_profile_links VALUES (legacy.id, legacy.junta_id, person);
        INSERT INTO public.directory_memberships (junta_id, person_id, joined_on, ended_at, exit_reason, source)
        VALUES (legacy.junta_id, person, (legacy.created_at AT TIME ZONE 'America/Santiago')::date,
          CASE WHEN legacy.membership_status <> 'active' THEN coalesce(legacy.inactive_at, legacy.created_at) END,
          CASE WHEN legacy.membership_status <> 'active' THEN CASE WHEN length(trim(legacy.inactive_reason))>=3 THEN left(trim(legacy.inactive_reason),500) ELSE 'Baja histórica' END END,
          'legacy');
        INSERT INTO public.directory_residences (junta_id, person_id, household_id, started_at, source)
        VALUES (legacy.junta_id, person, legacy.household_id, legacy.created_at, 'legacy');
        UPDATE public.directory_backfill_exceptions SET resolved_at = now() WHERE profile_id = legacy.id;
        imported := imported + 1;
      END IF;
    END IF;
    IF problem IS NOT NULL THEN
      INSERT INTO public.directory_backfill_exceptions (profile_id, junta_id, reason)
      VALUES (legacy.id, legacy.junta_id, problem)
      ON CONFLICT (profile_id) DO UPDATE SET reason = excluded.reason, resolved_at = NULL;
      rejected := rejected + 1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('imported', imported, 'exceptions', rejected);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.directory_backfill() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.directory_backfill() TO service_role;
SELECT public.directory_backfill();


-- Auth may apply administrative metadata only after the INSERT. A platform
-- service issues a single-use grant before creating an independent account.
CREATE TABLE juntapp_private.directory_account_provisions (
  email text PRIMARY KEY,
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz NOT NULL
);
REVOKE ALL ON juntapp_private.directory_account_provisions FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.prepare_directory_account(p_email text,p_digest text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF length(trim(p_email)) NOT BETWEEN 3 AND 254 OR p_email IS NULL THEN
    RAISE EXCEPTION 'Correo inválido' USING ERRCODE='22023';
  END IF;
  INSERT INTO juntapp_private.directory_account_provisions(email,digest,expires_at)
  VALUES(lower(trim(p_email)),p_digest,now()+interval '10 minutes')
  ON CONFLICT (email) DO UPDATE SET digest=excluded.digest,expires_at=excluded.expires_at;
END
$$;
REVOKE EXECUTE ON FUNCTION public.prepare_directory_account(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prepare_directory_account(text,text) TO service_role;

CREATE FUNCTION juntapp_private.consume_directory_account_provision()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE code text := NEW.raw_user_meta_data->>'juntapp_provision_code';
BEGIN
  IF code IS NOT NULL THEN
    NEW.raw_user_meta_data := NEW.raw_user_meta_data - 'juntapp_provision_code';
  END IF;
  IF TG_OP='UPDATE' THEN RETURN NEW; END IF;

  NEW.raw_app_meta_data := coalesce(NEW.raw_app_meta_data,'{}'::jsonb) - 'juntapp_account_only';
  IF code IS NULL THEN RETURN NEW; END IF;
  IF code !~ '^[A-Za-z0-9_-]{43}$' THEN RETURN NEW; END IF;
  DELETE FROM juntapp_private.directory_account_provisions p
    WHERE p.email=lower(trim(NEW.email)) AND p.expires_at>now()
      AND p.digest=encode(extensions.digest(code,'sha256'),'hex');
  IF FOUND THEN
    NEW.raw_app_meta_data := NEW.raw_app_meta_data || '{"juntapp_account_only":true}'::jsonb;
  END IF;
  RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION juntapp_private.consume_directory_account_provision() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER consume_directory_account_provision
BEFORE INSERT OR UPDATE OF raw_user_meta_data ON auth.users FOR EACH ROW
EXECUTE FUNCTION juntapp_private.consume_directory_account_provision();

CREATE OR REPLACE TRIGGER on_auth_user_created
AFTER INSERT ON auth.users FOR EACH ROW
WHEN ((NEW.raw_app_meta_data->>'juntapp_account_only') IS DISTINCT FROM 'true')
EXECUTE FUNCTION public.handle_new_user();
