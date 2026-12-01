-- ═══════════════════════════════════════════════════════════════════
-- trade.ai — Row Level Security (RLS) + signup trigger
--
-- Formerly scripts/rls-setup.sql. Apply AFTER the baseline schema and BEFORE
-- 20261201000000_lock_users_profile.sql (which owns users_profile UPDATE).
-- Idempotent: safe to re-run.
--
-- ACCESS MODEL (matches how the code talks to Supabase):
--   * RLS is enabled on EVERY public table.
--   * Reference tables (ncm, aranceles, acuerdos, ntm_*, country_codes,
--     documentos/intervenciones/restricciones/productos_regimen):
--       - the app reads some of them with the logged-in user's session
--         (country pickers, nomenclador, operation detail), the rest with the
--         service role  ->  SELECT for `authenticated`, nothing for `anon`,
--         no writes for clients (only service_role / migrations load data).
--   * documents_registry: service role only (no policy = deny all clients).
--   * granos_bcr: SELECT for authenticated; writes only via service_role
--     (cron + /api/market-data). The old sql/granos_bcr.sql allowed anyone to
--     INSERT/DELETE, which is NOT carried over.
--   * users_profile: own row SELECT here; UPDATE is defined in the Phase 0
--     migration; INSERT only through the signup trigger below.
--   * queries_log: own rows (select / insert / update for soft delete).
--   * user_products, operations: own rows, SELECT / UPDATE / DELETE only. INSERT is
--     service-role only: /api/catalogo and /api/operaciones insert after auth + plan
--     quota, so the quota cannot be bypassed by calling PostgREST directly. The UI
--     reads/updates them with the user's session (pages do not always filter by
--     user_id, so RLS is the filter).
--   * operation_documents / operation_timeline: through ownership of the parent
--     operation. Documents are inserted by the service role (checklist generation),
--     the user may read/update them; timeline rows come from a trigger (read-only).
-- ═══════════════════════════════════════════════════════════════════


-- ───────────────────────────────────────────────────────────────────
-- 1. Reference tables: SELECT for authenticated, no client writes
-- ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
  ref_tables text[] := ARRAY[
    'country_codes', 'ncm', 'aranceles_importacion',
    'acuerdos_importacion', 'acuerdos_generales',
    'ntm_measures', 'ntm_measures_affecting_argentina', 'ntm_measures_applied_by_argentina',
    'documentos_requeridos', 'regimen_intervenciones', 'restricciones_regimenes', 'productos_regimen',
    'granos_bcr'
  ];
BEGIN
  FOREACH t IN ARRAY ref_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select_authenticated', t);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)',
      t || '_select_authenticated', t);
    -- Defense in depth on top of "no write policy": strip write privileges.
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.%I FROM anon, authenticated', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
  END LOOP;
END;
$$;


-- ───────────────────────────────────────────────────────────────────
-- 2. documents_registry: service role only (RLS on, no policies)
-- ───────────────────────────────────────────────────────────────────
ALTER TABLE public.documents_registry ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.documents_registry FROM anon, authenticated;


-- ───────────────────────────────────────────────────────────────────
-- 3. USERS_PROFILE — each user sees only their own row
--    INSERT: signup trigger (SECURITY DEFINER). DELETE: service role only.
--    UPDATE policy + column grants + guard trigger: Phase 0 migration.
-- ───────────────────────────────────────────────────────────────────
ALTER TABLE public.users_profile ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "users_profile_select_own" ON public.users_profile;
CREATE POLICY "users_profile_select_own"
  ON public.users_profile
  FOR SELECT
  TO authenticated
  USING (auth.uid() = id);

-- The broad UPDATE policy of the original rls-setup was removed on purpose
-- (self-assigned plan_type). Do not re-create it here.
DROP POLICY IF EXISTS "users_profile_update_own" ON public.users_profile;

REVOKE ALL ON public.users_profile FROM anon;
REVOKE INSERT, DELETE, TRUNCATE ON public.users_profile FROM authenticated;


-- ───────────────────────────────────────────────────────────────────
-- 4. QUERIES_LOG — own rows. UPDATE only to allow the soft delete
--    (.update({ deleted: true }) from /api/historial/[id]).
-- ───────────────────────────────────────────────────────────────────
ALTER TABLE public.queries_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "queries_log_select_own" ON public.queries_log;
CREATE POLICY "queries_log_select_own"
  ON public.queries_log FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "queries_log_insert_own" ON public.queries_log;
CREATE POLICY "queries_log_insert_own"
  ON public.queries_log FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "queries_log_softdelete_own" ON public.queries_log;
CREATE POLICY "queries_log_softdelete_own"
  ON public.queries_log FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

REVOKE ALL ON public.queries_log FROM anon;
REVOKE DELETE, TRUNCATE ON public.queries_log FROM authenticated;
-- Only the soft-delete flag is user-editable.
REVOKE UPDATE ON public.queries_log FROM authenticated;
GRANT UPDATE (deleted) ON public.queries_log TO authenticated;


-- ───────────────────────────────────────────────────────────────────
-- 5. USER_PRODUCTS / OPERATIONS — own rows, full CRUD
-- ───────────────────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_products', 'operations'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_own', t);  -- legacy FOR ALL policy
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_select_own', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_update_own', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_delete_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (auth.uid() = user_id)', t || '_select_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)', t || '_update_own', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (auth.uid() = user_id)', t || '_delete_own', t);
    -- No INSERT policy and no INSERT privilege for clients (service role inserts).
    EXECUTE format('REVOKE ALL ON public.%I FROM anon', t);
    EXECUTE format('REVOKE INSERT, TRUNCATE ON public.%I FROM authenticated', t);
  END LOOP;
END;
$$;


-- ───────────────────────────────────────────────────────────────────
-- 6. OPERATION_DOCUMENTS / OPERATION_TIMELINE — via parent ownership
-- ───────────────────────────────────────────────────────────────────
ALTER TABLE public.operation_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "operation_documents_select_own" ON public.operation_documents;
CREATE POLICY "operation_documents_select_own"
  ON public.operation_documents FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.operations o WHERE o.id = operation_id AND o.user_id = auth.uid()));

DROP POLICY IF EXISTS "operation_documents_update_own" ON public.operation_documents;
CREATE POLICY "operation_documents_update_own"
  ON public.operation_documents FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.operations o WHERE o.id = operation_id AND o.user_id = auth.uid()))
  WITH CHECK (EXISTS (SELECT 1 FROM public.operations o WHERE o.id = operation_id AND o.user_id = auth.uid()));

REVOKE ALL ON public.operation_documents FROM anon;
REVOKE INSERT, DELETE, TRUNCATE ON public.operation_documents FROM authenticated;
-- The checklist UI only edits these columns.
REVOKE UPDATE ON public.operation_documents FROM authenticated;
GRANT UPDATE (is_completed, completed_at, due_date, notes) ON public.operation_documents TO authenticated;

ALTER TABLE public.operation_timeline ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "operation_timeline_select_own" ON public.operation_timeline;
CREATE POLICY "operation_timeline_select_own"
  ON public.operation_timeline FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.operations o WHERE o.id = operation_id AND o.user_id = auth.uid()));
REVOKE ALL ON public.operation_timeline FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.operation_timeline FROM authenticated;


-- ───────────────────────────────────────────────────────────────────
-- 7. TRIGGER — auto-create users_profile when a user signs up
--
--    Supabase Auth inserts into auth.users; this creates the profile row
--    with the free plan. SECURITY DEFINER lets it INSERT despite RLS.
--    ON CONFLICT DO NOTHING keeps it idempotent.
-- ───────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.crear_perfil_usuario()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.users_profile (
    id,
    full_name,
    company_name,
    plan_type,
    queries_this_month,
    queries_reset_date
  )
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', ''),
    NEW.raw_user_meta_data->>'company_name',
    'free',
    0,
    (NOW() + INTERVAL '1 month')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.crear_perfil_usuario() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;

CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.crear_perfil_usuario();


-- ───────────────────────────────────────────────────────────────────
-- VERIFICATION (uncomment to run)
-- ───────────────────────────────────────────────────────────────────
-- Tables WITHOUT RLS (must return no rows):
-- SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity;
--
-- Policies:
-- SELECT tablename, policyname, roles, cmd FROM pg_policies
--  WHERE schemaname = 'public' ORDER BY tablename, policyname;
