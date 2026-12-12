-- Supabase can grant EXECUTE directly to API roles as well as through PUBLIC.
-- Change both ACLs. These server entry points are called with service_role.
REVOKE EXECUTE ON FUNCTION
  public.create_due_payment_batch(uuid, uuid, date[], text, uuid),
  public.claim_due_batch_checkout(uuid, text),
  public.complete_due_batch_checkout(uuid, integer, text, text, timestamptz),
  public.record_approved_due_payment_batch(uuid, text, timestamptz),
  public.record_refunded_due_payment_batch(uuid, text),
  public.record_approved_member_due(uuid, text, timestamptz),
  public.record_refunded_member_due(uuid, text),
  public.record_manual_due_payment_batch(uuid, uuid, date[], text, uuid),
  public.reverse_manual_household_dues(uuid, uuid, date[], uuid),
  public.set_manual_household_due(uuid, uuid, text, text),
  public.upsert_mercadopago_operation(jsonb),
  public.store_mercadopago_junta_account(uuid, bigint, text, text, text, timestamptz, text),
  public.get_mercadopago_junta_account(uuid, text),
  public.superadmin_member_counts(),
  public.superadmin_due_summary(timestamptz),
  public.superadmin_treasury_summary(date, date),
  public.consume_rate_limit(text, integer, integer)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.create_due_payment_batch(uuid, uuid, date[], text, uuid),
  public.claim_due_batch_checkout(uuid, text),
  public.complete_due_batch_checkout(uuid, integer, text, text, timestamptz),
  public.record_approved_due_payment_batch(uuid, text, timestamptz),
  public.record_refunded_due_payment_batch(uuid, text),
  public.record_approved_member_due(uuid, text, timestamptz),
  public.record_refunded_member_due(uuid, text),
  public.record_manual_due_payment_batch(uuid, uuid, date[], text, uuid),
  public.reverse_manual_household_dues(uuid, uuid, date[], uuid),
  public.set_manual_household_due(uuid, uuid, text, text),
  public.upsert_mercadopago_operation(jsonb),
  public.store_mercadopago_junta_account(uuid, bigint, text, text, text, timestamptz, text),
  public.get_mercadopago_junta_account(uuid, text),
  public.superadmin_member_counts(),
  public.superadmin_due_summary(timestamptz),
  public.superadmin_treasury_summary(date, date),
  public.consume_rate_limit(text, integer, integer)
TO service_role;

-- Internal helpers and trigger functions run through their parent routine or trigger.
REVOKE EXECUTE ON FUNCTION
  public.assert_due_manual_actor(uuid, uuid),
  public.record_due_provider_receipt(uuid, uuid, text, timestamptz, boolean),
  public.refresh_household_due_status(uuid),
  public.current_chile_date(),
  public.due_amount_for_period(uuid, date),
  public.consume_member_invitation(uuid, text, text, uuid),
  public.assign_profile_household_from_address(),
  public.capture_monthly_due_rate(),
  public.enforce_normalized_household_address(),
  public.handle_new_user(),
  public.prepare_manual_treasury_transaction(),
  public.protect_junta_server_fields(),
  public.protect_profile_admin_fields(),
  public.protect_profile_board_fields(),
  public.sync_auth_email_to_profile()
FROM PUBLIC, anon, authenticated;

-- Existing authenticated policies and RPCs enforce the session/junta in SQL.
REVOKE EXECUTE ON FUNCTION
  public.board_contacts(uuid),
  public.cast_anonymous_vote(uuid, text),
  public.current_junta_id(),
  public.current_user_board_position(),
  public.current_user_role(),
  public.has_poll_participated(uuid),
  public.is_active_member(),
  public.junta_due_history(uuid[], integer, integer),
  public.junta_due_household_counts(uuid, date),
  public.junta_has_secretary(),
  public.junta_roster_page(date, text, text, text, text, integer, integer),
  public.poll_overview(),
  public.poll_results(uuid),
  public.treasury_expense_breakdown(uuid, date, date, text, text),
  public.treasury_monthly_summary(uuid, date, date, text, text),
  public.treasury_summary(uuid, date, date, text, text)
FROM PUBLIC, anon;

REVOKE EXECUTE ON FUNCTION
  public.junta_roster_page(date, text, text, text, text, integer, integer),
  public.junta_due_history(uuid[], integer, integer)
FROM service_role;

-- Only the current website lookup and listing are intentionally anonymous.
REVOKE EXECUTE ON FUNCTION public.get_public_website(text), public.list_public_websites() FROM PUBLIC;

-- Some older deployments may still have these replaced signatures installed.
DO $$
BEGIN
  IF to_regprocedure('public.set_manual_member_due(uuid,uuid,text,text)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.set_manual_member_due(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
  END IF;
  IF to_regprocedure('public.junta_due_history(uuid[])') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.junta_due_history(uuid[]) FROM PUBLIC, anon, authenticated;
  END IF;
END;
$$;
