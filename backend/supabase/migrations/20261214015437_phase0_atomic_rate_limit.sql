ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
CREATE INDEX rate_limit_buckets_expiry_idx ON public.rate_limit_buckets (expires_at);

CREATE OR REPLACE FUNCTION public.consume_rate_limit(p_key text, p_limit integer, p_window_seconds integer)
RETURNS TABLE(allowed boolean, remaining integer, reset_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  requested_at timestamptz := clock_timestamp();
  current_hits integer;
  current_expiry timestamptz;
BEGIN
  IF p_key IS NULL OR p_key = '' OR p_limit IS NULL OR p_limit < 1
      OR p_window_seconds IS NULL OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'Invalid rate limit configuration' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.rate_limit_buckets AS bucket (bucket_key, window_started, hits, expires_at)
  VALUES (p_key, requested_at, 1, requested_at + make_interval(secs => p_window_seconds))
  ON CONFLICT (bucket_key) DO UPDATE
  SET hits = CASE WHEN bucket.expires_at <= excluded.window_started THEN 1 ELSE bucket.hits + 1 END,
      window_started = CASE WHEN bucket.expires_at <= excluded.window_started THEN excluded.window_started ELSE bucket.window_started END,
      expires_at = CASE WHEN bucket.expires_at <= excluded.window_started THEN excluded.expires_at ELSE bucket.expires_at END
  WHERE bucket.expires_at <= excluded.window_started OR bucket.hits < p_limit
  RETURNING bucket.hits, bucket.expires_at INTO current_hits, current_expiry;

  IF NOT FOUND THEN
    SELECT bucket.expires_at INTO current_expiry
    FROM public.rate_limit_buckets AS bucket WHERE bucket.bucket_key = p_key;
    RETURN QUERY SELECT false, 0, current_expiry;
    RETURN;
  END IF;

  -- Limit cleanup to new windows. Skip active locks taken by other requests.
  IF current_hits = 1 THEN
    WITH expired AS (
      SELECT bucket_key FROM public.rate_limit_buckets
      WHERE expires_at <= requested_at AND bucket_key <> p_key
      ORDER BY expires_at LIMIT 50 FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.rate_limit_buckets AS bucket USING expired
    WHERE bucket.bucket_key = expired.bucket_key;
  END IF;

  RETURN QUERY SELECT true, p_limit - current_hits, current_expiry;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_rate_limit(text, integer, integer) TO service_role;
