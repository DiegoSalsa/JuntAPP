-- Original optional fields are source annotations. They do not create birth
-- dates, identity assertions, or legally valid signatures.
CREATE TABLE juntapp_private.roster_source_annotations (
  batch_id uuid NOT NULL REFERENCES juntapp_private.import_batches(id),
  source_line integer NOT NULL CHECK (source_line>0),
  fields jsonb NOT NULL,
  PRIMARY KEY (batch_id,source_line)
);
ALTER TABLE juntapp_private.roster_source_annotations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON juntapp_private.roster_source_annotations FROM PUBLIC,anon,authenticated,service_role;

ALTER FUNCTION public.pilot_import_roster(uuid,text,jsonb,boolean) SET SCHEMA juntapp_private;
REVOKE ALL ON FUNCTION juntapp_private.pilot_import_roster(uuid,text,jsonb,boolean)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.pilot_import_roster(p_junta uuid,p_source text,p_rows jsonb,p_apply boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE report jsonb;
DECLARE annotation_count int;
BEGIN
  IF NOT public.junta_can(p_junta,'roster.write') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR pg_column_size(p_rows)>2000000 THEN
    RAISE EXCEPTION 'La planilla supera el límite de datos' USING ERRCODE='22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rows) item WHERE item ? 'source_fields'
    AND (jsonb_typeof(item->'source_fields') IS DISTINCT FROM 'object'
      OR EXISTS (SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(item->'source_fields')='object'
        THEN item->'source_fields' ELSE '{}'::jsonb END) e WHERE e.key NOT IN ('edad','edad_actualizada','estado_civil','ocupacion','registro_firma')
        OR jsonb_typeof(e.value)<>'string' OR length(e.value #>> '{}')>180))
  ) THEN RAISE EXCEPTION 'Los campos opcionales de origen no son válidos' USING ERRCODE='22023'; END IF;

  report:=juntapp_private.pilot_import_roster(p_junta,p_source,p_rows,p_apply);
  IF coalesce((report->>'repeated')::boolean,false) THEN RETURN report; END IF;
  SELECT count(*) INTO annotation_count FROM jsonb_array_elements(p_rows) item
  WHERE item->>'skip' IS DISTINCT FROM 'true' AND item->'source_fields'<>'{}'::jsonb;
  IF p_apply AND annotation_count>0 THEN
    INSERT INTO juntapp_private.roster_source_annotations(batch_id,source_line,fields)
    SELECT (report->>'batch')::uuid,(item->>'row')::int,item->'source_fields'
    FROM jsonb_array_elements(p_rows) item WHERE item->>'skip' IS DISTINCT FROM 'true' AND item->'source_fields'<>'{}'::jsonb;
    UPDATE juntapp_private.import_batches SET summary=summary||jsonb_build_object('source_annotations',annotation_count)
    WHERE id=(report->>'batch')::uuid;
  END IF;
  IF annotation_count>0 THEN
    report:=jsonb_set(report,'{summary,source_annotations}',to_jsonb(annotation_count));
  END IF;
  RETURN report;
END
$$;
REVOKE ALL ON FUNCTION public.pilot_import_roster(uuid,text,jsonb,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.pilot_import_roster(uuid,text,jsonb,boolean) TO authenticated;
