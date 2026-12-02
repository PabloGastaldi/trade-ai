-- ============================================================
-- Database smoke test (migrations + loaded data + RLS behaviour).
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/db/smoke-test.sql
--
-- Run it as the table owner / superuser (the `postgres` role on Supabase, or the
-- local stub). It impersonates roles with SET ROLE + the request.jwt.claims GUC, the
-- same mechanism PostgREST uses. Everything runs inside one transaction that is
-- ROLLED BACK at the end, so it leaves no test users or rows behind.
-- It prints one PASS/FAIL line per check and exits non-zero if any check fails.
--
-- Prerequisites: all migrations applied and scripts/db/load.sql executed.
-- ============================================================

\set ON_ERROR_STOP on
\pset format aligned
\pset tuples_only off

BEGIN;

CREATE SCHEMA smoke;
GRANT USAGE ON SCHEMA smoke TO PUBLIC;
CREATE TABLE smoke.results (n serial, name text, ok boolean, detail text);

CREATE FUNCTION smoke.rec(p_name text, p_ok boolean, p_detail text DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  INSERT INTO smoke.results (name, ok, detail) VALUES (p_name, coalesce(p_ok, false), p_detail);
$$;
GRANT EXECUTE ON FUNCTION smoke.rec(text, boolean, text) TO PUBLIC;

-- Impersonation helpers (transaction-local).
CREATE FUNCTION smoke.as_user(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('role', 'authenticated', true);
END $$;
CREATE FUNCTION smoke.as_anon() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  PERFORM set_config('role', 'anon', true);
END $$;
CREATE FUNCTION smoke.as_service() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
  PERFORM set_config('role', 'service_role', true);
END $$;
CREATE FUNCTION smoke.as_owner() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('role', 'none', true);
  PERFORM set_config('request.jwt.claims', '', true);
END $$;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA smoke TO PUBLIC;

-- Test users (inserted as owner; the signup trigger must create their profiles).
CREATE TEMP TABLE smoke_users (label text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT ALL ON smoke_users TO PUBLIC;
INSERT INTO smoke_users VALUES ('a', gen_random_uuid()), ('b', gen_random_uuid());


-- ─── 1. Row counts ───────────────────────────────────────────
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('ncm',                               (SELECT count(*) FROM public.ncm),                               10000),
      ('aranceles_importacion = ncm',       (SELECT count(*) FROM public.aranceles_importacion),             (SELECT count(*) FROM public.ncm)),
      ('country_codes',                     (SELECT count(*) FROM public.country_codes),                     249),
      ('documentos_requeridos',             (SELECT count(*) FROM public.documentos_requeridos),             50),
      ('regimen_intervenciones',            (SELECT count(*) FROM public.regimen_intervenciones),            52),
      ('restricciones_regimenes',           (SELECT count(*) FROM public.restricciones_regimenes),           25),
      ('ntm_measures',                      (SELECT count(*) FROM public.ntm_measures),                      199165),
      ('ntm_measures_affecting_argentina',  (SELECT count(*) FROM public.ntm_measures_affecting_argentina),  326036),
      ('ntm_measures_applied_by_argentina', (SELECT count(*) FROM public.ntm_measures_applied_by_argentina), 89691)
    ) AS v(t, got, min_expected)
  LOOP
    PERFORM smoke.rec('rows: ' || r.t, r.got >= r.min_expected, r.got::text || ' (>= ' || r.min_expected || ')');
  END LOOP;
  PERFORM smoke.rec('rows: acuerdos_importacion is empty (MVP)', (SELECT count(*) FROM public.acuerdos_importacion) = 0,
                    (SELECT count(*) FROM public.acuerdos_importacion)::text);
  PERFORM smoke.rec('rows: productos_regimen is empty (MVP)', (SELECT count(*) FROM public.productos_regimen) = 0, NULL);
  PERFORM smoke.rec('NTM ISO3 codes missing from country_codes (only WLD allowed)',
    (SELECT coalesce(string_agg(c, ','), '') FROM (
        SELECT reporter AS c FROM public.ntm_measures UNION SELECT partner FROM public.ntm_measures
        UNION SELECT pais_que_aplica FROM public.ntm_measures_affecting_argentina
        UNION SELECT pais_afectado FROM public.ntm_measures_applied_by_argentina) x
      WHERE c NOT IN (SELECT iso3 FROM public.country_codes)) IN ('', 'WLD'),
    (SELECT coalesce(string_agg(c, ','), '') FROM (
        SELECT reporter AS c FROM public.ntm_measures UNION SELECT partner FROM public.ntm_measures
        UNION SELECT pais_que_aplica FROM public.ntm_measures_affecting_argentina
        UNION SELECT pais_afectado FROM public.ntm_measures_applied_by_argentina) x
      WHERE c NOT IN (SELECT iso3 FROM public.country_codes)));
END $$;


-- ─── 2. RLS enabled on every public table ────────────────────
SELECT smoke.rec('rls: enabled on all public tables',
  NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity),
  (SELECT coalesce(string_agg(tablename, ','), 'none without RLS') FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity));


-- ─── 3. Signup trigger creates the profile ───────────────────
INSERT INTO auth.users (id, email, raw_user_meta_data)
SELECT id, label || '@smoke.test', jsonb_build_object('full_name', 'User ' || label, 'company_name', 'Co ' || label)
FROM smoke_users;

SELECT smoke.rec('signup: profile row auto-created for both users',
  (SELECT count(*) FROM public.users_profile WHERE id IN (SELECT id FROM smoke_users)) = 2, NULL);
SELECT smoke.rec('signup: default plan is free, counters 0',
  (SELECT bool_and(plan_type = 'free' AND queries_this_month = 0 AND calcs_this_month = 0 AND simulador_this_month = 0
                   AND comparador_this_month = 0 AND nomenclador_this_month = 0 AND operaciones_this_month = 0)
     FROM public.users_profile WHERE id IN (SELECT id FROM smoke_users)), NULL);


-- ─── 4. consume_usage (as user A) ────────────────────────────
DO $$
DECLARE
  a uuid := (SELECT id FROM smoke_users WHERE label = 'a');
  b uuid := (SELECT id FROM smoke_users WHERE label = 'b');
  r jsonb; i int; allowed_n int := 0; denied_last boolean;
BEGIN
  PERFORM smoke.as_user(a);
  FOR i IN 1..12 LOOP
    r := public.consume_usage('queries', 10);
    IF (r->>'allowed')::boolean THEN allowed_n := allowed_n + 1; END IF;
    denied_last := NOT (r->>'allowed')::boolean;
  END LOOP;
  PERFORM smoke.rec('usage: consume_usage(queries,10) allows exactly 10, then denies', allowed_n = 10 AND denied_last,
                    'allowed=' || allowed_n || ' last=' || r::text);

  r := public.consume_usage('simulador', NULL);
  PERFORM smoke.rec('usage: NULL limit = unlimited (still counted)', (r->>'allowed')::boolean AND (r->>'used')::int = 1, r::text);

  BEGIN
    PERFORM public.consume_usage('plan_type; DROP TABLE x', 1);
    PERFORM smoke.rec('usage: unknown feature rejected', false, 'no error');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('usage: unknown feature rejected', true, SQLERRM);
  END;

  PERFORM smoke.as_owner();
  PERFORM smoke.rec('usage: counter persisted on the profile',
    (SELECT queries_this_month FROM public.users_profile WHERE id = a) = 10, NULL);
  PERFORM smoke.rec('usage: other user untouched',
    (SELECT queries_this_month FROM public.users_profile WHERE id = b) = 0, NULL);

  PERFORM smoke.as_anon();
  BEGIN
    PERFORM public.consume_usage('queries', 1);
    PERFORM smoke.rec('usage: anon cannot call consume_usage', false, 'no error');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('usage: anon cannot call consume_usage', true, SQLERRM);
  END;
  PERFORM smoke.as_owner();
END $$;


-- ─── 4b. refund_usage (service_role only) ────────────────────
DO $$
DECLARE
  a uuid := (SELECT id FROM smoke_users WHERE label = 'a');
  b uuid := (SELECT id FROM smoke_users WHERE label = 'b');
  r jsonb;
BEGIN
  -- Users must not be able to refund themselves (that would reset their own quota).
  PERFORM smoke.as_user(a);
  BEGIN
    PERFORM public.refund_usage(a, 'simulador');
    PERFORM smoke.rec('refund: authenticated cannot call refund_usage', false, 'no error');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('refund: authenticated cannot call refund_usage', true, SQLERRM);
  END;
  PERFORM smoke.as_anon();
  BEGIN
    PERFORM public.refund_usage(a, 'simulador');
    PERFORM smoke.rec('refund: anon cannot call refund_usage', false, 'no error');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('refund: anon cannot call refund_usage', true, SQLERRM);
  END;
  PERFORM smoke.as_owner();
  PERFORM smoke.rec('refund: counter untouched by the denied calls',
    (SELECT simulador_this_month FROM public.users_profile WHERE id = a) = 1, NULL);

  -- Server side (service_role): decrement, floor at 0, whitelist, other users untouched.
  PERFORM smoke.as_service();
  r := public.refund_usage(a, 'simulador');
  PERFORM smoke.rec('refund: service_role decrements 1 -> 0', (r->>'refunded')::boolean AND (r->>'used')::int = 0, r::text);
  r := public.refund_usage(a, 'simulador');
  PERFORM smoke.rec('refund: never goes below 0', (r->>'used')::int = 0, r::text);
  BEGIN
    PERFORM public.refund_usage(a, 'plan_type; DROP TABLE x');
    PERFORM smoke.rec('refund: unknown feature rejected', false, 'no error');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('refund: unknown feature rejected', true, SQLERRM);
  END;
  PERFORM smoke.as_owner();
  PERFORM smoke.rec('refund: other counters and users untouched',
    (SELECT queries_this_month FROM public.users_profile WHERE id = a) = 10
    AND (SELECT simulador_this_month FROM public.users_profile WHERE id = b) = 0, NULL);
  PERFORM smoke.rec('refund: only service_role holds EXECUTE',
    has_function_privilege('service_role', 'public.refund_usage(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.refund_usage(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.refund_usage(uuid,text)', 'EXECUTE'), NULL);
END $$;


-- ─── 5. users_profile lock (Phase 0) ─────────────────────────
DO $$
DECLARE
  a uuid := (SELECT id FROM smoke_users WHERE label = 'a');
  b uuid := (SELECT id FROM smoke_users WHERE label = 'b');
  n int;
BEGIN
  PERFORM smoke.as_user(a);

  BEGIN
    UPDATE public.users_profile SET plan_type = 'empresa' WHERE id = a;
    PERFORM smoke.rec('lock: UPDATE plan_type is rejected', false, 'update succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('lock: UPDATE plan_type is rejected', true, SQLERRM);
  END;

  BEGIN
    UPDATE public.users_profile SET queries_this_month = 0 WHERE id = a;
    PERFORM smoke.rec('lock: UPDATE counters is rejected', false, 'update succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('lock: UPDATE counters is rejected', true, SQLERRM);
  END;

  UPDATE public.users_profile SET full_name = 'Renamed A' WHERE id = a;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM smoke.rec('lock: user can still edit full_name', n = 1, NULL);

  UPDATE public.users_profile SET full_name = 'Hacked' WHERE id = b;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM smoke.rec('lock: cannot edit another user''s profile (0 rows)', n = 0, NULL);

  SELECT count(*) INTO n FROM public.users_profile;
  PERFORM smoke.rec('lock: user sees only own profile row', n = 1, n::text);

  PERFORM smoke.as_service();
  UPDATE public.users_profile SET plan_type = 'pro', mp_subscription_id = 'mp_test' WHERE id = a;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM smoke.rec('lock: service_role (webhook) can change plan_type', n = 1, NULL);
  PERFORM smoke.as_owner();
END $$;


-- ─── 6. Ownership isolation: operations / documents / timeline / products / log ───
DO $$
DECLARE
  a uuid := (SELECT id FROM smoke_users WHERE label = 'a');
  b uuid := (SELECT id FROM smoke_users WHERE label = 'b');
  op uuid; n int;
BEGIN
  -- Quota bypass: a logged-in user cannot INSERT operations / products directly.
  PERFORM smoke.as_user(a);
  BEGIN
    INSERT INTO public.operations (user_id, operation_type) VALUES (a, 'importacion');
    PERFORM smoke.rec('quota: authenticated cannot insert into operations', false, 'insert succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('quota: authenticated cannot insert into operations', true, SQLERRM);
  END;
  BEGIN
    INSERT INTO public.user_products (user_id, name, operation_type, ncm_code, unit_price)
      VALUES (a, 'Phone', 'importacion', '85171300000', 100);
    PERFORM smoke.rec('quota: authenticated cannot insert into user_products', false, 'insert succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('quota: authenticated cannot insert into user_products', true, SQLERRM);
  END;

  -- The API routes insert with the service role (after auth + quota), user_id from the session.
  PERFORM smoke.as_service();
  INSERT INTO public.operations (user_id, operation_type, regimen, ncm_code, counterpart_country)
    VALUES (a, 'importacion', 'general', '85171300000', 'CHN') RETURNING id INTO op;
  INSERT INTO public.user_products (user_id, name, operation_type, ncm_code, unit_price)
    VALUES (a, 'Phone', 'importacion', '85171300000', 100);
  BEGIN
    INSERT INTO public.operations (user_id, operation_type, status) VALUES (a, 'importacion', 'expo_cerrada');
    PERFORM smoke.rec('status: invalid status rejected on insert', false, 'insert succeeded');
  EXCEPTION WHEN check_violation THEN
    PERFORM smoke.rec('status: invalid status rejected on insert', true, SQLERRM);
  END;

  PERFORM smoke.as_user(a);
  BEGIN
    UPDATE public.operations SET status = 'nope' WHERE id = op;
    PERFORM smoke.rec('status: invalid status rejected on update', false, 'update succeeded');
  EXCEPTION WHEN check_violation THEN
    PERFORM smoke.rec('status: invalid status rejected on update', true, SQLERRM);
  END;
  INSERT INTO public.queries_log (user_id, query_text, ncm_codes_referenced) VALUES (a, 'hola', ARRAY['85171300000']);

  -- Checklist rows are written by the service role.
  PERFORM smoke.as_service();
  INSERT INTO public.operation_documents (operation_id, document_name, document_category, sort_order)
    VALUES (op, 'Factura comercial', 'critico', 1);

  -- A updates the status through the user session -> timeline trigger.
  PERFORM smoke.as_user(a);
  UPDATE public.operations SET status = 'impo_en_transito' WHERE id = op;

  SELECT count(*) INTO n FROM public.operations;
  PERFORM smoke.rec('rls: A sees own operation', n = 1, n::text);
  SELECT count(*) INTO n FROM public.operation_documents;
  PERFORM smoke.rec('rls: A sees own checklist', n = 1, n::text);
  SELECT count(*) INTO n FROM public.operation_timeline WHERE operation_id = op AND to_status = 'impo_en_transito';
  PERFORM smoke.rec('timeline: status change logged by trigger', n = 1, n::text);

  UPDATE public.operation_documents SET is_completed = true, completed_at = now(), notes = 'ok';
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM smoke.rec('rls: A can tick own checklist item', n = 1, n::text);

  -- B must see nothing of A's data.
  PERFORM smoke.as_user(b);
  SELECT count(*) INTO n FROM public.operations;                PERFORM smoke.rec('rls: B reads 0 operations of A', n = 0, n::text);
  SELECT count(*) INTO n FROM public.operation_documents;       PERFORM smoke.rec('rls: B reads 0 checklist rows of A', n = 0, n::text);
  SELECT count(*) INTO n FROM public.operation_timeline;        PERFORM smoke.rec('rls: B reads 0 timeline rows of A', n = 0, n::text);
  SELECT count(*) INTO n FROM public.user_products;             PERFORM smoke.rec('rls: B reads 0 products of A', n = 0, n::text);
  SELECT count(*) INTO n FROM public.queries_log;               PERFORM smoke.rec('rls: B reads 0 query log rows of A', n = 0, n::text);

  UPDATE public.operations SET notes = 'pwned' WHERE id = op;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM smoke.rec('rls: B cannot update A''s operation (0 rows)', n = 0, n::text);
  UPDATE public.operation_documents SET is_completed = false;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM smoke.rec('rls: B cannot update A''s checklist (0 rows)', n = 0, n::text);
  DELETE FROM public.operations WHERE id = op;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM smoke.rec('rls: B cannot delete A''s operation (0 rows)', n = 0, n::text);

  -- Soft delete of own query log row works; hard delete does not.
  PERFORM smoke.as_user(a);
  UPDATE public.queries_log SET deleted = true;
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM smoke.rec('rls: A can soft-delete own query log row', n = 1, n::text);
  BEGIN
    UPDATE public.queries_log SET query_text = 'rewritten';
    PERFORM smoke.rec('rls: query log text is immutable for users', false, 'update succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('rls: query log text is immutable for users', true, SQLERRM);
  END;

  -- Deleting the operation cascades to its checklist and timeline.
  DELETE FROM public.operations WHERE id = op;
  PERFORM smoke.as_owner();
  PERFORM smoke.rec('cascade: deleting an operation removes checklist + timeline',
    NOT EXISTS (SELECT 1 FROM public.operation_documents WHERE operation_id = op)
    AND NOT EXISTS (SELECT 1 FROM public.operation_timeline WHERE operation_id = op), NULL);
END $$;


-- ─── 7. Reference data access by role ────────────────────────
DO $$
DECLARE
  a uuid := (SELECT id FROM smoke_users WHERE label = 'a');
  n int;
BEGIN
  PERFORM smoke.as_user(a);
  SELECT count(*) INTO n FROM public.ncm;
  PERFORM smoke.rec('ref: authenticated can read ncm', n > 10000, n::text);
  SELECT count(*) INTO n FROM public.country_codes;
  PERFORM smoke.rec('ref: authenticated can read country_codes', n > 200, n::text);
  SELECT count(*) INTO n FROM public.acuerdos_importacion WHERE codigo_ncm = '85171300000';
  PERFORM smoke.rec('ref: empty acuerdos_importacion query runs without error', n = 0, n::text);
  SELECT count(*) INTO n FROM public.restricciones_regimenes;
  PERFORM smoke.rec('ref: authenticated can read restricciones_regimenes', n = 25, n::text);
  SELECT count(*) INTO n FROM public.productos_regimen WHERE regimen = 'courier' AND tipo = 'permitido';
  PERFORM smoke.rec('ref: productos_regimen query runs (empty)', n = 0, n::text);

  BEGIN
    INSERT INTO public.ncm (codigo_ncm, descripcion) VALUES ('99999999000', 'x');
    PERFORM smoke.rec('ref: authenticated cannot write ncm', false, 'insert succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('ref: authenticated cannot write ncm', true, SQLERRM);
  END;
  BEGIN
    PERFORM count(*) FROM public.documents_registry;
    PERFORM smoke.rec('ref: authenticated cannot read documents_registry', false, 'select succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('ref: authenticated cannot read documents_registry', true, SQLERRM);
  END;
  BEGIN
    PERFORM public.truncate_ntm_measures();
    PERFORM smoke.rec('ref: authenticated cannot call truncate_ntm_measures', false, 'call succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('ref: authenticated cannot call truncate_ntm_measures', true, SQLERRM);
  END;

  PERFORM smoke.as_anon();
  BEGIN
    PERFORM count(*) FROM public.ncm;
    PERFORM smoke.rec('ref: anon cannot read ncm', false, 'select succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('ref: anon cannot read ncm', true, SQLERRM);
  END;
  BEGIN
    PERFORM * FROM public.documentos_por_operacion('importacion', 'general', '85171300000');
    PERFORM smoke.rec('ref: anon cannot call documentos_por_operacion', false, 'call succeeded');
  EXCEPTION WHEN OTHERS THEN
    PERFORM smoke.rec('ref: anon cannot call documentos_por_operacion', true, SQLERRM);
  END;
  PERFORM smoke.as_owner();

  PERFORM smoke.rec('ref: service_role may call truncate_ntm_measures',
    has_function_privilege('service_role', 'public.truncate_ntm_measures()', 'EXECUTE'), NULL);
END $$;


-- ─── 8. Operational RPCs ─────────────────────────────────────
DO $$
DECLARE
  a uuid := (SELECT id FROM smoke_users WHERE label = 'a');
  n int;
BEGIN
  PERFORM smoke.as_user(a);
  SELECT count(*) INTO n FROM public.documentos_por_operacion('importacion', 'general', '85171300000', 'CHN');
  PERFORM smoke.rec('rpc: documentos_por_operacion(importacion/general, smartphone) returns rows', n >= 5, n::text);
  SELECT count(*) INTO n FROM public.documentos_por_operacion('importacion', 'courier', '85171300000', 'CHN');
  PERFORM smoke.rec('rpc: documentos_por_operacion(importacion/courier) returns rows', n >= 1, n::text);
  SELECT count(*) INTO n FROM public.intervenciones_por_operacion('importacion', 'general', '85171300000');
  PERFORM smoke.rec('rpc: intervenciones_por_operacion runs (rows may be 0 for this NCM)', n >= 0, n::text);
  SELECT count(*) INTO n FROM public.intervenciones_por_operacion('importacion', 'general', '01012100000');
  PERFORM smoke.rec('rpc: intervenciones_por_operacion(live animal) returns SENASA rows', n >= 1, n::text);
  SELECT count(*) INTO n FROM public.restricciones_por_regimen('courier');
  PERFORM smoke.rec('rpc: restricciones_por_regimen(courier) returns rows', n >= 1, n::text);
  PERFORM smoke.as_owner();
END $$;


-- ─── 9. NCM lookups (8-digit source stored as 11-digit text) ──
DO $$
DECLARE
  a uuid := (SELECT id FROM smoke_users WHERE label = 'a');
  n int; v record;
BEGIN
  PERFORM smoke.as_user(a);

  SELECT count(*) INTO n FROM public.ncm WHERE codigo_ncm = '85171300000';
  PERFORM smoke.rec('ncm: exact 11-digit lookup (8517.13.00 + 000)', n = 1, n::text);

  -- Same range the app builds for "8517" (gte padEnd(11,'0') / lt next prefix)
  SELECT count(*) INTO n FROM public.ncm WHERE codigo_ncm >= '85170000000' AND codigo_ncm < '85180000000';
  PERFORM smoke.rec('ncm: prefix range query for partida 8517', n >= 5, n::text);
  SELECT count(*) INTO n FROM public.ncm WHERE codigo_ncm LIKE '851713%';
  PERFORM smoke.rec('ncm: LIKE prefix query for 851713', n = 1, n::text);

  SELECT count(*) INTO n FROM public.ncm WHERE to_tsvector('spanish', descripcion) @@ websearch_to_tsquery('spanish', 'teléfonos inteligentes');
  PERFORM smoke.rec('ncm: Spanish FTS finds smartphones', n >= 1, n::text);
  SELECT count(*) INTO n FROM public.ncm WHERE descripcion ILIKE '%inteligentes%';
  PERFORM smoke.rec('ncm: ILIKE fallback finds smartphones', n >= 1, n::text);

  SELECT n2.seccion, n2.capitulo, n2.partida, ai.aec, ai.die, ai.te, ai.iva INTO v
    FROM public.ncm n2 JOIN public.aranceles_importacion ai USING (codigo_ncm) WHERE n2.codigo_ncm = '85171300000';
  PERFORM smoke.rec('ncm: section/chapter/heading for 8517.13 = XVI/85/8517', v.seccion = 'XVI' AND v.capitulo = '85' AND v.partida = '8517', v::text);
  PERFORM smoke.rec('ncm: tariff join for 8517.13 (aec 16, die 0, te 3, iva 21)', v.aec = 16 AND v.die = 0 AND v.te = 3 AND v.iva = 21, v::text);

  SELECT count(*) INTO n FROM public.ncm WHERE descripcion = 'Los demás' OR descripcion = 'Otros';
  PERFORM smoke.rec('ncm: no description is just "Los demás"/"Otros" (hierarchy prepended)', n = 0, n::text);

  PERFORM smoke.as_owner();
END $$;


-- ─── 10. NTM lookups ─────────────────────────────────────────
DO $$
DECLARE
  a uuid := (SELECT id FROM smoke_users WHERE label = 'a');
  n int; hs_app text; hs_aff text; pais_aff text; pais_app text; hs_arg text; rep_arg text;
BEGIN
  SELECT hs_code, pais_afectado INTO hs_app, pais_app FROM public.ntm_measures_applied_by_argentina WHERE pais_afectado <> 'WLD' ORDER BY id LIMIT 1;
  SELECT hs_code, pais_que_aplica INTO hs_aff, pais_aff FROM public.ntm_measures_affecting_argentina ORDER BY id LIMIT 1;

  -- ntm_measures is built from the (smaller) filtered file, so sample it directly.
  SELECT hs_code, reporter INTO hs_arg, rep_arg FROM public.ntm_measures WHERE partner = 'ARG' ORDER BY id LIMIT 1;

  PERFORM smoke.as_user(a);
  SELECT count(*) INTO n FROM public.ntm_measures WHERE hs_code = hs_app AND reporter = 'ARG' AND partner = pais_app;
  PERFORM smoke.rec('ntm: ntm_measures lookup (ARG as reporter) for hs ' || hs_app, n >= 1, n::text);
  SELECT count(*) INTO n FROM public.ntm_measures WHERE hs_code = hs_arg AND partner = 'ARG' AND reporter = rep_arg;
  PERFORM smoke.rec('ntm: ntm_measures lookup (ARG as partner) for hs ' || hs_arg, n >= 1, n::text);
  SELECT count(*) INTO n FROM public.ntm_measures_applied_by_argentina WHERE hs_code = hs_app AND pais_afectado = pais_app;
  PERFORM smoke.rec('ntm: applied_by_argentina lookup', n >= 1, n::text);
  SELECT count(*) INTO n FROM public.ntm_measures_affecting_argentina WHERE hs_code = hs_aff AND pais_que_aplica = pais_aff;
  PERFORM smoke.rec('ntm: affecting_argentina lookup', n >= 1, n::text);
  SELECT count(*) INTO n FROM public.ntm_measures_applied_by_argentina WHERE hs_code = hs_app AND pais_afectado = ANY (ARRAY[pais_app, 'CHN']);
  PERFORM smoke.rec('ntm: comparador-style .in(pais_afectado) query', n >= 1, n::text);
  SELECT count(*) INTO n FROM public.ntm_measures_applied_by_argentina
    WHERE tipo_medida IS NULL OR cobertura NOT IN ('total', 'parcial', 'específica');
  PERFORM smoke.rec('ntm: tipo_medida/cobertura populated', n = 0, n::text);
  SELECT count(*) INTO n FROM public.ntm_measures WHERE ntm_all NOT IN (0, 1);
  PERFORM smoke.rec('ntm: ntm_measures flags normalised to 0/1', n = 0, n::text);
  PERFORM smoke.as_owner();
END $$;


-- ─── 11. Seeds ───────────────────────────────────────────────
SELECT smoke.rec('seed: acuerdos_generales has the 4 reconstructed rows',
  (SELECT count(*) FROM public.acuerdos_generales) = 4, NULL);


-- ─── Report ──────────────────────────────────────────────────
SELECT n, CASE WHEN ok THEN 'PASS' ELSE 'FAIL' END AS result, name, left(detail, 90) AS detail
  FROM smoke.results ORDER BY n;

SELECT count(*) FILTER (WHERE ok) AS passed, count(*) FILTER (WHERE NOT ok) AS failed FROM smoke.results;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM smoke.results WHERE NOT ok) THEN
    RAISE EXCEPTION 'smoke test FAILED (see FAIL rows above)';
  END IF;
END $$;

ROLLBACK;
