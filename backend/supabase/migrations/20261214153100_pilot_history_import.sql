ALTER TABLE public.member_dues DROP CONSTRAINT member_dues_payment_source_check;
ALTER TABLE public.member_dues ADD CONSTRAINT member_dues_payment_source_check
  CHECK (payment_source IN ('mercadopago','manual','historical'));
ALTER TABLE public.member_dues ADD CONSTRAINT historical_due_has_no_invented_receipt CHECK (
  payment_source IS DISTINCT FROM 'historical' OR (
    status='paid' AND paid_at IS NULL AND transaction_id IS NULL AND refund_transaction_id IS NULL
    AND payment_batch_id IS NULL AND manual_payment_method IS NULL
    AND mercadopago_payment_id IS NULL AND mercadopago_preference_id IS NULL
  )
);

CREATE TABLE juntapp_private.import_due_rows (
  junta_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  source_line int NOT NULL,
  household_id uuid NOT NULL,
  residents int CHECK (residents>=0),
  PRIMARY KEY(batch_id,source_line),
  FOREIGN KEY (junta_id,batch_id) REFERENCES juntapp_private.import_batches(junta_id,id),
  FOREIGN KEY (junta_id,household_id) REFERENCES public.households(junta_id,id)
);
CREATE TABLE juntapp_private.import_due_marks (
  batch_id uuid NOT NULL,
  source_line integer NOT NULL,
  period date NOT NULL,
  amount integer NOT NULL,
  marked_paid boolean NOT NULL,
  due_id uuid NOT NULL REFERENCES public.member_dues(id),
  effect text NOT NULL CHECK (effect IN ('created','settled','preserved','matched')),
  PRIMARY KEY(batch_id,source_line,period),
  FOREIGN KEY(batch_id,source_line) REFERENCES juntapp_private.import_due_rows(batch_id,source_line)
);
ALTER TABLE juntapp_private.import_due_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE juntapp_private.import_due_marks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.import_due_rows,juntapp_private.import_due_marks FROM PUBLIC,anon,authenticated;

CREATE FUNCTION juntapp_private.normalize_import_address(address text)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
  RETURN public.normalize_member_address(nullif(trim(address),''));
EXCEPTION WHEN raise_exception THEN RETURN NULL;
END
$$;
REVOKE EXECUTE ON FUNCTION juntapp_private.normalize_import_address(text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.pilot_import_dues(p_junta uuid,p_source text,p_rate integer,p_rows jsonb,p_apply boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE
  batch uuid; checksum_value bytea; outcome jsonb; address_counts jsonb; results jsonb:='[]';
  item record; installment record; due public.member_dues%ROWTYPE;
  home uuid; normalized text; paid boolean; covered boolean; affected uuid; effect text;
  roster_count integer; row_paid int; row_unpaid int; unknowns int;
  error_count int:=0; warning_count int:=0; checked int:=0; skipped int:=0;
  paid_count int:=0; paid_future int:=0; unpaid_old int:=0; unpaid_future int:=0; unpaid_current int:=0;
  matches int:=0; settled int:=0; snapshots int:=0;
  errors text[]; warnings text[];
  current_month date:=date_trunc('month',public.current_chile_date())::date;
BEGIN
  IF NOT public.junta_can(p_junta,'finance.manual')
     OR NOT EXISTS (SELECT 1 FROM public.juntas j WHERE j.id=p_junta
       AND j.subscription_plan IN ('juntapp','juntapp_web') AND j.subscription_status='authorized'
       AND (j.billing_mode<>'trial_then_subscription' OR j.trial_ends_at>now())) THEN
    RAISE EXCEPTION 'La importación requiere Tesorería y una suscripción vigente con cuotas' USING ERRCODE='42501';
  END IF;
  IF p_rate IS NULL OR p_rate NOT BETWEEN 500 AND 1000000
     OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 1000
     OR pg_column_size(p_rows)>3000000 OR coalesce(length(trim(p_source)),0) NOT BETWEEN 1 AND 160
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_rows) r WHERE coalesce(r->>'row','') !~ '^[1-9][0-9]{0,5}$')
     OR (SELECT count(DISTINCT r->>'row') FROM jsonb_array_elements(p_rows) r)<>jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'Revisa la tarifa y el rango de filas de la cuadrícula' USING ERRCODE='22023';
  END IF;
  checksum_value:=extensions.digest(convert_to(jsonb_build_array(p_rate,p_rows)::text,'UTF8'),'sha256');
  IF p_apply THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('pilot-dues:'||p_junta,0));
    SELECT b.id,b.summary INTO batch,outcome FROM juntapp_private.import_batches b
      WHERE b.junta_id=p_junta AND b.kind='dues' AND b.checksum=checksum_value;
    IF FOUND THEN
      RETURN jsonb_build_object('rows','[]'::jsonb,'errors',0,'warnings',0,'batch',batch,'summary',outcome,'repeated',true);
    END IF;
    INSERT INTO juntapp_private.import_batches(junta_id,kind,source,checksum,actor)
      VALUES(p_junta,'dues',trim(p_source),checksum_value,auth.uid()) RETURNING id INTO batch;
  END IF;

  SELECT jsonb_object_agg(address_key,quantity) INTO address_counts FROM (
    SELECT address_key,count(*) AS quantity FROM (
      SELECT juntapp_private.normalize_import_address(r->>'address') AS address_key
      FROM jsonb_array_elements(p_rows) r WHERE r->>'skip' IS DISTINCT FROM 'true'
    ) source WHERE address_key IS NOT NULL GROUP BY address_key
  ) counted;
  FOR item IN SELECT (r->>'row')::int AS line,r AS fields,trim(coalesce(r->>'address','')) AS address
    FROM jsonb_array_elements(p_rows) r ORDER BY 1
  LOOP
    errors:=ARRAY[]::text[]; warnings:=ARRAY[]::text[];
    row_paid:=0; row_unpaid:=0; unknowns:=0; home:=NULL; normalized:=NULL;
    IF item.fields->>'skip'='true' THEN
      results:=results||jsonb_build_object('row',item.line,'name',item.address,'status','skip','errors',errors,'warnings',warnings);
      skipped:=skipped+1;
      CONTINUE;
    END IF;
    checked:=checked+1;
    IF length(item.address) BETWEEN 3 AND 225 AND item.address ~ '[[:alnum:]]' THEN
      BEGIN
        normalized:=public.normalize_member_address(item.address);
        SELECT h.id INTO home FROM public.households h WHERE h.junta_id=p_junta AND h.normalized_address=normalized;
      EXCEPTION WHEN raise_exception THEN
        normalized:=NULL;
      END;
    END IF;
    IF home IS NULL THEN errors:=array_append(errors,'El domicilio no coincide con el padrón. Revisa la dirección o importa el padrón primero.'); END IF;
    IF (address_counts->>normalized)::int>1 THEN errors:=array_append(errors,'Domicilio repetido en la cuadrícula.'); END IF;
    IF item.fields->>'residents' IS NOT NULL AND item.fields->>'residents' !~ '^[0-9]{1,6}$' THEN
      errors:=array_append(errors,'Cantidad de habitantes inválida.');
    END IF;

    IF home IS NOT NULL THEN
      IF p_apply THEN
        PERFORM pg_advisory_xact_lock(hashtextextended(p_junta||':'||home,0));
      END IF;
      SELECT count(*) INTO roster_count FROM public.directory_residences r
      WHERE r.junta_id=p_junta AND r.household_id=home AND r.ended_at IS NULL;
      IF item.fields->>'residents' IS NULL THEN
        warnings:=array_append(warnings,'La fuente no indica habitantes.');
      ELSIF item.fields->>'residents'<>roster_count::text THEN
        warnings:=array_append(warnings,'Habitantes en la fuente: '||(item.fields->>'residents')||'. Residentes en el padrón: '||roster_count||'.');
      END IF;
    END IF;
    IF jsonb_typeof(item.fields->'months') IS DISTINCT FROM 'array'
       OR jsonb_array_length(item.fields->'months') NOT BETWEEN 1 AND 36 THEN
      errors:=array_append(errors,'La fila debe contener entre 1 y 36 meses.');
    ELSIF EXISTS (SELECT 1 FROM jsonb_array_elements(item.fields->'months') m
      WHERE coalesce(m->>'period','') !~ '^20[0-9]{2}-(0[1-9]|1[0-2])-01$'
        OR coalesce(jsonb_typeof(m->'paid'),'null') NOT IN ('boolean','null'))
      OR (SELECT count(DISTINCT m->>'period') FROM jsonb_array_elements(item.fields->'months') m)<>jsonb_array_length(item.fields->'months') THEN
      errors:=array_append(errors,'Los períodos deben ser válidos y distintos.');
    ELSE
      SELECT count(*) FILTER(WHERE m->>'paid'='true'),count(*) FILTER(WHERE m->>'paid'='false'),count(*) FILTER(WHERE m->>'paid' IS NULL)
        INTO row_paid,row_unpaid,unknowns FROM jsonb_array_elements(item.fields->'months') m;
      paid_count:=paid_count+row_paid;
      IF unknowns>0 THEN warnings:=array_append(warnings,unknowns||' celdas vacías sin estado. Se omitirán.'); END IF;
      IF (item.fields->>'paid_total' IS NOT NULL AND item.fields->>'paid_total'<>(row_paid::bigint*p_rate)::text)
         OR (item.fields->>'pending_total' IS NOT NULL AND item.fields->>'pending_total'<>(row_unpaid::bigint*p_rate)::text)
         OR (item.fields->>'paid_count' IS NOT NULL AND item.fields->>'paid_count'<>row_paid::text) THEN
        errors:=array_append(errors,'Las mensualidades o la tarifa no cuadran con los totales de la fila.');
      END IF;
      IF p_apply AND cardinality(errors)=0 THEN
        INSERT INTO juntapp_private.import_due_rows VALUES(p_junta,batch,item.line,home,(item.fields->>'residents')::integer);
      END IF;
      FOR installment IN SELECT (m->>'period')::date AS period,(m->>'paid')::boolean AS paid
        FROM jsonb_array_elements(item.fields->'months') m WHERE m->>'paid' IS NOT NULL ORDER BY 1
      LOOP
        paid:=installment.paid;
        IF paid AND installment.period>current_month THEN paid_future:=paid_future+1;
        ELSIF NOT paid AND installment.period<current_month THEN unpaid_old:=unpaid_old+1;
        ELSIF NOT paid AND installment.period=current_month THEN unpaid_current:=unpaid_current+1;
        ELSIF NOT paid THEN unpaid_future:=unpaid_future+1; END IF;
        IF home IS NULL THEN CONTINUE; END IF;

        SELECT d.* INTO due FROM public.member_dues d
          WHERE d.junta_id=p_junta AND d.household_id=home AND d.period=installment.period;
        effect:=CASE WHEN due.id IS NULL THEN 'created' ELSE 'preserved' END;
        IF due.id IS NOT NULL AND due.amount<>p_rate THEN
          errors:=array_append(errors,to_char(installment.period,'YYYY-MM')||': el monto difiere de la cuota en JuntAPP.');
          CONTINUE;
        END IF;
        IF due.status='paid' THEN
          covered:=due.payment_source='historical'
            OR EXISTS (SELECT 1 FROM public.transactions t WHERE t.id=due.transaction_id AND t.junta_id=p_junta)
            OR EXISTS (SELECT 1 FROM public.due_payment_batches b JOIN public.transactions t ON t.id=b.transaction_id
                WHERE b.id=due.payment_batch_id AND b.junta_id=p_junta AND t.junta_id=p_junta AND b.status='approved');
          IF paid AND covered IS DISTINCT FROM true THEN
            errors:=array_append(errors,to_char(installment.period,'YYYY-MM')||': hay una cuota pagada sin respaldo asociado en JuntAPP.');
            CONTINUE;
          ELSIF paid AND due.payment_source IS DISTINCT FROM 'historical' THEN
            matches:=matches+1;
            effect:='matched';
          ELSIF NOT paid THEN
            warnings:=array_append(warnings,to_char(installment.period,'YYYY-MM')||': la fuente figura pendiente pero JuntAPP ya tiene un pago. Se conservará.');
          END IF;
        ELSIF paid THEN
          IF due.status IN ('preference_created','refunded','rejected') OR due.mercadopago_payment_id IS NOT NULL
             OR due.mercadopago_preference_id IS NOT NULL OR due.transaction_id IS NOT NULL OR due.refund_transaction_id IS NOT NULL
             OR due.payment_batch_id IS NOT NULL OR EXISTS (
               SELECT 1 FROM public.due_payment_batches b JOIN public.due_payment_batch_items i ON b.id=i.batch_id
               WHERE b.junta_id=p_junta AND b.household_id=home AND i.period=installment.period
                 AND b.status IN ('pending','preference_created')
             ) THEN
            errors:=array_append(errors,to_char(installment.period,'YYYY-MM')||': existe una operación anterior o abierta. Debe conciliarse antes.');
            CONTINUE;
          END IF;
          settled:=settled+1;
          IF due.id IS NOT NULL THEN effect:='settled'; END IF;
        END IF;
        snapshots:=snapshots+1;
        IF p_apply AND cardinality(errors)=0 THEN
          affected:=due.id;
          IF due.id IS NULL THEN
            INSERT INTO public.member_dues(junta_id,household_id,period,amount,status,payment_source)
              VALUES(p_junta,home,installment.period,p_rate,CASE WHEN paid THEN 'paid' ELSE 'pending' END,
                CASE WHEN paid THEN 'historical' END) RETURNING id INTO affected;
          ELSIF effect='settled' THEN
            UPDATE public.member_dues SET status='paid',payment_source='historical',updated_at=now()
              WHERE id=due.id;
          END IF;
          INSERT INTO juntapp_private.import_due_marks VALUES(batch,item.line,installment.period,p_rate,paid,affected,effect);
        END IF;
      END LOOP;
    END IF;
    IF cardinality(errors)>0 THEN error_count:=error_count+1; END IF;
    IF cardinality(warnings)>0 THEN warning_count:=warning_count+1; END IF;
    IF p_apply AND cardinality(errors)=0 THEN PERFORM public.refresh_household_due_status(home); END IF;
    results:=results||jsonb_build_object('row',item.line,'name',item.address,'status',CASE WHEN cardinality(errors)>0 THEN 'error' ELSE 'new' END,
      'errors',errors,'warnings',warnings);
  END LOOP;

  IF p_apply AND error_count>0 THEN
    RAISE EXCEPTION 'Hay diferencias sin resolver. Revisa una nueva vista previa.' USING ERRCODE='22023';
  END IF;
  outcome:=jsonb_build_object('homes',checked,'skipped',skipped,'paid',paid_count,'source_paid_total',paid_count::bigint*p_rate,
    'future_paid',paid_future,'overdue',unpaid_old,'unpaid_current',unpaid_current,'future_unpaid',unpaid_future,
    'confirmed_existing',matches,'historical_settled',settled,'marks',snapshots,'rate',p_rate);
  IF p_apply THEN UPDATE juntapp_private.import_batches SET summary=outcome WHERE id=batch; END IF;
  RETURN jsonb_build_object('rows',results,'errors',error_count,'warnings',warning_count,'summary',outcome,'batch',batch);
END
$$;
REVOKE EXECUTE ON FUNCTION public.pilot_import_dues(uuid,text,integer,jsonb,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pilot_import_dues(uuid,text,integer,jsonb,boolean) TO authenticated;
