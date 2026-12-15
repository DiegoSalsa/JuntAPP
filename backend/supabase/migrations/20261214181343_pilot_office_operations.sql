ALTER TABLE public.transactions ADD CONSTRAINT transactions_junta_identity UNIQUE(junta_id,id);

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('office-private','office-private',false,4194304,ARRAY['application/pdf','image/png','image/jpeg']);

CREATE TABLE public.office_documents (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  junta_id uuid NOT NULL REFERENCES public.juntas(id),
  title text NOT NULL CHECK(length(btrim(title)) BETWEEN 3 AND 160),
  category text NOT NULL CHECK(length(btrim(category)) BETWEEN 2 AND 70),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  published_version uuid,
  published_title text,
  published_category text,
  UNIQUE(junta_id,id)
);
CREATE TABLE public.office_document_versions (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  junta_id uuid NOT NULL,
  document_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  storage_path text NOT NULL UNIQUE,
  original_name text NOT NULL CHECK(length(original_name) BETWEEN 1 AND 160),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(document_id,revision),
  UNIQUE(junta_id,document_id,id),
  FOREIGN KEY(junta_id,document_id) REFERENCES public.office_documents(junta_id,id)
);
ALTER TABLE public.office_documents ADD CONSTRAINT office_published_version_belongs_to_document
  FOREIGN KEY(junta_id,id,published_version) REFERENCES public.office_document_versions(junta_id,document_id,id);
CREATE INDEX office_docs_filter ON public.office_documents(junta_id,archived_at,category,created_at DESC);
CREATE TABLE public.office_cash_files (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  junta_id uuid NOT NULL,
  movement_id bigint NOT NULL,
  storage_path text NOT NULL UNIQUE,
  original_name text NOT NULL CHECK(length(original_name) BETWEEN 1 AND 160),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(junta_id,movement_id) REFERENCES public.transactions(junta_id,id)
);
CREATE INDEX office_cash_files_movement ON public.office_cash_files(junta_id,movement_id);
CREATE TABLE public.office_cash_reversals (
  junta_id uuid NOT NULL,
  original_id bigint PRIMARY KEY,
  reversal_id bigint NOT NULL UNIQUE,
  reason text NOT NULL CHECK(length(reason) BETWEEN 5 AND 200),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(junta_id,original_id) REFERENCES public.transactions(junta_id,id),
  FOREIGN KEY(junta_id,reversal_id) REFERENCES public.transactions(junta_id,id)
);
CREATE TABLE public.office_cash_report_drafts (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  junta_id uuid NOT NULL REFERENCES public.juntas(id),
  title text NOT NULL CHECK(length(btrim(title)) BETWEEN 3 AND 160),
  starts_on date NOT NULL,
  ends_on date NOT NULL CHECK(ends_on>=starts_on AND ends_on-starts_on<=366),
  include_movements boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '' CHECK(length(notes)<=2000),
  created_by uuid NOT NULL REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX office_cash_report_scope ON public.office_cash_report_drafts(junta_id,created_at DESC);

ALTER TABLE public.office_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_cash_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_cash_reversals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.office_cash_report_drafts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.office_documents,public.office_document_versions,public.office_cash_files,
  public.office_cash_reversals,public.office_cash_report_drafts FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.office_documents,public.office_document_versions,public.office_cash_files,
  public.office_cash_reversals,public.office_cash_report_drafts TO authenticated;

CREATE POLICY office_docs_read ON public.office_documents FOR SELECT TO authenticated
  USING(public.junta_can(junta_id,'documents.manage'));
CREATE POLICY office_versions_read ON public.office_document_versions FOR SELECT TO authenticated
  USING(public.junta_can(junta_id,'documents.manage'));
CREATE POLICY office_cash_files_read ON public.office_cash_files FOR SELECT TO authenticated
  USING(public.junta_can(junta_id,'finance.read'));
CREATE POLICY office_cash_reversals_read ON public.office_cash_reversals FOR SELECT TO authenticated
  USING(public.junta_can(junta_id,'finance.read'));
CREATE POLICY office_report_drafts_read ON public.office_cash_report_drafts FOR SELECT TO authenticated
  USING(public.junta_can(junta_id,'finance.read'));

CREATE POLICY office_upload ON storage.objects FOR INSERT TO authenticated WITH CHECK (
  bucket_id='office-private' AND name ~ '^[0-9a-f-]{36}/(secretaria|caja)/[0-9a-f-]{36}\.(pdf|png|jpg)$'
  AND public.junta_can(CASE WHEN split_part(name,'/',1) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    THEN split_part(name,'/',1)::uuid END,
    CASE split_part(name,'/',2) WHEN 'secretaria' THEN 'documents.manage' ELSE 'finance.ledger' END)
);

CREATE FUNCTION public.office_save_document(p_junta uuid,p_id uuid,p_title text,p_category text,p_path text,p_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE doc uuid;
DECLARE next_revision int;
BEGIN
  IF NOT public.junta_can(p_junta,'documents.manage') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF p_path IS NULL OR p_path !~ ('^'||p_junta::text||'/secretaria/[0-9a-f-]{36}\.(pdf|png|jpg)$')
    OR NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='office-private' AND o.name=p_path) THEN
    RAISE EXCEPTION 'No se encuentra el adjunto privado' USING ERRCODE='22023';
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.office_documents(junta_id,title,category,created_by)
    VALUES(p_junta,btrim(p_title),btrim(p_category),auth.uid()) RETURNING id INTO doc;
  ELSE
    UPDATE public.office_documents SET title=btrim(p_title),category=btrim(p_category)
    WHERE junta_id=p_junta AND id=p_id AND archived_at IS NULL RETURNING id INTO doc;
    IF NOT FOUND THEN RAISE EXCEPTION 'Documento no disponible' USING ERRCODE='P0002'; END IF;
  END IF;
  SELECT coalesce(max(revision),0)+1 INTO next_revision FROM public.office_document_versions WHERE document_id=doc;
  INSERT INTO public.office_document_versions(junta_id,document_id,revision,storage_path,original_name,created_by)
  VALUES(p_junta,doc,next_revision,p_path,btrim(p_name),auth.uid());
  INSERT INTO public.administrative_audit_events(actor,junta_id,operation,entity_type,entity_id)
    VALUES(auth.uid(),p_junta,'office.document_version','office_documents',doc);
  RETURN doc;
END
$$;

CREATE FUNCTION public.office_document_state(p_junta uuid,p_id uuid,p_action text,p_version uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  IF NOT public.junta_can(p_junta,'documents.manage') OR
    (p_action IN ('publish','withdraw') AND NOT public.junta_can(p_junta,'portal.publish')) THEN
    RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501';
  END IF;
  IF p_action='archive' THEN
    UPDATE public.office_documents SET archived_at=now()
    WHERE junta_id=p_junta AND id=p_id AND archived_at IS NULL AND published_version IS NULL;
  ELSIF p_action='restore' THEN
    UPDATE public.office_documents SET archived_at=NULL WHERE junta_id=p_junta AND id=p_id AND archived_at IS NOT NULL;
  ELSIF p_action='withdraw' THEN
    UPDATE public.office_documents SET published_version=NULL,published_title=NULL,published_category=NULL WHERE junta_id=p_junta AND id=p_id AND published_version IS NOT NULL;
  ELSIF p_action='publish' AND p_version IS NOT NULL THEN
    UPDATE public.office_documents SET published_version=p_version,published_title=title,published_category=category
    WHERE junta_id=p_junta AND id=p_id AND archived_at IS NULL AND EXISTS(
      SELECT 1 FROM public.office_document_versions WHERE junta_id=p_junta AND document_id=p_id AND id=p_version);
  ELSE RAISE EXCEPTION 'Acción de documento inválida' USING ERRCODE='22023'; END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Revisa el estado y la versión del documento' USING ERRCODE='22023'; END IF;
  INSERT INTO public.administrative_audit_events(actor,junta_id,operation,entity_type,entity_id)
    VALUES(auth.uid(),p_junta,'office.document_'||p_action,'office_documents',p_id);
END
$$;

CREATE FUNCTION public.office_public_documents(p_slug text)
RETURNS TABLE(id uuid,title text,category text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT d.id,d.published_title,d.published_category FROM public.office_documents d JOIN public.juntas j ON j.id=d.junta_id
  JOIN public.website_pages w ON w.junta_id=j.id
  WHERE j.slug=p_slug AND d.archived_at IS NULL AND d.published_version IS NOT NULL AND w.published AND public.portal_entitled(j.id)
  ORDER BY d.created_at DESC LIMIT 50
$$;

CREATE FUNCTION public.office_public_file(p_slug text,p_document uuid)
RETURNS TABLE(storage_path text,original_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT v.storage_path,v.original_name FROM public.office_documents d
  JOIN public.office_document_versions v ON (v.junta_id,v.document_id,v.id)=(d.junta_id,d.id,d.published_version)
  JOIN public.juntas j ON j.id=d.junta_id JOIN public.website_pages w ON w.junta_id=j.id
  WHERE j.slug=p_slug AND d.id=p_document AND d.archived_at IS NULL AND w.published AND public.portal_entitled(j.id)
$$;

CREATE FUNCTION public.office_attach_cash_file(p_junta uuid,p_movement bigint,p_path text,p_name text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ref uuid;
BEGIN
  IF NOT public.junta_can(p_junta,'finance.ledger') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF p_path IS NULL OR p_path !~ ('^'||p_junta::text||'/caja/[0-9a-f-]{36}\.(pdf|png|jpg)$')
    OR NOT EXISTS(SELECT 1 FROM storage.objects o WHERE o.bucket_id='office-private' AND o.name=p_path) THEN
    RAISE EXCEPTION 'No se encuentra el adjunto privado' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.office_cash_files(junta_id,movement_id,storage_path,original_name,created_by)
    VALUES(p_junta,p_movement,p_path,btrim(p_name),auth.uid()) RETURNING id INTO ref;
  INSERT INTO public.administrative_audit_events(actor,junta_id,operation,entity_type,entity_id)
    VALUES(auth.uid(),p_junta,'office.cash_attachment','transactions',p_movement);
  RETURN ref;
END
$$;

CREATE FUNCTION public.office_reverse_cash_movement(p_junta uuid,p_original bigint,p_reason text)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE row public.transactions%ROWTYPE;
DECLARE other bigint;
BEGIN
  IF NOT public.junta_can(p_junta,'finance.reverse') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF length(btrim(coalesce(p_reason,''))) NOT BETWEEN 5 AND 200 THEN
    RAISE EXCEPTION 'Indica el motivo de la reversión' USING ERRCODE='22023';
  END IF;
  SELECT * INTO row FROM public.transactions WHERE junta_id=p_junta AND id=p_original FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Movimiento no encontrado' USING ERRCODE='P0002'; END IF;
  SELECT reversal_id INTO other FROM public.office_cash_reversals WHERE junta_id=p_junta AND original_id=p_original;
  IF FOUND THEN RETURN other; END IF;
  IF row.source<>'manual' OR row.is_immutable OR row.category IN ('cuota_social','reversa_cuota_manual','reversa_caja')
    OR EXISTS(SELECT 1 FROM public.due_payment_batches b WHERE b.junta_id=p_junta AND b.transaction_id=p_original)
    OR EXISTS(SELECT 1 FROM public.member_dues d WHERE d.junta_id=p_junta AND d.transaction_id=p_original) THEN
    RAISE EXCEPTION 'Usa el flujo original para revertir esta operación' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.transactions(junta_id,type,description,amount,date,created_by,account_code,category,is_immutable)
  VALUES(p_junta,CASE WHEN row.type='ingreso' THEN 'egreso' ELSE 'ingreso' END,
    'Reversión de movimiento '||row.id, row.amount,public.current_chile_date(),auth.uid(),row.account_code,'reversa_caja',true)
  RETURNING id INTO other;
  INSERT INTO public.office_cash_reversals(junta_id,original_id,reversal_id,reason,created_by)
    VALUES(p_junta,p_original,other,btrim(p_reason),auth.uid());
  UPDATE public.transactions SET is_immutable=true WHERE junta_id=p_junta AND id=p_original;
  INSERT INTO public.administrative_audit_events(actor,junta_id,operation,entity_type,entity_id)
    VALUES(auth.uid(),p_junta,'office.cash_reversed','transactions',p_original);
  RETURN other;
END
$$;
REVOKE DELETE ON public.transactions FROM anon,authenticated;

CREATE FUNCTION public.office_save_report_draft(p_junta uuid,p_title text,p_from date,p_to date,p_detail boolean,p_notes text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE ref uuid;
BEGIN
  IF NOT public.junta_can(p_junta,'finance.ledger') THEN RAISE EXCEPTION 'Acceso no autorizado' USING ERRCODE='42501'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from>p_to OR p_to-p_from>366 THEN
    RAISE EXCEPTION 'Elige un período de hasta un año' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.office_cash_report_drafts(junta_id,title,starts_on,ends_on,include_movements,notes,created_by)
  VALUES(p_junta,btrim(p_title),p_from,p_to,coalesce(p_detail,false),coalesce(btrim(p_notes),''),auth.uid())
  RETURNING id INTO ref;
  RETURN ref;
END
$$;

REVOKE ALL ON FUNCTION public.office_save_document(uuid,uuid,text,text,text,text),public.office_document_state(uuid,uuid,text,uuid),
  public.office_attach_cash_file(uuid,bigint,text,text),public.office_reverse_cash_movement(uuid,bigint,text),
  public.office_save_report_draft(uuid,text,date,date,boolean,text),
  public.office_public_documents(text),public.office_public_file(text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.office_save_document(uuid,uuid,text,text,text,text),public.office_document_state(uuid,uuid,text,uuid),
  public.office_attach_cash_file(uuid,bigint,text,text),public.office_reverse_cash_movement(uuid,bigint,text),
  public.office_save_report_draft(uuid,text,date,date,boolean,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.office_public_documents(text),public.office_public_file(text,uuid) TO anon,authenticated;
