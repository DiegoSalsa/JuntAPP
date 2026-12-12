CREATE SCHEMA IF NOT EXISTS juntapp_private;
REVOKE ALL ON SCHEMA juntapp_private FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE public.administrative_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 320),
  junta_id uuid,
  operation text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX administrative_audit_junta_time_idx ON public.administrative_audit_events (junta_id, occurred_at DESC);

ALTER TABLE public.administrative_audit_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.administrative_audit_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.administrative_audit_events TO service_role;

CREATE FUNCTION juntapp_private.audit_actor()
RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN auth.role() = 'service_role'
    THEN coalesce(left(nullif(nullif(current_setting('request.headers', true), '')::jsonb->>'x-juntapp-audit-actor', ''), 320), auth.uid()::text)
    ELSE auth.uid()::text
  END;
$$;

CREATE FUNCTION juntapp_private.capture_administrative_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor_id text := juntapp_private.audit_actor();
  entity text;
  target_junta uuid;
  action text;
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'profiles' THEN
      IF TG_OP = 'INSERT' THEN
        SELECT i.created_by::text INTO entity FROM public.member_invitations i
          WHERE i.auth_user_id = NEW.id AND i.junta_id = NEW.junta_id AND i.used_at IS NOT NULL
          ORDER BY i.used_at DESC LIMIT 1;
        IF entity IS NULL THEN
          SELECT a.reviewed_by::text INTO entity
          FROM public.membership_applications a JOIN auth.users u ON u.id = NEW.id
          WHERE a.id::text = u.raw_user_meta_data->>'approved_application_id'
            AND a.junta_id = NEW.junta_id AND a.status = 'activated'
            AND lower(a.email) = lower(NEW.email) AND a.rut = NEW.rut;
        END IF;
        IF entity IS NULL AND EXISTS (
          SELECT 1 FROM public.member_invitations i JOIN public.juntas j ON j.id = i.junta_id
          WHERE i.auth_user_id = NEW.id AND i.junta_id = NEW.junta_id
            AND i.used_at IS NOT NULL AND j.owner_id IS NULL
        ) THEN
          SELECT event.actor INTO entity FROM public.administrative_audit_events event
          WHERE event.junta_id = NEW.junta_id AND event.operation = 'junta.created'
            AND event.actor LIKE 'superadmin:%' ORDER BY event.occurred_at DESC LIMIT 1;
        END IF;
        actor_id := coalesce(actor_id, entity, NEW.id::text);
        action := 'member.created';
      ELSIF TG_OP = 'DELETE' THEN
        action := 'member.deleted';
      ELSE
        IF (OLD.role, OLD.board_position) IS DISTINCT FROM (NEW.role, NEW.board_position) THEN
          INSERT INTO public.administrative_audit_events (actor, junta_id, operation, entity_type, entity_id)
          VALUES (coalesce(actor_id, 'system:database'), NEW.junta_id, 'member.board_role_changed', 'profiles', NEW.id::text);
        END IF;
        IF OLD.membership_status IS DISTINCT FROM NEW.membership_status THEN
          action := CASE WHEN NEW.membership_status = 'inactive' THEN 'member.deactivated' ELSE 'member.reactivated' END;
        END IF;
      END IF;
      entity := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END::text;
      target_junta := CASE WHEN TG_OP = 'DELETE' THEN OLD.junta_id ELSE NEW.junta_id END;
    WHEN 'juntas' THEN
      entity := NEW.id::text;
      target_junta := NEW.id;
      IF TG_OP = 'INSERT' THEN
        action := 'junta.created';
        actor_id := coalesce(actor_id, NEW.owner_id::text);
      ELSE
        IF OLD.monthly_due_amount IS DISTINCT FROM NEW.monthly_due_amount THEN
          INSERT INTO public.administrative_audit_events (actor, junta_id, operation, entity_type, entity_id)
          VALUES (coalesce(actor_id, 'system:database'), NEW.id, 'dues.rate_changed', 'juntas', NEW.id::text);
        END IF;
        IF OLD.owner_id IS DISTINCT FROM NEW.owner_id THEN
          INSERT INTO public.administrative_audit_events (actor, junta_id, operation, entity_type, entity_id)
          VALUES (coalesce(actor_id, 'system:database'), NEW.id, 'junta.owner_changed', 'juntas', NEW.id::text);
        END IF;
        IF (OLD.subscription_status, OLD.subscription_plan, OLD.subscription_price, OLD.whatsapp_addon,
            OLD.billing_mode, OLD.trial_ends_at, OLD.mercadopago_subscription_id, OLD.subscription_next_payment_date)
           IS DISTINCT FROM (NEW.subscription_status, NEW.subscription_plan, NEW.subscription_price, NEW.whatsapp_addon,
            NEW.billing_mode, NEW.trial_ends_at, NEW.mercadopago_subscription_id, NEW.subscription_next_payment_date) THEN
          action := 'subscription.changed';
        END IF;
      END IF;
    WHEN 'due_payment_batches' THEN
      target_junta := NEW.junta_id;
      entity := NEW.id::text;
      IF OLD.status IS DISTINCT FROM NEW.status AND NEW.payment_source = 'manual' THEN
        IF NEW.status = 'approved' THEN
          actor_id := coalesce(actor_id, NEW.created_by::text);
          action := 'dues.manual_payment';
        ELSIF NEW.status = 'reversed' THEN
          action := 'dues.manual_reversal';
        END IF;
      END IF;
    WHEN 'member_dues' THEN
      target_junta := NEW.junta_id;
      entity := NEW.id::text;
      IF NEW.payment_batch_id IS NULL AND OLD.status IS DISTINCT FROM NEW.status THEN
        IF NEW.status = 'paid' AND NEW.payment_source = 'manual' THEN
          action := 'dues.manual_payment';
        ELSIF OLD.status = 'paid' AND OLD.payment_source = 'manual' AND NEW.status = 'pending' THEN
          action := 'dues.manual_reversal';
        END IF;
      END IF;
    WHEN 'mercadopago_connection_events' THEN
      target_junta := NEW.junta_id;
      entity := NEW.junta_id::text;
      actor_id := NEW.actor_id::text;
      action := 'mercadopago.' || NEW.action;
    WHEN 'superadmin_sessions' THEN
      entity := NEW.id::text;
      actor_id := 'superadmin:' || NEW.email;
      IF TG_OP = 'INSERT' THEN
        action := 'superadmin.signed_in';
      ELSIF OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL THEN
        action := 'superadmin.session_revoked';
      END IF;
    WHEN 'trial_requests' THEN
      IF actor_id LIKE 'superadmin:%' AND OLD.status IS DISTINCT FROM NEW.status THEN
        entity := NEW.id::text;
        target_junta := NEW.created_junta_id;
        action := 'superadmin.trial_request_changed';
      END IF;
  END CASE;

  IF action IS NOT NULL THEN
    INSERT INTO public.administrative_audit_events (actor, junta_id, operation, entity_type, entity_id)
    VALUES (coalesce(actor_id, 'system:database'), target_junta, action, TG_TABLE_NAME, entity);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER audit_member_changes AFTER INSERT OR UPDATE OR DELETE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.capture_administrative_change();
CREATE TRIGGER audit_junta_changes AFTER INSERT OR UPDATE ON public.juntas
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.capture_administrative_change();
CREATE TRIGGER audit_manual_batch AFTER UPDATE OF status ON public.due_payment_batches
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.capture_administrative_change();
CREATE TRIGGER audit_manual_legacy_due AFTER UPDATE OF status ON public.member_dues
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.capture_administrative_change();
CREATE TRIGGER audit_mercadopago_connection AFTER INSERT ON public.mercadopago_connection_events
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.capture_administrative_change();
CREATE TRIGGER audit_superadmin_sessions AFTER INSERT OR UPDATE ON public.superadmin_sessions
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.capture_administrative_change();
CREATE TRIGGER audit_superadmin_trial_request AFTER UPDATE OF status ON public.trial_requests
  FOR EACH ROW EXECUTE FUNCTION juntapp_private.capture_administrative_change();

-- Record intent before actions crossing the database/Auth or push boundary.
CREATE FUNCTION public.record_superadmin_operation(
  p_operation text, p_junta_id uuid, p_entity_type text, p_entity_id uuid
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE actor_id text := juntapp_private.audit_actor();
BEGIN
  IF actor_id IS NULL OR actor_id NOT LIKE 'superadmin:%' OR p_entity_id IS NULL OR NOT coalesce((
    (p_entity_type = 'profiles' AND p_operation IN ('superadmin.suspend_requested', 'superadmin.restore_access_requested'))
    OR (p_entity_type = 'notifications' AND p_operation = 'superadmin.broadcast_requested')
  ), false) THEN
    RAISE EXCEPTION 'Evento administrativo inválido' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.administrative_audit_events (actor, junta_id, operation, entity_type, entity_id)
  VALUES (actor_id, p_junta_id, p_operation, p_entity_type, p_entity_id::text);
END;
$$;
GRANT EXECUTE ON FUNCTION public.record_superadmin_operation(text, uuid, text, uuid) TO service_role;
