\set ON_ERROR_STOP on
DO $$
DECLARE
  before_count integer;
  snapshot_1 jsonb;
  snapshot_2 jsonb;
  expected integer;
BEGIN
  SELECT count(*) INTO expected FROM public.profiles;
  IF expected = 0 THEN RAISE EXCEPTION 'La prueba requiere perfiles del esquema 1.x'; END IF;
  SELECT count(*) INTO before_count FROM public.directory_profile_links;
  IF before_count <> expected THEN RAISE EXCEPTION 'La migración no conservó la correspondencia de todos los perfiles'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.profiles p
    JOIN public.directory_profile_links l ON l.profile_id=p.id
    LEFT JOIN public.directory_people v ON (v.junta_id,v.id)=(p.junta_id,l.person_id)
    LEFT JOIN public.directory_memberships m ON (m.junta_id,m.person_id)=(p.junta_id,l.person_id)
    LEFT JOIN public.directory_residences r ON (r.junta_id,r.person_id)=(p.junta_id,l.person_id)
    WHERE v.account_id IS DISTINCT FROM p.id OR (m.ended_at IS NULL) IS DISTINCT FROM (p.membership_status='active')
      OR r.household_id IS DISTINCT FROM p.household_id
  ) THEN RAISE EXCEPTION 'La residencia, cuenta o afiliación histórica cambió'; END IF;
  SELECT jsonb_agg(to_jsonb(l) ORDER BY l.profile_id) INTO snapshot_1 FROM public.directory_profile_links l;
  PERFORM public.directory_backfill();
  PERFORM public.directory_backfill();
  SELECT jsonb_agg(to_jsonb(l) ORDER BY l.profile_id) INTO snapshot_2 FROM public.directory_profile_links l;
  IF snapshot_1 IS DISTINCT FROM snapshot_2 THEN RAISE EXCEPTION 'El backfill modificó correspondencias migradas'; END IF;
  IF EXISTS (SELECT 1 FROM public.directory_backfill_exceptions WHERE resolved_at IS NULL) THEN
    RAISE EXCEPTION 'El conjunto de prueba válido tiene excepciones inesperadas';
  END IF;
END
$$;
SELECT 'JUNTAPP_V2_BACKFILL=PASSED old_profiles=true runs=2 financial_snapshot_preserved' AS result;
