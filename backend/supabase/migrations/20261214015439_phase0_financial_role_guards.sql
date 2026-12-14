CREATE OR REPLACE FUNCTION public.assert_due_manual_actor(p_junta_id uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_actor IS NULL OR juntapp_private.audit_actor() IS DISTINCT FROM p_actor::text
    OR NOT EXISTS (
      SELECT 1 FROM public.profiles WHERE id = p_actor AND junta_id = p_junta_id
        AND membership_status = 'active' AND role = 'dirigente'
        AND board_position IN ('presidente', 'tesorero')
    ) THEN
    RAISE EXCEPTION 'Solo Presidencia o Tesorería de la junta puede registrar o revertir pagos manuales'
      USING ERRCODE = '42501';
  END IF;
END;
$$;

ALTER POLICY "Dirigentes can insert manual transactions in their junta" ON public.transactions
  WITH CHECK (
    junta_id = (SELECT public.current_junta_id())
    AND (SELECT public.current_user_role()) = 'dirigente'
    AND (SELECT public.current_user_board_position()) IN ('presidente', 'tesorero')
    AND created_by = (SELECT auth.uid())
    AND source = 'manual' AND verification_status = 'manual' AND is_immutable = false
  );

ALTER POLICY "Dirigentes can update manual transactions in their junta" ON public.transactions
  USING (
    junta_id = (SELECT public.current_junta_id())
    AND (SELECT public.current_user_role()) = 'dirigente'
    AND (SELECT public.current_user_board_position()) IN ('presidente', 'tesorero')
    AND source = 'manual' AND is_immutable = false
  )
  WITH CHECK (
    junta_id = (SELECT public.current_junta_id())
    AND (SELECT public.current_user_role()) = 'dirigente'
    AND (SELECT public.current_user_board_position()) IN ('presidente', 'tesorero')
    AND source = 'manual' AND verification_status = 'manual' AND is_immutable = false
  );

REVOKE INSERT, UPDATE ON public.transactions FROM PUBLIC, anon, authenticated;
GRANT INSERT (junta_id, type, description, amount, date, created_by, account_code, category),
  UPDATE (description) ON public.transactions TO authenticated;
