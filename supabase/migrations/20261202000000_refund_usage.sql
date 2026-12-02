-- ============================================================
-- refund_usage(p_user_id, p_feature): give back one metered unit.
--
-- WHY
--   API routes reserve a unit with consume_usage() BEFORE doing the work.
--   When the work fails on OUR side (LLM down, DB error, unexpected
--   exception) the user must not lose quota. The route calls this function
--   to undo the reservation.
--
-- SECURITY
--   Unlike consume_usage (bound to auth.uid(), can only hurt the caller),
--   this function takes a user id and DECREMENTS a counter. If any client
--   role could call it, a user could reset their own quota at will. So
--   EXECUTE is granted to service_role ONLY (revoked from PUBLIC, anon and
--   authenticated). Only server code holding the service key can refund.
--
-- BEHAVIOUR
--   - Same feature -> column whitelist as consume_usage (never interpolates
--     p_feature directly).
--   - Decrements by 1 and never goes below 0 (a refund after a monthly reset
--     is a no-op instead of a negative counter).
--   - Uses the same transaction-local app.bypass_profile_guard GUC as the
--     other SECURITY DEFINER usage functions (see
--     20261201000000_lock_users_profile.sql) so users_profile_guard lets the
--     UPDATE through.
--
-- Must be applied AFTER 20261201000000_lock_users_profile.sql. Idempotent.
-- ============================================================

CREATE OR REPLACE FUNCTION public.refund_usage(p_user_id uuid, p_feature text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_col text;
  v_new integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'user id required' USING ERRCODE = '22004';
  END IF;

  -- Whitelist: feature -> column (same mapping as consume_usage).
  v_col := CASE p_feature
    WHEN 'queries'     THEN 'queries_this_month'
    WHEN 'simulador'   THEN 'simulador_this_month'
    WHEN 'comparador'  THEN 'comparador_this_month'
    WHEN 'nomenclador' THEN 'nomenclador_this_month'
    WHEN 'operaciones' THEN 'operaciones_this_month'
    WHEN 'calculadora' THEN 'calcs_this_month'
    ELSE NULL
  END;

  IF v_col IS NULL THEN
    RAISE EXCEPTION 'unknown feature: %', p_feature USING ERRCODE = '22023';
  END IF;

  PERFORM set_config('app.bypass_profile_guard', 'on', true);
  EXECUTE format(
    'UPDATE public.users_profile
        SET %1$I = GREATEST(COALESCE(%1$I, 0) - 1, 0)
      WHERE id = $1
      RETURNING %1$I', v_col)
    INTO v_new
    USING p_user_id;
  PERFORM set_config('app.bypass_profile_guard', 'off', true);

  RETURN jsonb_build_object('refunded', v_new IS NOT NULL, 'used', COALESCE(v_new, 0));
END;
$$;

-- Supabase default privileges grant EXECUTE to anon/authenticated: revoke
-- explicitly, then allow only the service role.
REVOKE ALL ON FUNCTION public.refund_usage(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_usage(uuid, text) TO service_role;
