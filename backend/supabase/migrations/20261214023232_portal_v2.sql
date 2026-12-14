CREATE FUNCTION public.portal_entitled(p_junta uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT EXISTS(SELECT 1 FROM public.juntas
    WHERE id=p_junta AND subscription_plan IN ('web','juntapp_web') AND subscription_status='authorized'
      AND (billing_mode<>'trial_then_subscription' OR trial_ends_at>now()))
$$;
REVOKE EXECUTE ON FUNCTION public.portal_entitled(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_entitled(uuid) TO authenticated;

ALTER POLICY "Owners manage their website" ON public.website_pages
  USING (public.junta_can(junta_id,'portal.edit') AND public.portal_entitled(junta_id))
  WITH CHECK (public.junta_can(junta_id,'portal.edit') AND public.portal_entitled(junta_id));

CREATE FUNCTION juntapp_private.guard_publication()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE publishing boolean;
DECLARE scope uuid;
BEGIN
  IF current_user NOT IN ('anon','authenticated') THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF TG_OP='DELETE' THEN scope:=OLD.junta_id; publishing:=OLD.published;
  ELSIF TG_OP='INSERT' THEN scope:=NEW.junta_id; publishing:=NEW.published;
  ELSE
    IF OLD.junta_id<>NEW.junta_id THEN RAISE EXCEPTION 'La junta no puede cambiar' USING ERRCODE='42501'; END IF;
    scope:=NEW.junta_id;
    publishing:=(NEW.published,NEW.template,NEW.theme,NEW.content,NEW.logo_url,NEW.hero_image_url,NEW.gallery)
        IS DISTINCT FROM (OLD.published,OLD.template,OLD.theme,OLD.content,OLD.logo_url,OLD.hero_image_url,OLD.gallery);
  END IF;
  IF publishing AND NOT public.junta_can(scope,'portal.publish') THEN
    RAISE EXCEPTION 'Se requiere autorización para publicar' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END
$$;
CREATE TRIGGER require_portal_publisher BEFORE INSERT OR UPDATE OR DELETE ON public.website_pages
FOR EACH ROW EXECUTE FUNCTION juntapp_private.guard_publication();

CREATE TABLE public.portal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  junta_id uuid NOT NULL REFERENCES public.juntas(id),
  kind text NOT NULL CHECK (kind IN ('activity','benefit','board','transparency')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 2 AND 160),
  body text NOT NULL DEFAULT '' CHECK (length(body)<=3000),
  event_on date,
  document_path text CHECK (document_path IS NULL OR
    (kind='transparency' AND document_path ~ ('^'||junta_id::text||'/[0-9a-f-]{36}[.]pdf$'))),
  published boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_entries_scope ON public.portal_entries(junta_id,published,kind,created_at DESC);
ALTER TABLE public.portal_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_entries FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.portal_entries TO authenticated;
CREATE POLICY portal_entries_manage ON public.portal_entries FOR ALL TO authenticated
  USING (public.junta_can(junta_id,'portal.edit') AND public.portal_entitled(junta_id)
    AND (NOT published OR public.junta_can(junta_id,'portal.publish')))
  WITH CHECK (public.junta_can(junta_id,'portal.edit') AND public.portal_entitled(junta_id)
    AND (NOT published OR public.junta_can(junta_id,'portal.publish')));
CREATE POLICY portal_entries_list ON public.portal_entries FOR SELECT TO authenticated
  USING (public.junta_can(junta_id,'portal.edit') AND public.portal_entitled(junta_id));

UPDATE storage.buckets SET public=false WHERE id='website-media';
DROP POLICY IF EXISTS "Website media public read" ON storage.objects;
CREATE POLICY website_media_v2_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='website-media' AND public.junta_can(CASE WHEN (storage.foldername(name))[1] ~ '^[a-f0-9-]{36}$'
    THEN (storage.foldername(name))[1]::uuid END,'portal.edit'));
ALTER POLICY "Dirigentes upload website media" ON storage.objects
  WITH CHECK (bucket_id='website-media' AND public.junta_can(CASE WHEN (storage.foldername(name))[1] ~ '^[a-f0-9-]{36}$'
    THEN (storage.foldername(name))[1]::uuid END,'portal.edit'));
ALTER POLICY "Dirigentes update website media" ON storage.objects
  USING (bucket_id='website-media' AND public.junta_can(CASE WHEN (storage.foldername(name))[1] ~ '^[a-f0-9-]{36}$'
    THEN (storage.foldername(name))[1]::uuid END,'portal.publish'))
  WITH CHECK (bucket_id='website-media' AND public.junta_can(CASE WHEN (storage.foldername(name))[1] ~ '^[a-f0-9-]{36}$'
    THEN (storage.foldername(name))[1]::uuid END,'portal.publish'));
ALTER POLICY "Dirigentes delete website media" ON storage.objects
  USING (bucket_id='website-media' AND public.junta_can(CASE WHEN (storage.foldername(name))[1] ~ '^[a-f0-9-]{36}$'
    THEN (storage.foldername(name))[1]::uuid END,'portal.publish'));

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('portal-docs','portal-docs',false,8388608,ARRAY['application/pdf']) ON CONFLICT DO NOTHING;
CREATE POLICY portal_docs_editor_read ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id='portal-docs' AND public.junta_can(CASE WHEN (storage.foldername(name))[1] ~ '^[a-f0-9-]{36}$'
    THEN (storage.foldername(name))[1]::uuid END,'portal.edit'));
CREATE POLICY portal_docs_editor_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id='portal-docs' AND public.junta_can(CASE WHEN (storage.foldername(name))[1] ~ '^[a-f0-9-]{36}$'
    THEN (storage.foldername(name))[1]::uuid END,'portal.edit'));

CREATE FUNCTION public.portal_public_entries(p_slug text)
RETURNS TABLE(id uuid,kind text,title text,body text,event_on date,has_file boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT e.id,e.kind,e.title,e.body,e.event_on,e.document_path IS NOT NULL
  FROM public.portal_entries e JOIN public.juntas j ON j.id=e.junta_id
  JOIN public.website_pages w ON w.junta_id=j.id
  WHERE j.slug=p_slug AND e.published AND w.published AND public.portal_entitled(j.id)
  ORDER BY e.event_on NULLS LAST,e.created_at DESC LIMIT 80
$$;
CREATE FUNCTION public.portal_public_document(p_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT e.document_path FROM public.portal_entries e JOIN public.website_pages w ON w.junta_id=e.junta_id
  WHERE e.id=p_id AND e.kind='transparency' AND e.published AND w.published AND public.portal_entitled(e.junta_id)
$$;
CREATE FUNCTION public.portal_public_media(p_junta uuid,p_file text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT p_file ~ '^[a-zA-Z0-9_.-]+$' AND EXISTS (
    SELECT 1 FROM public.website_pages w
    CROSS JOIN LATERAL (
      SELECT w.logo_url AS url UNION ALL SELECT w.hero_image_url
      UNION ALL SELECT jsonb_array_elements_text(w.gallery)
      UNION ALL SELECT value->>'image' FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(w.content->'newsItems')='array' THEN w.content->'newsItems' ELSE '[]'::jsonb END)
    ) refs
    WHERE w.junta_id=p_junta AND w.published AND public.portal_entitled(p_junta)
      AND (refs.url = '/api/portal/media/'||p_junta||'/'||p_file
        OR right(refs.url,length('/storage/v1/object/public/website-media/'||p_junta||'/'||p_file)) =
          '/storage/v1/object/public/website-media/'||p_junta||'/'||p_file)
  )
$$;
REVOKE EXECUTE ON FUNCTION public.portal_public_entries(text),public.portal_public_document(uuid),public.portal_public_media(uuid,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.portal_public_entries(text),public.portal_public_document(uuid),public.portal_public_media(uuid,text)
  TO anon,authenticated;
