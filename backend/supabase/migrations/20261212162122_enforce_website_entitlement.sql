ALTER POLICY "Owners manage their website" ON public.website_pages
  USING (
    junta_id = (SELECT public.current_junta_id())
    AND (SELECT public.current_user_role()) = 'dirigente'
    AND EXISTS (
      SELECT 1 FROM public.juntas j
      WHERE j.id = website_pages.junta_id
        AND j.subscription_plan IN ('web', 'juntapp_web')
        AND j.subscription_status = 'authorized'
        AND (j.billing_mode <> 'trial_then_subscription' OR j.trial_ends_at > now())
    )
  )
  WITH CHECK (
    junta_id = (SELECT public.current_junta_id())
    AND (SELECT public.current_user_role()) = 'dirigente'
    AND EXISTS (
      SELECT 1 FROM public.juntas j
      WHERE j.id = website_pages.junta_id
        AND j.subscription_plan IN ('web', 'juntapp_web')
        AND j.subscription_status = 'authorized'
        AND (j.billing_mode <> 'trial_then_subscription' OR j.trial_ends_at > now())
    )
  );

CREATE OR REPLACE FUNCTION public.get_public_website(p_slug text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'name', j.name, 'template', w.template, 'content', w.content,
    'theme', w.theme, 'logo_url', w.logo_url,
    'hero_image_url', w.hero_image_url, 'gallery', w.gallery
  )
  FROM public.juntas j
  JOIN public.website_pages w ON w.junta_id = j.id
  WHERE j.slug = p_slug
    AND w.published
    AND j.subscription_plan IN ('web', 'juntapp_web')
    AND j.subscription_status = 'authorized'
    AND (j.billing_mode <> 'trial_then_subscription' OR j.trial_ends_at > now());
$$;

CREATE OR REPLACE FUNCTION public.list_public_websites()
RETURNS TABLE (slug text, name text, content jsonb, updated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT j.slug, j.name, w.content, w.updated_at
  FROM public.juntas j
  JOIN public.website_pages w ON w.junta_id = j.id
  WHERE w.published
    AND j.subscription_plan IN ('web', 'juntapp_web')
    AND j.subscription_status = 'authorized'
    AND (j.billing_mode <> 'trial_then_subscription' OR j.trial_ends_at > now());
$$;
