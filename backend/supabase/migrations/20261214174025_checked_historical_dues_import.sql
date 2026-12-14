ALTER FUNCTION public.pilot_import_dues(uuid,text,integer,jsonb,boolean) SET SCHEMA juntapp_private;
REVOKE ALL ON FUNCTION juntapp_private.pilot_import_dues(uuid,text,integer,jsonb,boolean)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.pilot_import_dues(
  p_junta uuid,p_source text,p_rate integer,p_rows jsonb,p_apply boolean DEFAULT false,p_review text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  home uuid;
  snapshot jsonb;
  report jsonb;
  review text;
  input_hash bytea;
  previous record;
BEGIN
  IF NOT public.junta_can(p_junta,'finance.manual') THEN
    RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501';
  END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR pg_column_size(p_rows)>3000000
     OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Revisa el rango de filas de la cuadrícula' USING ERRCODE='22023';
  END IF;
  IF p_apply THEN
    IF p_review IS NULL THEN RAISE EXCEPTION 'Primero genera una vista previa de las cuotas' USING ERRCODE='22023'; END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('pilot-dues:'||p_junta,0));
    input_hash:=extensions.digest(convert_to(jsonb_build_array(p_rate,p_rows)::text,'UTF8'),'sha256');
    SELECT id,summary INTO previous FROM juntapp_private.import_batches
      WHERE junta_id=p_junta AND kind='dues' AND checksum=input_hash;
    IF FOUND THEN
      RETURN jsonb_build_object('rows','[]'::jsonb,'errors',0,'warnings',0,'batch',previous.id,'summary',previous.summary,'repeated',true);
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('dues-rate:'||p_junta,0));
    FOR home IN
      SELECT DISTINCT h.id FROM public.households h JOIN jsonb_array_elements(p_rows) row
        ON h.normalized_address=juntapp_private.normalize_import_address(row->>'address')
      WHERE h.junta_id=p_junta AND row->>'skip' IS DISTINCT FROM 'true' ORDER BY h.id
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended(p_junta||':'||home,0));
      PERFORM 1 FROM public.households WHERE id=home AND junta_id=p_junta FOR UPDATE;
    END LOOP;
    IF NOT public.junta_can(p_junta,'finance.manual') THEN
      RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501';
    END IF;
  END IF;

  report:=juntapp_private.pilot_import_dues(p_junta,p_source,p_rate,p_rows,false);
  SELECT jsonb_agg(jsonb_build_array(h.id,h.normalized_address,entry->>'period',d.id,d.status,d.amount,d.payment_source,
      d.transaction_id,d.refund_transaction_id,d.payment_batch_id,d.mercadopago_payment_id,d.mercadopago_preference_id)
    ORDER BY h.id,entry->>'period')
  INTO snapshot
  FROM jsonb_array_elements(p_rows) row
  JOIN public.households h ON h.junta_id=p_junta AND h.normalized_address=juntapp_private.normalize_import_address(row->>'address')
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(row->'months')='array' THEN row->'months' ELSE '[]'::jsonb END) entry
  LEFT JOIN public.member_dues d ON d.junta_id=p_junta AND d.household_id=h.id AND d.period::text=entry->>'period'
  WHERE row->>'skip' IS DISTINCT FROM 'true' AND entry->>'paid' IS NOT NULL;
  review:=encode(extensions.digest(convert_to(jsonb_build_array(p_junta,p_rate,p_rows,report,snapshot)::text,'UTF8'),'sha256'),'hex');
  IF NOT p_apply THEN RETURN report||jsonb_build_object('review',review); END IF;
  IF p_review IS DISTINCT FROM review THEN
    RAISE EXCEPTION 'Se detectaron cambios desde la vista previa. Revísala nuevamente antes de confirmar.' USING ERRCODE='22023';
  END IF;
  RETURN juntapp_private.pilot_import_dues(p_junta,p_source,p_rate,p_rows,true);
END
$$;

REVOKE ALL ON FUNCTION public.pilot_import_dues(uuid,text,integer,jsonb,boolean,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pilot_import_dues(uuid,text,integer,jsonb,boolean,text) TO authenticated;
