-- ============================================================
-- Phase 0 security: lock users_profile against self-upgrade and
-- move usage metering into atomic, auth.uid()-bound RPCs.
--
-- NOTE ON NAMING: all migrations are timestamp-prefixed; this one (20261201...)
-- sorts after the baseline (20261130...) and MUST be the last one applied.
--
-- Apply AFTER 20261130000200_rls_and_signup_trigger.sql (formerly
-- scripts/rls-setup.sql); the usage columns it touches now live in the baseline
-- schema (formerly add_usage_columns.sql). Idempotent: safe to re-run.
--
-- PROBLEM
--   the original rls-setup.sql created "users_profile_update_own" with no column
--   restriction, so any logged-in user could PATCH their own row through
--   PostgREST and set plan_type = 'empresa', reset *_this_month counters,
--   change queries_reset_date or mp_subscription_id.
--
-- DESIGN (defense in depth, three layers)
--   1. Column-level GRANT: `authenticated` may only UPDATE full_name and
--      company_name. Anything else fails with "permission denied".
--   2. BEFORE UPDATE trigger (users_profile_guard): for JWT roles
--      anon/authenticated it rejects any change outside a whitelist of
--      harmless columns (full_name, company_name, updated_at). This is the
--      robust layer: it also covers a future re-GRANT, and it is a whitelist,
--      so columns added later are protected by default.
--   3. Row policy kept (own row only) as before.
--
--   service_role (webhooks, cron) and postgres (SQL editor, migrations) are
--   not anon/authenticated, so the trigger lets them through.
--
--   The SECURITY DEFINER usage functions must modify protected columns on
--   behalf of an authenticated caller. Inside them current_user is the
--   function owner but auth.role() still reflects the JWT ('authenticated'),
--   so the trigger cannot rely on auth.role(). Instead the functions set a
--   transaction-local GUC (app.bypass_profile_guard = 'on') right before
--   their UPDATE and clear it right after. PostgREST/clients cannot set
--   arbitrary GUCs and set_config() is not exposed as an RPC, so a user
--   cannot flip it from the API.
--
--   USAGE RPCs never take a user id: they use auth.uid(), so a caller can
--   only ever touch their own row.
--
--   consume_usage(p_feature, p_limit) safety under direct RPC calls: the
--   function can only INCREMENT the caller's own counter. A user calling it
--   directly with a huge/NULL limit only burns their own quota (hurting
--   themselves). It cannot lower a counter and it cannot change plan_type.
--   The allow/deny decision that matters is made by the API route, which
--   passes the limit derived server-side from plans-config.js; the counter
--   it reads is not forgeable by the user.
-- ============================================================


-- ────────────────────────────────────────────
-- 1. Lock down direct writes to users_profile
-- ────────────────────────────────────────────

-- Row policy: own row only (unchanged semantics, recreated for clarity).
DROP POLICY IF EXISTS "users_profile_update_own" ON public.users_profile;
CREATE POLICY "users_profile_update_own"
  ON public.users_profile
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- Column-level privileges: only harmless profile fields are user-editable.
REVOKE UPDATE ON public.users_profile FROM anon, authenticated;
GRANT UPDATE (full_name, company_name) ON public.users_profile TO authenticated;

-- Trigger guard (whitelist of editable columns).
CREATE OR REPLACE FUNCTION public.users_profile_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_allowed text[] := ARRAY['full_name', 'company_name', 'updated_at'];
BEGIN
  -- Set (transaction-locally) by the SECURITY DEFINER usage functions below.
  IF coalesce(current_setting('app.bypass_profile_guard', true), '') = 'on' THEN
    RETURN NEW;
  END IF;

  -- service_role, postgres, dashboard and migrations are not JWT user roles.
  IF coalesce(auth.role(), '') NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  IF (to_jsonb(NEW) - v_allowed) IS DISTINCT FROM (to_jsonb(OLD) - v_allowed) THEN
    RAISE EXCEPTION 'users_profile: only % can be modified by the user', v_allowed
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS users_profile_guard_trg ON public.users_profile;
CREATE TRIGGER users_profile_guard_trg
  BEFORE UPDATE ON public.users_profile
  FOR EACH ROW
  EXECUTE FUNCTION public.users_profile_guard();


-- ────────────────────────────────────────────
-- 2. Internal helper: reset counters if the cycle is due
--    (mirrors lib/monthly-reset.js)
--    Not callable by clients (privileges revoked below).
-- ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._reset_if_due(p_uid uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_date timestamptz;
  v_next timestamptz;
  v_now  timestamptz := now();
BEGIN
  -- Row lock serialises concurrent resets/consumes for the same user.
  SELECT queries_reset_date::timestamptz INTO v_date
    FROM public.users_profile
   WHERE id = p_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_date IS NULL THEN
    -- New user: anchor the cycle one month from now.
    v_next := v_now + interval '1 month';
  ELSIF v_now >= v_date THEN
    -- Cycle expired: advance to the next strictly-future boundary.
    v_next := v_date;
    WHILE v_next <= v_now LOOP
      v_next := v_next + interval '1 month';
    END LOOP;
  ELSE
    RETURN false;
  END IF;

  PERFORM set_config('app.bypass_profile_guard', 'on', true);
  UPDATE public.users_profile
     SET queries_this_month     = 0,
         calcs_this_month       = 0,
         simulador_this_month   = 0,
         comparador_this_month  = 0,
         nomenclador_this_month = 0,
         operaciones_this_month = 0,
         queries_reset_date     = v_next
   WHERE id = p_uid;
  PERFORM set_config('app.bypass_profile_guard', 'off', true);

  RETURN true;
END;
$$;


-- ────────────────────────────────────────────
-- 3. apply_monthly_reset(): public RPC, caller = auth.uid()
-- ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.apply_monthly_reset()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;
  RETURN public._reset_if_due(v_uid);
END;
$$;


-- ────────────────────────────────────────────
-- 4. consume_usage(feature, limit): atomic reserve of one unit
--    Returns jsonb { allowed, used, limit }.
--    p_limit NULL or < 0 means unlimited (still counted).
-- ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.consume_usage(p_feature text, p_limit integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_col text;
  v_new integer;
  v_cur integer;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  -- Whitelist: feature -> column. Never interpolate p_feature directly.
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

  PERFORM public._reset_if_due(v_uid);

  PERFORM set_config('app.bypass_profile_guard', 'on', true);
  EXECUTE format(
    'UPDATE public.users_profile
        SET %1$I = COALESCE(%1$I, 0) + 1
      WHERE id = $1
        AND ($2 IS NULL OR $2 < 0 OR COALESCE(%1$I, 0) < $2)
      RETURNING %1$I', v_col)
    INTO v_new
    USING v_uid, p_limit;
  PERFORM set_config('app.bypass_profile_guard', 'off', true);

  IF v_new IS NOT NULL THEN
    RETURN jsonb_build_object('allowed', true, 'used', v_new, 'limit', p_limit);
  END IF;

  -- Denied (limit reached) — report current usage without modifying anything.
  EXECUTE format('SELECT COALESCE(%I, 0) FROM public.users_profile WHERE id = $1', v_col)
    INTO v_cur
    USING v_uid;

  RETURN jsonb_build_object('allowed', false, 'used', COALESCE(v_cur, 0), 'limit', p_limit);
END;
$$;


-- ────────────────────────────────────────────
-- 5. Privileges
--    Supabase default privileges grant EXECUTE on new functions to
--    anon/authenticated, so revoke explicitly (not just from PUBLIC).
-- ────────────────────────────────────────────
REVOKE ALL ON FUNCTION public._reset_if_due(uuid)             FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_monthly_reset()           FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_usage(text, integer)    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.apply_monthly_reset()        TO authenticated;
GRANT EXECUTE ON FUNCTION public.consume_usage(text, integer) TO authenticated;

-- Legacy increment_*(user_id uuid) functions: any authenticated user could
-- bump (or, via other bugs, target) another user's counters. Revoke them from
-- every client role. Dynamic so it is safe if some of them do not exist.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS sig
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname LIKE 'increment\_%'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.sig);
  END LOOP;
END;
$$;
